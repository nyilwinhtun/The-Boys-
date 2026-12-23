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
  PaymentMethod,
  PaymentStatus,
  PurchaseItemRecord,
  PurchaseRecord,
  PurchaseStatus,
  SupplierRecord,
  UserProfileRecord,
} from '../../data/local/types'
import { getBusinessDateString } from '../../lib/date'
import { assertWholeMmk } from '../../lib/money'
import { assertPermission } from '../../services/permissions'
import {
  ensureBranchCashAccountsInTransaction,
  recordPaymentInTransaction,
} from '../accounting/accountingService'
import { getVariantWarehouseBalance } from '../stock/stockService'

export async function createSupplier(
  input: { code: string; name: string; phone?: string; address?: string; notes?: string },
  actor: UserProfileRecord,
): Promise<SupplierRecord> {
  assertPermission(actor, 'PURCHASE_MANAGE')
  const code = input.code.trim().toUpperCase().replace(/\s+/g, '-')
  const name = input.name.trim()
  if (!code || !name) throw new Error('Supplier code and name are required.')

  const now = new Date().toISOString()
  const supplier: SupplierRecord = {
    id: createLocalId('sup'),
    code,
    name,
    ...(input.phone?.trim() ? { phone: input.phone.trim() } : {}),
    ...(input.address?.trim() ? { address: input.address.trim() } : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  }

  await db.transaction('rw', db.suppliers, db.auditLogs, db.syncOutbox, async () => {
    const dup = await db.suppliers.where('code').equals(code).first()
    if (dup) throw new Error(`Supplier code ${code} already exists.`)
    await db.suppliers.add(supplier)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'SUPPLIER',
        entityId: supplier.id,
        action: 'CREATE',
        actorId: actor.id,
        occurredAt: now,
        after: { ...supplier },
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('sup', 'SUPPLIER', supplier.id, 'CREATE'),
        entityType: 'SUPPLIER',
        entityId: supplier.id,
        operation: 'CREATE',
        payload: { supplier },
        createdAt: now,
      }),
    )
  })
  return supplier
}

export async function listSuppliers(): Promise<SupplierRecord[]> {
  const rows = await db.suppliers.where('status').equals('ACTIVE').toArray()
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}

export interface PurchaseOrderItemInput {
  variantId: string
  orderedQty: number
  unitCost: number
}

export interface CreatePurchaseOrderInput {
  supplierId: string
  branchId: string
  warehouseId: string
  items: PurchaseOrderItemInput[]
  notes?: string
  initialPayment?: { method: PaymentMethod; amount: number; referenceNumber?: string }
}

