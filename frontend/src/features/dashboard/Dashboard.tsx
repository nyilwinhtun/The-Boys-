import { useEffect, useState } from 'react'
import {
  ArrowDownRight, Boxes, Clock3, Package, Plus, RefreshCw,
  Settings, ShoppingBag, Store, Warehouse,
} from 'lucide-react'
import type { PageKey } from '../../app/navigation'
import { db } from '../../data/local'
import { LocalDatabaseStatus } from '../system/LocalDatabaseStatus'

interface DashboardStats {
  totalUnitsOnHand: number
  imeiInStock: number
  ledgerEntryCount: number
  activeProducts: number
  activeVariants: number
  activeBranches: number
  activeWarehouses: number
  pendingSyncCount: number
}

const initialStats: DashboardStats = {
  totalUnitsOnHand: 0,
  imeiInStock: 0,
  ledgerEntryCount: 0,
  activeProducts: 0,
  activeVariants: 0,
  activeBranches: 0,
  activeWarehouses: 0,
  pendingSyncCount: 0,
}

interface QuickActionItem {
  title: string
  description: string
  page: PageKey
  icon: typeof Plus
}

const quickActions: QuickActionItem[] = [
  { title: 'Product catalogue', description: 'Add or edit products, variants & SKUs', page: 'inventory', icon: Plus },
  { title: 'Register opening stock', description: 'Record phone IMEIs & opening counts', page: 'stock', icon: Boxes },
  { title: 'Warehouse & shops', description: 'Configure branches & stock locations', page: 'warehouse', icon: Warehouse },
  { title: 'Backup & settings', description: 'Export local backups & manage shops', page: 'settings', icon: Settings },
]

