import { doc, runTransaction, type Firestore } from 'firebase/firestore'
import { db } from '../data/local'
import type { SyncOutboxRecord, SyncStatus } from '../data/local/types'
import { getFirebaseAuthInstance, getFirestoreInstance, isFirebaseConfigured } from './firebase'

export interface SyncCycleSummary {
  mode: 'CLOUD_SYNC' | 'SINGLE_DEVICE_LOCAL'
  synced: number
  failed: number
  conflicts: number
  pending: number
  message: string
  lastRunAt: string
}

export interface OutboxStatusCounts {
  pending: number
  syncing: number
  synced: number
  failed: number
  conflict: number
  total: number
}

export async function getOutboxStatusCounts(): Promise<OutboxStatusCounts> {
  const all = await db.syncOutbox.toArray()
  const counts: OutboxStatusCounts = {
    pending: 0,
    syncing: 0,
    synced: 0,
    failed: 0,
    conflict: 0,
    total: all.length,
  }
  for (const row of all) {
    if (row.status === 'PENDING') counts.pending += 1
    else if (row.status === 'SYNCING') counts.syncing += 1
    else if (row.status === 'SYNCED') counts.synced += 1
    else if (row.status === 'FAILED') counts.failed += 1
    else if (row.status === 'CONFLICT' || row.status === 'NEEDS_REVIEW') counts.conflict += 1
  }
  return counts
}

function getCollectionName(entityType: SyncOutboxRecord['entityType']): string {
  switch (entityType) {
    case 'PRODUCT': return 'products'
    case 'VARIANT': return 'variants'
    case 'IMEI_UNIT': return 'imeiUnits'
    case 'STOCK_LEDGER': return 'stockLedger'
    case 'AUDIT_LOG': return 'auditLogs'
    case 'BRANCH': return 'branches'
    case 'WAREHOUSE': return 'warehouses'
    case 'USER_PROFILE': return 'users'
    case 'SUPPLIER': return 'suppliers'
    case 'CUSTOMER': return 'customers'
    case 'PURCHASE': return 'purchases'
    case 'SALE': return 'sales'
    case 'PAYMENT': return 'payments'
    case 'EXPENSE': return 'expenses'
    case 'TRANSFER': return 'transfers'
    case 'TRADE_IN': return 'tradeIns'
    case 'RETURN': return 'returns'
    case 'WARRANTY': return 'warranties'
    case 'CASH_ACCOUNT': return 'cashAccounts'
    case 'CASH_SESSION': return 'cashSessions'
  }
}

export function stripImeiUnitCost(unit: Record<string, unknown>): {
  publicUnit: Record<string, unknown>
  financialDoc: Record<string, unknown> | null
} {
  const { acquisitionCost, acquisitionCostKnown, ...publicUnit } = unit
  if (acquisitionCost === undefined && acquisitionCostKnown === undefined) {
    return { publicUnit, financialDoc: null }
  }
  return {
    publicUnit,
    financialDoc: {
      imei: unit.imei,
      ...(typeof unit.branchId === 'string' ? { branchId: unit.branchId } : {}),
      ...(acquisitionCost !== undefined ? { acquisitionCost } : {}),
      ...(acquisitionCostKnown !== undefined ? { acquisitionCostKnown } : {}),
      ...(unit.sourceType !== undefined ? { sourceType: unit.sourceType } : {}),
      ...(unit.purchaseId !== undefined ? { purchaseId: unit.purchaseId } : {}),
      ...(unit.tradeInId !== undefined ? { tradeInId: unit.tradeInId } : {}),
      updatedAt: unit.updatedAt ?? new Date().toISOString(),
    },
  }
}

export function stripSaleCosts(payload: Record<string, unknown>): {
  publicPayload: Record<string, unknown>
  financialDoc: Record<string, unknown> | null
} {
  const sale = payload.sale as Record<string, unknown> | undefined
  if (!sale) return { publicPayload: payload, financialDoc: null }

  const { totalCost, ...publicSale } = sale
  const items = Array.isArray(payload.items) ? (payload.items as Array<Record<string, unknown>>) : undefined
  const publicItems = items?.map((item) => {
    const { unitCost: _uc, costKnown: _ck, ...rest } = item
    return rest
  })

  const itemCosts = items?.map((item) => ({
    saleItemId: item.id,
    variantId: item.variantId,
    ...(item.imei ? { imei: item.imei } : {}),
    quantity: item.quantity,
    unitCost: item.unitCost ?? 0,
    costKnown: item.costKnown ?? true,
  }))

  const hasFinancialData = totalCost !== undefined || (itemCosts && itemCosts.length > 0)
  const totalAmount = typeof sale.totalAmount === 'number' ? sale.totalAmount : 0
  const numericTotalCost = typeof totalCost === 'number' ? totalCost : 0

  return {
    publicPayload: {
      ...payload,
      sale: publicSale,
      ...(publicItems ? { items: publicItems } : {}),
    },
    financialDoc: hasFinancialData
      ? {
          saleId: sale.id,
          branchId: sale.branchId,
          totalAmount,
          discountAmount: sale.discountAmount ?? 0,
          totalCost: numericTotalCost,
          grossProfit: totalAmount - numericTotalCost,
          ...(itemCosts ? { itemCosts } : {}),
          occurredAt: sale.occurredAt ?? sale.createdAt,
          updatedAt: sale.updatedAt ?? new Date().toISOString(),
        }
      : null,
  }
}

