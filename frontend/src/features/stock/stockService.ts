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
  BranchRecord,
  ImeiRegistryRecord,
  ImeiUnitRecord,
  ProductRecord,
  ProductVariantRecord,
  StockLedgerRecord,
  TrackingMode,
  UserProfileRecord,
  WarehouseRecord,
} from '../../data/local'
import { assertPermission } from '../../services/permissions'

export const OPENING_STOCK_ACTOR_ID = 'LOCAL_OPENING_STOCK'
export const LOCAL_STOCK_DEVICE_ID = LOCAL_DEVICE_ID

function normalizeImei(value: string): string {
  return value.replace(/\D/g, '')
}

function validateKnownCost(unitCost: number | undefined, costKnown: boolean): void {
  if (!costKnown) return
  if (unitCost === undefined || !Number.isFinite(unitCost) || unitCost < 0 || !Number.isInteger(unitCost)) {
    throw new Error('Known acquisition cost must be a whole MMK amount equal to or greater than zero.')
  }
}

async function getActiveStockContext(
  branchId: string,
  warehouseId: string,
  variantId: string,
  expectedTrackingMode: TrackingMode,
): Promise<{
  branch: BranchRecord
  warehouse: WarehouseRecord
  product: ProductRecord
  variant: ProductVariantRecord
}> {
  const [branch, warehouse, variant] = await Promise.all([
    db.branches.get(branchId),
    db.warehouses.get(warehouseId),
    db.variants.get(variantId),
  ])

  if (!branch || branch.status !== 'ACTIVE' || branch.type !== 'BRANCH') {
    throw new Error('Choose an active shop branch. Legacy Main Warehouse records must first be converted to a shop branch in Settings.')
  }
  if (!warehouse || warehouse.status !== 'ACTIVE' || warehouse.branchId !== branch.id) {
    throw new Error('Choose an active stock location belonging to the selected shop.')
  }
  if (!variant || variant.status !== 'ACTIVE') {
    throw new Error('The selected product variant is not active.')
  }

  const product = await db.products.get(variant.productId)
  if (!product || product.status !== 'ACTIVE') {
    throw new Error('The selected product is not active.')
  }
  if (product.trackingMode !== expectedTrackingMode) {
    throw new Error('The selected product tracking mode does not match this stock entry.')
  }

  return { branch, warehouse, product, variant }
}

export interface RegisterQuantityOpeningStockInput {
  branchId: string
  warehouseId: string
  variantId: string
  quantity: number
  costKnown: boolean
  unitCost?: number
  note?: string
  eventId?: string
}

export interface RegisterImeiOpeningStockInput {
  branchId: string
  warehouseId: string
  variantId: string
  imei: string
  secondaryImei?: string
  costKnown: boolean
  unitCost?: number
  note?: string
  eventId?: string
}

export async function registerQuantityOpeningStock(
  input: RegisterQuantityOpeningStockInput,
  actor?: UserProfileRecord,
): Promise<StockLedgerRecord> {
  if (actor) assertPermission(actor, 'STOCK_OPENING', input.branchId)
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new Error('Quantity must be a whole number greater than zero.')
  }
  validateKnownCost(input.unitCost, input.costKnown)

  return db.transaction(
    'rw',
    [
      db.products,
      db.variants,
      db.branches,
      db.warehouses,
      db.stockLedger,
      db.auditLogs,
      db.syncOutbox,
    ],
    async () => {
      const context = await getActiveStockContext(
        input.branchId,
        input.warehouseId,
        input.variantId,
        'QUANTITY',
      )
      const now = new Date().toISOString()
      const eventId = input.eventId?.trim() || createLocalId('opening')

      return writeStockLedgerEntryInTransaction(
        {
          eventId,
          variantId: context.variant.id,
          warehouseId: context.warehouse.id,
          branchId: context.branch.id,
          trackingMode: 'QUANTITY',
          quantityDelta: input.quantity,
          ...(input.costKnown && input.unitCost !== undefined ? { unitCost: input.unitCost } : {}),
          costKnown: input.costKnown,
          sourceType: 'OPENING_BALANCE',
          referenceId: `OPENING-${eventId}`,
          occurredAt: now,
          actorId: actor?.id ?? OPENING_STOCK_ACTOR_ID,
          deviceId: LOCAL_STOCK_DEVICE_ID,
          note: input.note?.trim() || 'Opening stock count',
        },
        { auditReason: 'Opening stock entry recorded in the selected shop' },
      )
    },
  )
}

