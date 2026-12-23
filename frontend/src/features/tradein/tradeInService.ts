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
  ImeiRegistryRecord,
  ImeiUnitRecord,
  TradeInRecord,
  UserProfileRecord,
} from '../../data/local/types'
import { getBusinessDateString } from '../../lib/date'
import { assertWholeMmk } from '../../lib/money'
import { assertPermission } from '../../services/permissions'

export interface CreateTradeInInput {
  branchId: string
  warehouseId: string
  customerName: string
  customerPhone?: string
  variantId?: string
  imei: string
  secondaryImei?: string
  brand: string
  model: string
  color?: string
  storage?: string
  condition: string
  inspectionNotes?: string
  estimatedValue: number
  photoDataUrls?: string[]
}

export async function createTradeIn(
  input: CreateTradeInInput,
  actor: UserProfileRecord,
): Promise<TradeInRecord> {
  assertPermission(actor, 'TRADEIN_CREATE', input.branchId)
  assertWholeMmk(input.estimatedValue, 'Estimated value')

  const imei = input.imei.replace(/\D/g, '')
  const secondaryImei = input.secondaryImei ? input.secondaryImei.replace(/\D/g, '') : undefined
  if (!/^\d{15}$/.test(imei)) throw new Error('IMEI 1 must be exactly 15 digits.')
  if (secondaryImei && !/^\d{15}$/.test(secondaryImei)) throw new Error('IMEI 2 must be exactly 15 digits.')
  if (secondaryImei && secondaryImei === imei) throw new Error('IMEI 1 and IMEI 2 must be different.')
  if (!input.customerName.trim() || !input.brand.trim() || !input.model.trim() || !input.condition.trim()) {
    throw new Error('Customer name, brand, model, and condition are required.')
  }

  return db.transaction(
    'rw',
    [db.imeiUnits, db.imeiRegistry, db.tradeIns, db.auditLogs, db.syncOutbox],
    async () => {
      const [u1, r1, u2, r2] = await Promise.all([
        db.imeiUnits.get(imei),
        db.imeiRegistry.get(imei),
        secondaryImei ? db.imeiUnits.get(secondaryImei) : Promise.resolve(undefined),
        secondaryImei ? db.imeiRegistry.get(secondaryImei) : Promise.resolve(undefined),
      ])
      if (u1 || r1) throw new Error(`IMEI ${imei} is already registered in inventory.`)
      if (secondaryImei && (u2 || r2)) throw new Error(`IMEI 2 ${secondaryImei} is already registered in inventory.`)

      const now = new Date().toISOString()
      const id = createLocalId('ti')
      const tradeInNumber = `TI-${getBusinessDateString(now).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`

      const record: TradeInRecord = {
        id,
        tradeInNumber,
        branchId: input.branchId,
        warehouseId: input.warehouseId,
        customerName: input.customerName.trim(),
        ...(input.customerPhone?.trim() ? { customerPhone: input.customerPhone.trim() } : {}),
        ...(input.variantId ? { variantId: input.variantId } : {}),
        imei,
        ...(secondaryImei ? { secondaryImei } : {}),
        brand: input.brand.trim(),
        model: input.model.trim(),
        ...(input.color?.trim() ? { color: input.color.trim() } : {}),
        ...(input.storage?.trim() ? { storage: input.storage.trim() } : {}),
        condition: input.condition.trim(),
        ...(input.inspectionNotes?.trim() ? { inspectionNotes: input.inspectionNotes.trim() } : {}),
        estimatedValue: input.estimatedValue,
        ...(input.photoDataUrls?.length ? { photoDataUrls: input.photoDataUrls } : {}),
        status: 'PENDING',
        evaluatedBy: actor.id,
        createdAt: now,
        updatedAt: now,
      }

      await db.tradeIns.add(record)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'TRADE_IN',
          entityId: id,
          action: 'CREATE',
          actorId: actor.id,
          occurredAt: now,
          after: { ...record },
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('ti', 'TRADE_IN', id, 'CREATE'),
          entityType: 'TRADE_IN',
          entityId: id,
          operation: 'CREATE',
          payload: { tradeIn: record },
          createdAt: now,
        }),
      )
      return record
    },
  )
}

