export type IsoDateTime = string

export type RecordStatus = 'ACTIVE' | 'ARCHIVED'
export type TrackingMode = 'IMEI' | 'QUANTITY'
export type CostingMethod = 'FIFO' | 'WEIGHTED_AVERAGE'
export type BranchType = 'MAIN_WAREHOUSE' | 'BRANCH'
export type ImeiStatus = 'IN_STOCK' | 'RESERVED' | 'SOLD' | 'RETURNED' | 'IN_REPAIR' | 'DAMAGED'
export type StockSourceType =
  | 'OPENING_BALANCE'
  | 'GOODS_RECEIPT'
  | 'SALE'
  | 'SALE_VOID'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT'
  | 'TRANSFER_DISCREPANCY'
  | 'CUSTOMER_RETURN'
  | 'TRADE_IN'
  | 'PURCHASE_RETURN'
  | 'ADJUSTMENT'

export type SyncStatus =
  | 'PENDING'
  | 'SYNCING'
  | 'SYNCED'
  | 'FAILED'
  | 'CONFLICT'
  | 'NEEDS_REVIEW'

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'ARCHIVE'
  | 'RESTORE'
  | 'APPROVE'
  | 'REJECT'
  | 'APPEND'
  | 'VOID'

export type SyncEntityType =
  | 'PRODUCT'
  | 'VARIANT'
  | 'IMEI_UNIT'
  | 'STOCK_LEDGER'
  | 'AUDIT_LOG'
  | 'BRANCH'
  | 'WAREHOUSE'
  | 'USER_PROFILE'
  | 'SUPPLIER'
  | 'CUSTOMER'
  | 'PURCHASE'
  | 'SALE'
  | 'PAYMENT'
  | 'EXPENSE'
  | 'TRANSFER'
  | 'TRADE_IN'
  | 'RETURN'
  | 'WARRANTY'
  | 'CASH_ACCOUNT'
  | 'CASH_SESSION'

export type SyncOperation = 'CREATE' | 'UPDATE' | 'ARCHIVE' | 'APPEND' | 'VOID'

export type UserRole =
  | 'OWNER'
  | 'ACCOUNTANT'
  | 'BRANCH_MANAGER'
  | 'SALES_STAFF'
  | 'STOCK_STAFF'

export type PaymentMethod = 'CASH' | 'KBZPAY' | 'WAVEPAY'
export type PaymentStatus = 'PAID' | 'PARTIAL' | 'UNPAID'
export type SaleStatus = 'COMPLETED' | 'VOIDED' | 'PARTIAL_RETURN' | 'RETURNED'
export type PurchaseStatus = 'ORDERED' | 'PARTIAL_RECEIVED' | 'RECEIVED' | 'CANCELLED' | 'RETURNED'
export type TransferStatus =
  | 'REQUESTED'
  | 'APPROVED'
  | 'DISPATCHED'
  | 'RECEIVED'
  | 'DISCREPANCY'
  | 'CANCELLED'
export type TradeInStatus =
  | 'PENDING'
  | 'INSPECTING'
  | 'APPROVED'
  | 'REJECTED'
  | 'STOCK_REGISTERED'
export type ReturnStatus = 'PENDING_INSPECTION' | 'INSPECTED' | 'COMPLETED' | 'REJECTED'
export type RepairStatus = 'NONE' | 'PENDING' | 'IN_REPAIR' | 'REPAIRED' | 'REPLACED'

export interface ProductRecord {
  id: string
  sku: string
  name: string
  category: string
  brand?: string
  description?: string
  trackingMode: TrackingMode
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  createdBy: string
  updatedBy: string
}

export interface ProductVariantRecord {
  id: string
  productId: string
  sku: string
  barcode?: string
  model?: string
  color?: string
  storage?: string
  costingMethod: CostingMethod
  retailPrice: number
  wholesalePrice?: number
  minStockAlert?: number
  currency: 'MMK'
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  createdBy: string
  updatedBy: string
}

