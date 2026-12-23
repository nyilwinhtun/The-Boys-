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
  PaymentStatus,
  SaleItemRecord,
  SaleRecord,
  UserProfileRecord,
  WarrantyRecord,
} from '../../data/local/types'
import { addMonthsIso, getBusinessDateString } from '../../lib/date'
import { assertWholeMmk } from '../../lib/money'
import { assertPermission, canApplyDiscountPercent } from '../../services/permissions'
import {
  ensureBranchCashAccountsInTransaction,
  recordPaymentInTransaction,
} from '../accounting/accountingService'
import { getVariantWarehouseBalance, getVariantWeightedAverageCost } from '../stock/stockService'

export interface PosCartItemInput {
  variantId: string
  trackingMode: 'IMEI' | 'QUANTITY'
  imei?: string
  quantity: number
  unitPrice: number
  discountAmount?: number
  warrantyMonths?: number
}

export interface PosPaymentInput {
  method: PaymentMethod
  amount: number
  referenceNumber?: string
}

export interface CreateSaleInput {
  idempotencyKey?: string
  branchId: string
  warehouseId: string
  customerId?: string
  customerName?: string
  customerPhone?: string
  items: PosCartItemInput[]
  orderDiscountAmount?: number
  discountReason?: string
  payments: PosPaymentInput[]
  allowPartialPayment?: boolean
  occurredAt?: string
}

export interface SaleWithDetails {
  sale: SaleRecord
  items: SaleItemRecord[]
}

function generateReceiptNumber(nowIso: string): string {
  const datePart = getBusinessDateString(nowIso).replace(/-/g, '')
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `TB-${datePart}-${suffix}`
}

