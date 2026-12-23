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
  PaymentMethod,
  RepairStatus,
  ReturnRecord,
  UserProfileRecord,
  WarrantyRecord,
} from '../../data/local/types'
import { getBusinessDateString } from '../../lib/date'
import { assertWholeMmk } from '../../lib/money'
import { assertPermission } from '../../services/permissions'
import {
  ensureBranchCashAccountsInTransaction,
  recordPaymentInTransaction,
} from '../accounting/accountingService'

export interface CreateReturnInput {
  saleId: string
  saleItemId: string
  quantity: number
  returnType: 'REFUND' | 'EXCHANGE'
  reason: string
  refundAmount: number
  refundMethod?: PaymentMethod
}

/** Creates a return request in PENDING_INSPECTION. Never auto-restocks without inspection! */
export async function createReturnRequest(
  input: CreateReturnInput,
  actor: UserProfileRecord,
): Promise<ReturnRecord> {
  assertWholeMmk(input.refundAmount, 'Refund amount')
  if (!input.reason.trim()) throw new Error('Return reason is required.')
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new Error('Return quantity must be a whole number greater than zero.')
  }

  return db.transaction('rw', [db.sales, db.saleItems, db.returns, db.auditLogs, db.syncOutbox], async () => {
    const sale = await db.sales.get(input.saleId)
    if (!sale) throw new Error('Original sale not found.')
    assertPermission(actor, 'RETURN_CREATE', sale.branchId)
    if (sale.status === 'VOIDED') throw new Error('Cannot return a voided sale.')

    const item = await db.saleItems.get(input.saleItemId)
    if (!item || item.saleId !== sale.id) throw new Error('Sale item not found.')
    const existingSaleReturns = await db.returns.where('saleId').equals(sale.id).toArray()
    const activeSaleReturns = existingSaleReturns.filter((r) => r.status !== 'REJECTED')
    const alreadyReturnedQty = activeSaleReturns
      .filter((r) => r.saleItemId === item.id)
      .reduce((sum, r) => sum + r.quantity, 0)
    if (alreadyReturnedQty + input.quantity > item.quantity) {
      throw new Error(`Cannot return ${input.quantity}; ${alreadyReturnedQty} of ${item.quantity} already returned or pending.`)
    }
    const alreadyRefunded = activeSaleReturns
      .filter((r) => r.returnType === 'REFUND')
      .reduce((sum, r) => sum + r.refundAmount, 0)
    if (input.refundAmount > item.subtotal) {
      throw new Error('Refund amount cannot exceed the sold item subtotal.')
    }
    if (input.returnType === 'REFUND' && alreadyRefunded + input.refundAmount > sale.paidAmount) {
      throw new Error(
        `Cumulative refund (${(alreadyRefunded + input.refundAmount).toLocaleString()} MMK) cannot exceed the amount paid (${sale.paidAmount.toLocaleString()} MMK).`,
      )
    }

    const now = new Date().toISOString()
    const id = createLocalId('ret')
    const returnNumber = `RET-${getBusinessDateString(now).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`

    const record: ReturnRecord = {
      id,
      returnNumber,
      saleId: sale.id,
      saleItemId: item.id,
      branchId: sale.branchId,
      warehouseId: sale.warehouseId,
      variantId: item.variantId,
      trackingMode: item.trackingMode,
      ...(item.imei ? { imei: item.imei } : {}),
      quantity: input.quantity,
      returnType: input.returnType,
      reason: input.reason.trim(),
      status: 'PENDING_INSPECTION',
      restocked: false,
      markedDamaged: false,
      refundAmount: input.refundAmount,
      ...(input.refundMethod ? { refundMethod: input.refundMethod } : {}),
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    }

    await db.returns.add(record)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'RETURN',
        entityId: id,
        action: 'CREATE',
        actorId: actor.id,
        occurredAt: now,
        after: { ...record },
        reason: record.reason,
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('ret', 'RETURN', id, 'CREATE'),
        entityType: 'RETURN',
        entityId: id,
        operation: 'CREATE',
        payload: { returnRecord: record },
        createdAt: now,
      }),
    )
    return record
  })
}

export interface InspectReturnInput {
  returnId: string
  approved: boolean
  conditionPassed: boolean
  restockApproved: boolean
  inspectionNotes: string
  refundMethod?: PaymentMethod
}