/** Creates a purchase order in ORDERED state. Stock only increases on valid receiving! */
export async function createPurchaseOrder(
  input: CreatePurchaseOrderInput,
  actor: UserProfileRecord,
): Promise<{ purchase: PurchaseRecord; items: PurchaseItemRecord[] }> {
  assertPermission(actor, 'PURCHASE_MANAGE', input.branchId)
  if (!input.items.length) throw new Error('Add at least one item to the purchase order.')

  return db.transaction(
    'rw',
    [db.suppliers, db.branches, db.warehouses, db.products, db.variants, db.purchases, db.purchaseItems, db.cashAccounts, db.payments, db.auditLogs, db.syncOutbox],
    async () => {
      const [supplier, branch, warehouse] = await Promise.all([
        db.suppliers.get(input.supplierId),
        db.branches.get(input.branchId),
        db.warehouses.get(input.warehouseId),
      ])
      if (!supplier || supplier.status !== 'ACTIVE') throw new Error('Active supplier is required.')
      if (!branch || branch.status !== 'ACTIVE') throw new Error('Active branch is required.')
      if (!warehouse || warehouse.status !== 'ACTIVE' || warehouse.branchId !== branch.id) {
        throw new Error('Active warehouse belonging to the selected branch is required.')
      }

      const now = new Date().toISOString()
      const purchaseId = createLocalId('po')
      const purchaseNumber = `PO-${getBusinessDateString(now).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`

      const poItems: PurchaseItemRecord[] = []
      let totalAmount = 0

      for (const row of input.items) {
        if (!Number.isInteger(row.orderedQty) || row.orderedQty <= 0) {
          throw new Error('Ordered quantity must be a whole number greater than zero.')
        }
        assertWholeMmk(row.unitCost, 'Unit cost')
        const variant = await db.variants.get(row.variantId)
        if (!variant || variant.status !== 'ACTIVE') throw new Error('Active variant is required.')
        const product = await db.products.get(variant.productId)
        if (!product || product.status !== 'ACTIVE') throw new Error('Active product is required.')

        const subtotal = row.orderedQty * row.unitCost
        totalAmount += subtotal
        poItems.push({
          id: createLocalId('poi'),
          purchaseId,
          variantId: variant.id,
          trackingMode: product.trackingMode,
          orderedQty: row.orderedQty,
          receivedQty: 0,
          unitCost: row.unitCost,
          subtotal,
        })
      }

      let paidAmount = 0
      if (input.initialPayment && input.initialPayment.amount > 0) {
        assertPermission(actor, 'SUPPLIER_PAYMENT', branch.id)
        assertWholeMmk(input.initialPayment.amount, 'Supplier payment')
        if (input.initialPayment.amount > totalAmount) {
          throw new Error('Initial payment cannot exceed purchase total.')
        }
        paidAmount = input.initialPayment.amount
      }

      const paymentStatus: PaymentStatus =
        paidAmount >= totalAmount ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'UNPAID'

      const purchase: PurchaseRecord = {
        id: purchaseId,
        purchaseNumber,
        supplierId: supplier.id,
        branchId: branch.id,
        warehouseId: warehouse.id,
        status: 'ORDERED',
        paymentStatus,
        totalAmount,
        paidAmount,
        ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
        occurredAt: now,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      }

      await db.purchases.add(purchase)
      await db.purchaseItems.bulkAdd(poItems)

      if (paidAmount > 0 && input.initialPayment) {
        const accounts = await ensureBranchCashAccountsInTransaction(branch.id, branch.code, branch.name)
        const acct = accounts.find((a) => a.method === input.initialPayment!.method)
        if (!acct) throw new Error(`Account for ${input.initialPayment.method} not found.`)
        await recordPaymentInTransaction({
          idempotencyKey: `po-init-pay:${purchaseId}`,
          referenceType: 'PURCHASE',
          referenceId: purchaseId,
          branchId: branch.id,
          accountId: acct.id,
          method: input.initialPayment.method,
          direction: 'OUT',
          amount: paidAmount,
          referenceNumber: input.initialPayment.referenceNumber,
          note: `Supplier payment for ${purchaseNumber}`,
          actorId: actor.id,
          occurredAt: now,
        })
      }

      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'PURCHASE',
          entityId: purchaseId,
          action: 'CREATE',
          actorId: actor.id,
          occurredAt: now,
          after: { purchase, items: poItems },
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('po', 'PURCHASE', purchaseId, 'CREATE'),
          entityType: 'PURCHASE',
          entityId: purchaseId,
          operation: 'CREATE',
          payload: { purchase, items: poItems },
          createdAt: now,
        }),
      )

      return { purchase, items: poItems }
    },
  )
}

export interface ReceivePurchaseLineInput {
  purchaseItemId: string
  /** For QUANTITY items */
  receiveQty?: number
  /** For IMEI items */
  imeis?: Array<{ imei: string; secondaryImei?: string }>
}