export interface BranchRecord {
  id: string
  code: string
  name: string
  type: BranchType
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface WarehouseRecord {
  id: string
  branchId: string
  code: string
  name: string
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface ImeiUnitRecord {
  imei: string
  secondaryImei?: string
  variantId: string
  status: ImeiStatus
  warehouseId?: string
  branchId?: string
  acquisitionCost: number
  /** False means the cost is unknown; the numeric field is not treated as a real zero cost. */
  acquisitionCostKnown?: boolean
  currency: 'MMK'
  sourceType?: StockSourceType
  purchaseId?: string
  tradeInId?: string
  saleId?: string
  warrantyExpiry?: IsoDateTime
  notes?: string
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

/** Registry rows make both primary and secondary IMEIs globally unique on this device. */
export interface ImeiRegistryRecord {
  imei: string
  unitImei: string
  role: 'PRIMARY' | 'SECONDARY'
  registeredAt: IsoDateTime
}

/** Append-only movement record. quantityDelta is positive for stock-in and negative for stock-out. */
export interface StockLedgerRecord {
  id: string
  eventId: string
  variantId: string
  warehouseId: string
  branchId: string
  trackingMode: TrackingMode
  quantityDelta: number
  /** Optional unit acquisition cost for stock-in movements. */
  unitCost?: number
  /** Explicitly distinguishes unknown cost from an actual zero cost. */
  costKnown?: boolean
  imei?: string
  sourceType: StockSourceType
  referenceId: string
  occurredAt: IsoDateTime
  recordedAt: IsoDateTime
  actorId: string
  deviceId: string
  note?: string
}

export interface AuditLogRecord {
  id: string
  entityType: string
  entityId: string
  action: AuditAction
  actorId: string
  deviceId: string
  occurredAt: IsoDateTime
  recordedAt: IsoDateTime
  before?: Record<string, unknown>
  after?: Record<string, unknown>
  reason?: string
}

export interface SyncOutboxRecord {
  id: string
  idempotencyKey: string
  entityType: SyncEntityType
  entityId: string
  operation: SyncOperation
  payload: Record<string, unknown>
  status: SyncStatus
  attempts: number
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  nextAttemptAt?: IsoDateTime
  lastError?: string
}

export interface AppMetaRecord {
  key: string
  value: string
  updatedAt: IsoDateTime
}

export interface UserProfileRecord {
  id: string
  username: string
  fullName: string
  email?: string
  role: UserRole
  branchId?: string
  /** Special Shop A permissions */
  canApproveTradeIn?: boolean
  canInspectReturn?: boolean
  canApproveTransfer?: boolean
  /** Max discount percentage allowed (0-100) */
  maxDiscountPercent: number
  /** Optional SHA-256 hash of local PIN for single-device mode */
  localPinHash?: string
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface SupplierRecord {
  id: string
  code: string
  name: string
  phone?: string
  address?: string
  notes?: string
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface CustomerRecord {
  id: string
  name: string
  phone?: string
  address?: string
  notes?: string
  creditLimit?: number
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface PurchaseRecord {
  id: string
  purchaseNumber: string
  supplierId: string
  branchId: string
  warehouseId: string
  status: PurchaseStatus
  paymentStatus: PaymentStatus
  totalAmount: number
  paidAmount: number
  notes?: string
  occurredAt: IsoDateTime
  createdBy: string
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface PurchaseItemRecord {
  id: string
  purchaseId: string
  variantId: string
  trackingMode: TrackingMode
  orderedQty: number
  receivedQty: number
  unitCost: number
  subtotal: number
  receivedImeis?: string[]
}

export interface SaleRecord {
  id: string
  receiptNumber: string
  idempotencyKey: string
  branchId: string
  warehouseId: string
  customerId?: string
  customerName?: string
  customerPhone?: string
  status: SaleStatus
  paymentStatus: PaymentStatus
  subtotalAmount: number
  discountAmount: number
  discountReason?: string
  discountApprovedBy?: string
  totalAmount: number
  paidAmount: number
  totalCost: number
  cashierId: string
  voidedBy?: string
  voidReason?: string
  voidedAt?: IsoDateTime
  occurredAt: IsoDateTime
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface SaleItemRecord {
  id: string
  saleId: string
  variantId: string
  productName: string
  variantLabel: string
  trackingMode: TrackingMode
  imei?: string
  secondaryImei?: string
  quantity: number
  unitPrice: number
  unitCost: number
  costKnown: boolean
  discountAmount: number
  subtotal: number
  warrantyMonths?: number
}

export type PaymentReferenceType = 'SALE' | 'PURCHASE' | 'RETURN_REFUND' | 'TRADE_IN' | 'CUSTOMER_COLLECTION'
export type PaymentDirection = 'IN' | 'OUT'

export interface PaymentRecord {
  id: string
  idempotencyKey: string
  referenceType: PaymentReferenceType
  referenceId: string
  branchId: string
  accountId: string
  method: PaymentMethod
  direction: PaymentDirection
  amount: number
  referenceNumber?: string
  note?: string
  isReversal?: boolean
  reversedPaymentId?: string
  actorId: string
  occurredAt: IsoDateTime
  recordedAt: IsoDateTime
}

export interface CashAccountRecord {
  id: string
  code: string
  name: string
  branchId: string
  method: PaymentMethod
  openingBalance: number
  status: RecordStatus
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface CashSessionRecord {
  id: string
  branchId: string
  accountId: string
  businessDate: string
  openingBalance: number
  expectedClosingBalance: number
  actualClosingBalance?: number
  discrepancyAmount?: number
  status: 'OPEN' | 'CLOSED'
  openedBy: string
  closedBy?: string
  notes?: string
  openedAt: IsoDateTime
  closedAt?: IsoDateTime
}

export interface ExpenseRecord {
  id: string
  branchId: string
  accountId: string
  method: PaymentMethod
  category: string
  description: string
  amount: number
  isReversal?: boolean
  reversedExpenseId?: string
  recordedBy: string
  occurredAt: IsoDateTime
  recordedAt: IsoDateTime
}

export interface TransferRecord {
  id: string
  transferNumber: string
  fromBranchId: string
  fromWarehouseId: string
  toBranchId: string
  toWarehouseId: string
  status: TransferStatus
  notes?: string
  requestedBy: string
  approvedBy?: string
  dispatchedBy?: string
  receivedBy?: string
  requestedAt: IsoDateTime
  approvedAt?: IsoDateTime
  dispatchedAt?: IsoDateTime
  receivedAt?: IsoDateTime
  updatedAt: IsoDateTime
}

export interface TransferItemRecord {
  id: string
  transferId: string
  variantId: string
  trackingMode: TrackingMode
  imei?: string
  requestedQty: number
  dispatchedQty: number
  receivedQty: number
  discrepancyQty: number
  discrepancyNote?: string
}

export interface TradeInRecord {
  id: string
  tradeInNumber: string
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
  approvedCost?: number
  photoDataUrls?: string[]
  status: TradeInStatus
  evaluatedBy: string
  approvedBy?: string
  rejectionReason?: string
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface ReturnRecord {
  id: string
  returnNumber: string
  saleId: string
  saleItemId: string
  branchId: string
  warehouseId: string
  variantId: string
  trackingMode: TrackingMode
  imei?: string
  quantity: number
  returnType: 'REFUND' | 'EXCHANGE'
  reason: string
  status: ReturnStatus
  inspectionNotes?: string
  conditionPassed?: boolean
  restocked: boolean
  markedDamaged: boolean
  refundAmount: number
  refundMethod?: PaymentMethod
  refundAccountId?: string
  createdBy: string
  inspectedBy?: string
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface WarrantyRecord {
  id: string
  imei: string
  saleId: string
  variantId: string
  customerId?: string
  customerName?: string
  customerPhone?: string
  branchId: string
  startDate: IsoDateTime
  expiryDate: IsoDateTime
  repairStatus: RepairStatus
  repairNotes?: string
  updatedBy: string
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}