export async function registerImeiOpeningStock(
  input: RegisterImeiOpeningStockInput,
  actor?: UserProfileRecord,
): Promise<ImeiUnitRecord> {
  if (actor) assertPermission(actor, 'STOCK_OPENING', input.branchId)
  const imei = normalizeImei(input.imei)
  const secondaryImei = input.secondaryImei ? normalizeImei(input.secondaryImei) : undefined

  if (!/^\d{15}$/.test(imei)) {
    throw new Error('IMEI 1 must contain exactly 15 digits.')
  }
  if (secondaryImei && !/^\d{15}$/.test(secondaryImei)) {
    throw new Error('IMEI 2 must contain exactly 15 digits.')
  }
  if (secondaryImei && secondaryImei === imei) {
    throw new Error('IMEI 1 and IMEI 2 must be different.')
  }
  validateKnownCost(input.unitCost, input.costKnown)

  return db.transaction(
    'rw',
    [
      db.products,
      db.variants,
      db.branches,
      db.warehouses,
      db.imeiUnits,
      db.imeiRegistry,
      db.stockLedger,
      db.auditLogs,
      db.syncOutbox,
    ],
    async () => {
      const context = await getActiveStockContext(
        input.branchId,
        input.warehouseId,
        input.variantId,
        'IMEI',
      )

      // Indexed primary-key and registry lookups cover both primary and secondary IMEIs without scanning imeiUnits.
      const [
        existingPrimaryUnit,
        existingSecondaryUnit,
        duplicatePrimary,
        duplicateSecondary,
      ] = await Promise.all([
        db.imeiUnits.get(imei),
        secondaryImei ? db.imeiUnits.get(secondaryImei) : Promise.resolve(undefined),
        db.imeiRegistry.get(imei),
        secondaryImei ? db.imeiRegistry.get(secondaryImei) : Promise.resolve(undefined),
      ])
      if (existingPrimaryUnit || duplicatePrimary) {
        throw new Error(`IMEI ${imei} is already registered in this device under another phone record.`)
      }
      if (secondaryImei && (existingSecondaryUnit || duplicateSecondary)) {
        throw new Error(`IMEI 2 ${secondaryImei} is already registered in this device.`)
      }

      const now = new Date().toISOString()
      const unit: ImeiUnitRecord = {
        imei,
        ...(secondaryImei ? { secondaryImei } : {}),
        variantId: context.variant.id,
        status: 'IN_STOCK',
        warehouseId: context.warehouse.id,
        branchId: context.branch.id,
        acquisitionCost: input.costKnown ? (input.unitCost ?? 0) : 0,
        acquisitionCostKnown: input.costKnown,
        currency: 'MMK',
        createdAt: now,
        updatedAt: now,
      }

      const primaryRegistry: ImeiRegistryRecord = {
        imei,
        unitImei: imei,
        role: 'PRIMARY',
        registeredAt: now,
      }
      const secondaryRegistry: ImeiRegistryRecord | undefined = secondaryImei
        ? {
            imei: secondaryImei,
            unitImei: imei,
            role: 'SECONDARY',
            registeredAt: now,
          }
        : undefined

      const unitAudit = buildAuditLogRecord(
        {
          entityType: 'IMEI_UNIT',
          entityId: imei,
          action: 'CREATE',
          actorId: actor?.id ?? OPENING_STOCK_ACTOR_ID,
          deviceId: LOCAL_STOCK_DEVICE_ID,
          occurredAt: now,
          after: {
            imei,
            ...(secondaryImei ? { secondaryImei } : {}),
            variantId: unit.variantId,
            branchId: context.branch.id,
            warehouseId: context.warehouse.id,
            acquisitionCost: unit.acquisitionCost,
            acquisitionCostKnown: input.costKnown,
          },
          reason: 'Phone registered as opening stock in the selected shop',
        },
        now,
      )
      const unitOutbox = buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('stock', 'IMEI_UNIT', imei, 'CREATE'),
        entityType: 'IMEI_UNIT',
        entityId: imei,
        operation: 'CREATE',
        payload: {
          unit,
          primaryRegistry,
          ...(secondaryRegistry ? { secondaryRegistry } : {}),
        },
        createdAt: now,
      })

      await db.imeiUnits.add(unit)
      await db.imeiRegistry.add(primaryRegistry)
      if (secondaryRegistry) await db.imeiRegistry.add(secondaryRegistry)
      await db.auditLogs.add(unitAudit)
      await db.syncOutbox.add(unitOutbox)

      const eventId = input.eventId?.trim() || `opening-imei:${imei}`
      await writeStockLedgerEntryInTransaction(
        {
          eventId,
          variantId: context.variant.id,
          warehouseId: context.warehouse.id,
          branchId: context.branch.id,
          trackingMode: 'IMEI',
          quantityDelta: 1,
          imei,
          ...(input.costKnown && input.unitCost !== undefined ? { unitCost: input.unitCost } : {}),
          costKnown: input.costKnown,
          sourceType: 'OPENING_BALANCE',
          referenceId: `OPENING-${eventId}`,
          occurredAt: now,
          actorId: actor?.id ?? OPENING_STOCK_ACTOR_ID,
          deviceId: LOCAL_STOCK_DEVICE_ID,
          note: input.note?.trim() || 'Opening phone stock registration',
        },
        { auditReason: 'Opening stock entry recorded in the selected shop' },
      )

      return unit
    },
  )
}

