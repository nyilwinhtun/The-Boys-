import {
  LOCAL_DEVICE_ID,
  buildAuditLogRecord,
  buildSyncOutboxRecord,
  createLocalId,
  createOutboxIdempotencyKey,
  db,
  writeStockLedgerEntryInTransaction,
} from '../../data/local'
import type {
  TransferItemRecord,
  TransferRecord,
  UserProfileRecord,
} from '../../data/local/types'
import { getBusinessDateString } from '../../lib/date'
import { assertPermission } from '../../services/permissions'
import { getVariantWarehouseBalance } from '../stock/stockService'

export interface TransferItemInput {
  variantId: string
  trackingMode: 'IMEI' | 'QUANTITY'
  imei?: string
  requestedQty: number
}

export interface RequestTransferInput {
  fromBranchId: string
  fromWarehouseId: string
  toBranchId: string
  toWarehouseId: string
  items: TransferItemInput[]
  notes?: string
}

export async function requestTransfer(
  input: RequestTransferInput,
  actor: UserProfileRecord,
): Promise<{ transfer: TransferRecord; items: TransferItemRecord[] }> {
  assertPermission(actor, 'TRANSFER_REQUEST')
  if (input.fromWarehouseId === input.toWarehouseId) {
    throw new Error('Source and destination warehouses must be different.')
  }
  if (!input.items.length) throw new Error('Add at least one item to transfer.')

  return db.transaction(
    'rw',
    [db.branches, db.warehouses, db.variants, db.products, db.transfers, db.transferItems, db.auditLogs, db.syncOutbox],
    async () => {
      const [fromBranch, fromWh, toBranch, toWh] = await Promise.all([
        db.branches.get(input.fromBranchId),
        db.warehouses.get(input.fromWarehouseId),
        db.branches.get(input.toBranchId),
        db.warehouses.get(input.toWarehouseId),
      ])
      if (!fromBranch || !fromWh || fromWh.branchId !== fromBranch.id) {
        throw new Error('Invalid source branch or warehouse.')
      }
      if (!toBranch || !toWh || toWh.branchId !== toBranch.id) {
        throw new Error('Invalid destination branch or warehouse.')
      }

      const now = new Date().toISOString()
      const transferId = createLocalId('trf')
      const transferNumber = `TRF-${getBusinessDateString(now).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`

      const items: TransferItemRecord[] = []
      for (const row of input.items) {
        const variant = await db.variants.get(row.variantId)
        if (!variant || variant.status !== 'ACTIVE') throw new Error('Active variant is required.')
        if (row.trackingMode === 'IMEI') {
          if (!row.imei || !/^\d{15}$/.test(row.imei.replace(/\D/g, ''))) {
            throw new Error('Valid 15-digit IMEI is required for phone transfer.')
          }
          items.push({
            id: createLocalId('trfi'),
            transferId,
            variantId: variant.id,
            trackingMode: 'IMEI',
            imei: row.imei.replace(/\D/g, ''),
            requestedQty: 1,
            dispatchedQty: 0,
            receivedQty: 0,
            discrepancyQty: 0,
          })
        } else {
          if (!Number.isInteger(row.requestedQty) || row.requestedQty <= 0) {
            throw new Error('Requested quantity must be a whole number greater than zero.')
          }
          items.push({
            id: createLocalId('trfi'),
            transferId,
            variantId: variant.id,
            trackingMode: 'QUANTITY',
            requestedQty: row.requestedQty,
            dispatchedQty: 0,
            receivedQty: 0,
            discrepancyQty: 0,
          })
        }
      }

      const transfer: TransferRecord = {
        id: transferId,
        transferNumber,
        fromBranchId: fromBranch.id,
        fromWarehouseId: fromWh.id,
        toBranchId: toBranch.id,
        toWarehouseId: toWh.id,
        status: 'REQUESTED',
        ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
        requestedBy: actor.id,
        requestedAt: now,
        updatedAt: now,
      }

      await db.transfers.add(transfer)
      await db.transferItems.bulkAdd(items)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'TRANSFER',
          entityId: transferId,
          action: 'CREATE',
          actorId: actor.id,
          occurredAt: now,
          after: { transfer, items },
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('trf', 'TRANSFER', transferId, 'CREATE'),
          entityType: 'TRANSFER',
          entityId: transferId,
          operation: 'CREATE',
          payload: { transfer, items },
          createdAt: now,
        }),
      )

      return { transfer, items }
    },
  )
}