export function stripStockLedgerCost(payload: Record<string, unknown>): {
  publicPayload: Record<string, unknown>
  financialDoc: Record<string, unknown> | null
} {
  const entry = payload.entry as Record<string, unknown> | undefined
  if (!entry) return { publicPayload: payload, financialDoc: null }

  const { unitCost, costKnown, ...publicEntry } = entry
  if (unitCost === undefined && costKnown === undefined) {
    return { publicPayload: payload, financialDoc: null }
  }

  return {
    publicPayload: { ...payload, entry: publicEntry },
    financialDoc: {
      entryId: entry.id,
      branchId: entry.branchId,
      variantId: entry.variantId,
      quantityDelta: entry.quantityDelta,
      ...(unitCost !== undefined ? { unitCost } : {}),
      ...(costKnown !== undefined ? { costKnown } : {}),
      occurredAt: entry.occurredAt,
    },
  }
}

async function syncSingleRecordToFirestore(
  firestore: Firestore,
  item: SyncOutboxRecord,
): Promise<{ status: 'SYNCED' | 'CONFLICT'; error?: string }> {
  const collectionName = getCollectionName(item.entityType)

  if (item.entityType === 'IMEI_UNIT' && item.operation === 'CREATE') {
    const unit = item.payload.unit as Record<string, unknown> | undefined
    const imei = (unit?.imei as string) ?? item.entityId
    const secondaryImei = unit?.secondaryImei as string | undefined
    const { publicUnit, financialDoc } = stripImeiUnitCost(unit ?? {})

    try {
      await runTransaction(firestore, async (tx) => {
        const reg1Ref = doc(firestore, 'imeiRegistry', imei)
        const reg1Snap = await tx.get(reg1Ref)
        if (reg1Snap.exists()) {
          const existing = reg1Snap.data()
          if (existing?.unitImei !== imei) {
            throw new Error(`CONFLICT:IMEI ${imei} is already registered on another device.`)
          }
        }
        if (secondaryImei) {
          const reg2Ref = doc(firestore, 'imeiRegistry', secondaryImei)
          const reg2Snap = await tx.get(reg2Ref)
          if (reg2Snap.exists()) {
            const existing2 = reg2Snap.data()
            if (existing2?.unitImei !== imei) {
              throw new Error(`CONFLICT:IMEI 2 ${secondaryImei} is already registered on another device.`)
            }
          }
          tx.set(reg2Ref, { imei: secondaryImei, unitImei: imei, role: 'SECONDARY', registeredAt: item.createdAt })
        }
        tx.set(reg1Ref, { imei, unitImei: imei, role: 'PRIMARY', registeredAt: item.createdAt })
        const unitBranchId = typeof unit?.branchId === 'string' ? unit.branchId : undefined
        tx.set(doc(firestore, 'imeiUnits', imei), {
          ...publicUnit,
          ...(unitBranchId ? { branchId: unitBranchId } : {}),
          idempotencyKey: item.idempotencyKey,
        }, { merge: true })
        if (financialDoc) {
          tx.set(doc(firestore, 'imeiFinancials', imei), {
            ...financialDoc,
            idempotencyKey: item.idempotencyKey,
            syncedAt: new Date().toISOString(),
          }, { merge: true })
        }
      })
      return { status: 'SYNCED' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'IMEI sync failed'
      if (msg.startsWith('CONFLICT:')) {
        return { status: 'CONFLICT', error: msg.replace('CONFLICT:', '') }
      }
      throw err
    }
  }

  if (item.entityType === 'IMEI_UNIT' && item.operation === 'UPDATE') {
    const unit = item.payload.unit as Record<string, unknown> | undefined
    const imei = (unit?.imei as string) ?? item.entityId
    const { publicUnit, financialDoc } = stripImeiUnitCost(unit ?? {})
    const unitBranchId = typeof unit?.branchId === 'string' ? unit.branchId : undefined

    await runTransaction(firestore, async (tx) => {
      tx.set(doc(firestore, 'imeiUnits', imei), {
        ...publicUnit,
        ...(unitBranchId ? { branchId: unitBranchId } : {}),
        idempotencyKey: item.idempotencyKey,
        syncedAt: new Date().toISOString(),
      }, { merge: true })
      if (financialDoc && unitBranchId) {
        tx.set(doc(firestore, 'imeiFinancials', imei), {
          ...financialDoc,
          idempotencyKey: item.idempotencyKey,
          syncedAt: new Date().toISOString(),
        }, { merge: true })
      }
    })
    return { status: 'SYNCED' }
  }

  await runTransaction(firestore, async (tx) => {
    const targetRef = doc(firestore, collectionName, item.entityId)
    const snap = await tx.get(targetRef)
    // Idempotent append-only entities skip overwrite if already present
    if (
      snap.exists()
      && (item.entityType === 'STOCK_LEDGER'
        || item.entityType === 'AUDIT_LOG'
        || item.entityType === 'PAYMENT'
        || (item.entityType === 'SALE' && item.operation === 'CREATE'))
    ) {
      return
    }

    let payloadToWrite: Record<string, unknown> = item.payload
    if (item.entityType === 'SALE') {
      const stripped = stripSaleCosts(item.payload)
      payloadToWrite = stripped.publicPayload
      if (stripped.financialDoc) {
        tx.set(
          doc(firestore, 'saleFinancials', item.entityId),
          {
            ...stripped.financialDoc,
            idempotencyKey: item.idempotencyKey,
            syncedAt: new Date().toISOString(),
          },
          { merge: true },
        )
      }
    } else if (item.entityType === 'STOCK_LEDGER') {
      const stripped = stripStockLedgerCost(item.payload)
      payloadToWrite = stripped.publicPayload
      if (stripped.financialDoc) {
        tx.set(
          doc(firestore, 'stockLedgerFinancials', item.entityId),
          {
            ...stripped.financialDoc,
            idempotencyKey: item.idempotencyKey,
            syncedAt: new Date().toISOString(),
          },
          { merge: true },
        )
      }
    }

    // Hoist branchId (and transfer branch IDs) to top-level so Firestore Security Rules can enforce branch isolation
    const payloadObj = payloadToWrite as Record<string, Record<string, unknown> | unknown>
    const nestedBranchId =
      (typeof payloadObj.branchId === 'string' ? payloadObj.branchId : undefined)
      ?? (payloadObj.sale && typeof (payloadObj.sale as Record<string, unknown>).branchId === 'string' ? (payloadObj.sale as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.payment && typeof (payloadObj.payment as Record<string, unknown>).branchId === 'string' ? (payloadObj.payment as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.expense && typeof (payloadObj.expense as Record<string, unknown>).branchId === 'string' ? (payloadObj.expense as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.session && typeof (payloadObj.session as Record<string, unknown>).branchId === 'string' ? (payloadObj.session as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.entry && typeof (payloadObj.entry as Record<string, unknown>).branchId === 'string' ? (payloadObj.entry as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.purchase && typeof (payloadObj.purchase as Record<string, unknown>).branchId === 'string' ? (payloadObj.purchase as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.account && typeof (payloadObj.account as Record<string, unknown>).branchId === 'string' ? (payloadObj.account as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.returnRecord && typeof (payloadObj.returnRecord as Record<string, unknown>).branchId === 'string' ? (payloadObj.returnRecord as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.tradeIn && typeof (payloadObj.tradeIn as Record<string, unknown>).branchId === 'string' ? (payloadObj.tradeIn as Record<string, unknown>).branchId as string : undefined)
      ?? (payloadObj.warranty && typeof (payloadObj.warranty as Record<string, unknown>).branchId === 'string' ? (payloadObj.warranty as Record<string, unknown>).branchId as string : undefined)

    const transferObj = payloadObj.transfer as Record<string, unknown> | undefined
    const transferBranches =
      item.entityType === 'TRANSFER' && transferObj
        ? {
            ...(typeof transferObj.fromBranchId === 'string' ? { fromBranchId: transferObj.fromBranchId } : {}),
            ...(typeof transferObj.toBranchId === 'string' ? { toBranchId: transferObj.toBranchId } : {}),
          }
        : {}

    tx.set(
      targetRef,
      {
        ...payloadToWrite,
        ...(nestedBranchId ? { branchId: nestedBranchId } : {}),
        ...transferBranches,
        idempotencyKey: item.idempotencyKey,
        syncedAt: new Date().toISOString(),
      },
      { merge: true },
    )
  })
  return { status: 'SYNCED' }
}

let syncInProgress = false

export async function runSyncCycle(): Promise<SyncCycleSummary> {
  const now = new Date().toISOString()
  if (!isFirebaseConfigured()) {
    const counts = await getOutboxStatusCounts()
    return {
      mode: 'SINGLE_DEVICE_LOCAL',
      synced: 0,
      failed: counts.failed,
      conflicts: counts.conflict,
      pending: counts.pending,
      message: 'Single-device local mode: Firebase is not configured. Records are safely stored in IndexedDB.',
      lastRunAt: now,
    }
  }

  const auth = getFirebaseAuthInstance()
  const firestore = getFirestoreInstance()
  if (!auth?.currentUser || !firestore) {
    const counts = await getOutboxStatusCounts()
    return {
      mode: 'CLOUD_SYNC',
      synced: 0,
      failed: counts.failed,
      conflicts: counts.conflict,
      pending: counts.pending,
      message: 'Sign in with a verified staff account to sync with Cloud Firestore.',
      lastRunAt: now,
    }
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const counts = await getOutboxStatusCounts()
    return {
      mode: 'CLOUD_SYNC',
      synced: 0,
      failed: counts.failed,
      conflicts: counts.conflict,
      pending: counts.pending,
      message: 'Offline: changes remain queued locally and will auto-sync when online.',
      lastRunAt: now,
    }
  }

  if (syncInProgress) {
    const counts = await getOutboxStatusCounts()
    return {
      mode: 'CLOUD_SYNC',
      synced: 0,
      failed: counts.failed,
      conflicts: counts.conflict,
      pending: counts.pending,
      message: 'Sync already in progress.',
      lastRunAt: now,
    }
  }

  syncInProgress = true
  let synced = 0
  let failed = 0
  let conflicts = 0

  try {
    const candidates = await db.syncOutbox
      .where('status')
      .anyOf(['PENDING', 'FAILED'])
      .toArray()
    const due = candidates
      .filter((item) => !item.nextAttemptAt || item.nextAttemptAt <= now)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

    for (const item of due) {
      await db.syncOutbox.update(item.id, { status: 'SYNCING', updatedAt: new Date().toISOString() })
      try {
        const result = await syncSingleRecordToFirestore(firestore, item)
        const stamp = new Date().toISOString()
        if (result.status === 'SYNCED') {
          await db.syncOutbox.update(item.id, {
            status: 'SYNCED',
            attempts: item.attempts + 1,
            updatedAt: stamp,
            lastError: undefined,
          })
          synced += 1
        } else {
          await db.syncOutbox.update(item.id, {
            status: 'CONFLICT',
            attempts: item.attempts + 1,
            updatedAt: stamp,
            lastError: result.error,
          })
          conflicts += 1
        }
      } catch (err) {
        const attempts = item.attempts + 1
        const backoffMs = Math.min(300_000, 2_000 * 2 ** Math.min(attempts, 6))
        const nextAttemptAt = new Date(Date.now() + backoffMs).toISOString()
        await db.syncOutbox.update(item.id, {
          status: 'FAILED',
          attempts,
          nextAttemptAt,
          updatedAt: new Date().toISOString(),
          lastError: err instanceof Error ? err.message : 'Sync failed',
        })
        failed += 1
      }
    }

    const counts = await getOutboxStatusCounts()
    return {
      mode: 'CLOUD_SYNC',
      synced,
      failed: counts.failed,
      conflicts: counts.conflict,
      pending: counts.pending,
      message: `Sync complete: ${synced} synced, ${counts.pending} pending, ${counts.failed} failed, ${counts.conflict} conflicts.`,
      lastRunAt: new Date().toISOString(),
    }
  } finally {
    syncInProgress = false
  }
}

export async function retryFailedSyncItems(): Promise<SyncCycleSummary> {
  const failedItems = await db.syncOutbox.where('status').equals('FAILED').toArray()
  const now = new Date().toISOString()
  for (const item of failedItems) {
    await db.syncOutbox.update(item.id, {
      status: 'PENDING',
      nextAttemptAt: undefined,
      updatedAt: now,
    })
  }
  return runSyncCycle()
}

export async function markConflictResolved(outboxId: string, newStatus: SyncStatus = 'SYNCED'): Promise<void> {
  await db.syncOutbox.update(outboxId, {
    status: newStatus,
    updatedAt: new Date().toISOString(),
  })
}

export async function listOutboxItems(status?: SyncStatus): Promise<SyncOutboxRecord[]> {
  const rows = status
    ? await db.syncOutbox.where('status').equals(status).toArray()
    : await db.syncOutbox.toArray()
  return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}
