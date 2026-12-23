import Dexie, { type EntityTable } from 'dexie'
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
} from './types'

export const LOCAL_DATABASE_NAME = 'the-boys-mobile-local'
export const LOCAL_DATABASE_VERSION = 2

export class TheBoysLocalDatabase extends Dexie {
  products!: EntityTable<ProductRecord, 'id'>
  variants!: EntityTable<ProductVariantRecord, 'id'>
  branches!: EntityTable<BranchRecord, 'id'>
  warehouses!: EntityTable<WarehouseRecord, 'id'>
  imeiUnits!: EntityTable<ImeiUnitRecord, 'imei'>
  imeiRegistry!: EntityTable<ImeiRegistryRecord, 'imei'>
  stockLedger!: EntityTable<StockLedgerRecord, 'id'>
  auditLogs!: EntityTable<AuditLogRecord, 'id'>
  syncOutbox!: EntityTable<SyncOutboxRecord, 'id'>
  appMeta!: EntityTable<AppMetaRecord, 'key'>

  // Version 2 tables
  users!: EntityTable<UserProfileRecord, 'id'>
  suppliers!: EntityTable<SupplierRecord, 'id'>
  customers!: EntityTable<CustomerRecord, 'id'>
  purchases!: EntityTable<PurchaseRecord, 'id'>
  purchaseItems!: EntityTable<PurchaseItemRecord, 'id'>
  sales!: EntityTable<SaleRecord, 'id'>
  saleItems!: EntityTable<SaleItemRecord, 'id'>
  payments!: EntityTable<PaymentRecord, 'id'>
  cashAccounts!: EntityTable<CashAccountRecord, 'id'>
  cashSessions!: EntityTable<CashSessionRecord, 'id'>
  expenses!: EntityTable<ExpenseRecord, 'id'>
  transfers!: EntityTable<TransferRecord, 'id'>
  transferItems!: EntityTable<TransferItemRecord, 'id'>
  tradeIns!: EntityTable<TradeInRecord, 'id'>
  returns!: EntityTable<ReturnRecord, 'id'>
  warranties!: EntityTable<WarrantyRecord, 'id'>

  constructor(databaseName = LOCAL_DATABASE_NAME) {
    super(databaseName)

    // Version 1 is the first released local schema. Never edit a released version.
    this.version(1).stores({
      products: 'id, &sku, name, category, trackingMode, status, updatedAt',
      variants: 'id, productId, &sku, barcode, costingMethod, status, updatedAt, [productId+status]',
      branches: 'id, &code, type, status',
      warehouses: 'id, branchId, &code, status',
      imeiUnits: 'imei, variantId, status, warehouseId, branchId, updatedAt',
      imeiRegistry: 'imei, unitImei, role',
      stockLedger: 'id, &eventId, variantId, warehouseId, branchId, imei, sourceType, referenceId, occurredAt, recordedAt, [variantId+warehouseId], [imei+occurredAt]',
      auditLogs: 'id, entityType, entityId, action, actorId, occurredAt, recordedAt, [entityType+entityId], [entityType+occurredAt]',
      syncOutbox: 'id, &idempotencyKey, status, entityType, entityId, operation, createdAt, nextAttemptAt',
      appMeta: 'key, updatedAt',
    })

    // Version 2 adds full POS, Purchases, Suppliers, Customers, Transfers, Trade-ins, Returns, Warranty, Accounting, and User Roles.
    this.version(2).stores({
      products: 'id, &sku, name, category, trackingMode, status, updatedAt',
      variants: 'id, productId, &sku, barcode, costingMethod, status, updatedAt, [productId+status]',
      branches: 'id, &code, type, status',
      warehouses: 'id, branchId, &code, status',
      imeiUnits: 'imei, variantId, status, warehouseId, branchId, updatedAt',
      imeiRegistry: 'imei, unitImei, role',
      stockLedger: 'id, &eventId, variantId, warehouseId, branchId, imei, sourceType, referenceId, occurredAt, recordedAt, [variantId+warehouseId], [imei+occurredAt]',
      auditLogs: 'id, entityType, entityId, action, actorId, occurredAt, recordedAt, [entityType+entityId], [entityType+occurredAt]',
      syncOutbox: 'id, &idempotencyKey, status, entityType, entityId, operation, createdAt, nextAttemptAt',
      appMeta: 'key, updatedAt',
      users: 'id, &username, email, role, branchId, status, updatedAt',
      suppliers: 'id, &code, name, phone, status, updatedAt',
      customers: 'id, name, phone, status, updatedAt',
      purchases: 'id, &purchaseNumber, supplierId, branchId, warehouseId, status, paymentStatus, occurredAt, updatedAt',
      purchaseItems: 'id, purchaseId, variantId',
      sales: 'id, &receiptNumber, &idempotencyKey, branchId, warehouseId, customerId, status, paymentStatus, cashierId, occurredAt, updatedAt',
      saleItems: 'id, saleId, variantId, imei',
      payments: 'id, &idempotencyKey, referenceType, referenceId, branchId, accountId, method, direction, occurredAt, recordedAt',
      cashAccounts: 'id, &code, branchId, method, status, updatedAt',
      cashSessions: 'id, branchId, accountId, businessDate, status, openedAt, closedAt',
      expenses: 'id, branchId, accountId, category, occurredAt, recordedBy',
      transfers: 'id, &transferNumber, fromBranchId, toBranchId, status, updatedAt',
      transferItems: 'id, transferId, variantId, imei',
      tradeIns: 'id, &tradeInNumber, branchId, imei, status, updatedAt',
      returns: 'id, &returnNumber, saleId, branchId, imei, status, updatedAt',
      warranties: 'id, &imei, saleId, variantId, customerId, branchId, expiryDate, repairStatus, updatedAt',
    })
  }
}

export const db = new TheBoysLocalDatabase()

export interface LocalDatabaseHealth {
  ok: boolean
  databaseName: string
  version: number
  tableCount: number
  productCount: number
  pendingSyncCount: number
  checkedAt: string
  message: string
}

/** Opens IndexedDB and verifies a real write/read round-trip without creating sample business data. */
export async function checkLocalDatabaseHealth(): Promise<LocalDatabaseHealth> {
  if (typeof indexedDB === 'undefined') {
    throw new Error('This browser does not provide IndexedDB. Open the app in a supported browser.')
  }

  await db.open()

  const checkedAt = new Date().toISOString()
  const healthKey = 'system.lastLocalDatabaseCheck'
  const savedCheck = await db.transaction('rw', db.appMeta, async () => {
    await db.appMeta.put({ key: healthKey, value: checkedAt, updatedAt: checkedAt })
    return db.appMeta.get(healthKey)
  }) as AppMetaRecord | undefined

  if (savedCheck?.value !== checkedAt) {
    throw new Error('Local database write/read verification failed.')
  }

  const [productCount, pendingSyncCount] = await Promise.all([
    db.products.count(),
    db.syncOutbox.where('status').equals('PENDING').count(),
  ])

  return {
    ok: true,
    databaseName: db.name,
    version: db.verno,
    tableCount: db.tables.length,
    productCount,
    pendingSyncCount,
    checkedAt,
    message: 'IndexedDB opened and write/read verification passed.',
  }
}
