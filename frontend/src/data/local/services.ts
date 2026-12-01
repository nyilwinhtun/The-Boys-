import { db } from './db'
import type {
  AuditAction,
  AuditLogRecord,
  IsoDateTime,
  StockLedgerRecord,
  SyncEntityType,
  SyncOperation,
  SyncOutboxRecord,
} from './types'

export const LOCAL_DEVICE_ID = 'LOCAL_DEVICE_UNREGISTERED'

export function createLocalId(prefix: string): string {
  const randomId = globalThis.crypto?.randomUUID?.()
  if (randomId) return `${prefix}_${randomId}`
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`
}

/** Returns an ISO timestamp strictly after `afterIso` so sequential updates produce distinct ordered stamps. */
export function nextIsoTimestamp(afterIso?: string): IsoDateTime {
  const nowMs = Date.now()
  if (!afterIso) return new Date(nowMs).toISOString()
  const afterMs = Date.parse(afterIso)
  if (Number.isFinite(afterMs) && nowMs <= afterMs) {
    return new Date(afterMs + 1).toISOString()
  }
  return new Date(nowMs).toISOString()
}

export interface AuditInput {
  entityType: string
  entityId: string
  action: AuditAction
  actorId: string
  deviceId?: string
  before?: Record<string, unknown>
  after?: Record<string, unknown>
  reason?: string
  occurredAt?: string
}

export function buildAuditLogRecord(input: AuditInput, recordedAt = new Date().toISOString()): AuditLogRecord {
  const reason = input.reason?.trim()
  return {
    id: createLocalId('audit'),
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    actorId: input.actorId,
    deviceId: input.deviceId ?? LOCAL_DEVICE_ID,
    occurredAt: input.occurredAt ?? recordedAt,
    recordedAt,
    ...(input.before !== undefined ? { before: input.before } : {}),
    ...(input.after !== undefined ? { after: input.after } : {}),
    ...(reason ? { reason } : {}),
  }
}

export interface OutboxInput {
  idempotencyKey: string
  entityType: SyncEntityType
  entityId: string
  operation: SyncOperation
  payload: Record<string, unknown>
  createdAt?: IsoDateTime
}

/** Builds a deterministic idempotency key from domain scope, entity, operation, and optional event marker. */
export function createOutboxIdempotencyKey(
  scope: string,
  entityType: SyncEntityType,
  entityId: string,
  operation: SyncOperation,
  eventKey?: string,
): string {
  return eventKey
    ? `${scope}:${entityType}:${entityId}:${operation}:${eventKey}`
    : `${scope}:${entityType}:${entityId}:${operation}`
}

export function buildSyncOutboxRecord(input: OutboxInput): SyncOutboxRecord {
  const timestamp = input.createdAt ?? new Date().toISOString()
  return {
    id: createLocalId('sync'),
    idempotencyKey: input.idempotencyKey,
    entityType: input.entityType,
    entityId: input.entityId,
    operation: input.operation,
    payload: input.payload,
    status: 'PENDING',
    attempts: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

/** Audit records are append-only. No update or delete helper is intentionally provided. */
export async function appendAuditLog(input: AuditInput): Promise<string> {
  const recordedAt = new Date().toISOString()
  const row = buildAuditLogRecord(input, recordedAt)
  const outbox = buildSyncOutboxRecord({
    idempotencyKey: `audit-log:${row.id}`,
    entityType: 'AUDIT_LOG',
    entityId: row.id,
    operation: 'APPEND',
    payload: { audit: row },
    createdAt: recordedAt,
  })
  await db.transaction('rw', db.auditLogs, db.syncOutbox, async () => {
    await db.auditLogs.add(row)
    await db.syncOutbox.add(outbox)
  })
  return row.id
}

export interface StockLedgerInput extends Omit<StockLedgerRecord, 'id' | 'recordedAt'> {}

export interface StockLedgerWriteOptions {
  auditReason?: string
}

/**
 * Validates and appends one immutable stock movement with its audit and outbox rows
 * inside the caller's active Dexie read-write transaction.
 */
export async function writeStockLedgerEntryInTransaction(
  input: StockLedgerInput,
  options?: StockLedgerWriteOptions,
): Promise<StockLedgerRecord> {
  if (!Number.isInteger(input.quantityDelta) || input.quantityDelta === 0) {
    throw new Error('quantityDelta must be a non-zero whole number.')
  }
  if (input.trackingMode === 'IMEI' && (!input.imei || Math.abs(input.quantityDelta) !== 1)) {
    throw new Error('An IMEI-tracked movement must include one IMEI and have a quantityDelta of +1 or -1.')
  }
  if (input.trackingMode === 'QUANTITY' && input.imei) {
    throw new Error('Quantity-tracked stock must not include an IMEI.')
  }
  if (input.unitCost !== undefined && (!Number.isInteger(input.unitCost) || input.unitCost < 0)) {
    throw new Error('unitCost must be a whole MMK amount equal to or greater than zero.')
  }
  const eventId = input.eventId.trim()
  if (!eventId) throw new Error('eventId is required for idempotent stock recording.')

  const recordedAt = new Date().toISOString()
  const note = input.note?.trim()
  const entry: StockLedgerRecord = {
    id: createLocalId('stock'),
    eventId,
    variantId: input.variantId,
    warehouseId: input.warehouseId,
    branchId: input.branchId,
    trackingMode: input.trackingMode,
    quantityDelta: input.quantityDelta,
    ...(input.unitCost !== undefined ? { unitCost: input.unitCost } : {}),
    ...(input.costKnown !== undefined ? { costKnown: input.costKnown } : {}),
    ...(input.imei ? { imei: input.imei } : {}),
    sourceType: input.sourceType,
    referenceId: input.referenceId,
    occurredAt: input.occurredAt,
    recordedAt,
    actorId: input.actorId,
    deviceId: input.deviceId,
    ...(note ? { note } : {}),
  }
  const audit = buildAuditLogRecord(
    {
      entityType: 'STOCK_LEDGER',
      entityId: entry.id,
      action: 'APPEND',
      actorId: input.actorId,
      deviceId: input.deviceId,
      occurredAt: input.occurredAt,
      after: {
        eventId: entry.eventId,
        variantId: entry.variantId,
        branchId: entry.branchId,
        warehouseId: entry.warehouseId,
        trackingMode: entry.trackingMode,
        quantityDelta: entry.quantityDelta,
        ...(entry.imei !== undefined ? { imei: entry.imei } : {}),
        ...(entry.unitCost !== undefined ? { unitCost: entry.unitCost } : {}),
        ...(entry.costKnown !== undefined ? { costKnown: entry.costKnown } : {}),
        sourceType: entry.sourceType,
        referenceId: entry.referenceId,
      },
      ...(options?.auditReason ? { reason: options.auditReason } : {}),
    },
    recordedAt,
  )
  const outbox = buildSyncOutboxRecord({
    idempotencyKey: `stock-ledger:${eventId}`,
    entityType: 'STOCK_LEDGER',
    entityId: entry.id,
    operation: 'APPEND',
    payload: { entry, audit },
    createdAt: recordedAt,
  })

  const existing = await db.stockLedger.where('eventId').equals(eventId).first()
  if (existing) {
    const sameMovement = existing.variantId === entry.variantId
      && existing.warehouseId === entry.warehouseId
      && existing.quantityDelta === entry.quantityDelta
      && existing.sourceType === entry.sourceType
      && existing.referenceId === entry.referenceId
      && existing.imei === entry.imei
    if (!sameMovement) {
      throw new Error('eventId has already been used for a different stock movement.')
    }
    return existing
  }

  await db.stockLedger.add(entry)
  await db.auditLogs.add(audit)
  await db.syncOutbox.add(outbox)
  return entry
}

/**
 * Appends one immutable stock movement and its audit/outbox records atomically.
 * This does not directly edit stock balances; balances must be derived from the ledger.
 */
export async function appendStockLedgerEntry(input: StockLedgerInput): Promise<StockLedgerRecord> {
  return db.transaction('rw', db.stockLedger, db.auditLogs, db.syncOutbox, () =>
    writeStockLedgerEntryInTransaction(input),
  )
}
