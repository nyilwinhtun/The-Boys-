import {
  buildAuditLogRecord,
  buildSyncOutboxRecord,
  createLocalId,
  createOutboxIdempotencyKey,
  db,
  nextIsoTimestamp,
} from '../../data/local'
import type {
  AuditAction,
  BranchRecord,
  BranchType,
  SyncEntityType,
  SyncOperation,
  WarehouseRecord,
} from '../../data/local'

export const LOCAL_LOCATION_ACTOR_ID = 'LOCAL_OWNER_SETUP'

export interface CreateLocationInput {
  type: BranchType
  code: string
  name: string
  warehouseCode: string
  warehouseName: string
}

export interface LocationWithWarehouses {
  branch: BranchRecord
  warehouses: WarehouseRecord[]
}

function normalizeCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '-')
}

function makeLocationAudit(
  entityType: string,
  entityId: string,
  action: AuditAction,
  recordedAt: string,
  after: Record<string, unknown>,
  reason: string,
  before?: Record<string, unknown>,
) {
  return buildAuditLogRecord(
    {
      entityType,
      entityId,
      action,
      actorId: LOCAL_LOCATION_ACTOR_ID,
      occurredAt: recordedAt,
      ...(before ? { before } : {}),
      after,
      reason,
    },
    recordedAt,
  )
}

function makeLocationOutbox(
  entityType: SyncEntityType,
  entityId: string,
  operation: SyncOperation,
  payload: Record<string, unknown>,
  createdAt: string,
  eventKey?: string,
) {
  return buildSyncOutboxRecord({
    idempotencyKey: createOutboxIdempotencyKey('location', entityType, entityId, operation, eventKey),
    entityType,
    entityId,
    operation,
    payload,
    createdAt,
  })
}

export async function listLocations(): Promise<LocationWithWarehouses[]> {
  const [branchRows, warehouses] = await Promise.all([
    db.branches.toArray(),
    db.warehouses.toArray(),
  ])
  const branches = branchRows.sort((a, b) => a.name.localeCompare(b.name))

  return branches.map((branch) => ({
    branch,
    warehouses: warehouses
      .filter((warehouse) => warehouse.branchId === branch.id)
      .sort((a, b) => a.code.localeCompare(b.code)),
  }))
}

/** Creates a location group and its first warehouse atomically; it does not add stock. */
export async function createLocation(input: CreateLocationInput): Promise<LocationWithWarehouses> {
  if (input.type !== 'MAIN_WAREHOUSE' && input.type !== 'BRANCH') {
    throw new Error('Choose a valid location type.')
  }

  const code = normalizeCode(input.code)
  const warehouseCode = normalizeCode(input.warehouseCode)
  const name = input.name.trim()
  const warehouseName = input.warehouseName.trim()

  if (!code || !name || !warehouseCode || !warehouseName) {
    throw new Error('Please complete all branch and warehouse fields.')
  }

  const now = new Date().toISOString()
  const branch: BranchRecord = {
    id: createLocalId('location'),
    code,
    name,
    type: input.type,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  }
  const warehouse: WarehouseRecord = {
    id: createLocalId('warehouse'),
    branchId: branch.id,
    code: warehouseCode,
    name: warehouseName,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  }

  const branchAudit = makeLocationAudit('BRANCH', branch.id, 'CREATE', now, { ...branch }, 'Created during local warehouse and branch setup')
  const warehouseAudit = makeLocationAudit('WAREHOUSE', warehouse.id, 'CREATE', now, { ...warehouse }, 'Created during local warehouse and branch setup')
  const branchOutbox = makeLocationOutbox('BRANCH', branch.id, 'CREATE', { branch }, now)
  const warehouseOutbox = makeLocationOutbox('WAREHOUSE', warehouse.id, 'CREATE', { warehouse }, now)

  await db.transaction('rw', db.branches, db.warehouses, db.auditLogs, db.syncOutbox, async () => {
    const [existingBranch, existingWarehouse] = await Promise.all([
      db.branches.where('code').equals(code).first(),
      db.warehouses.where('code').equals(warehouseCode).first(),
    ])
    if (existingBranch) throw new Error(`Location code ${code} already exists.`)
    if (existingWarehouse) throw new Error(`Warehouse code ${warehouseCode} already exists.`)

    if (input.type === 'MAIN_WAREHOUSE') {
      const existingMain = await db.branches.where('type').equals('MAIN_WAREHOUSE').first()
      if (existingMain) throw new Error('A Main Warehouse is already configured. Do not create a second Main Warehouse.')
    }

    await db.branches.add(branch)
    await db.warehouses.add(warehouse)
    await db.auditLogs.bulkAdd([branchAudit, warehouseAudit])
    await db.syncOutbox.bulkAdd([branchOutbox, warehouseOutbox])
  })

  return { branch, warehouses: [warehouse] }
}

export interface UpdateLocationInput {
  id: string
  code: string
  name: string
}

export interface UpdateWarehouseInput {
  id: string
  code: string
  name: string
}

