import { useEffect, useState } from 'react'
import { BarChart3, RefreshCw } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import { formatMmk } from '../../lib/money'
import { getBusinessFinancialReport, type FinancialReportSummary } from './reportsService'

export function ReportsPage() {
  const { branches, t } = useAppContext()
  const [branchId, setBranchId] = useState('')
  const [report, setReport] = useState<FinancialReportSummary | null>(null)
  const [loading, setLoading] = useState(true)

  async function loadReport() {
    setLoading(true)
    try {
      const data = await getBusinessFinancialReport(branchId || undefined)
      setReport(data)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadReport()
  }, [branchId])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Financial & Inventory Reports', 'ဘဏ္ဍာရေးနှင့် စတော့အစီရင်ခံစာများ')}</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">{t('Gross profit uses actual inventory acquisition costs, discounts, returns, and expenses.', 'အမြတ်တွက်ချက်မှုတွင် ဝယ်ဈေးအမှန်၊ လျှော့ဈေး၊ ပြန်အမ်းနှင့် အသုံးစရိတ်များ ပါဝင်သည်။')}</p>
        </div>
        <div className="flex gap-2">
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            <option value="">{t('All Branches (Consolidated)', 'ဆိုင်ခွဲအားလုံး စုစုပေါင်း')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <button type="button" onClick={() => void loadReport()} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> {t('Refresh', 'ပြန်စစ်')}
          </button>
        </div>
      </div>

      {report && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500">{t("Today's Sales / Profit", 'ယနေ့အရောင်း / အမြတ်')}</p>
              <p className="mt-1 text-xl font-extrabold text-slate-950 dark:text-white">{formatMmk(report.todaySales)}</p>
              <p className="mt-1 text-xs font-bold text-emerald-600">{t('Profit', 'အမြတ်')}: {formatMmk(report.todayProfit)}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500">{t('Monthly Sales / Gross Profit', 'လစဉ်အရောင်း / အကြမ်းအမြတ်')}</p>
              <p className="mt-1 text-xl font-extrabold text-slate-950 dark:text-white">{formatMmk(report.monthlySales)}</p>
              <p className="mt-1 text-xs font-bold text-emerald-600">{t('Gross', 'အကြမ်း')}: {formatMmk(report.monthlyGrossProfit)}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500">{t('Monthly Expenses / Net Profit', 'လစဉ်အသုံးစရိတ် / အသားတင်အမြတ်')}</p>
              <p className="mt-1 text-xl font-extrabold text-rose-600">{formatMmk(report.monthlyExpenses)}</p>
              <p className="mt-1 text-xs font-bold text-blue-600">{t('Net Profit', 'အသားတင်')}: {formatMmk(report.monthlyNetProfit)}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500">{t('Inventory Valuation', 'လက်ကျန်ပစ္စည်းတန်ဖိုး')}</p>
              <p className="mt-1 text-xl font-extrabold text-slate-950 dark:text-white">{formatMmk(report.inventoryValuationMmk)}</p>
              <p className="mt-1 text-xs text-slate-400">{report.imeiPhoneCount} IMEI · {report.accessoryStockCount} Accessories</p>
            </div>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><BarChart3 size={16} /> {t('Payment Breakdown & Balances', 'ငွေပေးချေမှုခွဲခြမ်းစိတ်ဖြာချက်')}</h2>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between rounded-xl bg-slate-50 p-3 dark:bg-slate-800"><span>Cash (Monthly In / Current Balance)</span><span className="font-bold">{formatMmk(report.paymentBreakdown.CASH)} / {formatMmk(report.cashBalance)}</span></div>
                <div className="flex justify-between rounded-xl bg-slate-50 p-3 dark:bg-slate-800"><span>KBZPay (Monthly In / Current Balance)</span><span className="font-bold">{formatMmk(report.paymentBreakdown.KBZPAY)} / {formatMmk(report.kbzPayBalance)}</span></div>
                <div className="flex justify-between rounded-xl bg-slate-50 p-3 dark:bg-slate-800"><span>WavePay (Monthly In / Current Balance)</span><span className="font-bold">{formatMmk(report.paymentBreakdown.WAVEPAY)} / {formatMmk(report.wavePayBalance)}</span></div>
                <div className="flex justify-between rounded-xl border border-amber-100 bg-amber-50/60 p-3 text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-200"><span>{t('Customer Receivables (Due)', 'ဖောက်သည်ထံမှ ရရန်ရှိငွေ')}</span><span className="font-bold">{formatMmk(report.outstandingReceivables)}</span></div>
                <div className="flex justify-between rounded-xl border border-rose-100 bg-rose-50/60 p-3 text-rose-900 dark:border-rose-900/40 dark:bg-rose-950/30 dark:text-rose-200"><span>{t('Supplier Payables (Due)', 'ပေးသွင်းသူသို့ ပေးရန်ရှိငွေ')}</span><span className="font-bold">{formatMmk(report.outstandingPayables)}</span></div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Branch Performance (This Month)', 'ဆိုင်ခွဲအလိုက် စွမ်းဆောင်ရည် (ယခုလ)')}</h2>
              {report.branchPerformance.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-400">{t('No shop branches configured.', 'ဆိုင်ခွဲများ မရှိသေးပါ။')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800">
                        <th className="py-2 pr-3">Branch</th>
                        <th className="py-2 pr-3">Sales</th>
                        <th className="py-2 pr-3">Revenue</th>
                        <th className="py-2 pr-3">Gross Profit</th>
                        <th className="py-2">Expenses</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {report.branchPerformance.map((bp) => (
                        <tr key={bp.branchId}>
                          <td className="py-2.5 pr-3 font-bold">{bp.branchName}</td>
                          <td className="py-2.5 pr-3">{bp.salesCount}</td>
                          <td className="py-2.5 pr-3">{formatMmk(bp.revenue)}</td>
                          <td className="py-2.5 pr-3 font-bold text-emerald-600">{formatMmk(bp.grossProfit)}</td>
                          <td className="py-2.5 text-rose-600">{formatMmk(bp.expenses)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