export async function receivePurchaseOrder(
  purchaseId: string,
  lines: ReceivePurchaseLineInput[],
  actor: UserProfileRecord,
): Promise<PurchaseRecord> {
  if (!lines.length) throw new Error('Provide at least one item to receive.')

  return db.transaction(
    'rw',
    [
      db.purchases,
      db.purchaseItems,
      db.imeiUnits,
      db.imeiRegistry,
      db.stockLedger,
      db.auditLogs,
      db.syncOutbox,
    ],
    async () => {
      const purchase = await db.purchases.get(purchaseId)
      if (!purchase) throw new Error('Purchase order not found.')
      assertPermission(actor, 'PURCHASE_MANAGE', purchase.branchId)
      if (purchase.status === 'CANCELLED' || purchase.status === 'RETURNED' || purchase.status === 'RECEIVED') {
        throw new Error(`Purchase ${purchase.purchaseNumber} cannot receive stock in status ${purchase.status}.`)
      }

      const poItems = await db.purchaseItems.where('purchaseId').equals(purchase.id).toArray()
      const itemMap = new Map(poItems.map((i) => [i.id, i]))
      const now = new Date().toISOString()

      for (const line of lines) {
        const poItem = itemMap.get(line.purchaseItemId)
        if (!poItem) throw new Error('Purchase item not found.')
        const remaining = poItem.orderedQty - poItem.receivedQty

        if (poItem.trackingMode === 'IMEI') {
          const imeiInputs = line.imeis ?? []
          if (!imeiInputs.length) throw new Error('IMEI numbers are required to receive phone stock.')
          if (imeiInputs.length > remaining) {
            throw new Error(`Cannot receive ${imeiInputs.length} phones; only ${remaining} remaining on order.`)
          }

          const newReceivedImeis = [...(poItem.receivedImeis ?? [])]
          for (const raw of imeiInputs) {
            const imei = raw.imei.replace(/\D/g, '')
            const secondaryImei = raw.secondaryImei ? raw.secondaryImei.replace(/\D/g, '') : undefined
            if (!/^\d{15}$/.test(imei)) throw new Error(`Invalid 15-digit IMEI: ${raw.imei}`)
            if (secondaryImei && !/^\d{15}$/.test(secondaryImei)) {
              throw new Error(`Invalid 15-digit IMEI 2: ${raw.secondaryImei}`)
            }
            if (secondaryImei && secondaryImei === imei) {
              throw new Error('IMEI 1 and IMEI 2 must be different.')
            }

            const [dup1, dup2, reg1, reg2] = await Promise.all([
              db.imeiUnits.get(imei),
              secondaryImei ? db.imeiUnits.get(secondaryImei) : Promise.resolve(undefined),
              db.imeiRegistry.get(imei),
              secondaryImei ? db.imeiRegistry.get(secondaryImei) : Promise.resolve(undefined),
            ])
            if (dup1 || reg1) throw new Error(`IMEI ${imei} is already registered.`)
            if (secondaryImei && (dup2 || reg2)) throw new Error(`IMEI 2 ${secondaryImei} is already registered.`)

            const unit: ImeiUnitRecord = {
              imei,
              ...(secondaryImei ? { secondaryImei } : {}),
              variantId: poItem.variantId,
              status: 'IN_STOCK',
              warehouseId: purchase.warehouseId,
              branchId: purchase.branchId,
              acquisitionCost: poItem.unitCost,
              acquisitionCostKnown: true,
              currency: 'MMK',
              sourceType: 'GOODS_RECEIPT',
              purchaseId: purchase.id,
              createdAt: now,
              updatedAt: now,
            }
            const primaryReg: ImeiRegistryRecord = {
              imei,
              unitImei: imei,
              role: 'PRIMARY',
              registeredAt: now,
            }
            const secondaryReg: ImeiRegistryRecord | undefined = secondaryImei
              ? {
                  imei: secondaryImei,
                  unitImei: imei,
                  role: 'SECONDARY',
                  registeredAt: now,
                }
              : undefined
            await db.imeiUnits.add(unit)
            await db.imeiRegistry.add(primaryReg)
            if (secondaryReg) {
              await db.imeiRegistry.add(secondaryReg)
            }
            await db.syncOutbox.add(
              buildSyncOutboxRecord({
                idempotencyKey: createOutboxIdempotencyKey('po', 'IMEI_UNIT', imei, 'CREATE'),
                entityType: 'IMEI_UNIT',
                entityId: imei,
                operation: 'CREATE',
                payload: {
                  unit,
                  primaryRegistry: primaryReg,
                  ...(secondaryReg ? { secondaryRegistry: secondaryReg } : {}),
                },
                createdAt: now,
              }),
            )
            await writeStockLedgerEntryInTransaction(
              {
                eventId: `po-recv:${purchase.id}:${imei}`,
                variantId: poItem.variantId,
                warehouseId: purchase.warehouseId,
                branchId: purchase.branchId,
                trackingMode: 'IMEI',
                quantityDelta: 1,
                imei,
                unitCost: poItem.unitCost,
                costKnown: true,
                sourceType: 'GOODS_RECEIPT',
                referenceId: purchase.id,
                occurredAt: now,
                actorId: actor.id,
                deviceId: LOCAL_DEVICE_ID,
                note: `Received on ${purchase.purchaseNumber}`,
              },
              { auditReason: `Goods receipt ${purchase.purchaseNumber}` },
            )
            newReceivedImeis.push(imei)
          }

          poItem.receivedQty += imeiInputs.length
          poItem.receivedImeis = newReceivedImeis
          await db.purchaseItems.put(poItem)
        } else {
          const qty = line.receiveQty ?? 0
          if (!Number.isInteger(qty) || qty <= 0) {
            throw new Error('Receive quantity must be a whole number greater than zero.')
          }
          if (qty > remaining) {
            throw new Error(`Cannot receive ${qty}; only ${remaining} remaining on order.`)
          }
          await writeStockLedgerEntryInTransaction(
            {
              eventId: `po-recv:${purchase.id}:${poItem.id}:${poItem.receivedQty + qty}`,
              variantId: poItem.variantId,
              warehouseId: purchase.warehouseId,
              branchId: purchase.branchId,
              trackingMode: 'QUANTITY',
              quantityDelta: qty,
              unitCost: poItem.unitCost,
              costKnown: true,
              sourceType: 'GOODS_RECEIPT',
              referenceId: purchase.id,
              occurredAt: now,
              actorId: actor.id,
              deviceId: LOCAL_DEVICE_ID,
              note: `Received on ${purchase.purchaseNumber}`,
            },
            { auditReason: `Goods receipt ${purchase.purchaseNumber}` },
          )
          poItem.receivedQty += qty
          await db.purchaseItems.put(poItem)
        }
      }

      const allReceived = poItems.every((i) => i.receivedQty >= i.orderedQty)
      const anyReceived = poItems.some((i) => i.receivedQty > 0)
      const nextStatus: PurchaseStatus = allReceived
        ? 'RECEIVED'
        : anyReceived
          ? 'PARTIAL_RECEIVED'
          : purchase.status

      const updated: PurchaseRecord = {
        ...purchase,
        status: nextStatus,
        updatedAt: now,
      }
      await db.purchases.put(updated)
      await db.auditLogs.add(
        buildAuditLogRecord({
          entityType: 'PURCHASE',
          entityId: purchase.id,
          action: 'UPDATE',
          actorId: actor.id,
          occurredAt: now,
          before: { status: purchase.status },
          after: { status: nextStatus },
          reason: 'Goods received',
        }),
      )
      await db.syncOutbox.add(
        buildSyncOutboxRecord({
          idempotencyKey: createOutboxIdempotencyKey('po', 'PURCHASE', purchase.id, 'UPDATE', now),
          entityType: 'PURCHASE',
          entityId: purchase.id,
          operation: 'UPDATE',
          payload: { purchase: updated, items: poItems },
          createdAt: now,
        }),
      )
      return updated
    },
  )
}