export async function inspectAndCompleteReturn(
  input: InspectReturnInput,
  actor: UserProfileRecord,
): Promise<ReturnRecord> {
  if (!input.inspectionNotes.trim()) throw new Error('Inspection notes are required.')

  return db.transaction(
    'rw',
    [
      db.returns,
      db.sales,
      db.saleItems,
      db.imeiUnits,
      db.stockLedger,
      db.branches,
      db.cashAccounts,
      db.payments,
      db.auditLogs,
      db.syncOutbox,
    ],
    async () => {
      const ret = await db.returns.get(input.returnId)
      if (!ret) throw new Error('Return record not found.')
      assertPermission(actor, 'RETURN_INSPECT', ret.branchId)
      if (ret.status !== 'PENDING_INSPECTION') {
        throw new Error(`Return ${ret.returnNumber} has already been processed (${ret.status}).`)
      }

      const now = new Date().toISOString()
      if (!input.approved) {
        const rejected: ReturnRecord = {
          ...ret,
          status: 'REJECTED',
          conditionPassed: input.conditionPassed,
          inspectionNotes: input.inspectionNotes.trim(),
          inspectedBy: actor.id,
          updatedAt: now,
        }
        await db.returns.put(rejected)
        await db.auditLogs.add(
          buildAuditLogRecord({
            entityType: 'RETURN',
            entityId: ret.id,
            action: 'REJECT',
            actorId: actor.id,
            occurredAt: now,
            before: { status: ret.status },
            after: { status: 'REJECTED' },
            reason: input.inspectionNotes.trim(),
          }),
        )
        await db.syncOutbox.add(
          buildSyncOutboxRecord({
            idempotencyKey: createOutboxIdempotencyKey('ret', 'RETURN', ret.id, 'UPDATE', `REJECT:${now}`),
            entityType: 'RETURN',
            entityId: ret.id,
            operation: 'UPDATE',
            payload: { returnRecord: rejected },
            createdAt: now,
          }),
        )
        return rejected
      }

      const shouldRestock = input.conditionPassed && input.restockApproved
      const markDamaged = !input.conditionPassed

      if (ret.trackingMode === 'IMEI' && ret.imei) {
        const unit = await db.imeiUnits.get(ret.imei)
        if (unit) {
          const { saleId: _oldSaleId, ...rest } = unit
          if (shouldRestock) {
            const restockedUnit = {
              ...rest,
              status: 'IN_STOCK' as const,
              branchId: ret.branchId,
              warehouseId: ret.warehouseId,
              updatedAt: now,
            }
            await db.imeiUnits.put(restockedUnit)
            await db.syncOutbox.add(
              buildSyncOutboxRecord({
                idempotencyKey: createOutboxIdempotencyKey('ret', 'IMEI_UNIT', ret.imei, 'UPDATE', `RESTOCK:${ret.id}:${now}`),
                entityType: 'IMEI_UNIT',
                entityId: ret.imei,
                operation: 'UPDATE',
                payload: { unit: restockedUnit },
                createdAt: now,
              }),
            )
            await writeStockLedgerEntryInTransaction(
              {
                eventId: `ret-in:${ret.id}:${ret.imei}`,
                variantId: ret.variantId,
                warehouseId: ret.warehouseId,
                branchId: ret.branchId,
                trackingMode: 'IMEI',
                quantityDelta: 1,
                imei: ret.imei,
                unitCost: unit.acquisitionCost,
                costKnown: unit.acquisitionCostKnown ?? true,
                sourceType: 'CUSTOMER_RETURN',
                referenceId: ret.id,
                occurredAt: now,
                actorId: actor.id,
                deviceId: LOCAL_DEVICE_ID,
                note: `Return ${ret.returnNumber} restocked after inspection`,
              },
              { auditReason: input.inspectionNotes.trim() },
            )
          } else {
            const updatedUnit = {
              ...rest,
              status: (markDamaged ? 'DAMAGED' : 'RETURNED') as 'DAMAGED' | 'RETURNED',
              notes: input.inspectionNotes.trim(),
              updatedAt: now,
            }
            await db.imeiUnits.put(updatedUnit)
            await db.syncOutbox.add(
              buildSyncOutboxRecord({
                idempotencyKey: createOutboxIdempotencyKey('ret', 'IMEI_UNIT', ret.imei, 'UPDATE', `${updatedUnit.status}:${ret.id}:${now}`),
                entityType: 'IMEI_UNIT',
                entityId: ret.imei,
                operation: 'UPDATE',
                payload: { unit: updatedUnit },
                createdAt: now,
              }),
            )
          }
        }
      } else if (shouldRestock) {
        const saleItem = await db.saleItems.get(ret.saleItemId)
        await writeStockLedgerEntryInTransaction(
          {
            eventId: `ret-in:${ret.id}`,
            variantId: ret.variantId,
            warehouseId: ret.warehouseId,
            branchId: ret.branchId,
            trackingMode: 'QUANTITY',
            quantityDelta: ret.quantity,
            ...(saleItem ? { unitCost: saleItem.unitCost, costKnown: saleItem.costKnown } : {}),
            sourceType: 'CUSTOMER_RETURN',
            referenceId: ret.id,
            occurredAt: now,
            actorId: actor.id,
            deviceId: LOCAL_DEVICE_ID,
            note: `Return ${ret.returnNumber} restocked after inspection`,
          },
          { auditReason: input.inspectionNotes.trim() },
        )
      }

      if (ret.refundAmount > 0 && ret.returnType === 'REFUND') {
        const method = input.refundMethod ?? ret.refundMethod ?? 'CASH'
        const branch = await db.branches.get(ret.branchId)
        const accounts = await ensureBranchCashAccountsInTransaction(
          ret.branchId,
          branch?.code ?? 'BR',
          branch?.name ?? 'Branch',
        )
        const acct = accounts.find((a) => a.method === method)
        if (!acct) throw new Error(`No ${method} account found for refund.`)
        await recordPaymentInTransaction({
          idempotencyKey: `ret-refund:${ret.id}`,
          referenceType: 'RETURN_REFUND',
          referenceId: ret.id,
          branchId: ret.branchId,
          accountId: acct.id,
          method,
          direction: 'OUT',
          amount: ret.refundAmount,
          note: `Refund for ${ret.returnNumber}`,
          actorId: actor.id,
          occurredAt: now,
        })
      }

      const sale = await db.sales.get(ret.saleId)
      if (sale && sale.status === 'COMPLETED') {
        const saleItems = await db.saleItems.where('saleId').equals(sale.id).toArray()
        const allReturned = saleItems.length === 1 && ret.quantity >= saleItems[0]!.quantity
        await db.sales.put({
          ...sale,
          status: allReturned ? 'RETURNED' : 'PARTIAL_RETURN',
          updatedAt: now,
        })
      }

      const completed: ReturnRecord = {
        ...ret,
        status: 'COMPLETED',
        conditionPassed: input.conditionPassed,
        inspectionNotes: input.inspectionNotes.trim(),
        restocked: shouldRestock,
        markedDamaged: markDamaged,
        inspectedBy: actor.id,
        updatedAt: now,
      }
      await db.returns.put(completed)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'RETURN',
          entityId: ret.id,
          action: 'APPROVE',
          actorId: actor.id,
          occurredAt: now,
          before: { status: ret.status },
          after: { status: 'COMPLETED', restocked: shouldRestock, markedDamaged: markDamaged },
          reason: input.inspectionNotes.trim(),
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('ret', 'RETURN', ret.id, 'UPDATE', now),
          entityType: 'RETURN',
          entityId: ret.id,
          operation: 'UPDATE',
          payload: { returnRecord: completed },
          createdAt: now,
        }),
      )
      return completed
    },
  )
}

