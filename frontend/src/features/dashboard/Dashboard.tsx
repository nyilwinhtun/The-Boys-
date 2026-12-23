import { useEffect, useState } from 'react'
import {
  AlertTriangle, ArrowDownRight, ArrowLeftRight, Boxes, Clock3,
  Package, RefreshCw, ShoppingBag, ShoppingCart, TrendingUp, Truck, Wallet,
} from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import type { PageKey } from '../../app/navigation'
import { formatMmk } from '../../lib/money'
import { hasPermission } from '../../services/permissions'
import { getBusinessFinancialReport, type FinancialReportSummary } from '../reports/reportsService'
import { LocalDatabaseStatus } from '../system/LocalDatabaseStatus'

export function Dashboard({ onNavigate }: { onNavigate: (page: PageKey) => void }) {
  const { actor, outboxCounts, connectivityMode, t } = useAppContext()
  const [report, setReport] = useState<FinancialReportSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const canViewReports = hasPermission(actor, 'REPORTS_VIEW')
  const canViewAccounting = hasPermission(actor, 'ACCOUNTING_VIEW')
  const scopedBranchId = actor && actor.role !== 'OWNER' && actor.role !== 'ACCOUNTANT' ? actor.branchId : undefined

  async function loadSummary() {
    setLoading(true)
    setLoadError('')
    try {
      const data = await getBusinessFinancialReport(scopedBranchId)
      setReport(data)
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Could not load business summary.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadSummary()
  }, [scopedBranchId])

  const quickActions = [
    { title: t('POS & Sales', 'အရောင်းကောင်တာ'), description: t('Scan IMEI or barcode & print receipt', 'IMEI/Barcode စကန်ဖတ်၍ ရောင်းချရန်'), page: 'pos' as PageKey, icon: ShoppingCart },
    { title: t('Stock Register', 'လက်ကျန်စာရင်း'), description: t('Register phone IMEIs & opening stock', 'ဖုန်း IMEI နှင့် လက်ကျန်စာရင်းသွင်းရန်'), page: 'stock' as PageKey, icon: Boxes },
    { title: t('Stock Transfers', 'ပစ္စည်းလွှဲပြောင်းမှု'), description: t('Move stock between Warehouse & Shops', 'ဂိုဒေါင်နှင့် ဆိုင်ခွဲများကြား ပစ္စည်းလွှဲရန်'), page: 'transfers' as PageKey, icon: Truck },
    { title: t('Trade-In', 'ဖုန်းအလဲအထပ်'), description: t('Evaluate & approve used phone trade-ins', 'တစ်ပတ်ရစ်ဖုန်း အလဲအထပ်စစ်ဆေးရန်'), page: 'tradein' as PageKey, icon: ArrowLeftRight },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-700 dark:text-blue-400">{t('Business overview', 'လုပ်ငန်းအကျဉ်းချုပ်')}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 dark:text-white sm:text-3xl">
            {t('Welcome,', 'မင်္ဂလာပါ')} {actor?.fullName ?? 'Owner'}
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {connectivityMode === 'SINGLE_DEVICE_LOCAL'
              ? t('Single-device local mode (IndexedDB).', 'Single-Device Local Mode (ဤစက်ထဲတွင်သာ သိမ်းဆည်းသည်)။')
              : t('Cloud-connected multi-device workspace.', 'Cloud Sync ချိတ်ဆက်ထားသော စနစ်။')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
            <Clock3 size={14} /> {t('Pending sync', 'Sync စောင့်ဆိုင်း')}: {outboxCounts.pending}
          </div>
          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            {t('Refresh', 'ပြန်စစ်')}
          </button>
        </div>
      </div>

      {loadError && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{loadError}</div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">{canViewReports ? t("Today's Sales & Profit", 'ယနေ့အရောင်းနှင့် အမြတ်') : t("Today's Sales", 'ယနေ့အရောင်း')}</span>
            <TrendingUp size={17} className="text-blue-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-950 dark:text-white">{loading ? '…' : formatMmk(report?.todaySales ?? 0)}</p>
          {canViewReports && (
            <p className="mt-1 text-xs font-semibold text-emerald-600">{t('Gross profit', 'အကြမ်းအမြတ်')}: {loading ? '…' : formatMmk(report?.todayProfit ?? 0)}</p>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">{t('Monthly Sales', 'ယခုလအရောင်း')}</span>
            <ShoppingBag size={17} className="text-violet-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-950 dark:text-white">{loading ? '…' : formatMmk(report?.monthlySales ?? 0)}</p>
          {canViewReports && (
            <p className="mt-1 text-xs text-slate-500">{t('Net profit', 'အသားတင်အမြတ်')}: {loading ? '…' : formatMmk(report?.monthlyNetProfit ?? 0)}</p>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">{t('Total Inventory', 'စုစုပေါင်းလက်ကျန်')}</span>
            <Package size={17} className="text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-950 dark:text-white">{loading ? '…' : (report?.totalUnitsOnHand ?? 0).toLocaleString()}</p>
          <p className="mt-1 text-xs text-slate-500">{report?.imeiPhoneCount ?? 0} IMEI · {report?.accessoryStockCount ?? 0} {t('Accessories', 'အပိုပစ္စည်း')}</p>
        </div>

        {canViewAccounting && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">{t('Cash / KPay / Wave', 'ငွေလက်ကျန်များ')}</span>
              <Wallet size={17} className="text-amber-600" />
            </div>
            <p className="mt-2 text-xl font-extrabold text-slate-950 dark:text-white">
              {loading ? '…' : formatMmk((report?.cashBalance ?? 0) + (report?.kbzPayBalance ?? 0) + (report?.wavePayBalance ?? 0))}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              C: {formatMmk(report?.cashBalance ?? 0)} · K: {formatMmk(report?.kbzPayBalance ?? 0)} · W: {formatMmk(report?.wavePayBalance ?? 0)}
            </p>
          </div>
        )}
      </div>

      {/* Operational Alerts */}
      {report && (report.lowStockAlertCount > 0 || report.pendingTransfersCount > 0 || report.pendingTradeInsCount > 0 || report.outstandingReceivables > 0 || report.outstandingPayables > 0) && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <button type="button" onClick={() => onNavigate('stock')} className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-left text-xs text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-200">
            <AlertTriangle size={15} /> <span>{t('Low Stock Alerts', 'လက်ကျန်နည်းပစ္စည်း')}: <strong>{report.lowStockAlertCount}</strong></span>
          </button>
          <button type="button" onClick={() => onNavigate('transfers')} className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-left text-xs text-blue-900 dark:border-blue-900/40 dark:bg-blue-950/30 dark:text-blue-200">
            <Truck size={15} /> <span>{t('Pending Transfers', 'လွှဲပြောင်းဆဲ')}: <strong>{report.pendingTransfersCount}</strong></span>
          </button>
          <button type="button" onClick={() => onNavigate('tradein')} className="flex items-center gap-2 rounded-xl border border-violet-200 bg-violet-50 p-3 text-left text-xs text-violet-900 dark:border-violet-900/40 dark:bg-violet-950/30 dark:text-violet-200">
            <ArrowLeftRight size={15} /> <span>{t('Pending Trade-Ins', 'အလဲအထပ်စောင့်ဆိုင်း')}: <strong>{report.pendingTradeInsCount}</strong></span>
          </button>
          <button type="button" onClick={() => onNavigate('customers')} className="rounded-xl border border-slate-200 bg-white p-3 text-left text-xs dark:border-slate-800 dark:bg-slate-900">
            {t('Receivables', 'ရရန်ရှိ')}: <strong>{formatMmk(report.outstandingReceivables)}</strong>
          </button>
          <button type="button" onClick={() => onNavigate('purchases')} className="rounded-xl border border-slate-200 bg-white p-3 text-left text-xs dark:border-slate-800 dark:bg-slate-900">
            {t('Payables', 'ပေးရန်ရှိ')}: <strong>{formatMmk(report.outstandingPayables)}</strong>
          </button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-12">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-950 dark:text-white">{t('Quick Actions', 'အမြန်လုပ်ဆောင်ရန်')}</h2>
              <p className="text-xs text-slate-500">{t('Jump directly to daily shop operations.', 'နေ့စဉ်ဆိုင်လုပ်ငန်းများသို့ တိုက်ရိုက်သွားပါ။')}</p>
            </div>
            <ShoppingBag size={18} className="text-slate-400" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {quickActions.map((action) => {
              const Icon = action.icon
              return (
                <button
                  key={action.page}
                  onClick={() => onNavigate(action.page)}
                  className="group flex items-start gap-3 rounded-xl border border-slate-200/80 p-3.5 text-left transition hover:border-blue-300 hover:bg-blue-50/40 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-950 text-white transition group-hover:bg-blue-700 dark:bg-blue-600">
                    <Icon size={17} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-slate-900 dark:text-white">{action.title}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{action.description}</p>
                  </div>
                  <ArrowDownRight size={15} className="mt-0.5 -rotate-90 text-slate-300 transition group-hover:text-blue-600" />
                </button>
              )
            })}
          </div>
        </section>

        <div className="lg:col-span-5">
          <LocalDatabaseStatus />
        </div>
      </div>
    </div>
  )
}