export interface BranchStockBalance {
  variantId: string
  productId: string
  productName: string
  productSku: string
  category: string
  trackingMode: TrackingMode
  variantSku: string
  barcode?: string
  model?: string
  color?: string
  storage?: string
  quantityOnHand: number
  lastMovementAt: string
}

export async function listBranchStockBalances(branchId: string): Promise<BranchStockBalance[]> {
  const [ledger, products, variants] = await Promise.all([
    db.stockLedger.where('branchId').equals(branchId).toArray(),
    db.products.toArray(),
    db.variants.toArray(),
  ])

  const productById = new Map(products.map((product) => [product.id, product]))
  const variantById = new Map(variants.map((variant) => [variant.id, variant]))
  const balances = new Map<string, BranchStockBalance>()

  for (const movement of ledger) {
    const variant = variantById.get(movement.variantId)
    const product = variant ? productById.get(variant.productId) : undefined
    if (!variant || !product) continue

    const current = balances.get(variant.id) ?? {
      variantId: variant.id,
      productId: product.id,
      productName: product.name,
      productSku: product.sku,
      category: product.category,
      trackingMode: product.trackingMode,
      variantSku: variant.sku,
      ...(variant.barcode ? { barcode: variant.barcode } : {}),
      ...(variant.model ? { model: variant.model } : {}),
      ...(variant.color ? { color: variant.color } : {}),
      ...(variant.storage ? { storage: variant.storage } : {}),
      quantityOnHand: 0,
      lastMovementAt: movement.occurredAt,
    }

    current.quantityOnHand += movement.quantityDelta
    if (movement.occurredAt > current.lastMovementAt) {
      current.lastMovementAt = movement.occurredAt
    }
    balances.set(variant.id, current)
  }

  return [...balances.values()].sort((a, b) =>
    a.productName.localeCompare(b.productName) || a.variantSku.localeCompare(b.variantSku),
  )
}

export async function listRecentBranchStockMovements(branchId: string, limit = 12): Promise<StockLedgerRecord[]> {
  const rows = await db.stockLedger.where('branchId').equals(branchId).toArray()
  return rows
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .slice(0, limit)
}

export async function getVariantWarehouseBalance(variantId: string, warehouseId: string): Promise<number> {
  const entries = await db.stockLedger
    .where('[variantId+warehouseId]')
    .equals([variantId, warehouseId])
    .toArray()
  return entries.reduce((sum, entry) => sum + entry.quantityDelta, 0)
}

export async function getVariantWeightedAverageCost(variantId: string): Promise<{ unitCost: number; costKnown: boolean }> {
  const entries = await db.stockLedger.where('variantId').equals(variantId).toArray()
  let totalQty = 0
  let totalCost = 0
  let hasKnown = false
  for (const entry of entries) {
    if (entry.quantityDelta > 0 && entry.costKnown !== false && entry.unitCost !== undefined) {
      totalQty += entry.quantityDelta
      totalCost += entry.quantityDelta * entry.unitCost
      hasKnown = true
    }
  }
  if (!hasKnown || totalQty <= 0) return { unitCost: 0, costKnown: false }
  return { unitCost: Math.round(totalCost / totalQty), costKnown: true }
}

export interface AdjustQuantityStockInput {
  branchId: string
  warehouseId: string
  variantId: string
  quantityDelta: number
  reason: string
  actorId: string
  eventId?: string
}