export async function createSale(
  input: CreateSaleInput,
  actor: UserProfileRecord,
  ownerOverrideActor?: UserProfileRecord | null,
): Promise<SaleWithDetails> {
  assertPermission(actor, 'POS_SELL', input.branchId)

  if (!input.items.length) {
    throw new Error('Add at least one item to complete the sale.')
  }

  const orderDiscount = input.orderDiscountAmount ?? 0
  assertWholeMmk(orderDiscount, 'Order discount')

  const idempotencyKey = input.idempotencyKey?.trim() || createLocalId('sale_idem')

  return db.transaction(
    'rw',
    [
      db.branches,
      db.warehouses,
      db.products,
      db.variants,
      db.imeiUnits,
      db.stockLedger,
      db.sales,
      db.saleItems,
      db.payments,
      db.cashAccounts,
      db.warranties,
      db.auditLogs,
      db.syncOutbox,
    ],
    async () => {
      // Idempotency check prevents duplicate sale or double stock deduction
      const existingSale = await db.sales.where('idempotencyKey').equals(idempotencyKey).first()
      if (existingSale) {
        const existingItems = await db.saleItems.where('saleId').equals(existingSale.id).toArray()
        return { sale: existingSale, items: existingItems }
      }

      const [branch, warehouse] = await Promise.all([
        db.branches.get(input.branchId),
        db.warehouses.get(input.warehouseId),
      ])
      if (!branch || branch.status !== 'ACTIVE' || branch.type !== 'BRANCH') {
        throw new Error('Select an active shop branch for POS sales.')
      }
      if (!warehouse || warehouse.status !== 'ACTIVE' || warehouse.branchId !== branch.id) {
        throw new Error('Select an active warehouse belonging to the selected shop.')
      }

      const accounts = await ensureBranchCashAccountsInTransaction(branch.id, branch.code, branch.name)
      const accountByMethod = new Map(accounts.map((a) => [a.method, a]))

      const now = input.occurredAt ?? new Date().toISOString()
      const saleId = createLocalId('sale')
      const receiptNumber = generateReceiptNumber(now)

      const seenImeis = new Set<string>()
      const saleItems: SaleItemRecord[] = []
      let subtotalAmount = 0
      let itemDiscountsTotal = 0
      let totalCost = 0

      // Pre-aggregate quantity items to verify combined warehouse stock
      const requestedQtyByVariant = new Map<string, number>()
      for (const item of input.items) {
        if (item.trackingMode === 'QUANTITY') {
          if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
            throw new Error('Quantity must be a whole number greater than zero.')
          }
          requestedQtyByVariant.set(
            item.variantId,
            (requestedQtyByVariant.get(item.variantId) ?? 0) + item.quantity,
          )
        }
      }

      for (const [variantId, totalReqQty] of requestedQtyByVariant.entries()) {
        const available = await getVariantWarehouseBalance(variantId, warehouse.id)
        if (available < totalReqQty) {
          throw new Error(`Insufficient stock in ${warehouse.name}. Requested ${totalReqQty}, available ${available}.`)
        }
      }

      for (const rawItem of input.items) {
        assertWholeMmk(rawItem.unitPrice, 'Unit price')
        const itemDiscount = rawItem.discountAmount ?? 0
        assertWholeMmk(itemDiscount, 'Item discount')

        const variant = await db.variants.get(rawItem.variantId)
        if (!variant || variant.status !== 'ACTIVE') {
          throw new Error('Selected product variant is not active.')
        }
        const product = await db.products.get(variant.productId)
        if (!product || product.status !== 'ACTIVE') {
          throw new Error('Selected product is not active.')
        }
        if (product.trackingMode !== rawItem.trackingMode) {
          throw new Error(`Tracking mode mismatch for ${product.name}.`)
        }

        const variantLabel = [variant.model, variant.storage, variant.color].filter(Boolean).join(' · ') || variant.sku
        const lineGross = rawItem.unitPrice * rawItem.quantity
        if (itemDiscount > lineGross) {
          throw new Error(`Discount on ${product.name} cannot exceed line total.`)
        }
        const lineSubtotal = lineGross - itemDiscount
        const itemId = createLocalId('sitem')

        if (rawItem.trackingMode === 'IMEI') {
          const imei = rawItem.imei?.replace(/\D/g, '')
          if (!imei || !/^\d{15}$/.test(imei)) {
            throw new Error(`A valid 15-digit IMEI is required for ${product.name}.`)
          }
          if (rawItem.quantity !== 1) {
            throw new Error('IMEI-tracked items must have quantity = 1.')
          }
          if (seenImeis.has(imei)) {
            throw new Error(`IMEI ${imei} is duplicated in the same cart.`)
          }
          seenImeis.add(imei)

          const unit = await db.imeiUnits.get(imei)
          if (!unit) {
            throw new Error(`IMEI ${imei} is not registered in stock.`)
          }
          if (unit.status !== 'IN_STOCK') {
            throw new Error(`IMEI ${imei} cannot be sold (current status: ${unit.status}).`)
          }
          if (unit.branchId !== branch.id || unit.warehouseId !== warehouse.id) {
            throw new Error(`IMEI ${imei} is not in ${branch.name} (${warehouse.name}).`)
          }
          if (unit.variantId !== variant.id) {
            throw new Error(`IMEI ${imei} does not match the selected variant.`)
          }

          const unitCost = unit.acquisitionCostKnown === false ? 0 : unit.acquisitionCost
          const costKnown = unit.acquisitionCostKnown !== false
          const warrantyMonths = rawItem.warrantyMonths ?? 12
          const warrantyExpiry = warrantyMonths > 0 ? addMonthsIso(now, warrantyMonths) : undefined

          const soldUnit = {
            ...unit,
            status: 'SOLD' as const,
            saleId,
            ...(warrantyExpiry ? { warrantyExpiry } : {}),
            updatedAt: now,
          }
          await db.imeiUnits.put(soldUnit)
          await db.syncOutbox.add(
            buildSyncOutboxRecord({
              idempotencyKey: createOutboxIdempotencyKey('pos', 'IMEI_UNIT', imei, 'UPDATE', `${saleId}:${now}`),
              entityType: 'IMEI_UNIT',
              entityId: imei,
              operation: 'UPDATE',
              payload: { unit: soldUnit },
              createdAt: now,
            }),
          )

          await writeStockLedgerEntryInTransaction(
            {
              eventId: `sale:${saleId}:${itemId}`,
              variantId: variant.id,
              warehouseId: warehouse.id,
              branchId: branch.id,
              trackingMode: 'IMEI',
              quantityDelta: -1,
              imei,
              unitCost,
              costKnown,
              sourceType: 'SALE',
              referenceId: saleId,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `POS Sale ${receiptNumber}`,
            },
            { auditReason: `POS Sale ${receiptNumber}` },
          )

          if (warrantyMonths > 0 && warrantyExpiry) {
            const warranty: WarrantyRecord = {
              id: createLocalId('war'),
              imei,
              saleId,
              variantId: variant.id,
              ...(input.customerId ? { customerId: input.customerId } : {}),
              ...(input.customerName?.trim() ? { customerName: input.customerName.trim() } : {}),
              ...(input.customerPhone?.trim() ? { customerPhone: input.customerPhone.trim() } : {}),
              branchId: branch.id,
              startDate: now,
              expiryDate: warrantyExpiry,
              repairStatus: 'NONE',
              updatedBy: actor.id,
              createdAt: now,
              updatedAt: now,
            }
            await db.warranties.add(warranty)
            await db.syncOutbox.add(
              buildSyncOutboxRecord({
                idempotencyKey: createOutboxIdempotencyKey('pos', 'WARRANTY', warranty.id, 'CREATE'),
                entityType: 'WARRANTY',
                entityId: warranty.id,
                operation: 'CREATE',
                payload: { warranty },
                createdAt: now,
              }),
            )
          }

          saleItems.push({
            id: itemId,
            saleId,
            variantId: variant.id,
            productName: product.name,
            variantLabel,
            trackingMode: 'IMEI',
            imei,
            ...(unit.secondaryImei ? { secondaryImei: unit.secondaryImei } : {}),
            quantity: 1,
            unitPrice: rawItem.unitPrice,
            unitCost,
            costKnown,
            discountAmount: itemDiscount,
            subtotal: lineSubtotal,
            warrantyMonths,
          })

          subtotalAmount += lineGross
          itemDiscountsTotal += itemDiscount
          totalCost += unitCost
        } else {
          const avgCost = await getVariantWeightedAverageCost(variant.id)
          await writeStockLedgerEntryInTransaction(
            {
              eventId: `sale:${saleId}:${itemId}`,
              variantId: variant.id,
              warehouseId: warehouse.id,
              branchId: branch.id,
              trackingMode: 'QUANTITY',
              quantityDelta: -rawItem.quantity,
              unitCost: avgCost.unitCost,
              costKnown: avgCost.costKnown,
              sourceType: 'SALE',
              referenceId: saleId,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `POS Sale ${receiptNumber}`,
            },
            { auditReason: `POS Sale ${receiptNumber}` },
          )

          saleItems.push({
            id: itemId,
            saleId,
            variantId: variant.id,
            productName: product.name,
            variantLabel,
            trackingMode: 'QUANTITY',
            quantity: rawItem.quantity,
            unitPrice: rawItem.unitPrice,
            unitCost: avgCost.unitCost,
            costKnown: avgCost.costKnown,
            discountAmount: itemDiscount,
            subtotal: lineSubtotal,
          })

          subtotalAmount += lineGross
          itemDiscountsTotal += itemDiscount
          totalCost += avgCost.unitCost * rawItem.quantity
        }
      }

      const totalDiscount = itemDiscountsTotal + orderDiscount
      if (totalDiscount > subtotalAmount) {
        throw new Error('Total discount cannot exceed the sale subtotal.')
      }

      const discountPercent = subtotalAmount > 0 ? (totalDiscount / subtotalAmount) * 100 : 0
      const discountCheck = canApplyDiscountPercent(actor, discountPercent, ownerOverrideActor)
      if (!discountCheck.allowed) {
        throw new Error(discountCheck.reason || 'Discount exceeds your role limit.')
      }

      const totalAmount = subtotalAmount - totalDiscount

      let paidAmount = 0
      for (const p of input.payments) {
        assertWholeMmk(p.amount, 'Payment amount')
        if (p.amount <= 0) throw new Error('Each payment split must be greater than zero.')
        paidAmount += p.amount
      }

      if (paidAmount > totalAmount) {
        throw new Error(`Total payment (${paidAmount.toLocaleString()} MMK) cannot exceed sale total (${totalAmount.toLocaleString()} MMK).`)
      }
      if (paidAmount < totalAmount && !input.allowPartialPayment) {
        throw new Error('Full payment is required unless partial payment is explicitly selected with customer details.')
      }
      if (paidAmount < totalAmount && !input.customerId && !input.customerName?.trim()) {
        throw new Error('Customer name or profile is required for partial/credit sales.')
      }

      const paymentStatus: PaymentStatus =
        paidAmount === totalAmount ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'UNPAID'

      const sale: SaleRecord = {
        id: saleId,
        receiptNumber,
        idempotencyKey,
        branchId: branch.id,
        warehouseId: warehouse.id,
        ...(input.customerId ? { customerId: input.customerId } : {}),
        ...(input.customerName?.trim() ? { customerName: input.customerName.trim() } : {}),
        ...(input.customerPhone?.trim() ? { customerPhone: input.customerPhone.trim() } : {}),
        status: 'COMPLETED',
        paymentStatus,
        subtotalAmount,
        discountAmount: totalDiscount,
        ...(input.discountReason?.trim() ? { discountReason: input.discountReason.trim() } : {}),
        ...(discountCheck.approvedBy ? { discountApprovedBy: discountCheck.approvedBy } : {}),
        totalAmount,
        paidAmount,
        totalCost,
        cashierId: actor.id,
        occurredAt: now,
        createdAt: now,
        updatedAt: now,
      }

      await db.sales.add(sale)
      await db.saleItems.bulkAdd(saleItems)

      for (let i = 0; i < input.payments.length; i++) {
        const p = input.payments[i]!
        const acct = accountByMethod.get(p.method)
        if (!acct) throw new Error(`No ${p.method} account found for ${branch.name}.`)
        await recordPaymentInTransaction({
          idempotencyKey: `sale-pay:${saleId}:${i}`,
          referenceType: 'SALE',
          referenceId: saleId,
          branchId: branch.id,
          accountId: acct.id,
          method: p.method,
          direction: 'IN',
          amount: p.amount,
          referenceNumber: p.referenceNumber,
          note: `Receipt ${receiptNumber}`,
          actorId: actor.id,
          occurredAt: now,
        })
      }

      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'SALE',
          entityId: saleId,
          action: 'CREATE',
          actorId: actor.id,
          deviceId: LOCAL_DEVICE_ID,
          occurredAt: now,
          after: { sale, itemCount: saleItems.length },
          reason: `POS Sale ${receiptNumber}`,
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('pos', 'SALE', saleId, 'CREATE'),
          entityType: 'SALE',
          entityId: saleId,
          operation: 'CREATE',
          payload: { sale, items: saleItems },
          createdAt: now,
        }),
      )

      return { sale, items: saleItems }
    },
  )
}

