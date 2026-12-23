import { db } from '../../data/local'
import { getBusinessDateString, getBusinessMonthString } from '../../lib/date'
import { getCashAccountBalances } from '../accounting/accountingService'
import { getVariantWeightedAverageCost, listLowStockAlerts } from '../stock/stockService'

export interface FinancialReportSummary {
  todaySales: number
  todayProfit: number
  monthlySales: number
  monthlyGrossProfit: number
  monthlyExpenses: number
  monthlyNetProfit: number
  cashBalance: number
  kbzPayBalance: number
  wavePayBalance: number
  totalUnitsOnHand: number
  imeiPhoneCount: number
  accessoryStockCount: number
  lowStockAlertCount: number
  pendingTransfersCount: number
  pendingTradeInsCount: number
  pendingReturnsCount: number
  outstandingPayables: number
  outstandingReceivables: number
  inventoryValuationMmk: number
  branchPerformance: Array<{
    branchId: string
    branchName: string
    branchType: string
    salesCount: number
    revenue: number
    grossProfit: number
    expenses: number
  }>
  paymentBreakdown: {
    CASH: number
    KBZPAY: number
    WAVEPAY: number
  }
}

export async function getBusinessFinancialReport(branchId?: string): Promise<FinancialReportSummary> {
  const now = new Date()
  const todayStr = getBusinessDateString(now)
  const monthStr = getBusinessMonthString(now)

  const [
    branches,
    products,
    variants,
    imeiUnits,
    stockLedger,
    sales,
    saleItems,
    returns,
    expenses,
    payments,
    purchases,
    transfers,
    tradeIns,
    accountBalances,
    lowStockAlerts,
  ] = await Promise.all([
    db.branches.where('status').equals('ACTIVE').toArray(),
    db.products.toArray(),
    db.variants.toArray(),
    db.imeiUnits.toArray(),
    db.stockLedger.toArray(),
    branchId ? db.sales.where('branchId').equals(branchId).toArray() : db.sales.toArray(),
    db.saleItems.toArray(),
    branchId ? db.returns.where('branchId').equals(branchId).toArray() : db.returns.toArray(),
    branchId ? db.expenses.where('branchId').equals(branchId).toArray() : db.expenses.toArray(),
    branchId ? db.payments.where('branchId').equals(branchId).toArray() : db.payments.toArray(),
    branchId ? db.purchases.where('branchId').equals(branchId).toArray() : db.purchases.toArray(),
    db.transfers.toArray(),
    db.tradeIns.toArray(),
    getCashAccountBalances(branchId),
    listLowStockAlerts(branchId),
  ])

  const productById = new Map(products.map((p) => [p.id, p]))
  const variantById = new Map(variants.map((v) => [v.id, v]))

  // Refunds & restocked COGS credits per sale (completed returns)
  const saleItemById = new Map(saleItems.map((si) => [si.id, si]))
  const refundBySaleId = new Map<string, number>()
  const restockedCostBySaleId = new Map<string, number>()
  for (const r of returns) {
    if (r.status === 'COMPLETED' && r.returnType === 'REFUND') {
      refundBySaleId.set(r.saleId, (refundBySaleId.get(r.saleId) ?? 0) + r.refundAmount)
    }
    if (r.status === 'COMPLETED' && r.restocked) {
      const si = saleItemById.get(r.saleItemId)
      if (si) {
        restockedCostBySaleId.set(
          r.saleId,
          (restockedCostBySaleId.get(r.saleId) ?? 0) + si.unitCost * r.quantity,
        )
      }
    }
  }

  let todaySales = 0
  let todayProfit = 0
  let monthlySales = 0
  let monthlyGrossProfit = 0
  let outstandingReceivables = 0

  const branchPerfMap = new Map<
    string,
    { branchId: string; branchName: string; branchType: string; salesCount: number; revenue: number; grossProfit: number; expenses: number }
  >()
  for (const b of branches) {
    branchPerfMap.set(b.id, {
      branchId: b.id,
      branchName: b.name,
      branchType: b.type,
      salesCount: 0,
      revenue: 0,
      grossProfit: 0,
      expenses: 0,
    })
  }

  for (const sale of sales) {
    if (sale.status === 'VOIDED') continue
    const refund = refundBySaleId.get(sale.id) ?? 0
    const restockedCostCredit = restockedCostBySaleId.get(sale.id) ?? 0
    const netRevenue = Math.max(0, sale.totalAmount - refund)
    const netCost = Math.max(0, sale.totalCost - restockedCostCredit)
    const grossProfit = netRevenue - netCost
    const saleDate = getBusinessDateString(sale.occurredAt)
    const saleMonth = getBusinessMonthString(sale.occurredAt)

    if (saleDate === todayStr) {
      todaySales += netRevenue
      todayProfit += grossProfit
    }
    if (saleMonth === monthStr) {
      monthlySales += netRevenue
      monthlyGrossProfit += grossProfit
      const bp = branchPerfMap.get(sale.branchId)
      if (bp) {
        bp.salesCount += 1
        bp.revenue += netRevenue
        bp.grossProfit += grossProfit
      }
    }
    if (sale.paymentStatus !== 'PAID') {
      outstandingReceivables += Math.max(0, sale.totalAmount - sale.paidAmount)
    }
  }

  let monthlyExpenses = 0
  for (const exp of expenses) {
    const signed = exp.isReversal ? -exp.amount : exp.amount
    if (getBusinessMonthString(exp.occurredAt) === monthStr) {
      monthlyExpenses += signed
      const bp = branchPerfMap.get(exp.branchId)
      if (bp) bp.expenses += signed
    }
  }

  const paymentBreakdown = { CASH: 0, KBZPAY: 0, WAVEPAY: 0 }
  for (const p of payments) {
    if (getBusinessMonthString(p.occurredAt) !== monthStr) continue
    if (p.direction === 'IN' && !p.isReversal) {
      paymentBreakdown[p.method] += p.amount
    } else if (p.direction === 'OUT' && p.isReversal && p.referenceType === 'SALE') {
      paymentBreakdown[p.method] = Math.max(0, paymentBreakdown[p.method] - p.amount)
    }
  }

  let cashBalance = 0
  let kbzPayBalance = 0
  let wavePayBalance = 0
  for (const acct of accountBalances) {
    if (acct.method === 'CASH') cashBalance += acct.currentBalance
    else if (acct.method === 'KBZPAY') kbzPayBalance += acct.currentBalance
    else if (acct.method === 'WAVEPAY') wavePayBalance += acct.currentBalance
  }

  let outstandingPayables = 0
  for (const po of purchases) {
    if (po.status !== 'CANCELLED' && po.paymentStatus !== 'PAID') {
      outstandingPayables += Math.max(0, po.totalAmount - po.paidAmount)
    }
  }

  // Inventory counts & valuation
  const relevantUnits = imeiUnits.filter(
    (u) => u.status === 'IN_STOCK' && (!branchId || u.branchId === branchId),
  )
  const imeiPhoneCount = relevantUnits.length
  let inventoryValuationMmk = relevantUnits.reduce(
    (sum, u) => sum + (u.acquisitionCostKnown === false ? 0 : u.acquisitionCost),
    0,
  )

  const qtyByVariant = new Map<string, number>()
  for (const entry of stockLedger) {
    if (branchId && entry.branchId !== branchId) continue
    if (entry.trackingMode === 'QUANTITY') {
      qtyByVariant.set(entry.variantId, (qtyByVariant.get(entry.variantId) ?? 0) + entry.quantityDelta)
    }
  }

  let accessoryStockCount = 0
  for (const [variantId, qty] of qtyByVariant.entries()) {
    if (qty <= 0) continue
    const v = variantById.get(variantId)
    const p = v ? productById.get(v.productId) : undefined
    if (p) {
      accessoryStockCount += qty
      const avg = await getVariantWeightedAverageCost(variantId)
      if (avg.costKnown) {
        inventoryValuationMmk += qty * avg.unitCost
      }
    }
  }

  const pendingTransfersCount = transfers.filter(
    (t) => t.status === 'REQUESTED' || t.status === 'APPROVED' || t.status === 'DISPATCHED',
  ).length
  const pendingTradeInsCount = tradeIns.filter(
    (t) => t.status === 'PENDING' || t.status === 'INSPECTING' || t.status === 'APPROVED',
  ).length
  const pendingReturnsCount = returns.filter((r) => r.status === 'PENDING_INSPECTION').length

  return {
    todaySales,
    todayProfit,
    monthlySales,
    monthlyGrossProfit,
    monthlyExpenses,
    monthlyNetProfit: monthlyGrossProfit - monthlyExpenses,
    cashBalance,
    kbzPayBalance,
    wavePayBalance,
    totalUnitsOnHand: imeiPhoneCount + accessoryStockCount,
    imeiPhoneCount,
    accessoryStockCount,
    lowStockAlertCount: lowStockAlerts.length,
    pendingTransfersCount,
    pendingTradeInsCount,
    pendingReturnsCount,
    outstandingPayables,
    outstandingReceivables,
    inventoryValuationMmk,
    branchPerformance: [...branchPerfMap.values()].filter((b) => b.branchType === 'BRANCH'),
    paymentBreakdown,
  }
}