export async function recordSupplierPayment(
  input: {
    purchaseId: string
    method: PaymentMethod
    amount: number
    referenceNumber?: string
    note?: string
  },
  actor: UserProfileRecord,
): Promise<PurchaseRecord> {
  assertWholeMmk(input.amount, 'Payment amount')
  if (input.amount <= 0) throw new Error('Payment amount must be greater than zero.')

  return db.transaction('rw', [db.purchases, db.branches, db.cashAccounts, db.payments, db.auditLogs, db.syncOutbox], async () => {
    const purchase = await db.purchases.get(input.purchaseId)
    if (!purchase) throw new Error('Purchase order not found.')
    assertPermission(actor, 'SUPPLIER_PAYMENT', purchase.branchId)

    const remaining = purchase.totalAmount - purchase.paidAmount
    if (input.amount > remaining) {
      throw new Error(`Amount exceeds remaining supplier balance of ${remaining.toLocaleString()} MMK.`)
    }

    const branch = await db.branches.get(purchase.branchId)
    const accounts = await ensureBranchCashAccountsInTransaction(
      purchase.branchId,
      branch?.code ?? 'BR',
      branch?.name ?? 'Branch',
    )
    const acct = accounts.find((a) => a.method === input.method)
    if (!acct) throw new Error(`Account for ${input.method} not found.`)

    const now = new Date().toISOString()
    await recordPaymentInTransaction({
      idempotencyKey: `po-pay:${purchase.id}:${now}:${input.amount}`,
      referenceType: 'PURCHASE',
      referenceId: purchase.id,
      branchId: purchase.branchId,
      accountId: acct.id,
      method: input.method,
      direction: 'OUT',
      amount: input.amount,
      referenceNumber: input.referenceNumber,
      note: input.note || `Supplier payment for ${purchase.purchaseNumber}`,
      actorId: actor.id,
      occurredAt: now,
    })

    const newPaid = purchase.paidAmount + input.amount
    const updated: PurchaseRecord = {
      ...purchase,
      paidAmount: newPaid,
      paymentStatus: newPaid >= purchase.totalAmount ? 'PAID' : 'PARTIAL',
      updatedAt: now,
    }
    await db.purchases.put(updated)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'PURCHASE',
        entityId: purchase.id,
        action: 'UPDATE',
        actorId: actor.id,
        occurredAt: now,
        before: { paidAmount: purchase.paidAmount, paymentStatus: purchase.paymentStatus },
        after: { paidAmount: updated.paidAmount, paymentStatus: updated.paymentStatus },
        reason: input.note || `Supplier payment for ${purchase.purchaseNumber}`,
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('po', 'PURCHASE', purchase.id, 'UPDATE', `PAY:${now}`),
        entityType: 'PURCHASE',
        entityId: purchase.id,
        operation: 'UPDATE',
        payload: { purchase: updated },
        createdAt: now,
      }),
    )
    return updated
  })
}