export async function voidSale(
  saleId: string,
  reason: string,
  actor: UserProfileRecord,
): Promise<SaleRecord> {
  const cleanReason = reason.trim()
  if (!cleanReason) throw new Error('A reason is required to void a sale.')

  return db.transaction(
    'rw',
    [
      db.sales,
      db.saleItems,
      db.imeiUnits,
      db.stockLedger,
      db.payments,
      db.auditLogs,
      db.syncOutbox,
    ],
    async () => {
      const sale = await db.sales.get(saleId)
      if (!sale) throw new Error('Sale not found.')
      assertPermission(actor, 'POS_VOID_SALE', sale.branchId)
      if (sale.status === 'VOIDED') throw new Error('This sale is already voided.')
      if (sale.status === 'RETURNED' || sale.status === 'PARTIAL_RETURN') {
        throw new Error('Cannot void a sale that already has processed returns.')
      }

      const items = await db.saleItems.where('saleId').equals(sale.id).toArray()
      const payments = await db.payments
        .where('referenceId')
        .equals(sale.id)
        .filter((p) => p.referenceType === 'SALE' && !p.isReversal)
        .toArray()

      const now = new Date().toISOString()

      for (const item of items) {
        if (item.trackingMode === 'IMEI' && item.imei) {
          const unit = await db.imeiUnits.get(item.imei)
          if (unit) {
            const { saleId: _oldSaleId, warrantyExpiry: _oldWar, ...rest } = unit
            const restoredUnit = {
              ...rest,
              status: 'IN_STOCK' as const,
              updatedAt: now,
            }
            await db.imeiUnits.put(restoredUnit)
            await db.syncOutbox.add(
              buildSyncOutboxRecord({
                idempotencyKey: createOutboxIdempotencyKey('pos', 'IMEI_UNIT', item.imei, 'UPDATE', `VOID:${sale.id}:${now}`),
                entityType: 'IMEI_UNIT',
                entityId: item.imei,
                operation: 'UPDATE',
                payload: { unit: restoredUnit },
                createdAt: now,
              }),
            )
          }
          await writeStockLedgerEntryInTransaction(
            {
              eventId: `void:${sale.id}:${item.id}`,
              variantId: item.variantId,
              warehouseId: sale.warehouseId,
              branchId: sale.branchId,
              trackingMode: 'IMEI',
              quantityDelta: 1,
              imei: item.imei,
              unitCost: item.unitCost,
              costKnown: item.costKnown,
              sourceType: 'SALE_VOID',
              referenceId: sale.id,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `Void ${sale.receiptNumber}: ${cleanReason}`,
            },
            { auditReason: cleanReason },
          )
        } else {
          await writeStockLedgerEntryInTransaction(
            {
              eventId: `void:${sale.id}:${item.id}`,
              variantId: item.variantId,
              warehouseId: sale.warehouseId,
              branchId: sale.branchId,
              trackingMode: 'QUANTITY',
              quantityDelta: item.quantity,
              unitCost: item.unitCost,
              costKnown: item.costKnown,
              sourceType: 'SALE_VOID',
              referenceId: sale.id,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `Void ${sale.receiptNumber}: ${cleanReason}`,
            },
            { auditReason: cleanReason },
          )
        }
      }

      for (const p of payments) {
        await recordPaymentInTransaction({
          idempotencyKey: `void-pay:${sale.id}:${p.id}`,
          referenceType: 'SALE',
          referenceId: sale.id,
          branchId: p.branchId,
          accountId: p.accountId,
          method: p.method,
          direction: 'OUT',
          amount: p.amount,
          isReversal: true,
          reversedPaymentId: p.id,
          note: `Void ${sale.receiptNumber}: ${cleanReason}`,
          actorId: actor.id,
          occurredAt: now,
        })
      }

      const voidedSale: SaleRecord = {
        ...sale,
        status: 'VOIDED',
        voidedBy: actor.id,
        voidReason: cleanReason,
        voidedAt: now,
        updatedAt: now,
      }
      await db.sales.put(voidedSale)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'SALE',
          entityId: sale.id,
          action: 'VOID',
          actorId: actor.id,
          deviceId: LOCAL_DEVICE_ID,
          occurredAt: now,
          before: { status: sale.status },
          after: { status: 'VOIDED', voidReason: cleanReason },
          reason: cleanReason,
        }),
      )
      const { totalCost: _omittedCost, ...publicVoidedSale } = voidedSale
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('pos', 'SALE', sale.id, 'VOID', now),
          entityType: 'SALE',
          entityId: sale.id,
          operation: 'VOID',
          payload: { sale: publicVoidedSale },
          createdAt: now,
        }),
      )

      return voidedSale
    },
  )
}