export async function approveTransfer(transferId: string, actor: UserProfileRecord): Promise<TransferRecord> {
  assertPermission(actor, 'TRANSFER_APPROVE')

  return db.transaction('rw', [db.transfers, db.auditLogs, db.syncOutbox], async () => {
    const transfer = await db.transfers.get(transferId)
    if (!transfer) throw new Error('Transfer not found.')
    if (transfer.status !== 'REQUESTED') {
      throw new Error(`Only REQUESTED transfers can be approved (current: ${transfer.status}).`)
    }
    const now = new Date().toISOString()
    const updated: TransferRecord = {
      ...transfer,
      status: 'APPROVED',
      approvedBy: actor.id,
      approvedAt: now,
      updatedAt: now,
    }
    await db.transfers.put(updated)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'TRANSFER',
        entityId: transfer.id,
        action: 'APPROVE',
        actorId: actor.id,
        occurredAt: now,
        before: { status: 'REQUESTED' },
        after: { status: 'APPROVED' },
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('trf', 'TRANSFER', transfer.id, 'UPDATE', `APPROVE:${now}`),
        entityType: 'TRANSFER',
        entityId: transfer.id,
        operation: 'UPDATE',
        payload: { transfer: updated },
        createdAt: now,
      }),
    )
    return updated
  })
}

/** Dispatches stock from source warehouse (in-transit). Destination stock does NOT increase yet! */
export async function dispatchTransfer(transferId: string, actor: UserProfileRecord): Promise<TransferRecord> {
  return db.transaction(
    'rw',
    [db.transfers, db.transferItems, db.imeiUnits, db.stockLedger, db.auditLogs, db.syncOutbox],
    async () => {
      const transfer = await db.transfers.get(transferId)
      if (!transfer) throw new Error('Transfer not found.')
      assertPermission(actor, 'TRANSFER_DISPATCH', transfer.fromBranchId)
      if (transfer.status !== 'APPROVED') {
        throw new Error(`Transfer must be APPROVED before dispatch (current: ${transfer.status}).`)
      }

      const items = await db.transferItems.where('transferId').equals(transfer.id).toArray()
      const now = new Date().toISOString()

      for (const item of items) {
        if (item.trackingMode === 'IMEI' && item.imei) {
          const unit = await db.imeiUnits.get(item.imei)
          if (!unit || unit.status !== 'IN_STOCK' || unit.warehouseId !== transfer.fromWarehouseId) {
            throw new Error(`IMEI ${item.imei} is not available in the source warehouse.`)
          }
          const reservedUnit = {
            ...unit,
            status: 'RESERVED' as const,
            updatedAt: now,
          }
          await db.imeiUnits.put(reservedUnit)
          await db.syncOutbox.add(
            buildSyncOutboxRecord({
              idempotencyKey: createOutboxIdempotencyKey('trf', 'IMEI_UNIT', item.imei, 'UPDATE', `DISPATCH:${transfer.id}:${now}`),
              entityType: 'IMEI_UNIT',
              entityId: item.imei,
              operation: 'UPDATE',
              payload: { unit: reservedUnit },
              createdAt: now,
            }),
          )
          await writeStockLedgerEntryInTransaction(
            {
              eventId: `trf-out:${transfer.id}:${item.id}`,
              variantId: item.variantId,
              warehouseId: transfer.fromWarehouseId,
              branchId: transfer.fromBranchId,
              trackingMode: 'IMEI',
              quantityDelta: -1,
              imei: item.imei,
              unitCost: unit.acquisitionCost,
              costKnown: unit.acquisitionCostKnown ?? true,
              sourceType: 'TRANSFER_OUT',
              referenceId: transfer.id,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `Dispatched ${transfer.transferNumber}`,
            },
            { auditReason: `Transfer dispatch ${transfer.transferNumber}` },
          )
          item.dispatchedQty = 1
          await db.transferItems.put(item)
        } else {
          const available = await getVariantWarehouseBalance(item.variantId, transfer.fromWarehouseId)
          if (available < item.requestedQty) {
            throw new Error(`Insufficient stock in source warehouse. Requested ${item.requestedQty}, available ${available}.`)
          }
          await writeStockLedgerEntryInTransaction(
            {
              eventId: `trf-out:${transfer.id}:${item.id}`,
              variantId: item.variantId,
              warehouseId: transfer.fromWarehouseId,
              branchId: transfer.fromBranchId,
              trackingMode: 'QUANTITY',
              quantityDelta: -item.requestedQty,
              sourceType: 'TRANSFER_OUT',
              referenceId: transfer.id,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `Dispatched ${transfer.transferNumber}`,
            },
            { auditReason: `Transfer dispatch ${transfer.transferNumber}` },
          )
          item.dispatchedQty = item.requestedQty
          await db.transferItems.put(item)
        }
      }

      const updated: TransferRecord = {
        ...transfer,
        status: 'DISPATCHED',
        dispatchedBy: actor.id,
        dispatchedAt: now,
        updatedAt: now,
      }
      await db.transfers.put(updated)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'TRANSFER',
          entityId: transfer.id,
          action: 'UPDATE',
          actorId: actor.id,
          occurredAt: now,
          before: { status: 'APPROVED' },
          after: { status: 'DISPATCHED' },
          reason: 'Transfer dispatched (in transit)',
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('trf', 'TRANSFER', transfer.id, 'UPDATE', `DISPATCH:${now}`),
          entityType: 'TRANSFER',
          entityId: transfer.id,
          operation: 'UPDATE',
          payload: { transfer: updated, items },
          createdAt: now,
        }),
      )
      return updated
    },
  )
}