export async function adjustQuantityStock(
  input: AdjustQuantityStockInput,
  actor?: UserProfileRecord,
): Promise<StockLedgerRecord> {
  if (actor) assertPermission(actor, 'STOCK_ADJUST', input.branchId)
  const reason = input.reason.trim()
  if (!reason) throw new Error('A reason is required for stock adjustments.')
  if (!Number.isInteger(input.quantityDelta) || input.quantityDelta === 0) {
    throw new Error('Adjustment quantity must be a non-zero whole number.')
  }

  return db.transaction(
    'rw',
    [db.products, db.variants, db.branches, db.warehouses, db.stockLedger, db.auditLogs, db.syncOutbox],
    async () => {
      const [branch, warehouse, variant] = await Promise.all([
        db.branches.get(input.branchId),
        db.warehouses.get(input.warehouseId),
        db.variants.get(input.variantId),
      ])
      if (!branch || branch.status !== 'ACTIVE') throw new Error('Active branch is required.')
      if (!warehouse || warehouse.status !== 'ACTIVE' || warehouse.branchId !== branch.id) {
        throw new Error('Active warehouse belonging to this branch is required.')
      }
      if (!variant || variant.status !== 'ACTIVE') throw new Error('Active variant is required.')
      const product = await db.products.get(variant.productId)
      if (!product || product.trackingMode !== 'QUANTITY') {
        throw new Error('Quantity stock adjustment applies only to quantity-tracked products.')
      }

      if (input.quantityDelta < 0) {
        const currentBalance = await getVariantWarehouseBalance(variant.id, warehouse.id)
        if (currentBalance + input.quantityDelta < 0) {
          throw new Error(`Insufficient stock in ${warehouse.name}. Available: ${currentBalance}.`)
        }
      }

      const now = new Date().toISOString()
      const eventId = input.eventId?.trim() || createLocalId('adj')
      return writeStockLedgerEntryInTransaction(
        {
          eventId,
          variantId: variant.id,
          warehouseId: warehouse.id,
          branchId: branch.id,
          trackingMode: 'QUANTITY',
          quantityDelta: input.quantityDelta,
          sourceType: 'ADJUSTMENT',
          referenceId: `ADJ-${eventId}`,
          occurredAt: now,
          actorId: input.actorId,
          deviceId: LOCAL_STOCK_DEVICE_ID,
          note: reason,
        },
        { auditReason: reason },
      )
    },
  )
}

export interface LowStockAlertItem {
  branchId: string
  branchName: string
  variantId: string
  productName: string
  variantSku: string
  quantityOnHand: number
  minStockAlert: number
}

export async function listLowStockAlerts(branchId?: string): Promise<LowStockAlertItem[]> {
  const [branches, products, variants, ledger] = await Promise.all([
    db.branches.where('status').equals('ACTIVE').toArray(),
    db.products.where('status').equals('ACTIVE').toArray(),
    db.variants.where('status').equals('ACTIVE').toArray(),
    branchId ? db.stockLedger.where('branchId').equals(branchId).toArray() : db.stockLedger.toArray(),
  ])

  const branchById = new Map(branches.map((b) => [b.id, b]))
  const productById = new Map(products.map((p) => [p.id, p]))

  const qtyMap = new Map<string, number>()
  for (const row of ledger) {
    const key = `${row.branchId}::${row.variantId}`
    qtyMap.set(key, (qtyMap.get(key) ?? 0) + row.quantityDelta)
  }

  const alerts: LowStockAlertItem[] = []
  const targetBranches = branchId ? branches.filter((b) => b.id === branchId) : branches
  for (const branch of targetBranches) {
    if (branch.type !== 'BRANCH') continue
    for (const variant of variants) {
      const product = productById.get(variant.productId)
      if (!product || product.trackingMode !== 'QUANTITY') continue
      const minAlert = variant.minStockAlert ?? 0
      if (minAlert <= 0) continue
      const onHand = qtyMap.get(`${branch.id}::${variant.id}`) ?? 0
      if (onHand <= minAlert) {
        const b = branchById.get(branch.id)
        if (!b) continue
        alerts.push({
          branchId: branch.id,
          branchName: b.name,
          variantId: variant.id,
          productName: product.name,
          variantSku: variant.sku,
          quantityOnHand: onHand,
          minStockAlert: minAlert,
        })
      }
    }
  }
  return alerts.sort((a, b) => a.quantityOnHand - b.quantityOnHand)
}

export async function listImeiUnits(filters?: {
  branchId?: string
  status?: ImeiUnitRecord['status']
  query?: string
}): Promise<Array<ImeiUnitRecord & { productName?: string; variantLabel?: string }>> {
  const [units, variants, products] = await Promise.all([
    filters?.branchId
      ? db.imeiUnits.where('branchId').equals(filters.branchId).toArray()
      : db.imeiUnits.toArray(),
    db.variants.toArray(),
    db.products.toArray(),
  ])
  const variantById = new Map(variants.map((v) => [v.id, v]))
  const productById = new Map(products.map((p) => [p.id, p]))
  const q = filters?.query?.trim().toLowerCase()

  return units
    .filter((u) => {
      if (filters?.status && u.status !== filters.status) return false
      if (q) {
        const v = variantById.get(u.variantId)
        const p = v ? productById.get(v.productId) : undefined
        const hay = `${u.imei} ${u.secondaryImei ?? ''} ${p?.name ?? ''} ${v?.model ?? ''} ${v?.sku ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    .map((u) => {
      const v = variantById.get(u.variantId)
      const p = v ? productById.get(v.productId) : undefined
      return {
        ...u,
        productName: p?.name,
        variantLabel: [v?.model, v?.storage, v?.color].filter(Boolean).join(' · ') || v?.sku,
      }
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