export async function recordSaleDueCollection(
  input: {
    saleId: string
    method: PaymentMethod
    amount: number
    referenceNumber?: string
    note?: string
  },
  actor: UserProfileRecord,
): Promise<SaleRecord> {
  assertWholeMmk(input.amount, 'Collection amount')
  if (input.amount <= 0) throw new Error('Collection amount must be greater than zero.')

  return db.transaction('rw', [db.branches, db.sales, db.cashAccounts, db.payments, db.auditLogs, db.syncOutbox], async () => {
    const sale = await db.sales.get(input.saleId)
    if (!sale) throw new Error('Sale not found.')
    assertPermission(actor, 'POS_SELL', sale.branchId)
    if (sale.status === 'VOIDED') throw new Error('Cannot collect payment for a voided sale.')

    const remaining = sale.totalAmount - sale.paidAmount
    if (input.amount > remaining) {
      throw new Error(`Amount exceeds remaining balance of ${remaining.toLocaleString()} MMK.`)
    }

    const branch = await db.branches.get(sale.branchId)
    const accounts = await ensureBranchCashAccountsInTransaction(
      sale.branchId,
      branch?.code ?? 'BR',
      branch?.name ?? 'Branch',
    )
    const acct = accounts.find((a) => a.method === input.method)
    if (!acct) throw new Error(`Account for ${input.method} not found.`)

    const now = new Date().toISOString()
    await recordPaymentInTransaction({
      idempotencyKey: `collect:${sale.id}:${now}:${input.amount}`,
      referenceType: 'CUSTOMER_COLLECTION',
      referenceId: sale.id,
      branchId: sale.branchId,
      accountId: acct.id,
      method: input.method,
      direction: 'IN',
      amount: input.amount,
      referenceNumber: input.referenceNumber,
      note: input.note || `Due collection for ${sale.receiptNumber}`,
      actorId: actor.id,
      occurredAt: now,
    })

    const newPaid = sale.paidAmount + input.amount
    const updated: SaleRecord = {
      ...sale,
      paidAmount: newPaid,
      paymentStatus: newPaid >= sale.totalAmount ? 'PAID' : 'PARTIAL',
      updatedAt: now,
    }
    await db.sales.put(updated)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'SALE',
        entityId: sale.id,
        action: 'UPDATE',
        actorId: actor.id,
        deviceId: LOCAL_DEVICE_ID,
        occurredAt: now,
        before: { paidAmount: sale.paidAmount, paymentStatus: sale.paymentStatus },
        after: { paidAmount: updated.paidAmount, paymentStatus: updated.paymentStatus },
        reason: input.note || `Due collection for ${sale.receiptNumber}`,
      }),
    )
    const { totalCost: _omittedCost, ...publicSaleUpdate } = updated
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('pos', 'SALE', sale.id, 'UPDATE', now),
        entityType: 'SALE',
        entityId: sale.id,
        operation: 'UPDATE',
        payload: { sale: publicSaleUpdate },
        createdAt: now,
      }),
    )
    return updated
  })
}

export async function listSales(branchId?: string): Promise<SaleWithDetails[]> {
  const sales = branchId
    ? await db.sales.where('branchId').equals(branchId).toArray()
    : await db.sales.toArray()
  sales.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))

  const allItems = await db.saleItems.toArray()
  const itemsBySale = new Map<string, SaleItemRecord[]>()
  for (const item of allItems) {
    const arr = itemsBySale.get(item.saleId) ?? []
    arr.push(item)
    itemsBySale.set(item.saleId, arr)
  }

  return sales.map((sale) => ({
    sale,
    items: itemsBySale.get(sale.id) ?? [],
  }))
}