export async function markTradeInInspecting(
  tradeInId: string,
  inspectionNotes: string,
  actor: UserProfileRecord,
): Promise<TradeInRecord> {
  assertPermission(actor, 'TRADEIN_CREATE')
  return db.transaction('rw', [db.tradeIns, db.auditLogs, db.syncOutbox], async () => {
    const ti = await db.tradeIns.get(tradeInId)
    if (!ti) throw new Error('Trade-in record not found.')
    if (ti.status !== 'PENDING') throw new Error(`Cannot start inspection from status ${ti.status}.`)
    const now = new Date().toISOString()
    const updated: TradeInRecord = {
      ...ti,
      status: 'INSPECTING',
      inspectionNotes: inspectionNotes.trim() || ti.inspectionNotes,
      updatedAt: now,
    }
    await db.tradeIns.put(updated)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'TRADE_IN',
        entityId: ti.id,
        action: 'UPDATE',
        actorId: actor.id,
        occurredAt: now,
        before: { status: ti.status },
        after: { status: 'INSPECTING' },
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('ti', 'TRADE_IN', ti.id, 'UPDATE', `INSPECT:${now}`),
        entityType: 'TRADE_IN',
        entityId: ti.id,
        operation: 'UPDATE',
        payload: { tradeIn: updated },
        createdAt: now,
      }),
    )
    return updated
  })
}

export async function reviewTradeIn(
  input: {
    tradeInId: string
    approved: boolean
    approvedCost?: number
    rejectionReason?: string
    inspectionNotes?: string
  },
  actor: UserProfileRecord,
): Promise<TradeInRecord> {
  assertPermission(actor, 'TRADEIN_APPROVE')

  return db.transaction('rw', [db.tradeIns, db.auditLogs, db.syncOutbox], async () => {
    const ti = await db.tradeIns.get(input.tradeInId)
    if (!ti) throw new Error('Trade-in record not found.')
    if (ti.status !== 'PENDING' && ti.status !== 'INSPECTING') {
      throw new Error(`Trade-in ${ti.tradeInNumber} cannot be reviewed in status ${ti.status}.`)
    }

    const now = new Date().toISOString()
    if (input.approved) {
      const cost = input.approvedCost ?? ti.estimatedValue
      assertWholeMmk(cost, 'Approved acquisition cost')
      const updated: TradeInRecord = {
        ...ti,
        status: 'APPROVED',
        approvedCost: cost,
        approvedBy: actor.id,
        ...(input.inspectionNotes?.trim() ? { inspectionNotes: input.inspectionNotes.trim() } : {}),
        updatedAt: now,
      }
      await db.tradeIns.put(updated)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'TRADE_IN',
          entityId: ti.id,
          action: 'APPROVE',
          actorId: actor.id,
          occurredAt: now,
          before: { status: ti.status },
          after: { status: 'APPROVED', approvedCost: cost },
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('ti', 'TRADE_IN', ti.id, 'UPDATE', `APPROVE:${now}`),
          entityType: 'TRADE_IN',
          entityId: ti.id,
          operation: 'UPDATE',
          payload: { tradeIn: updated },
          createdAt: now,
        }),
      )
      return updated
    } else {
      if (!input.rejectionReason?.trim()) {
        throw new Error('Rejection reason is required.')
      }
      const updated: TradeInRecord = {
        ...ti,
        status: 'REJECTED',
        approvedBy: actor.id,
        rejectionReason: input.rejectionReason.trim(),
        updatedAt: now,
      }
      await db.tradeIns.put(updated)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'TRADE_IN',
          entityId: ti.id,
          action: 'REJECT',
          actorId: actor.id,
          occurredAt: now,
          before: { status: ti.status },
          after: { status: 'REJECTED', rejectionReason: updated.rejectionReason },
          reason: updated.rejectionReason,
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('ti', 'TRADE_IN', ti.id, 'UPDATE', `REJECT:${now}`),
          entityType: 'TRADE_IN',
          entityId: ti.id,
          operation: 'UPDATE',
          payload: { tradeIn: updated },
          createdAt: now,
        }),
      )
      return updated
    }
  })
}

