import { db, LOCAL_DATABASE_VERSION, type TheBoysLocalDatabase } from '../../data/local'
import type {
  AppMetaRecord,
  AuditLogRecord,
  BranchRecord,
  CashAccountRecord,
  CashSessionRecord,
  CustomerRecord,
  ExpenseRecord,
  ImeiRegistryRecord,
  ImeiUnitRecord,
  PaymentRecord,
  ProductRecord,
  ProductVariantRecord,
  PurchaseItemRecord,
  PurchaseRecord,
  ReturnRecord,
  SaleItemRecord,
  SaleRecord,
  StockLedgerRecord,
  SupplierRecord,
  SyncOutboxRecord,
  TradeInRecord,
  TransferItemRecord,
  TransferRecord,
  UserProfileRecord,
  WarehouseRecord,
  WarrantyRecord,
} from '../../data/local/types'

export const LOCAL_BACKUP_FORMAT = 'THE_BOYS_MOBILE_LOCAL_BACKUP'
export const LOCAL_BACKUP_VERSION = 2

export interface LocalBackupData {
  products: ProductRecord[]
  variants: ProductVariantRecord[]
  branches: BranchRecord[]
  warehouses: WarehouseRecord[]
  imeiUnits: ImeiUnitRecord[]
  imeiRegistry: ImeiRegistryRecord[]
  stockLedger: StockLedgerRecord[]
  auditLogs: AuditLogRecord[]
  syncOutbox: SyncOutboxRecord[]
  appMeta: AppMetaRecord[]
  // Version 2 tables (optional when importing v1 backups)
  users?: UserProfileRecord[]
  suppliers?: SupplierRecord[]
  customers?: CustomerRecord[]
  purchases?: PurchaseRecord[]
  purchaseItems?: PurchaseItemRecord[]
  sales?: SaleRecord[]
  saleItems?: SaleItemRecord[]
  payments?: PaymentRecord[]
  cashAccounts?: CashAccountRecord[]
  cashSessions?: CashSessionRecord[]
  expenses?: ExpenseRecord[]
  transfers?: TransferRecord[]
  transferItems?: TransferItemRecord[]
  tradeIns?: TradeInRecord[]
  returns?: ReturnRecord[]
  warranties?: WarrantyRecord[]
}

export interface LocalBackupSnapshot {
  format: typeof LOCAL_BACKUP_FORMAT
  backupVersion: number
  appName: string
  schemaVersion: number
  exportedAt: string
  checksum?: string
  data: LocalBackupData
}

export interface LocalRecordCounts {
  products: number
  variants: number
  branches: number
  warehouses: number
  imeiUnits: number
  imeiRegistry: number
  stockLedger: number
  auditLogs: number
  syncOutbox: number
  appMeta: number
}