/** Edits a location without replacing its ID or removing historical stock references. */
export async function updateLocation(input: UpdateLocationInput): Promise<void> {
  const code = normalizeCode(input.code)
  const name = input.name.trim()
  if (!code || !name) throw new Error('Branch code and name are required.')

  await db.transaction('rw', db.branches, db.auditLogs, db.syncOutbox, async () => {
    const before = await db.branches.get(input.id)
    if (!before) throw new Error('Branch was not found.')
    const duplicate = await db.branches.where('code').equals(code).first()
    if (duplicate && duplicate.id !== input.id) throw new Error(`Branch code ${code} is already in use.`)

    if (before.code === code && before.name === name && before.type === 'BRANCH') return

    const now = nextIsoTimestamp(before.updatedAt)
    const after: BranchRecord = {
      ...before,
      code,
      name,
      type: 'BRANCH',
      updatedAt: now,
    }

    await db.branches.put(after)
    await db.auditLogs.add(makeLocationAudit(
      'BRANCH', before.id, 'UPDATE', now, { ...after },
      'Updated branch details; legacy main-warehouse type is normalized to shop branch',
      { ...before },
    ))
    await db.syncOutbox.add(makeLocationOutbox('BRANCH', after.id, 'UPDATE', { branch: after }, now, now))
  })
}

/** Edits a warehouse code/name while keeping its branch relationship and ID unchanged. */
export async function updateWarehouse(input: UpdateWarehouseInput): Promise<void> {
  const code = normalizeCode(input.code)
  const name = input.name.trim()
  if (!code || !name) throw new Error('Warehouse code and name are required.')

  await db.transaction('rw', db.warehouses, db.auditLogs, db.syncOutbox, async () => {
    const before = await db.warehouses.get(input.id)
    if (!before) throw new Error('Warehouse was not found.')
    const duplicate = await db.warehouses.where('code').equals(code).first()
    if (duplicate && duplicate.id !== input.id) throw new Error(`Warehouse code ${code} is already in use.`)

    if (before.code === code && before.name === name) return

    const now = nextIsoTimestamp(before.updatedAt)
    const after: WarehouseRecord = {
      ...before,
      code,
      name,
      updatedAt: now,
    }

    await db.warehouses.put(after)
    await db.auditLogs.add(makeLocationAudit(
      'WAREHOUSE', before.id, 'UPDATE', now, { ...after },
      'Updated warehouse details',
      { ...before },
    ))
    await db.syncOutbox.add(makeLocationOutbox('WAREHOUSE', after.id, 'UPDATE', { warehouse: after }, now, now))
  })
}

/**
 * Uses soft archive only. A location with stock movement history cannot be archived,
 * because its ID is referenced by the append-only stock ledger.
 */
export async function setLocationArchived(branchId: string, archived: boolean): Promise<void> {
  await db.transaction(
    'rw',
    db.branches, db.warehouses, db.stockLedger, db.auditLogs, db.syncOutbox,
    async () => {
      const beforeBranch = await db.branches.get(branchId)
      if (!beforeBranch) throw new Error('Branch was not found.')
      const warehouses = await db.warehouses.where('branchId').equals(branchId).toArray()
      const targetStatus = archived ? 'ARCHIVED' : 'ACTIVE'

      if (beforeBranch.status === targetStatus) return
      if (archived) {
        const movementCount = await db.stockLedger.where('branchId').equals(branchId).count()
        if (movementCount > 0) {
          throw new Error('This branch has stock movement history. Move or reconcile stock first; historical branches cannot be archived.')
        }
      }

      const maxUpdatedAt = warehouses.reduce(
        (latest, warehouse) => (warehouse.updatedAt > latest ? warehouse.updatedAt : latest),
        beforeBranch.updatedAt,
      )
      const now = nextIsoTimestamp(maxUpdatedAt)
      const eventKey = archived ? now : `RESTORE:${now}`

      const afterBranch: BranchRecord = {
        ...beforeBranch,
        status: targetStatus,
        updatedAt: now,
      }
      await db.branches.put(afterBranch)
      await db.auditLogs.add(makeLocationAudit(
        'BRANCH', branchId, archived ? 'ARCHIVE' : 'RESTORE', now,
        { ...afterBranch },
        archived ? 'Soft archived branch setup record' : 'Restored branch setup record',
        { ...beforeBranch },
      ))
      await db.syncOutbox.add(makeLocationOutbox(
        'BRANCH', branchId, archived ? 'ARCHIVE' : 'UPDATE', { branch: afterBranch }, now, eventKey,
      ))

      for (const beforeWarehouse of warehouses) {
        if (beforeWarehouse.status === targetStatus) continue
        const afterWarehouse: WarehouseRecord = {
          ...beforeWarehouse,
          status: targetStatus,
          updatedAt: now,
        }
        await db.warehouses.put(afterWarehouse)
        await db.auditLogs.add(makeLocationAudit(
          'WAREHOUSE', beforeWarehouse.id, archived ? 'ARCHIVE' : 'RESTORE', now,
          { ...afterWarehouse },
          archived ? 'Branch archived; warehouse soft archived' : 'Branch restored; warehouse restored',
          { ...beforeWarehouse },
        ))
        await db.syncOutbox.add(makeLocationOutbox(
          'WAREHOUSE', beforeWarehouse.id, archived ? 'ARCHIVE' : 'UPDATE',
          { warehouse: afterWarehouse }, now, eventKey,
        ))
      }
    },
  )
}
