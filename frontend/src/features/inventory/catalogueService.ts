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
  CostingMethod,
  ProductRecord,
  ProductVariantRecord,
  RecordStatus,
  SyncEntityType,
  SyncOperation,
  TrackingMode,
} from '../../data/local'

/** Temporary local actor until Firebase Authentication is connected in a later phase. */
export const LOCAL_SETUP_ACTOR_ID = 'LOCAL_OWNER_SETUP'

export interface VariantDraft {
  sku: string
  barcode?: string
  model?: string
  color?: string
  storage?: string
  costingMethod: CostingMethod
  retailPrice: number
  wholesalePrice?: number
  minStockAlert?: number
}

export interface ProductDraft {
  sku: string
  name: string
  category: string
  brand?: string
  description?: string
  trackingMode: TrackingMode
  variant?: VariantDraft
}

export interface ProductUpdateDraft {
  id: string
  sku: string
  name: string
  category: string
  brand?: string
  description?: string
}

function cleanText(value: string | undefined): string | undefined {
  const result = value?.trim()
  return result ? result : undefined
}

function normalizeSku(value: string): string {
  return value.trim().toUpperCase()
}

function validateVariantDraft(input: VariantDraft): void {
  if (!normalizeSku(input.sku)) throw new Error('Variant SKU is required.')
  if (input.costingMethod !== 'FIFO' && input.costingMethod !== 'WEIGHTED_AVERAGE') {
    throw new Error('Select a valid costing method.')
  }
  if (!Number.isInteger(input.retailPrice) || input.retailPrice < 0) {
    throw new Error('Retail price must be a whole MMK amount equal to or greater than zero.')
  }
  if (input.wholesalePrice !== undefined && (!Number.isInteger(input.wholesalePrice) || input.wholesalePrice < 0)) {
    throw new Error('Wholesale price must be a whole MMK amount equal to or greater than zero.')
  }
  if (input.minStockAlert !== undefined && (!Number.isInteger(input.minStockAlert) || input.minStockAlert < 0)) {
    throw new Error('Minimum stock alert must be a whole number equal to or greater than zero.')
  }
}

function validateProduct(input: ProductDraft): void {
  if (!input.name.trim()) throw new Error('Product name is required.')
  if (!input.category.trim()) throw new Error('Category is required.')
  if (!normalizeSku(input.sku)) throw new Error('Product SKU is required.')
  if (input.trackingMode !== 'IMEI' && input.trackingMode !== 'QUANTITY') {
    throw new Error('Select a valid tracking mode.')
  }
  if (input.variant) {
    validateVariantDraft(input.variant)
  }
}

function makeCatalogueAudit(
  entityType: string,
  entityId: string,
  action: AuditAction,
  actorId: string,
  recordedAt: string,
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
  reason?: string,
) {
  return buildAuditLogRecord(
    {
      entityType,
      entityId,
      action,
      actorId,
      occurredAt: recordedAt,
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      ...(reason ? { reason } : {}),
    },
    recordedAt,
  )
}

function makeCatalogueOutbox(
  entityType: SyncEntityType,
  entityId: string,
  operation: SyncOperation,
  payload: Record<string, unknown>,
  createdAt: string,
  eventKey?: string,
) {
  return buildSyncOutboxRecord({
    idempotencyKey: createOutboxIdempotencyKey('catalogue', entityType, entityId, operation, eventKey),
    entityType,
    entityId,
    operation,
    payload,
    createdAt,
  })
}