export function Dashboard({ onNavigate }: { onNavigate: (page: PageKey) => void }) {
  const [stats, setStats] = useState<DashboardStats>(initialStats)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  async function loadSummary() {
    setLoading(true)
    setLoadError('')
    try {
      const [
        activeProducts,
        activeVariants,
        activeBranches,
        activeWarehouses,
        imeiInStock,
        ledgerEntries,
        pendingSyncCount,
      ] = await Promise.all([
        db.products.where('status').equals('ACTIVE').count(),
        db.variants.where('status').equals('ACTIVE').count(),
        db.branches.where('status').equals('ACTIVE').count(),
        db.warehouses.where('status').equals('ACTIVE').count(),
        db.imeiUnits.where('status').equals('IN_STOCK').count(),
        db.stockLedger.toArray(),
        db.syncOutbox.where('status').equals('PENDING').count(),
      ])

      const totalUnitsOnHand = ledgerEntries.reduce((sum, entry) => sum + entry.quantityDelta, 0)
      setStats({
        totalUnitsOnHand,
        imeiInStock,
        ledgerEntryCount: ledgerEntries.length,
        activeProducts,
        activeVariants,
        activeBranches,
        activeWarehouses,
        pendingSyncCount,
      })
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Could not load local summary counts.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadSummary()
  }, [])

  const metrics = [
    {
      label: 'Items in stock',
      value: loading ? '…' : stats.totalUnitsOnHand.toLocaleString(),
      note: loading
        ? 'Reading stock ledger…'
        : `${stats.imeiInStock.toLocaleString()} IMEI units · ${stats.ledgerEntryCount.toLocaleString()} ledger entries`,
      icon: Boxes,
      tone: 'bg-violet-50 text-violet-700',
    },
    {
      label: 'Active products',
      value: loading ? '…' : stats.activeProducts.toLocaleString(),
      note: loading ? 'Reading catalogue…' : `${stats.activeVariants.toLocaleString()} active variants in catalogue`,
      icon: Package,
      tone: 'bg-blue-50 text-blue-700',
    },
    {
      label: 'Shop locations',
      value: loading ? '…' : stats.activeBranches.toLocaleString(),
      note: loading ? 'Reading locations…' : `${stats.activeWarehouses.toLocaleString()} active warehouses configured`,
      icon: Store,
      tone: 'bg-emerald-50 text-emerald-700',
    },
    {
      label: 'Pending sync',
      value: loading ? '…' : stats.pendingSyncCount.toLocaleString(),
      note: 'Queued locally for future cloud sync',
      icon: RefreshCw,
      tone: 'bg-amber-50 text-amber-700',
    },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-700">Business overview</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Good day, Owner</h1>
          <p className="mt-1 text-sm text-slate-500">Live local summary from this device&apos;s IndexedDB workspace.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600">
            <Clock3 size={14} /> Local device data
          </div>
          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {loadError && (
        <div role="alert" className="rounded-xl border border-rose-100 bg-rose-50 p-3 text-xs text-rose-700">
          {loadError}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => {
          const Icon = metric.icon
          return (
            <article key={metric.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm shadow-slate-200/40 sm:p-5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-500">{metric.label}</span>
                <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${metric.tone}`}>
                  <Icon size={18} />
                </span>
              </div>
              <div className="mt-4 text-3xl font-bold tabular-nums tracking-tight text-slate-900">{metric.value}</div>
              <p className="mt-1 text-[11px] leading-5 text-slate-400">{metric.note}</p>
            </article>
          )
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm shadow-slate-200/40">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-bold text-slate-900">Sales overview</h2>
              <p className="mt-1 text-xs text-slate-500">Sales charts will appear once the POS and invoicing modules are connected.</p>
            </div>
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">POS pending</span>
          </div>
          <div className="mt-6 flex h-52 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-5 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-slate-400 shadow-sm"><ShoppingBag size={21} /></div>
            <p className="mt-3 text-sm font-semibold text-slate-700">No POS sales connected yet</p>
            <p className="mt-1 max-w-sm text-xs leading-5 text-slate-400">Real daily revenue and gross profit charts will populate from approved POS sales transactions in a later phase.</p>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm shadow-slate-200/40">
          <div className="flex items-center justify-between">
            <div><h2 className="font-bold text-slate-900">System readiness</h2><p className="mt-1 text-xs text-slate-500">Current module status</p></div>
            <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">Local-first active</span>
          </div>
          <div className="mt-5 space-y-4">
            {[
              ['Local IndexedDB & backup', 'Ready', 'good'],
              ['Product catalogue & variants', 'Ready', 'good'],
              ['Warehouses & opening stock', 'Ready', 'good'],
              ['POS, auth & cloud sync', 'Planned', 'pending'],
            ].map(([label, status, tone]) => (
              <div key={label} className="flex items-center justify-between gap-3">
                <span className="text-sm text-slate-600">{label}</span>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold ${tone === 'good' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{status}</span>
              </div>
            ))}
          </div>
          <div className="mt-6 rounded-xl bg-slate-900 p-4 text-white">
            <div className="flex items-center justify-between gap-2 text-sm font-semibold">
              <span className="inline-flex items-center gap-2"><RefreshCw size={15} /> Sync outbox</span>
              <span className="rounded-full bg-white/15 px-2 py-0.5 text-[11px] tabular-nums">{stats.pendingSyncCount} queued</span>
            </div>
            <p className="mt-1.5 text-xs leading-5 text-slate-300">Local changes are safely recorded in IndexedDB and queued in the outbox for the future cloud-sync phase.</p>
          </div>
        </section>
      </div>

      <LocalDatabaseStatus />

      <section>
        <div className="mb-3 flex items-center justify-between">
          <div><h2 className="font-bold text-slate-900">Quick actions</h2><p className="mt-1 text-xs text-slate-500">Jump directly to active workflows.</p></div>
          <span className="text-[11px] font-medium text-emerald-700">Active routes</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {quickActions.map((action) => {
            const Icon = action.icon
            return (
              <button
                key={action.title}
                type="button"
                onClick={() => onNavigate(action.page)}
                className="group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm shadow-slate-200/30 transition hover:border-blue-200 hover:bg-blue-50/30"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 transition group-hover:bg-blue-100 group-hover:text-blue-700"><Icon size={18} /></span>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-800">{action.title}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-slate-400">{action.description}</p>
                </div>
                <ArrowDownRight size={15} className="ml-auto shrink-0 rotate-[-45deg] text-slate-300 transition group-hover:text-blue-600" />
              </button>
            )
          })}
        </div>
      </section>
    </div>
  )
}