async function computeBackupChecksum(data: LocalBackupData): Promise<string> {
  const json = JSON.stringify(data)
  const bytes = new TextEncoder().encode(json)
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
  let hash = 2166136261
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export async function createLocalBackup(): Promise<LocalBackupSnapshot> {
  await db.open()
  const [
    products, variants, branches, warehouses, imeiUnits,
    imeiRegistry, stockLedger, auditLogs, syncOutbox, appMeta,
    users, suppliers, customers, purchases, purchaseItems,
    sales, saleItems, payments, cashAccounts, cashSessions,
    expenses, transfers, transferItems, tradeIns, returns, warranties,
  ] = await Promise.all([
    db.products.toArray(),
    db.variants.toArray(),
    db.branches.toArray(),
    db.warehouses.toArray(),
    db.imeiUnits.toArray(),
    db.imeiRegistry.toArray(),
    db.stockLedger.toArray(),
    db.auditLogs.toArray(),
    db.syncOutbox.toArray(),
    db.appMeta.toArray(),
    db.users.toArray(),
    db.suppliers.toArray(),
    db.customers.toArray(),
    db.purchases.toArray(),
    db.purchaseItems.toArray(),
    db.sales.toArray(),
    db.saleItems.toArray(),
    db.payments.toArray(),
    db.cashAccounts.toArray(),
    db.cashSessions.toArray(),
    db.expenses.toArray(),
    db.transfers.toArray(),
    db.transferItems.toArray(),
    db.tradeIns.toArray(),
    db.returns.toArray(),
    db.warranties.toArray(),
  ])

  const data: LocalBackupData = {
    products, variants, branches, warehouses, imeiUnits,
    imeiRegistry, stockLedger, auditLogs, syncOutbox, appMeta,
    users, suppliers, customers, purchases, purchaseItems,
    sales, saleItems, payments, cashAccounts, cashSessions,
    expenses, transfers, transferItems, tradeIns, returns, warranties,
  }
  const checksum = await computeBackupChecksum(data)

  return {
    format: LOCAL_BACKUP_FORMAT,
    backupVersion: LOCAL_BACKUP_VERSION,
    appName: 'The Boys Mobile',
    schemaVersion: db.verno,
    exportedAt: new Date().toISOString(),
    checksum,
    data,
  }
}

export async function getLocalRecordCounts(): Promise<LocalRecordCounts> {
  await db.open()
  const [
    products, variants, branches, warehouses, imeiUnits,
    imeiRegistry, stockLedger, auditLogs, syncOutbox, appMeta,
  ] = await Promise.all([
    db.products.count(),
    db.variants.count(),
    db.branches.count(),
    db.warehouses.count(),
    db.imeiUnits.count(),
    db.imeiRegistry.count(),
    db.stockLedger.count(),
    db.auditLogs.count(),
    db.syncOutbox.count(),
    db.appMeta.count(),
  ])
  return {
    products, variants, branches, warehouses, imeiUnits,
    imeiRegistry, stockLedger, auditLogs, syncOutbox, appMeta,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const RECORD_STATUSES = ['ACTIVE', 'ARCHIVED'] as const
const TRACKING_MODES = ['IMEI', 'QUANTITY'] as const
const COSTING_METHODS = ['FIFO', 'WEIGHTED_AVERAGE'] as const
const BRANCH_TYPES = ['MAIN_WAREHOUSE', 'BRANCH'] as const
const IMEI_STATUSES = ['IN_STOCK', 'RESERVED', 'SOLD', 'RETURNED', 'IN_REPAIR', 'DAMAGED'] as const
const IMEI_REGISTRY_ROLES = ['PRIMARY', 'SECONDARY'] as const
const STOCK_SOURCE_TYPES = [
  'OPENING_BALANCE',
  'GOODS_RECEIPT',
  'SALE',
  'SALE_VOID',
  'TRANSFER_IN',
  'TRANSFER_OUT',
  'TRANSFER_DISCREPANCY',
  'CUSTOMER_RETURN',
  'TRADE_IN',
  'PURCHASE_RETURN',
  'ADJUSTMENT',
] as const
const SYNC_STATUSES = ['PENDING', 'SYNCING', 'SYNCED', 'FAILED', 'CONFLICT', 'NEEDS_REVIEW'] as const
const AUDIT_ACTIONS = ['CREATE', 'UPDATE', 'ARCHIVE', 'RESTORE', 'APPROVE', 'REJECT', 'APPEND', 'VOID'] as const
const SYNC_ENTITY_TYPES = [
  'PRODUCT', 'VARIANT', 'IMEI_UNIT', 'STOCK_LEDGER', 'AUDIT_LOG', 'BRANCH', 'WAREHOUSE',
  'USER_PROFILE', 'SUPPLIER', 'CUSTOMER', 'PURCHASE', 'SALE', 'PAYMENT', 'EXPENSE',
  'TRANSFER', 'TRADE_IN', 'RETURN', 'WARRANTY', 'CASH_ACCOUNT', 'CASH_SESSION',
] as const
const SYNC_OPERATIONS = ['CREATE', 'UPDATE', 'ARCHIVE', 'APPEND', 'VOID'] as const
const IMEI_PATTERN = /^\d{15}$/

function failValidation(message: string): never {
  throw new Error(`Backup validation failed: ${message}`)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function assertNonEmptyString(row: Record<string, unknown>, field: string, label: string): string {
  const value = row[field]
  if (!isNonEmptyString(value)) failValidation(`${label}.${field} is missing or invalid.`)
  return value
}

function assertOptionalString(row: Record<string, unknown>, field: string, label: string): void {
  const value = row[field]
  if (value !== undefined && typeof value !== 'string') {
    failValidation(`${label}.${field} must be a string.`)
  }
}

function assertIsoDate(row: Record<string, unknown>, field: string, label: string): string {
  const value = assertNonEmptyString(row, field, label)
  if (!Number.isFinite(Date.parse(value))) {
    failValidation(`${label}.${field} is not a valid date.`)
  }
  return value
}

function assertOptionalIsoDate(row: Record<string, unknown>, field: string, label: string): void {
  if (row[field] !== undefined) {
    assertIsoDate(row, field, label)
  }
}

function assertEnum<T extends string>(
  row: Record<string, unknown>,
  field: string,
  allowed: readonly T[],
  label: string,
): T {
  const value = row[field]
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    failValidation(`${label}.${field} has an invalid value.`)
  }
  return value as T
}

function assertFiniteNonNegativeNumber(row: Record<string, unknown>, field: string, label: string): number {
  const value = row[field]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    failValidation(`${label}.${field} must be a finite number zero or greater.`)
  }
  return value
}

function assertOptionalFiniteNonNegativeNumber(row: Record<string, unknown>, field: string, label: string): void {
  if (row[field] !== undefined) {
    assertFiniteNonNegativeNumber(row, field, label)
  }
}

function assertNonNegativeInteger(row: Record<string, unknown>, field: string, label: string): number {
  const value = row[field]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    failValidation(`${label}.${field} must be a whole number zero or greater.`)
  }
  return value
}

function assertNonZeroInteger(row: Record<string, unknown>, field: string, label: string): number {
  const value = row[field]
  if (typeof value !== 'number' || !Number.isInteger(value) || value === 0) {
    failValidation(`${label}.${field} must be a non-zero whole number.`)
  }
  return value
}

function assertOptionalBoolean(row: Record<string, unknown>, field: string, label: string): void {
  const value = row[field]
  if (value !== undefined && typeof value !== 'boolean') {
    failValidation(`${label}.${field} must be a boolean.`)
  }
}

function assertOptionalRecord(row: Record<string, unknown>, field: string, label: string): void {
  const value = row[field]
  if (value !== undefined && !isRecord(value)) {
    failValidation(`${label}.${field} must be an object.`)
  }
}

function assertImeiString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !IMEI_PATTERN.test(value)) {
    failValidation(`${label} must be a 15-digit IMEI string.`)
  }
  return value
}