export async function createProduct(input: ProductDraft, actorId = LOCAL_SETUP_ACTOR_ID): Promise<ProductRecord> {
  validateProduct(input)
  if (!input.variant) throw new Error('At least one variant is required for a new product.')

  const now = new Date().toISOString()
  const brand = cleanText(input.brand)
  const description = cleanText(input.description)
  const product: ProductRecord = {
    id: createLocalId('product'),
    sku: normalizeSku(input.sku),
    name: input.name.trim(),
    category: input.category.trim(),
    ...(brand ? { brand } : {}),
    ...(description ? { description } : {}),
    trackingMode: input.trackingMode,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    createdBy: actorId,
    updatedBy: actorId,
  }

  const variantInput = input.variant
  const barcode = cleanText(variantInput.barcode)
  const model = cleanText(variantInput.model)
  const color = cleanText(variantInput.color)
  const storage = cleanText(variantInput.storage)
  const variant: ProductVariantRecord = {
    id: createLocalId('variant'),
    productId: product.id,
    sku: normalizeSku(variantInput.sku),
    ...(barcode ? { barcode } : {}),
    ...(model ? { model } : {}),
    ...(color ? { color } : {}),
    ...(storage ? { storage } : {}),
    costingMethod: variantInput.costingMethod,
    retailPrice: variantInput.retailPrice,
    ...(variantInput.wholesalePrice !== undefined ? { wholesalePrice: variantInput.wholesalePrice } : {}),
    ...(variantInput.minStockAlert !== undefined ? { minStockAlert: variantInput.minStockAlert } : {}),
    currency: 'MMK',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    createdBy: actorId,
    updatedBy: actorId,
  }

  const productAudit = makeCatalogueAudit('PRODUCT', product.id, 'CREATE', actorId, now, undefined, { ...product })
  const variantAudit = makeCatalogueAudit('PRODUCT_VARIANT', variant.id, 'CREATE', actorId, now, undefined, { ...variant })
  const productOutbox = makeCatalogueOutbox('PRODUCT', product.id, 'CREATE', { product }, now)
  const variantOutbox = makeCatalogueOutbox('VARIANT', variant.id, 'CREATE', { variant }, now)

  await db.transaction('rw', db.products, db.variants, db.auditLogs, db.syncOutbox, async () => {
    const [existingProduct, existingVariant, existingBarcode] = await Promise.all([
      db.products.where('sku').equals(product.sku).first(),
      db.variants.where('sku').equals(variant.sku).first(),
      variant.barcode ? db.variants.where('barcode').equals(variant.barcode).first() : Promise.resolve(undefined),
    ])
    if (existingProduct) throw new Error(`Product SKU ${product.sku} already exists.`)
    if (existingVariant) throw new Error(`Variant SKU ${variant.sku} already exists.`)
    if (existingBarcode) throw new Error(`Barcode ${variant.barcode} is already assigned to another variant.`)

    await db.products.add(product)
    await db.variants.add(variant)
    await db.auditLogs.bulkAdd([productAudit, variantAudit])
    await db.syncOutbox.bulkAdd([productOutbox, variantOutbox])
  })

  return product
}

export async function updateProduct(input: ProductUpdateDraft, actorId = LOCAL_SETUP_ACTOR_ID): Promise<ProductRecord> {
  if (!input.name.trim() || !input.category.trim() || !normalizeSku(input.sku)) {
    throw new Error('Product name, SKU and category are required.')
  }

  return db.transaction('rw', db.products, db.auditLogs, db.syncOutbox, async () => {
    const current = await db.products.get(input.id)
    if (!current) throw new Error('Product was not found.')
    if (current.status !== 'ACTIVE') throw new Error('Archived products cannot be edited. Restore them in a later management phase.')

    const sku = normalizeSku(input.sku)
    const duplicate = await db.products.where('sku').equals(sku).first()
    if (duplicate && duplicate.id !== current.id) throw new Error(`Product SKU ${sku} already exists.`)

    const now = nextIsoTimestamp(current.updatedAt)
    const brand = cleanText(input.brand)
    const description = cleanText(input.description)
    const { brand: _oldBrand, description: _oldDescription, ...base } = current
    const updated: ProductRecord = {
      ...base,
      sku,
      name: input.name.trim(),
      category: input.category.trim(),
      ...(brand ? { brand } : {}),
      ...(description ? { description } : {}),
      updatedAt: now,
      updatedBy: actorId,
    }
    await db.products.put(updated)
    await db.auditLogs.add(makeCatalogueAudit('PRODUCT', current.id, 'UPDATE', actorId, now, { ...current }, { ...updated }))
    await db.syncOutbox.add(makeCatalogueOutbox('PRODUCT', current.id, 'UPDATE', { product: updated }, now, now))
    return updated
  })
}

export async function createVariant(productId: string, input: VariantDraft, actorId = LOCAL_SETUP_ACTOR_ID): Promise<ProductVariantRecord> {
  validateVariantDraft(input)

  return db.transaction('rw', db.products, db.variants, db.auditLogs, db.syncOutbox, async () => {
    const product = await db.products.get(productId)
    if (!product || product.status !== 'ACTIVE') throw new Error('An active product is required before adding a variant.')

    const sku = normalizeSku(input.sku)
    const barcode = cleanText(input.barcode)
    if (await db.variants.where('sku').equals(sku).first()) throw new Error(`Variant SKU ${sku} already exists.`)
    if (barcode && await db.variants.where('barcode').equals(barcode).first()) {
      throw new Error(`Barcode ${barcode} is already assigned to another variant.`)
    }

    const now = new Date().toISOString()
    const model = cleanText(input.model)
    const color = cleanText(input.color)
    const storage = cleanText(input.storage)
    const variant: ProductVariantRecord = {
      id: createLocalId('variant'),
      productId,
      sku,
      ...(barcode ? { barcode } : {}),
      ...(model ? { model } : {}),
      ...(color ? { color } : {}),
      ...(storage ? { storage } : {}),
      costingMethod: input.costingMethod,
      retailPrice: input.retailPrice,
      ...(input.wholesalePrice !== undefined ? { wholesalePrice: input.wholesalePrice } : {}),
      ...(input.minStockAlert !== undefined ? { minStockAlert: input.minStockAlert } : {}),
      currency: 'MMK',
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
      createdBy: actorId,
      updatedBy: actorId,
    }

    await db.variants.add(variant)
    await db.auditLogs.add(makeCatalogueAudit('PRODUCT_VARIANT', variant.id, 'CREATE', actorId, now, undefined, { ...variant }))
    await db.syncOutbox.add(makeCatalogueOutbox('VARIANT', variant.id, 'CREATE', { variant }, now))
    return variant
  })
}

