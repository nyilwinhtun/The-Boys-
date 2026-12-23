import { beforeEach, describe, expect, it } from 'vitest'
import { db, TheBoysLocalDatabase } from '../data/local/db'
import type { UserProfileRecord } from '../data/local/types'
import { createProduct, createVariant, findCatalogueOrImeiByScan } from '../features/inventory/catalogueService'
import {
  adjustQuantityStock,
  getVariantWarehouseBalance,
  registerImeiOpeningStock,
  registerQuantityOpeningStock,
} from '../features/stock/stockService'
import { createLocation } from '../features/warehouse/warehouseService'
import { createSale, recordSaleDueCollection, voidSale } from '../features/pos/posService'
import {
  createPurchaseOrder,
  createSupplier,
  receivePurchaseOrder,
  recordSupplierPayment,
} from '../features/purchases/purchaseService'
import {
  approveTransfer,
  dispatchTransfer,
  receiveTransfer,
  requestTransfer,
} from '../features/transfers/transferService'
import {
  createTradeIn,
  registerApprovedTradeInToStock,
  reviewTradeIn,
} from '../features/tradein/tradeInService'
import { createReturnRequest, inspectAndCompleteReturn } from '../features/returns/returnService'
import {
  closeDailyCashSession,
  getCashAccountBalances,
  recordExpense,
  reverseExpense,
} from '../features/accounting/accountingService'
import { getBusinessFinancialReport } from '../features/reports/reportsService'
import { createLocalBackup, restoreLocalBackup } from '../features/settings/backupService'
import {
  markConflictResolved,
  retryFailedSyncItems,
  runSyncCycle,
  stripImeiUnitCost,
  stripSaleCosts,
  stripStockLedgerCost,
} from '../services/syncEngine'
import { assertPermission } from '../services/permissions'