function requireUniqueStringKeys(rows: unknown[], field: string, tableName: string): void {
  const keys = new Set<string>()
  for (const row of rows) {
    if (!isRecord(row) || !isNonEmptyString(row[field])) {
      failValidation(`${tableName}.${field} is missing or invalid.`)
    }
    const key = row[field] as string
    if (keys.has(key)) failValidation(`duplicate ${tableName}.${field} "${key}".`)
    keys.add(key)
  }
}

export function validateLocalBackup(value: unknown): LocalBackupSnapshot {
  if (!isRecord(value) || value.format !== LOCAL_BACKUP_FORMAT) {
    throw new Error('This is not a The Boys Mobile backup file.')
  }
  if (value.backupVersion !== 1 && value.backupVersion !== LOCAL_BACKUP_VERSION) {
    throw new Error('This backup format version is not supported by this app.')
  }
  if (value.schemaVersion !== 1 && value.schemaVersion !== LOCAL_DATABASE_VERSION) {
    throw new Error(
      `Database version mismatch. Backup: ${String(value.schemaVersion)}, app: ${LOCAL_DATABASE_VERSION}.`,
    )
  }
  assertNonEmptyString(value, 'appName', 'snapshot')
  assertIsoDate(value, 'exportedAt', 'snapshot')
  if (!isRecord(value.data)) throw new Error('Backup data section is missing.')

  const tableNames = [
    'products', 'variants', 'branches', 'warehouses', 'imeiUnits',
    'imeiRegistry', 'stockLedger', 'auditLogs', 'syncOutbox', 'appMeta',
  ] as const

  for (const tableName of tableNames) {
    if (!Array.isArray(value.data[tableName])) {
      throw new Error(`Backup is incomplete: ${tableName} table is missing.`)
    }
    if (!(value.data[tableName] as unknown[]).every(isRecord)) {
      throw new Error(`Backup contains invalid records in ${tableName}.`)
    }
  }

  const data = value.data as unknown as LocalBackupData
  requireUniqueStringKeys(data.products, 'id', 'products')
  requireUniqueStringKeys(data.products, 'sku', 'products')
  requireUniqueStringKeys(data.variants, 'id', 'variants')
  requireUniqueStringKeys(data.variants, 'sku', 'variants')
  requireUniqueStringKeys(data.branches, 'id', 'branches')
  requireUniqueStringKeys(data.branches, 'code', 'branches')
  requireUniqueStringKeys(data.warehouses, 'id', 'warehouses')
  requireUniqueStringKeys(data.warehouses, 'code', 'warehouses')
  requireUniqueStringKeys(data.imeiUnits, 'imei', 'imeiUnits')
  requireUniqueStringKeys(data.imeiRegistry, 'imei', 'imeiRegistry')
  requireUniqueStringKeys(data.stockLedger, 'id', 'stockLedger')
  requireUniqueStringKeys(data.stockLedger, 'eventId', 'stockLedger')
  requireUniqueStringKeys(data.auditLogs, 'id', 'auditLogs')
  requireUniqueStringKeys(data.syncOutbox, 'id', 'syncOutbox')
  requireUniqueStringKeys(data.syncOutbox, 'idempotencyKey', 'syncOutbox')
  requireUniqueStringKeys(data.appMeta, 'key', 'appMeta')

  const productById = new Map<string, ProductRecord>()
  for (const row of data.products) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'id', 'products')
    assertNonEmptyString(raw, 'sku', 'products')
    assertNonEmptyString(raw, 'name', 'products')
    assertNonEmptyString(raw, 'category', 'products')
    assertOptionalString(raw, 'brand', 'products')
    assertOptionalString(raw, 'description', 'products')
    assertEnum(raw, 'trackingMode', TRACKING_MODES, 'products')
    assertEnum(raw, 'status', RECORD_STATUSES, 'products')
    assertIsoDate(raw, 'createdAt', 'products')
    assertIsoDate(raw, 'updatedAt', 'products')
    assertNonEmptyString(raw, 'createdBy', 'products')
    assertNonEmptyString(raw, 'updatedBy', 'products')
    productById.set(row.id, row)
  }

  const variantById = new Map<string, ProductVariantRecord>()
  for (const row of data.variants) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'id', 'variants')
    const productId = assertNonEmptyString(raw, 'productId', 'variants')
    if (!productById.has(productId)) failValidation('variants.productId references a missing product.')
    assertNonEmptyString(raw, 'sku', 'variants')
    assertOptionalString(raw, 'barcode', 'variants')
    assertOptionalString(raw, 'model', 'variants')
    assertOptionalString(raw, 'color', 'variants')
    assertOptionalString(raw, 'storage', 'variants')
    assertEnum(raw, 'costingMethod', COSTING_METHODS, 'variants')
    assertFiniteNonNegativeNumber(raw, 'retailPrice', 'variants')
    assertOptionalFiniteNonNegativeNumber(raw, 'wholesalePrice', 'variants')
    assertEnum(raw, 'currency', ['MMK'] as const, 'variants')
    assertEnum(raw, 'status', RECORD_STATUSES, 'variants')
    assertIsoDate(raw, 'createdAt', 'variants')
    assertIsoDate(raw, 'updatedAt', 'variants')
    assertNonEmptyString(raw, 'createdBy', 'variants')
    assertNonEmptyString(raw, 'updatedBy', 'variants')
    variantById.set(row.id, row)
  }

  const branchById = new Map<string, BranchRecord>()
  for (const row of data.branches) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'id', 'branches')
    assertNonEmptyString(raw, 'code', 'branches')
    assertNonEmptyString(raw, 'name', 'branches')
    assertEnum(raw, 'type', BRANCH_TYPES, 'branches')
    assertEnum(raw, 'status', RECORD_STATUSES, 'branches')
    assertIsoDate(raw, 'createdAt', 'branches')
    assertIsoDate(raw, 'updatedAt', 'branches')
    branchById.set(row.id, row)
  }

  const warehouseById = new Map<string, WarehouseRecord>()
  for (const row of data.warehouses) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'id', 'warehouses')
    const branchId = assertNonEmptyString(raw, 'branchId', 'warehouses')
    if (!branchById.has(branchId)) failValidation('warehouses.branchId references a missing branch.')
    assertNonEmptyString(raw, 'code', 'warehouses')
    assertNonEmptyString(raw, 'name', 'warehouses')
    assertEnum(raw, 'status', RECORD_STATUSES, 'warehouses')
    assertIsoDate(raw, 'createdAt', 'warehouses')
    assertIsoDate(raw, 'updatedAt', 'warehouses')
    warehouseById.set(row.id, row)
  }

  const imeiUnitByImei = new Map<string, ImeiUnitRecord>()
  const seenUnitImeis = new Set<string>()
  for (const row of data.imeiUnits) {
    const raw = row as unknown as Record<string, unknown>
    const imei = assertImeiString(raw.imei, 'imeiUnits.imei')
    if (seenUnitImeis.has(imei)) failValidation(`duplicate IMEI "${imei}" in imeiUnits.`)
    seenUnitImeis.add(imei)

    if (raw.secondaryImei !== undefined) {
      const secondaryImei = assertImeiString(raw.secondaryImei, 'imeiUnits.secondaryImei')
      if (secondaryImei === imei) failValidation('imeiUnits.secondaryImei cannot match primary imei.')
      if (seenUnitImeis.has(secondaryImei)) failValidation(`duplicate secondary IMEI "${secondaryImei}" in imeiUnits.`)
      seenUnitImeis.add(secondaryImei)
    }

    const variantId = assertNonEmptyString(raw, 'variantId', 'imeiUnits')
    const variant = variantById.get(variantId)
    if (!variant) failValidation('imeiUnits.variantId references a missing variant.')
    const product = productById.get(variant.productId)
    if (!product || product.trackingMode !== 'IMEI') {
      failValidation('imeiUnits.variantId must belong to an IMEI-tracked product.')
    }

    const status = assertEnum(raw, 'status', IMEI_STATUSES, 'imeiUnits')
    assertOptionalString(raw, 'branchId', 'imeiUnits')
    assertOptionalString(raw, 'warehouseId', 'imeiUnits')

    const hasBranch = isNonEmptyString(raw.branchId)
    const hasWarehouse = isNonEmptyString(raw.warehouseId)
    if (hasBranch !== hasWarehouse) {
      failValidation('imeiUnits must specify both branchId and warehouseId together.')
    }
    if (status === 'IN_STOCK' && (!hasBranch || !hasWarehouse)) {
      failValidation('IN_STOCK imeiUnits must specify branchId and warehouseId.')
    }
    if (hasBranch && hasWarehouse) {
      const branchId = raw.branchId as string
      const warehouseId = raw.warehouseId as string
      if (!branchById.has(branchId)) failValidation('imeiUnits.branchId references a missing branch.')
      const warehouse = warehouseById.get(warehouseId)
      if (!warehouse) failValidation('imeiUnits.warehouseId references a missing warehouse.')
      if (warehouse.branchId !== branchId) {
        failValidation('imeiUnits.warehouseId does not belong to imeiUnits.branchId.')
      }
    }

    assertFiniteNonNegativeNumber(raw, 'acquisitionCost', 'imeiUnits')
    assertOptionalBoolean(raw, 'acquisitionCostKnown', 'imeiUnits')
    assertEnum(raw, 'currency', ['MMK'] as const, 'imeiUnits')
    assertIsoDate(raw, 'createdAt', 'imeiUnits')
    assertIsoDate(raw, 'updatedAt', 'imeiUnits')
    imeiUnitByImei.set(imei, row)
  }

  const imeiRegistryByImei = new Map<string, ImeiRegistryRecord>()
  for (const row of data.imeiRegistry) {
    const raw = row as unknown as Record<string, unknown>
    const imei = assertImeiString(raw.imei, 'imeiRegistry.imei')
    const unitImei = assertImeiString(raw.unitImei, 'imeiRegistry.unitImei')
    const role = assertEnum(raw, 'role', IMEI_REGISTRY_ROLES, 'imeiRegistry')
    assertIsoDate(raw, 'registeredAt', 'imeiRegistry')

    const unit = imeiUnitByImei.get(unitImei)
    if (!unit) failValidation('imeiRegistry.unitImei references a missing IMEI unit.')
    if (role === 'PRIMARY' && imei !== unit.imei) {
      failValidation('PRIMARY imeiRegistry row does not match imeiUnits.imei.')
    }
    if (role === 'SECONDARY' && imei !== unit.secondaryImei) {
      failValidation('SECONDARY imeiRegistry row does not match imeiUnits.secondaryImei.')
    }
    imeiRegistryByImei.set(imei, row)
  }

  for (const unit of imeiUnitByImei.values()) {
    const primaryReg = imeiRegistryByImei.get(unit.imei)
    if (!primaryReg || primaryReg.role !== 'PRIMARY' || primaryReg.unitImei !== unit.imei) {
      failValidation(`imeiUnits "${unit.imei}" is missing its PRIMARY imeiRegistry record.`)
    }
    if (unit.secondaryImei !== undefined) {
      const secondaryReg = imeiRegistryByImei.get(unit.secondaryImei)
      if (!secondaryReg || secondaryReg.role !== 'SECONDARY' || secondaryReg.unitImei !== unit.imei) {
        failValidation(`imeiUnits "${unit.imei}" is missing its SECONDARY imeiRegistry record.`)
      }
    }
  }

  for (const row of data.stockLedger) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'id', 'stockLedger')
    assertNonEmptyString(raw, 'eventId', 'stockLedger')
    const variantId = assertNonEmptyString(raw, 'variantId', 'stockLedger')
    const warehouseId = assertNonEmptyString(raw, 'warehouseId', 'stockLedger')
    const branchId = assertNonEmptyString(raw, 'branchId', 'stockLedger')

    const variant = variantById.get(variantId)
    if (!variant) failValidation('stockLedger.variantId references a missing variant.')
    const product = productById.get(variant.productId)
    if (!product) failValidation('stockLedger.variantId references a variant with a missing product.')
    if (!branchById.has(branchId)) failValidation('stockLedger.branchId references a missing branch.')
    const warehouse = warehouseById.get(warehouseId)
    if (!warehouse) failValidation('stockLedger.warehouseId references a missing warehouse.')
    if (warehouse.branchId !== branchId) {
      failValidation('stockLedger.warehouseId does not belong to stockLedger.branchId.')
    }

    const trackingMode = assertEnum(raw, 'trackingMode', TRACKING_MODES, 'stockLedger')
    if (trackingMode !== product.trackingMode) {
      failValidation('stockLedger.trackingMode does not match product trackingMode.')
    }
    const quantityDelta = assertNonZeroInteger(raw, 'quantityDelta', 'stockLedger')
    assertOptionalFiniteNonNegativeNumber(raw, 'unitCost', 'stockLedger')
    assertOptionalBoolean(raw, 'costKnown', 'stockLedger')

    if (trackingMode === 'IMEI') {
      if (Math.abs(quantityDelta) !== 1) {
        failValidation('IMEI stockLedger entries must have quantityDelta of +1 or -1.')
      }
      const imei = assertImeiString(raw.imei, 'stockLedger.imei')
      const unit = imeiUnitByImei.get(imei)
      if (!unit) failValidation('stockLedger.imei references a missing IMEI unit.')
      if (unit.variantId !== variantId) {
        failValidation('stockLedger.imei does not match stockLedger.variantId.')
      }
    } else if (raw.imei !== undefined) {
      failValidation('QUANTITY stockLedger entries must not contain an imei.')
    }

    assertEnum(raw, 'sourceType', STOCK_SOURCE_TYPES, 'stockLedger')
    assertNonEmptyString(raw, 'referenceId', 'stockLedger')
    assertIsoDate(raw, 'occurredAt', 'stockLedger')
    assertIsoDate(raw, 'recordedAt', 'stockLedger')
    assertNonEmptyString(raw, 'actorId', 'stockLedger')
    assertNonEmptyString(raw, 'deviceId', 'stockLedger')
    assertOptionalString(raw, 'note', 'stockLedger')
  }

  for (const row of data.auditLogs) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'id', 'auditLogs')
    assertNonEmptyString(raw, 'entityType', 'auditLogs')
    assertNonEmptyString(raw, 'entityId', 'auditLogs')
    assertEnum(raw, 'action', AUDIT_ACTIONS, 'auditLogs')
    assertNonEmptyString(raw, 'actorId', 'auditLogs')
    assertNonEmptyString(raw, 'deviceId', 'auditLogs')
    assertIsoDate(raw, 'occurredAt', 'auditLogs')
    assertIsoDate(raw, 'recordedAt', 'auditLogs')
    assertOptionalRecord(raw, 'before', 'auditLogs')
    assertOptionalRecord(raw, 'after', 'auditLogs')
    assertOptionalString(raw, 'reason', 'auditLogs')
  }

  for (const row of data.syncOutbox) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'id', 'syncOutbox')
    assertNonEmptyString(raw, 'idempotencyKey', 'syncOutbox')
    assertEnum(raw, 'entityType', SYNC_ENTITY_TYPES, 'syncOutbox')
    assertNonEmptyString(raw, 'entityId', 'syncOutbox')
    assertEnum(raw, 'operation', SYNC_OPERATIONS, 'syncOutbox')
    if (!isRecord(raw.payload)) failValidation('syncOutbox.payload must be an object.')
    assertEnum(raw, 'status', SYNC_STATUSES, 'syncOutbox')
    assertNonNegativeInteger(raw, 'attempts', 'syncOutbox')
    assertIsoDate(raw, 'createdAt', 'syncOutbox')
    assertIsoDate(raw, 'updatedAt', 'syncOutbox')
    assertOptionalIsoDate(raw, 'nextAttemptAt', 'syncOutbox')
    assertOptionalString(raw, 'lastError', 'syncOutbox')
  }

  for (const row of data.appMeta) {
    const raw = row as unknown as Record<string, unknown>
    assertNonEmptyString(raw, 'key', 'appMeta')
    if (typeof raw.value !== 'string') failValidation('appMeta.value must be a string.')
    assertIsoDate(raw, 'updatedAt', 'appMeta')
  }

  return value as unknown as LocalBackupSnapshot
}