export async function updateVariant(
  variantId: string,
  input: VariantDraft,
  actorId = LOCAL_SETUP_ACTOR_ID,
): Promise<ProductVariantRecord> {
  validateVariantDraft(input)

  return db.transaction('rw', db.variants, db.auditLogs, db.syncOutbox, async () => {
    const current = await db.variants.get(variantId)
    if (!current) throw new Error('Variant was not found.')
    if (current.status !== 'ACTIVE') throw new Error('Archived variants cannot be edited.')

    const sku = normalizeSku(input.sku)
    const duplicate = await db.variants.where('sku').equals(sku).first()
    if (duplicate && duplicate.id !== current.id) throw new Error(`Variant SKU ${sku} already exists.`)

    const now = nextIsoTimestamp(current.updatedAt)
    const barcode = cleanText(input.barcode)
    if (barcode) {
      const dupBarcode = await db.variants.where('barcode').equals(barcode).first()
      if (dupBarcode && dupBarcode.id !== current.id) {
        throw new Error(`Barcode ${barcode} is already assigned to another variant.`)
      }
    }
    const model = cleanText(input.model)
    const color = cleanText(input.color)
    const storage = cleanText(input.storage)
    const {
      barcode: _oldBarcode,
      model: _oldModel,
      color: _oldColor,
      storage: _oldStorage,
      wholesalePrice: _oldWholesalePrice,
      minStockAlert: _oldMinStockAlert,
      ...base
    } = current
    const updated: ProductVariantRecord = {
      ...base,
      sku,
      ...(barcode ? { barcode } : {}),
      ...(model ? { model } : {}),
      ...(color ? { color } : {}),
      ...(storage ? { storage } : {}),
      costingMethod: input.costingMethod,
      retailPrice: input.retailPrice,
      ...(input.wholesalePrice !== undefined ? { wholesalePrice: input.wholesalePrice } : {}),
      ...(input.minStockAlert !== undefined ? { minStockAlert: input.minStockAlert } : {}),
      updatedAt: now,
      updatedBy: actorId,
    }
    await db.variants.put(updated)
    await db.auditLogs.add(makeCatalogueAudit('PRODUCT_VARIANT', current.id, 'UPDATE', actorId, now, { ...current }, { ...updated }))
    await db.syncOutbox.add(makeCatalogueOutbox('VARIANT', current.id, 'UPDATE', { variant: updated }, now, now))
    return updated
  })
}

/** Archive is reversible in future management flows; master data is never hard-deleted. */
export async function archiveProduct(productId: string, actorId = LOCAL_SETUP_ACTOR_ID): Promise<void> {
  await db.transaction('rw', db.products, db.variants, db.auditLogs, db.syncOutbox, async () => {
    const product = await db.products.get(productId)
    if (!product) throw new Error('Product was not found.')
    if (product.status === 'ARCHIVED') return

    const variants = await db.variants.where('productId').equals(productId).toArray()
    const maxUpdatedAt = variants.reduce(
      (latest, variant) => (variant.updatedAt > latest ? variant.updatedAt : latest),
      product.updatedAt,
    )
    const now = nextIsoTimestamp(maxUpdatedAt)

    const archivedProduct: ProductRecord = { ...product, status: 'ARCHIVED' as RecordStatus, updatedAt: now, updatedBy: actorId }
    await db.products.put(archivedProduct)
    await db.auditLogs.add(
      makeCatalogueAudit('PRODUCT', product.id, 'ARCHIVE', actorId, now, { ...product }, { ...archivedProduct }, 'Archived from local product catalogue'),
    )
    await db.syncOutbox.add(makeCatalogueOutbox('PRODUCT', product.id, 'ARCHIVE', { product: archivedProduct }, now, now))

    for (const variant of variants) {
      if (variant.status === 'ARCHIVED') continue
      const archivedVariant: ProductVariantRecord = { ...variant, status: 'ARCHIVED', updatedAt: now, updatedBy: actorId }
      await db.variants.put(archivedVariant)
      await db.auditLogs.add(
        makeCatalogueAudit('PRODUCT_VARIANT', variant.id, 'ARCHIVE', actorId, now, { ...variant }, { ...archivedVariant }, 'Parent product archived'),
      )
      await db.syncOutbox.add(makeCatalogueOutbox('VARIANT', variant.id, 'ARCHIVE', { variant: archivedVariant }, now, now))
    }
  })
}