const ownerUser: UserProfileRecord = {
  id: 'user_owner',
  username: 'owner',
  fullName: 'Owner',
  role: 'OWNER',
  canApproveTradeIn: true,
  canInspectReturn: true,
  canApproveTransfer: true,
  maxDiscountPercent: 100,
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

async function resetDb() {
  await db.open()
  await Promise.all(db.tables.map((t) => t.clear()))
}

describe('The Boys Mobile POS — Core Business & Database Integrity', () => {
  beforeEach(async () => {
    await resetDb()
  })

  it('validates duplicate SKU, duplicate barcode, and duplicate IMEI 1 / IMEI 2', async () => {
    const shopA = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-A',
      name: 'Shop A',
      warehouseCode: 'WH-A',
      warehouseName: 'Shop A Stock',
    })

    const phone = await createProduct({
      sku: 'IPH15-PRO',
      name: 'iPhone 15 Pro',
      category: 'Smartphones',
      brand: 'Apple',
      trackingMode: 'IMEI',
      variant: {
        sku: 'IPH15-PRO-256-BLK',
        barcode: '885000111222',
        model: 'iPhone 15 Pro',
        storage: '256GB',
        color: 'Black',
        costingMethod: 'FIFO',
        retailPrice: 3_500_000,
      },
    })

    const variants = await db.variants.where('productId').equals(phone.id).toArray()
    const variant = variants[0]!

    // Duplicate product SKU fails
    await expect(
      createProduct({
        sku: 'IPH15-PRO',
        name: 'Duplicate',
        category: 'Smartphones',
        trackingMode: 'IMEI',
        variant: { sku: 'OTHER-SKU', costingMethod: 'FIFO', retailPrice: 1000 },
      }),
    ).rejects.toThrow(/already exists/i)

    // Duplicate barcode fails
    await expect(
      createVariant(phone.id, {
        sku: 'IPH15-PRO-512-BLK',
        barcode: '885000111222',
        costingMethod: 'FIFO',
        retailPrice: 4_000_000,
      }),
    ).rejects.toThrow(/barcode/i)

    // Register IMEI 1 + IMEI 2
    await registerImeiOpeningStock({
      branchId: shopA.branch.id,
      warehouseId: shopA.warehouses[0]!.id,
      variantId: variant.id,
      imei: '356789012345671',
      secondaryImei: '356789012345672',
      costKnown: true,
      unitCost: 3_100_000,
    })

    // Duplicate primary or secondary IMEI fails
    await expect(
      registerImeiOpeningStock({
        branchId: shopA.branch.id,
        warehouseId: shopA.warehouses[0]!.id,
        variantId: variant.id,
        imei: '356789012345672',
        costKnown: true,
        unitCost: 3_100_000,
      }),
    ).rejects.toThrow(/already registered/i)

    // Fast scan lookup finds by IMEI 2 or barcode
    const scanImei = await findCatalogueOrImeiByScan('356789012345672')
    expect(scanImei?.type).toBe('IMEI')
    const scanBarcode = await findCatalogueOrImeiByScan('885000111222')
    expect(scanBarcode?.type).toBe('VARIANT')
  })

  it('enforces POS sales, split payments, idempotency, discount limits, and sale voids', async () => {
    const shopA = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-A',
      name: 'Shop A',
      warehouseCode: 'WH-A',
      warehouseName: 'Shop A Stock',
    })
    const whA = shopA.warehouses[0]!

    const phone = await createProduct({
      sku: 'SAM-S24',
      name: 'Galaxy S24',
      category: 'Smartphones',
      trackingMode: 'IMEI',
      variant: { sku: 'S24-256', costingMethod: 'FIFO', retailPrice: 2_500_000 },
    })
    const phoneVar = (await db.variants.where('productId').equals(phone.id).toArray())[0]!

    const caseProd = await createProduct({
      sku: 'CASE-S24',
      name: 'S24 Case',
      category: 'Accessories',
      trackingMode: 'QUANTITY',
      variant: { sku: 'CASE-S24-BLK', costingMethod: 'WEIGHTED_AVERAGE', retailPrice: 30_000, minStockAlert: 2 },
    })
    const caseVar = (await db.variants.where('productId').equals(caseProd.id).toArray())[0]!

    await registerImeiOpeningStock({
      branchId: shopA.branch.id,
      warehouseId: whA.id,
      variantId: phoneVar.id,
      imei: '351111222233334',
      costKnown: true,
      unitCost: 2_100_000,
    })
    await registerQuantityOpeningStock({
      branchId: shopA.branch.id,
      warehouseId: whA.id,
      variantId: caseVar.id,
      quantity: 5,
      costKnown: true,
      unitCost: 15_000,
    })

    const salesStaff: UserProfileRecord = {
      id: 'staff_1',
      username: 'sales1',
      fullName: 'Sales Staff 1',
      role: 'SALES_STAFF',
      branchId: shopA.branch.id,
      maxDiscountPercent: 5,
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    // Discount exceeding 5% by sales staff fails without Owner override
    await expect(
      createSale(
        {
          branchId: shopA.branch.id,
          warehouseId: whA.id,
          items: [{ variantId: phoneVar.id, trackingMode: 'IMEI', imei: '351111222233334', quantity: 1, unitPrice: 2_500_000 }],
          orderDiscountAmount: 250_000, // 10%
          payments: [{ method: 'CASH', amount: 2_250_000 }],
        },
        salesStaff,
      ),
    ).rejects.toThrow(/exceeds your limit/i)

    // Complete sale with split payment (Cash + KBZPay) and idempotency key
    const idemKey = 'pos-sale-idem-001'
    const result = await createSale(
      {
        idempotencyKey: idemKey,
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        customerName: 'Mg Mg',
        items: [
          { variantId: phoneVar.id, trackingMode: 'IMEI', imei: '351111222233334', quantity: 1, unitPrice: 2_500_000 },
          { variantId: caseVar.id, trackingMode: 'QUANTITY', quantity: 2, unitPrice: 30_000 },
        ],
        orderDiscountAmount: 60_000,
        payments: [
          { method: 'CASH', amount: 1_500_000 },
          { method: 'KBZPAY', amount: 1_000_000, referenceNumber: 'KPAY-9988' },
        ],
      },
      salesStaff,
    )

    expect(result.sale.totalAmount).toBe(2_500_000)
    expect(result.sale.paidAmount).toBe(2_500_000)
    expect(result.sale.totalCost).toBe(2_130_000)

    // Retry with same idempotencyKey returns existing sale without deducting stock twice
    const retry = await createSale(
      {
        idempotencyKey: idemKey,
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        items: [
          { variantId: phoneVar.id, trackingMode: 'IMEI', imei: '351111222233334', quantity: 1, unitPrice: 2_500_000 },
        ],
        payments: [{ method: 'CASH', amount: 2_500_000 }],
      },
      salesStaff,
    )
    expect(retry.sale.id).toBe(result.sale.id)
    expect(await getVariantWarehouseBalance(caseVar.id, whA.id)).toBe(3)

    // Cannot sell same IMEI to another customer
    await expect(
      createSale(
        {
          branchId: shopA.branch.id,
          warehouseId: whA.id,
          items: [{ variantId: phoneVar.id, trackingMode: 'IMEI', imei: '351111222233334', quantity: 1, unitPrice: 2_500_000 }],
          payments: [{ method: 'CASH', amount: 2_500_000 }],
        },
        ownerUser,
      ),
    ).rejects.toThrow(/cannot be sold/i)

    // Void sale restores IMEI and accessory stock, and reverses payments
    await voidSale(result.sale.id, 'Customer cancelled', ownerUser)
    const unitAfterVoid = await db.imeiUnits.get('351111222233334')
    expect(unitAfterVoid?.status).toBe('IN_STOCK')
    expect(await getVariantWarehouseBalance(caseVar.id, whA.id)).toBe(5)
  })

  it('enforces purchases receiving, stock transfers (in-transit), trade-in approval, and return inspection', async () => {
    const mainWh = await createLocation({
      type: 'MAIN_WAREHOUSE',
      code: 'MAIN-WH',
      name: 'Main Warehouse',
      warehouseCode: 'WH-MAIN',
      warehouseName: 'Central Store',
    })
    const shopA = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-A',
      name: 'Shop A',
      warehouseCode: 'WH-A',
      warehouseName: 'Shop A Store',
    })

    const prod = await createProduct({
      sku: 'ACC-CHRG',
      name: '20W Charger',
      category: 'Accessories',
      trackingMode: 'QUANTITY',
      variant: { sku: 'CHRG-20W', costingMethod: 'WEIGHTED_AVERAGE', retailPrice: 45_000 },
    })
    const chrgVar = (await db.variants.where('productId').equals(prod.id).toArray())[0]!

    // 1. Purchase order does NOT increase stock until received
    const supplier = await createSupplier({ code: 'SUP-01', name: 'Yangon Mobile Dist' }, ownerUser)
    const { purchase, items: poItems } = await createPurchaseOrder(
      {
        supplierId: supplier.id,
        branchId: mainWh.branch.id,
        warehouseId: mainWh.warehouses[0]!.id,
        items: [{ variantId: chrgVar.id, orderedQty: 10, unitCost: 25_000 }],
      },
      ownerUser,
    )
    expect(await getVariantWarehouseBalance(chrgVar.id, mainWh.warehouses[0]!.id)).toBe(0)

    await receivePurchaseOrder(purchase.id, [{ purchaseItemId: poItems[0]!.id, receiveQty: 10 }], ownerUser)
    expect(await getVariantWarehouseBalance(chrgVar.id, mainWh.warehouses[0]!.id)).toBe(10)

    await recordSupplierPayment({ purchaseId: purchase.id, method: 'KBZPAY', amount: 250_000 }, ownerUser)
    const updatedPo = await db.purchases.get(purchase.id)
    expect(updatedPo?.paymentStatus).toBe('PAID')

    // 2. Transfer: dispatch deducts source, destination stays 0 until received!
    const { transfer, items: trfItems } = await requestTransfer(
      {
        fromBranchId: mainWh.branch.id,
        fromWarehouseId: mainWh.warehouses[0]!.id,
        toBranchId: shopA.branch.id,
        toWarehouseId: shopA.warehouses[0]!.id,
        items: [{ variantId: chrgVar.id, trackingMode: 'QUANTITY', requestedQty: 4 }],
      },
      ownerUser,
    )
    await approveTransfer(transfer.id, ownerUser)
    await dispatchTransfer(transfer.id, ownerUser)

    expect(await getVariantWarehouseBalance(chrgVar.id, mainWh.warehouses[0]!.id)).toBe(6)
    expect(await getVariantWarehouseBalance(chrgVar.id, shopA.warehouses[0]!.id)).toBe(0)

    await receiveTransfer(transfer.id, [{ transferItemId: trfItems[0]!.id, receivedQty: 4 }], ownerUser)
    expect(await getVariantWarehouseBalance(chrgVar.id, shopA.warehouses[0]!.id)).toBe(4)

    // 3. Trade-in workflow: only APPROVED can enter stock
    const phoneProd = await createProduct({
      sku: 'IPH13-USED',
      name: 'iPhone 13 (Used)',
      category: 'Smartphones',
      trackingMode: 'IMEI',
      variant: { sku: 'IPH13-128-USED', costingMethod: 'FIFO', retailPrice: 1_500_000 },
    })
    const phoneVar = (await db.variants.where('productId').equals(phoneProd.id).toArray())[0]!

    const ti = await createTradeIn(
      {
        branchId: shopA.branch.id,
        warehouseId: shopA.warehouses[0]!.id,
        customerName: 'Ko Zaw',
        imei: '359999888877771',
        brand: 'Apple',
        model: 'iPhone 13',
        condition: 'Good - 88% battery',
        estimatedValue: 1_100_000,
      },
      ownerUser,
    )
    await expect(registerApprovedTradeInToStock(ti.id, phoneVar.id, ownerUser)).rejects.toThrow(/APPROVED/i)
    await reviewTradeIn({ tradeInId: ti.id, approved: true, approvedCost: 1_050_000 }, ownerUser)
    await registerApprovedTradeInToStock(ti.id, phoneVar.id, ownerUser)

    const stockedUnit = await db.imeiUnits.get('359999888877771')
    expect(stockedUnit?.status).toBe('IN_STOCK')
    expect(stockedUnit?.acquisitionCost).toBe(1_050_000)

    // 4. Sell & Return with inspection (never auto-restocks without inspection)
    const saleRes = await createSale(
      {
        branchId: shopA.branch.id,
        warehouseId: shopA.warehouses[0]!.id,
        items: [{ variantId: phoneVar.id, trackingMode: 'IMEI', imei: '359999888877771', quantity: 1, unitPrice: 1_500_000 }],
        payments: [{ method: 'CASH', amount: 1_500_000 }],
      },
      ownerUser,
    )
    const ret = await createReturnRequest(
      {
        saleId: saleRes.sale.id,
        saleItemId: saleRes.items[0]!.id,
        quantity: 1,
        returnType: 'REFUND',
        reason: 'Speaker issue',
        refundAmount: 1_500_000,
        refundMethod: 'CASH',
      },
      ownerUser,
    )
    // Still SOLD until inspected
    expect((await db.imeiUnits.get('359999888877771'))?.status).toBe('SOLD')

    await inspectAndCompleteReturn(
      {
        returnId: ret.id,
        approved: true,
        conditionPassed: false,
        restockApproved: false,
        inspectionNotes: 'Speaker defective — move to damaged',
      },
      ownerUser,
    )
    expect((await db.imeiUnits.get('359999888877771'))?.status).toBe('DAMAGED')
  })

  it('calculates accounting, profit, expenses, cash closing, backup/restore on separate DB, and role permissions', async () => {
    const shopB = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-B',
      name: 'Shop B',
      warehouseCode: 'WH-B',
      warehouseName: 'Shop B Store',
    })
    const whB = shopB.warehouses[0]!

    const prod = await createProduct({
      sku: 'EAR-01',
      name: 'Earbuds',
      category: 'Accessories',
      trackingMode: 'QUANTITY',
      variant: { sku: 'EAR-01-WHT', costingMethod: 'WEIGHTED_AVERAGE', retailPrice: 50_000 },
    })
    const v = (await db.variants.where('productId').equals(prod.id).toArray())[0]!

    await registerQuantityOpeningStock({
      branchId: shopB.branch.id,
      warehouseId: whB.id,
      variantId: v.id,
      quantity: 10,
      costKnown: true,
      unitCost: 30_000,
    })

    // Stock adjustment requires reason
    await expect(
      adjustQuantityStock({
        branchId: shopB.branch.id,
        warehouseId: whB.id,
        variantId: v.id,
        quantityDelta: -1,
        reason: '   ',
        actorId: ownerUser.id,
      }),
    ).rejects.toThrow(/reason/i)

    await adjustQuantityStock({
      branchId: shopB.branch.id,
      warehouseId: whB.id,
      variantId: v.id,
      quantityDelta: -1,
      reason: 'Damaged display unit',
      actorId: ownerUser.id,
    })
    expect(await getVariantWarehouseBalance(v.id, whB.id)).toBe(9)

    await createSale(
      {
        branchId: shopB.branch.id,
        warehouseId: whB.id,
        items: [{ variantId: v.id, trackingMode: 'QUANTITY', quantity: 2, unitPrice: 50_000 }],
        payments: [{ method: 'CASH', amount: 100_000 }],
      },
      ownerUser,
    )

    const accounts = await getCashAccountBalances(shopB.branch.id)
    const cashAcct = accounts.find((a) => a.method === 'CASH')!
    expect(cashAcct.currentBalance).toBe(100_000)

    const exp = await recordExpense(
      { branchId: shopB.branch.id, accountId: cashAcct.id, category: 'Utilities', description: 'Electricity', amount: 10_000 },
      ownerUser,
    )
    await reverseExpense(exp.id, 'Entered on wrong branch', ownerUser)

    const report = await getBusinessFinancialReport(shopB.branch.id)
    expect(report.todaySales).toBe(100_000)
    expect(report.todayProfit).toBe(40_000) // 100,000 - (2 * 30,000)
    expect(report.monthlyExpenses).toBe(0) // reversed

    const session = await closeDailyCashSession(
      { branchId: shopB.branch.id, accountId: cashAcct.id, actualClosingBalance: 99_500 },
      ownerUser,
    )
    expect(session.discrepancyAmount).toBe(-500)

    // Role permission enforcement
    const stockStaff: UserProfileRecord = {
      ...ownerUser,
      id: 'stock_1',
      role: 'STOCK_STAFF',
      canApproveTradeIn: false,
      canInspectReturn: false,
      canApproveTransfer: false,
    }
    expect(() => assertPermission(stockStaff, 'POS_SELL')).toThrow(/Permission denied/i)
    expect(() => assertPermission(stockStaff, 'TRADEIN_APPROVE')).toThrow(/Permission denied/i)

    // Sync cycle reports Single-Device Local Mode when Firebase is not configured
    const syncRes = await runSyncCycle()
    expect(syncRes.mode).toBe('SINGLE_DEVICE_LOCAL')

    // Backup & Restore into a separate test database
    const snapshot = await createLocalBackup()
    const testDb = new TheBoysLocalDatabase('the-boys-mobile-restore-test')
    await testDb.open()
    await restoreLocalBackup(snapshot, testDb)
    expect(await testDb.sales.count()).toBe(1)
    expect(await testDb.products.count()).toBe(1)
    await testDb.delete()
  })

  it('enforces branch isolation without branchId, credits restocked return COGS, and protects opening stock', async () => {
    const shopA = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-A',
      name: 'Shop A',
      warehouseCode: 'WH-A',
      warehouseName: 'Shop A Stock',
    })
    const whA = shopA.warehouses[0]!

    const staffNoBranch: UserProfileRecord = {
      ...ownerUser,
      id: 'staff_no_branch',
      role: 'SALES_STAFF',
      canApproveTradeIn: false,
      canInspectReturn: false,
      canApproveTransfer: false,
    }
    expect(() => assertPermission(staffNoBranch, 'POS_SELL', shopA.branch.id)).toThrow(/Permission denied/i)

    const phone = await createProduct({
      sku: 'IPH15-TEST',
      name: 'iPhone 15',
      category: 'Smartphones',
      trackingMode: 'IMEI',
      variant: { sku: 'IPH15-128', costingMethod: 'FIFO', retailPrice: 2_000_000 },
    })
    const phoneVar = (await db.variants.where('productId').equals(phone.id).toArray())[0]!

    await expect(
      registerImeiOpeningStock(
        {
          branchId: shopA.branch.id,
          warehouseId: whA.id,
          variantId: phoneVar.id,
          imei: '359999888877771',
          costKnown: true,
          unitCost: 1_500_000,
        },
        { ...staffNoBranch, branchId: shopA.branch.id },
      ),
    ).rejects.toThrow(/Permission denied/i)

    await registerImeiOpeningStock(
      {
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        variantId: phoneVar.id,
        imei: '359999888877771',
        costKnown: true,
        unitCost: 1_500_000,
      },
      ownerUser,
    )

    const saleRes = await createSale(
      {
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        items: [{ variantId: phoneVar.id, trackingMode: 'IMEI', imei: '359999888877771', quantity: 1, unitPrice: 2_000_000 }],
        payments: [{ method: 'CASH', amount: 2_000_000 }],
      },
      ownerUser,
    )

    const retReq = await createReturnRequest(
      {
        saleId: saleRes.sale.id,
        saleItemId: saleRes.items[0]!.id,
        quantity: 1,
        returnType: 'REFUND',
        reason: 'Customer changed mind',
        refundAmount: 2_000_000,
        refundMethod: 'CASH',
      },
      ownerUser,
    )

    await inspectAndCompleteReturn(
      {
        returnId: retReq.id,
        approved: true,
        conditionPassed: true,
        restockApproved: true,
        inspectionNotes: 'Mint condition',
      },
      ownerUser,
    )

    const report = await getBusinessFinancialReport(shopA.branch.id)
    expect(report.todaySales).toBe(0)
    expect(report.todayProfit).toBe(0)
    expect(report.monthlyGrossProfit).toBe(0)
  })

  it('strips sensitive financial fields for Firestore sync and separates protected financial docs', () => {
    const { publicUnit, financialDoc: imeiFin } = stripImeiUnitCost({
      imei: '356789012345671',
      branchId: 'branch_a',
      variantId: 'var_1',
      status: 'IN_STOCK',
      acquisitionCost: 2_800_000,
      acquisitionCostKnown: true,
    })
    expect(publicUnit).not.toHaveProperty('acquisitionCost')
    expect(publicUnit).not.toHaveProperty('acquisitionCostKnown')
    expect(imeiFin?.acquisitionCost).toBe(2_800_000)

    const { publicPayload, financialDoc: saleFin } = stripSaleCosts({
      sale: {
        id: 'sale_1',
        branchId: 'branch_a',
        totalAmount: 3_200_000,
        discountAmount: 0,
        totalCost: 2_800_000,
      },
      items: [
        {
          id: 'sitem_1',
          variantId: 'var_1',
          imei: '356789012345671',
          quantity: 1,
          unitPrice: 3_200_000,
          unitCost: 2_800_000,
          costKnown: true,
        },
      ],
    })
    expect((publicPayload.sale as Record<string, unknown>)).not.toHaveProperty('totalCost')
    expect(((publicPayload.items as Array<Record<string, unknown>>)[0]!)).not.toHaveProperty('unitCost')
    expect(saleFin?.totalCost).toBe(2_800_000)
    expect(saleFin?.grossProfit).toBe(400_000)

    const { publicPayload: publicLedger, financialDoc: ledgerFin } = stripStockLedgerCost({
      entry: {
        id: 'led_1',
        branchId: 'branch_a',
        variantId: 'var_1',
        quantityDelta: 5,
        unitCost: 15_000,
        costKnown: true,
        occurredAt: '2026-01-01T00:00:00.000Z',
      },
    })
    expect((publicLedger.entry as Record<string, unknown>)).not.toHaveProperty('unitCost')
    expect(ledgerFin?.unitCost).toBe(15_000)
  })

  it('prevents concurrent duplicate IMEI registration, enforces stock adjustment permissions, and queues PO IMEIs to syncOutbox', async () => {
    const shopA = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-A',
      name: 'Shop A',
      warehouseCode: 'WH-A',
      warehouseName: 'Shop A Stock',
    })
    const whA = shopA.warehouses[0]!
    const phone = await createProduct({
      sku: 'PIX-9',
      name: 'Pixel 9',
      category: 'Smartphones',
      trackingMode: 'IMEI',
      variant: { sku: 'PIX-9-128', costingMethod: 'FIFO', retailPrice: 2_200_000 },
    })
    const phoneVar = (await db.variants.where('productId').equals(phone.id).toArray())[0]!
    const acc = await createProduct({
      sku: 'CABLE-C',
      name: 'USB-C Cable',
      category: 'Accessories',
      trackingMode: 'QUANTITY',
      variant: { sku: 'CABLE-C-1M', costingMethod: 'WEIGHTED_AVERAGE', retailPrice: 12_000 },
    })
    const accVar = (await db.variants.where('productId').equals(acc.id).toArray())[0]!

    const salesStaff: UserProfileRecord = {
      id: 'sales_a',
      username: 'sales_a',
      fullName: 'Sales A',
      role: 'SALES_STAFF',
      branchId: shopA.branch.id,
      maxDiscountPercent: 5,
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    // Sales staff cannot adjust stock
    await expect(
      adjustQuantityStock(
        {
          branchId: shopA.branch.id,
          warehouseId: whA.id,
          variantId: accVar.id,
          quantityDelta: 5,
          reason: 'Unauthorized',
          actorId: salesStaff.id,
        },
        salesStaff,
      ),
    ).rejects.toThrow(/Permission denied/i)

    // Concurrent registration of same IMEI: exactly one succeeds, one fails
    const results = await Promise.allSettled([
      registerImeiOpeningStock(
        {
          branchId: shopA.branch.id,
          warehouseId: whA.id,
          variantId: phoneVar.id,
          imei: '358888777766661',
          costKnown: true,
          unitCost: 1_900_000,
        },
        ownerUser,
      ),
      registerImeiOpeningStock(
        {
          branchId: shopA.branch.id,
          warehouseId: whA.id,
          variantId: phoneVar.id,
          imei: '358888777766661',
          costKnown: true,
          unitCost: 1_900_000,
        },
        ownerUser,
      ),
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)

    // Purchase receiving queues IMEI_UNIT CREATE in syncOutbox
    const sup = await createSupplier({ code: 'SUP-2', name: 'Distributor B' }, ownerUser)
    const po = await createPurchaseOrder(
      {
        supplierId: sup.id,
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        items: [{ variantId: phoneVar.id, orderedQty: 1, unitCost: 1_850_000 }],
      },
      ownerUser,
    )
    await receivePurchaseOrder(
      po.purchase.id,
      [{ purchaseItemId: po.items[0]!.id, imeis: [{ imei: '358888777766662' }] }],
      ownerUser,
    )
    const poImeiOutbox = await db.syncOutbox
      .filter((o) => o.entityType === 'IMEI_UNIT' && o.entityId === '358888777766662' && o.operation === 'CREATE')
      .first()
    expect(poImeiOutbox).toBeDefined()
  })

  it('enforces due collection, cumulative refund limits, and offline sync recovery', async () => {
    const shopA = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-A',
      name: 'Shop A',
      warehouseCode: 'WH-A',
      warehouseName: 'Shop A Stock',
    })
    const whA = shopA.warehouses[0]!
    const acc = await createProduct({
      sku: 'EAR-1',
      name: 'Earbuds',
      category: 'Accessories',
      trackingMode: 'QUANTITY',
      variant: { sku: 'EAR-1-WHT', costingMethod: 'WEIGHTED_AVERAGE', retailPrice: 50_000 },
    })
    const accVar = (await db.variants.where('productId').equals(acc.id).toArray())[0]!

    await registerQuantityOpeningStock(
      {
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        variantId: accVar.id,
        quantity: 10,
        costKnown: true,
        unitCost: 30_000,
      },
      ownerUser,
    )

    // Partial payment sale (2 * 50,000 = 100,000; paid 60,000)
    const saleRes = await createSale(
      {
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        customerName: 'Ko Ko',
        items: [{ variantId: accVar.id, trackingMode: 'QUANTITY', quantity: 2, unitPrice: 50_000 }],
        payments: [{ method: 'CASH', amount: 60_000 }],
        allowPartialPayment: true,
      },
      ownerUser,
    )
    expect(saleRes.sale.paymentStatus).toBe('PARTIAL')

    // Over-collection fails
    await expect(
      recordSaleDueCollection({ saleId: saleRes.sale.id, method: 'KBZPAY', amount: 50_000 }, ownerUser),
    ).rejects.toThrow(/exceeds remaining balance/i)

    // Valid due collection completes payment
    const collected = await recordSaleDueCollection(
      { saleId: saleRes.sale.id, method: 'KBZPAY', amount: 40_000 },
      ownerUser,
    )
    expect(collected.paymentStatus).toBe('PAID')
    expect(collected.paidAmount).toBe(100_000)

    // Return 1 unit for 50,000 MMK
    await createReturnRequest(
      {
        saleId: saleRes.sale.id,
        saleItemId: saleRes.items[0]!.id,
        quantity: 1,
        returnType: 'REFUND',
        reason: 'Defective left bud',
        refundAmount: 50_000,
      },
      ownerUser,
    )

    // Attempting to return 2 more units (total 3 > 2 sold) fails
    await expect(
      createReturnRequest(
        {
          saleId: saleRes.sale.id,
          saleItemId: saleRes.items[0]!.id,
          quantity: 2,
          returnType: 'REFUND',
          reason: 'Extra',
          refundAmount: 50_000,
        },
        ownerUser,
      ),
    ).rejects.toThrow(/already returned or pending/i)

    // Offline outbox retry & conflict resolution helpers work cleanly
    const anyOutbox = await db.syncOutbox.toCollection().first()
    expect(anyOutbox).toBeDefined()
    await db.syncOutbox.update(anyOutbox!.id, { status: 'FAILED', lastError: 'Network timeout' })
    const retryRes = await retryFailedSyncItems()
    expect(retryRes.mode).toBe('SINGLE_DEVICE_LOCAL')
    await markConflictResolved(anyOutbox!.id, 'SYNCED')
    const resolved = await db.syncOutbox.get(anyOutbox!.id)
    expect(resolved?.status).toBe('SYNCED')
  })

  it('omits totalCost from SALE UPDATE and VOID syncOutbox payloads so Sales Staff cannot trigger saleFinancials writes', async () => {
    const shopA = await createLocation({
      type: 'BRANCH',
      code: 'SHOP-A',
      name: 'Shop A',
      warehouseCode: 'WH-A',
      warehouseName: 'Shop A Stock',
    })
    const whA = shopA.warehouses[0]!
    const acc = await createProduct({
      sku: 'CASE-1',
      name: 'Phone Case',
      category: 'Accessories',
      trackingMode: 'QUANTITY',
      variant: { sku: 'CASE-1-BLK', costingMethod: 'WEIGHTED_AVERAGE', retailPrice: 30_000 },
    })
    const accVar = (await db.variants.where('productId').equals(acc.id).toArray())[0]!

    const salesStaff: UserProfileRecord = {
      id: 'sales_a',
      username: 'sales_a',
      fullName: 'Sales A',
      role: 'SALES_STAFF',
      branchId: shopA.branch.id,
      maxDiscountPercent: 5,
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    await registerQuantityOpeningStock(
      { branchId: shopA.branch.id, warehouseId: whA.id, variantId: accVar.id, quantity: 5, costKnown: true, unitCost: 15_000 },
      ownerUser,
    )

    const partialSale = await createSale(
      {
        branchId: shopA.branch.id,
        warehouseId: whA.id,
        customerName: 'Credit Buyer',
        items: [{ variantId: accVar.id, trackingMode: 'QUANTITY', quantity: 2, unitPrice: 30_000 }],
        payments: [{ method: 'CASH', amount: 20_000 }],
        allowPartialPayment: true,
      },
      salesStaff,
    )

    await recordSaleDueCollection(
      { saleId: partialSale.sale.id, method: 'CASH', amount: 40_000 },
      salesStaff,
    )

    const saleUpdates = await db.syncOutbox
      .where('entityType')
      .equals('SALE')
      .filter((row) => row.entityId === partialSale.sale.id && row.operation === 'UPDATE')
      .toArray()
    expect(saleUpdates).toHaveLength(1)
    const updateSalePayload = saleUpdates[0]!.payload.sale as Record<string, unknown>
    expect(updateSalePayload.paidAmount).toBe(60_000)
    expect(updateSalePayload.paymentStatus).toBe('PAID')
    expect(updateSalePayload).not.toHaveProperty('totalCost')

    await voidSale(partialSale.sale.id, 'Customer cancelled', ownerUser)
    const saleVoids = await db.syncOutbox
      .where('entityType')
      .equals('SALE')
      .filter((row) => row.entityId === partialSale.sale.id && row.operation === 'VOID')
      .toArray()
    expect(saleVoids).toHaveLength(1)
    const voidSalePayload = saleVoids[0]!.payload.sale as Record<string, unknown>
    expect(voidSalePayload.status).toBe('VOIDED')
    expect(voidSalePayload).not.toHaveProperty('totalCost')
  })
})