export interface ReceiveTransferLineInput {
  transferItemId: string
  receivedQty: number
  discrepancyNote?: string
}

/** Confirms receiving at destination warehouse and only THEN increases destination stock. */
export async function receiveTransfer(
  transferId: string,
  lines: ReceiveTransferLineInput[],
  actor: UserProfileRecord,
): Promise<TransferRecord> {
  return db.transaction(
    'rw',
    [db.transfers, db.transferItems, db.imeiUnits, db.stockLedger, db.auditLogs, db.syncOutbox],
    async () => {
      const transfer = await db.transfers.get(transferId)
      if (!transfer) throw new Error('Transfer not found.')
      assertPermission(actor, 'TRANSFER_RECEIVE', transfer.toBranchId)
      if (transfer.status !== 'DISPATCHED') {
        throw new Error(`Transfer must be DISPATCHED before receiving (current: ${transfer.status}).`)
      }

      const items = await db.transferItems.where('transferId').equals(transfer.id).toArray()
      const lineById = new Map(lines.map((l) => [l.transferItemId, l]))
      const now = new Date().toISOString()
      let hasDiscrepancy = false

      for (const item of items) {
        const line = lineById.get(item.id)
        const receivedQty = line ? line.receivedQty : item.dispatchedQty
        if (!Number.isInteger(receivedQty) || receivedQty < 0 || receivedQty > item.dispatchedQty) {
          throw new Error(`Received quantity must be between 0 and ${item.dispatchedQty}.`)
        }
        const discrepancyQty = item.dispatchedQty - receivedQty
        if (discrepancyQty > 0) hasDiscrepancy = true

        if (item.trackingMode === 'IMEI' && item.imei) {
          const unit = await db.imeiUnits.get(item.imei)
          if (unit) {
            if (receivedQty === 1) {
              const receivedUnit = {
                ...unit,
                status: 'IN_STOCK' as const,
                branchId: transfer.toBranchId,
                warehouseId: transfer.toWarehouseId,
                updatedAt: now,
              }
              await db.imeiUnits.put(receivedUnit)
              await db.syncOutbox.add(
                buildSyncOutboxRecord({
                  idempotencyKey: createOutboxIdempotencyKey('trf', 'IMEI_UNIT', item.imei, 'UPDATE', `RECEIVE:${transfer.id}:${now}`),
                  entityType: 'IMEI_UNIT',
                  entityId: item.imei,
                  operation: 'UPDATE',
                  payload: { unit: receivedUnit },
                  createdAt: now,
                }),
              )
              await writeStockLedgerEntryInTransaction(
                {
                  eventId: `trf-in:${transfer.id}:${item.id}`,
                  variantId: item.variantId,
                  warehouseId: transfer.toWarehouseId,
                  branchId: transfer.toBranchId,
                  trackingMode: 'IMEI',
                  quantityDelta: 1,
                  imei: item.imei,
                  unitCost: unit.acquisitionCost,
                  costKnown: unit.acquisitionCostKnown ?? true,
                  sourceType: 'TRANSFER_IN',
                  referenceId: transfer.id,
                  occurredAt: now,
                  actorId: actor.id,
                  deviceId: LOCAL_DEVICE_ID,
                  note: `Received ${transfer.transferNumber}`,
                },
                { auditReason: `Transfer received ${transfer.transferNumber}` },
              )
            } else {
              const damagedUnit = {
                ...unit,
                status: 'DAMAGED' as const,
                notes: line?.discrepancyNote?.trim() || 'Missing/damaged during transfer',
                updatedAt: now,
              }
              await db.imeiUnits.put(damagedUnit)
              await db.syncOutbox.add(
                buildSyncOutboxRecord({
                  idempotencyKey: createOutboxIdempotencyKey('trf', 'IMEI_UNIT', item.imei, 'UPDATE', `DAMAGED:${transfer.id}:${now}`),
                  entityType: 'IMEI_UNIT',
                  entityId: item.imei,
                  operation: 'UPDATE',
                  payload: { unit: damagedUnit },
                  createdAt: now,
                }),
              )
            }
          }
        } else if (receivedQty > 0) {
          await writeStockLedgerEntryInTransaction(
            {
              eventId: `trf-in:${transfer.id}:${item.id}`,
              variantId: item.variantId,
              warehouseId: transfer.toWarehouseId,
              branchId: transfer.toBranchId,
              trackingMode: 'QUANTITY',
              quantityDelta: receivedQty,
              sourceType: 'TRANSFER_IN',
              referenceId: transfer.id,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `Received ${transfer.transferNumber}`,
            },
            { auditReason: `Transfer received ${transfer.transferNumber}` },
          )
        }

        item.receivedQty = receivedQty
        item.discrepancyQty = discrepancyQty
        if (line?.discrepancyNote?.trim()) {
          item.discrepancyNote = line.discrepancyNote.trim()
        }
        await db.transferItems.put(item)
      }

      const finalStatus = hasDiscrepancy ? 'DISCREPANCY' : 'RECEIVED'
      const updated: TransferRecord = {
        ...transfer,
        status: finalStatus,
        receivedBy: actor.id,
        receivedAt: now,
        updatedAt: now,
      }
      await db.transfers.put(updated)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'TRANSFER',
          entityId: transfer.id,
          action: 'UPDATE',
          actorId: actor.id,
          occurredAt: now,
          before: { status: 'DISPATCHED' },
          after: { status: finalStatus },
          reason: hasDiscrepancy ? 'Transfer received with discrepancy' : 'Transfer received in full',
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('trf', 'TRANSFER', transfer.id, 'UPDATE', `RECEIVE:${now}`),
          entityType: 'TRANSFER',
          entityId: transfer.id,
          operation: 'UPDATE',
          payload: { transfer: updated, items },
          createdAt: now,
        }),
      )
      return updated
    },
  )
}

export async function listTransfers(): Promise<Array<{ transfer: TransferRecord; items: TransferItemRecord[] }>> {
  const [transfers, allItems] = await Promise.all([
    db.transfers.toArray(),
    db.transferItems.toArray(),
  ])
  transfers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const byTrf = new Map<string, TransferItemRecord[]>()
  for (const item of allItems) {
    const arr = byTrf.get(item.transferId) ?? []
    arr.push(item)
    byTrf.set(item.transferId, arr)
  }
  return transfers.map((transfer) => ({ transfer, items: byTrf.get(transfer.id) ?? [] }))
}