/** Restores an archived product and its archived variants without changing stock. */
export async function restoreProduct(productId: string, actorId = LOCAL_SETUP_ACTOR_ID): Promise<void> {
  await db.transaction('rw', db.products, db.variants, db.auditLogs, db.syncOutbox, async () => {
    const product = await db.products.get(productId)
    if (!product) throw new Error('Product was not found.')
    if (product.status === 'ACTIVE') return

    const variants = await db.variants.where('productId').equals(productId).toArray()
    const maxUpdatedAt = variants.reduce(
      (latest, variant) => (variant.updatedAt > latest ? variant.updatedAt : latest),
      product.updatedAt,
    )
    const now = nextIsoTimestamp(maxUpdatedAt)

    const restoredProduct: ProductRecord = {
      ...product,
      status: 'ACTIVE',
      updatedAt: now,
      updatedBy: actorId,
    }

    await db.products.put(restoredProduct)
    await db.auditLogs.add(
      makeCatalogueAudit(
        'PRODUCT',
        product.id,
        'RESTORE',
        actorId,
        now,
        { ...product },
        { ...restoredProduct },
        'Restored to the local product catalogue',
      ),
    )
    await db.syncOutbox.add(makeCatalogueOutbox('PRODUCT', product.id, 'UPDATE', { product: restoredProduct }, now, `RESTORE:${now}`))

    for (const variant of variants) {
      if (variant.status !== 'ARCHIVED') continue

      const restoredVariant: ProductVariantRecord = {
        ...variant,
        status: 'ACTIVE',
        updatedAt: now,
        updatedBy: actorId,
      }

      await db.variants.put(restoredVariant)
      await db.auditLogs.add(
        makeCatalogueAudit(
          'PRODUCT_VARIANT',
          variant.id,
          'RESTORE',
          actorId,
          now,
          { ...variant },
          { ...restoredVariant },
          'Parent product restored',
        ),
      )
      await db.syncOutbox.add(makeCatalogueOutbox('VARIANT', variant.id, 'UPDATE', { variant: restoredVariant }, now, `RESTORE:${now}`))
    }
  })
}

export type ScanLookupResult =
  | {
      type: 'IMEI'
      imei: string
      unitStatus: string
      branchId?: string
      warehouseId?: string
      acquisitionCost: number
      costKnown: boolean
      variant: ProductVariantRecord
      product: ProductRecord
    }
  | {
      type: 'VARIANT'
      variant: ProductVariantRecord
      product: ProductRecord
    }

/** Fast USB/Bluetooth barcode & IMEI scanner lookup. */
export async function findCatalogueOrImeiByScan(rawQuery: string): Promise<ScanLookupResult | null> {
  const trimmed = rawQuery.trim()
  if (!trimmed) return null

  const digitsOnly = trimmed.replace(/\D/g, '')
  if (/^\d{15}$/.test(digitsOnly)) {
    const reg = await db.imeiRegistry.get(digitsOnly)
    const unitImei = reg?.unitImei ?? digitsOnly
    const unit = await db.imeiUnits.get(unitImei)
    if (unit) {
      const variant = await db.variants.get(unit.variantId)
      const product = variant ? await db.products.get(variant.productId) : undefined
      if (variant && product) {
        return {
          type: 'IMEI',
          imei: unit.imei,
          unitStatus: unit.status,
          branchId: unit.branchId,
          warehouseId: unit.warehouseId,
          acquisitionCost: unit.acquisitionCost,
          costKnown: unit.acquisitionCostKnown ?? true,
          variant,
          product,
        }
      }
    }
  }

  const byBarcode = await db.variants.where('barcode').equals(trimmed).first()
  if (byBarcode && byBarcode.status === 'ACTIVE') {
    const product = await db.products.get(byBarcode.productId)
    if (product && product.status === 'ACTIVE') {
      return { type: 'VARIANT', variant: byBarcode, product }
    }
  }

  const bySku = await db.variants.where('sku').equals(trimmed.toUpperCase()).first()
  if (bySku && bySku.status === 'ACTIVE') {
    const product = await db.products.get(bySku.productId)
    if (product && product.status === 'ACTIVE') {
      return { type: 'VARIANT', variant: bySku, product }
    }
  }

  return null
}