/** Only APPROVED trade-in devices can enter sellable stock. */
export async function registerApprovedTradeInToStock(
  tradeInId: string,
  variantId: string,
  actor: UserProfileRecord,
): Promise<ImeiUnitRecord> {
  assertPermission(actor, 'TRADEIN_APPROVE')

  return db.transaction(
    'rw',
    [db.tradeIns, db.variants, db.imeiUnits, db.imeiRegistry, db.stockLedger, db.auditLogs, db.syncOutbox],
    async () => {
      const ti = await db.tradeIns.get(tradeInId)
      if (!ti) throw new Error('Trade-in record not found.')
      if (ti.status !== 'APPROVED') {
        throw new Error(`Only APPROVED trade-ins can enter sellable stock (current: ${ti.status}).`)
      }
      const variant = await db.variants.get(variantId)
      if (!variant || variant.status !== 'ACTIVE') throw new Error('Select an active product variant.')

      const [u1, r1, u2, r2] = await Promise.all([
        db.imeiUnits.get(ti.imei),
        db.imeiRegistry.get(ti.imei),
        ti.secondaryImei ? db.imeiUnits.get(ti.secondaryImei) : Promise.resolve(undefined),
        ti.secondaryImei ? db.imeiRegistry.get(ti.secondaryImei) : Promise.resolve(undefined),
      ])
      if (u1 || r1) throw new Error(`IMEI ${ti.imei} is already registered in inventory.`)
      if (ti.secondaryImei && (u2 || r2)) throw new Error(`IMEI 2 ${ti.secondaryImei} is already registered.`)

      const now = new Date().toISOString()
      const cost = ti.approvedCost ?? ti.estimatedValue
      const unit: ImeiUnitRecord = {
        imei: ti.imei,
        ...(ti.secondaryImei ? { secondaryImei: ti.secondaryImei } : {}),
        variantId: variant.id,
        status: 'IN_STOCK',
        warehouseId: ti.warehouseId,
        branchId: ti.branchId,
        acquisitionCost: cost,
        acquisitionCostKnown: true,
        currency: 'MMK',
        sourceType: 'TRADE_IN',
        tradeInId: ti.id,
        createdAt: now,
        updatedAt: now,
      }
      const primaryReg: ImeiRegistryRecord = {
        imei: ti.imei,
        unitImei: ti.imei,
        role: 'PRIMARY',
        registeredAt: now,
      }
      const secondaryReg: ImeiRegistryRecord | undefined = ti.secondaryImei
        ? {
            imei: ti.secondaryImei,
            unitImei: ti.imei,
            role: 'SECONDARY',
            registeredAt: now,
          }
        : undefined
      await db.imeiUnits.add(unit)
      await db.imeiRegistry.add(primaryReg)
      if (secondaryReg) {
        await db.imeiRegistry.add(secondaryReg)
      }

      await writeStockLedgerEntryInTransaction(
        {
          eventId: `tradein:${ti.id}:${ti.imei}`,
          variantId: variant.id,
          warehouseId: ti.warehouseId,
          branchId: ti.branchId,
          trackingMode: 'IMEI',
          quantityDelta: 1,
          imei: ti.imei,
          unitCost: cost,
          costKnown: true,
          sourceType: 'TRADE_IN',
          referenceId: ti.id,
          occurredAt: now,
          actorId: actor.id,
          deviceId: LOCAL_DEVICE_ID,
          note: `Trade-in ${ti.tradeInNumber} registered to stock`,
        },
        { auditReason: `Trade-in ${ti.tradeInNumber} approved and stocked` },
      )

      const updated: TradeInRecord = {
        ...ti,
        variantId: variant.id,
        status: 'STOCK_REGISTERED',
        updatedAt: now,
      }
      await db.tradeIns.put(updated)
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('ti', 'IMEI_UNIT', unit.imei, 'CREATE'),
          entityType: 'IMEI_UNIT',
          entityId: unit.imei,
          operation: 'CREATE',
          payload: {
            unit,
            primaryRegistry: primaryReg,
            ...(secondaryReg ? { secondaryRegistry: secondaryReg } : {}),
          },
          createdAt: now,
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('ti', 'TRADE_IN', ti.id, 'UPDATE', `STOCK:${now}`),
          entityType: 'TRADE_IN',
          entityId: ti.id,
          operation: 'UPDATE',
          payload: { tradeIn: updated },
          createdAt: now,
        }),
      )
      return unit
    },
  )
}

export async function listTradeIns(branchId?: string): Promise<TradeInRecord[]> {
  const rows = branchId
    ? await db.tradeIns.where('branchId').equals(branchId).toArray()
    : await db.tradeIns.toArray()
  return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}