export function parseLocalBackupText(text: string): LocalBackupSnapshot {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw new Error('The selected file is not valid JSON.')
  }
  return validateLocalBackup(parsed)
}

export async function verifyBackupChecksum(snapshot: LocalBackupSnapshot): Promise<boolean> {
  if (!snapshot.checksum) return true
  const computed = await computeBackupChecksum(snapshot.data)
  return computed === snapshot.checksum
}

/**
 * Replaces all local tables inside one IndexedDB transaction.
 * If any write fails, IndexedDB rolls the transaction back.
 */
export async function restoreLocalBackup(
  snapshot: LocalBackupSnapshot,
  targetDb: TheBoysLocalDatabase = db,
): Promise<void> {
  const validated = validateLocalBackup(snapshot)
  const checksumOk = await verifyBackupChecksum(validated)
  if (!checksumOk) {
    throw new Error('Backup integrity check failed: checksum mismatch. File may be corrupted or modified.')
  }

  await targetDb.transaction(
    'rw',
    [
      targetDb.products,
      targetDb.variants,
      targetDb.branches,
      targetDb.warehouses,
      targetDb.imeiUnits,
      targetDb.imeiRegistry,
      targetDb.stockLedger,
      targetDb.auditLogs,
      targetDb.syncOutbox,
      targetDb.appMeta,
      targetDb.users,
      targetDb.suppliers,
      targetDb.customers,
      targetDb.purchases,
      targetDb.purchaseItems,
      targetDb.sales,
      targetDb.saleItems,
      targetDb.payments,
      targetDb.cashAccounts,
      targetDb.cashSessions,
      targetDb.expenses,
      targetDb.transfers,
      targetDb.transferItems,
      targetDb.tradeIns,
      targetDb.returns,
      targetDb.warranties,
    ],
    async () => {
      await Promise.all([
        targetDb.products.clear(),
        targetDb.variants.clear(),
        targetDb.branches.clear(),
        targetDb.warehouses.clear(),
        targetDb.imeiUnits.clear(),
        targetDb.imeiRegistry.clear(),
        targetDb.stockLedger.clear(),
        targetDb.auditLogs.clear(),
        targetDb.syncOutbox.clear(),
        targetDb.appMeta.clear(),
        targetDb.users.clear(),
        targetDb.suppliers.clear(),
        targetDb.customers.clear(),
        targetDb.purchases.clear(),
        targetDb.purchaseItems.clear(),
        targetDb.sales.clear(),
        targetDb.saleItems.clear(),
        targetDb.payments.clear(),
        targetDb.cashAccounts.clear(),
        targetDb.cashSessions.clear(),
        targetDb.expenses.clear(),
        targetDb.transfers.clear(),
        targetDb.transferItems.clear(),
        targetDb.tradeIns.clear(),
        targetDb.returns.clear(),
        targetDb.warranties.clear(),
      ])

      const data = validated.data
      if (data.products.length) await targetDb.products.bulkAdd(data.products)
      if (data.variants.length) await targetDb.variants.bulkAdd(data.variants)
      if (data.branches.length) await targetDb.branches.bulkAdd(data.branches)
      if (data.warehouses.length) await targetDb.warehouses.bulkAdd(data.warehouses)
      if (data.imeiUnits.length) await targetDb.imeiUnits.bulkAdd(data.imeiUnits)
      if (data.imeiRegistry.length) await targetDb.imeiRegistry.bulkAdd(data.imeiRegistry)
      if (data.stockLedger.length) await targetDb.stockLedger.bulkAdd(data.stockLedger)
      if (data.auditLogs.length) await targetDb.auditLogs.bulkAdd(data.auditLogs)
      if (data.syncOutbox.length) await targetDb.syncOutbox.bulkAdd(data.syncOutbox)
      if (data.appMeta.length) await targetDb.appMeta.bulkAdd(data.appMeta)
      if (data.users?.length) await targetDb.users.bulkAdd(data.users)
      if (data.suppliers?.length) await targetDb.suppliers.bulkAdd(data.suppliers)
      if (data.customers?.length) await targetDb.customers.bulkAdd(data.customers)
      if (data.purchases?.length) await targetDb.purchases.bulkAdd(data.purchases)
      if (data.purchaseItems?.length) await targetDb.purchaseItems.bulkAdd(data.purchaseItems)
      if (data.sales?.length) await targetDb.sales.bulkAdd(data.sales)
      if (data.saleItems?.length) await targetDb.saleItems.bulkAdd(data.saleItems)
      if (data.payments?.length) await targetDb.payments.bulkAdd(data.payments)
      if (data.cashAccounts?.length) await targetDb.cashAccounts.bulkAdd(data.cashAccounts)
      if (data.cashSessions?.length) await targetDb.cashSessions.bulkAdd(data.cashSessions)
      if (data.expenses?.length) await targetDb.expenses.bulkAdd(data.expenses)
      if (data.transfers?.length) await targetDb.transfers.bulkAdd(data.transfers)
      if (data.transferItems?.length) await targetDb.transferItems.bulkAdd(data.transferItems)
      if (data.tradeIns?.length) await targetDb.tradeIns.bulkAdd(data.tradeIns)
      if (data.returns?.length) await targetDb.returns.bulkAdd(data.returns)
      if (data.warranties?.length) await targetDb.warranties.bulkAdd(data.warranties)
    },
  )
}