export async function listReturns(branchId?: string): Promise<ReturnRecord[]> {
  const rows = branchId
    ? await db.returns.where('branchId').equals(branchId).toArray()
    : await db.returns.toArray()
  return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function updateWarrantyRepair(
  warrantyId: string,
  repairStatus: RepairStatus,
  repairNotes: string,
  actor: UserProfileRecord,
): Promise<WarrantyRecord> {
  assertPermission(actor, 'RETURN_CREATE')
  return db.transaction('rw', [db.warranties, db.auditLogs, db.syncOutbox], async () => {
    const w = await db.warranties.get(warrantyId)
    if (!w) throw new Error('Warranty record not found.')
    const now = new Date().toISOString()
    const updated: WarrantyRecord = {
      ...w,
      repairStatus,
      repairNotes: repairNotes.trim() || w.repairNotes,
      updatedBy: actor.id,
      updatedAt: now,
    }
    await db.warranties.put(updated)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'WARRANTY',
        entityId: w.id,
        action: 'UPDATE',
        actorId: actor.id,
        occurredAt: now,
        before: { repairStatus: w.repairStatus },
        after: { repairStatus },
        reason: repairNotes.trim() || 'Warranty repair status updated',
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('war', 'WARRANTY', w.id, 'UPDATE', now),
        entityType: 'WARRANTY',
        entityId: w.id,
        operation: 'UPDATE',
        payload: { warranty: updated },
        createdAt: now,
      }),
    )
    return updated
  })
}

export async function listWarranties(query?: string): Promise<WarrantyRecord[]> {
  const rows = await db.warranties.toArray()
  const q = query?.trim().toLowerCase()
  return rows
    .filter((w) => {
      if (!q) return true
      return (
        w.imei.toLowerCase().includes(q)
        || (w.customerName?.toLowerCase().includes(q) ?? false)
        || (w.customerPhone?.toLowerCase().includes(q) ?? false)
      )
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}