export async function returnQuantityPurchaseStock(
  input: { purchaseId: string; purchaseItemId: string; returnQty: number; reason: string },
  actor: UserProfileRecord,
): Promise<void> {
  if (!Number.isInteger(input.returnQty) || input.returnQty <= 0) {
    throw new Error('Return quantity must be a whole number greater than zero.')
  }
  if (!input.reason.trim()) throw new Error('Return reason is required.')

  await db.transaction(
    'rw',
    [db.purchases, db.purchaseItems, db.stockLedger, db.auditLogs, db.syncOutbox],
    async () => {
      const purchase = await db.purchases.get(input.purchaseId)
      if (!purchase) throw new Error('Purchase order not found.')
      assertPermission(actor, 'PURCHASE_MANAGE', purchase.branchId)
      const poItem = await db.purchaseItems.get(input.purchaseItemId)
      if (!poItem || poItem.purchaseId !== purchase.id) throw new Error('Purchase item not found.')
      if (poItem.trackingMode !== 'QUANTITY') throw new Error('Use IMEI return for serialized items.')
      if (input.returnQty > poItem.receivedQty) {
        throw new Error('Cannot return more than received quantity.')
      }
      const onHand = await getVariantWarehouseBalance(poItem.variantId, purchase.warehouseId)
      if (onHand < input.returnQty) {
        throw new Error(`Insufficient warehouse stock (${onHand}) to return ${input.returnQty}.`)
      }

      const now = new Date().toISOString()
      await writeStockLedgerEntryInTransaction(
        {
          eventId: `po-ret:${purchase.id}:${poItem.id}:${now}`,
          variantId: poItem.variantId,
          warehouseId: purchase.warehouseId,
          branchId: purchase.branchId,
          trackingMode: 'QUANTITY',
          quantityDelta: -input.returnQty,
          unitCost: poItem.unitCost,
          costKnown: true,
          sourceType: 'PURCHASE_RETURN',
          referenceId: purchase.id,
          occurredAt: now,
          actorId: actor.id,
          deviceId: LOCAL_DEVICE_ID,
          note: input.reason.trim(),
        },
        { auditReason: input.reason.trim() },
      )
      await db.purchases.put({ ...purchase, status: 'RETURNED', updatedAt: now })
    },
  )
}

export async function listPurchases(branchId?: string): Promise<Array<{ purchase: PurchaseRecord; items: PurchaseItemRecord[] }>> {
  const purchases = branchId
    ? await db.purchases.where('branchId').equals(branchId).toArray()
    : await db.purchases.toArray()
  purchases.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
  const allItems = await db.purchaseItems.toArray()
  const byPo = new Map<string, PurchaseItemRecord[]>()
  for (const item of allItems) {
    const arr = byPo.get(item.purchaseId) ?? []
    arr.push(item)
    byPo.set(item.purchaseId, arr)
  }
  return purchases.map((purchase) => ({ purchase, items: byPo.get(purchase.id) ?? [] }))
}
