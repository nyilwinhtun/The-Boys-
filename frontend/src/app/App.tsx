import { useEffect, useMemo, useState } from 'react'
import {
  ChevronDown, Cloud, Globe, Menu, Moon, RefreshCw, ShieldCheck,
  Smartphone, Sun, X,
} from 'lucide-react'
import { registerSW } from 'virtual:pwa-register'
import { useAppContext } from './AppContext'
import {
  formatPageHash,
  groupLabels,
  mobileNavigation,
  navigation,
  parsePageFromHash,
  type PageKey,
} from './navigation'
import { StatusPill } from '../components/StatusPill'
import { Dashboard } from '../features/dashboard/Dashboard'
import { PosPage } from '../features/pos/PosPage'
import { InventoryPage } from '../features/inventory/InventoryPage'
import { StockRegistrationPage } from '../features/stock/StockRegistrationPage'
import { PurchasesPage } from '../features/purchases/PurchasesPage'
import { WarehousePage } from '../features/warehouse/WarehousePage'
import { TransfersPage } from '../features/transfers/TransfersPage'
import { TradeInPage } from '../features/tradein/TradeInPage'
import { ReturnsWarrantyPage } from '../features/returns/ReturnsWarrantyPage'
import { CustomersPage } from '../features/customers/CustomersPage'
import { AccountsPage } from '../features/accounting/AccountsPage'
import { ReportsPage } from '../features/reports/ReportsPage'
import { TeamPage } from '../features/team/TeamPage'
import { SettingsPage } from '../features/settings/SettingsPage'
import { LoginPreview } from '../features/auth/LoginPreview'
import { hasPermission } from '../services/permissions'

export default function App() {
  const {
    actor,
    connectivityMode,
    firebaseConfigured,
    authLoading,
    language,
    theme,
    outboxCounts,
    setLanguage,
    setTheme,
    triggerManualSync,
    t,
  } = useAppContext()

  const [activePage, setActivePage] = useState<PageKey>(() => parsePageFromHash(window.location.hash))
  const [online, setOnline] = useState(navigator.onLine)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [loginModal, setLoginModal] = useState(false)
  const [updateAvailable, setUpdateAvailable] = useState(false)
  const [applyUpdate, setApplyUpdate] = useState<(() => Promise<void>) | null>(null)
  const [syncNotice, setSyncNotice] = useState('')

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine)
    const syncFromHash = () => {
      setActivePage(parsePageFromHash(window.location.hash))
      setMobileMenuOpen(false)
      setLoginModal(false)
    }

    window.addEventListener('online', updateOnline)
    window.addEventListener('offline', updateOnline)
    window.addEventListener('hashchange', syncFromHash)

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() { setUpdateAvailable(true) },
      onOfflineReady() { console.info('The Boys Mobile app shell is ready for offline use.') },
    })
    setApplyUpdate(() => updateSW)

    return () => {
      window.removeEventListener('online', updateOnline)
      window.removeEventListener('offline', updateOnline)
      window.removeEventListener('hashchange', syncFromHash)
    }
  }, [])

  const selectedItem = useMemo(
    () => navigation.find((item) => item.key === activePage) ?? navigation[0]!,
    [activePage],
  )

  const selectPage = (page: PageKey) => {
    setActivePage(page)
    setMobileMenuOpen(false)
    setLoginModal(false)
    const targetHash = formatPageHash(page)
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash
    }
  }

  async function handleSyncClick() {
    const msg = await triggerManualSync()
    setSyncNotice(msg)
    window.setTimeout(() => setSyncNotice(''), 5000)
  }

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f6fa] text-sm font-semibold text-slate-600 dark:bg-slate-950 dark:text-slate-300">
        {t('Loading The Boys Mobile POS…', 'The Boys Mobile POS ဖွင့်နေပါသည်…')}
      </div>
    )
  }

  // If Firebase IS configured and user is not signed in, require real Firebase login
  if (firebaseConfigured && !actor) {
    return <LoginPreview onBack={() => setLoginModal(false)} />
  }

  if (loginModal) return <LoginPreview onBack={() => setLoginModal(false)} />

  const initials = (actor?.fullName || 'TB').slice(0, 2).toUpperCase()

  return (
    <div className="min-h-screen bg-[#f4f6fa] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <div className="flex min-h-screen">
        {/* Desktop Sidebar */}
        <aside className="no-print fixed inset-y-0 left-0 z-40 hidden w-[258px] flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:flex">
          <div className="flex h-[74px] items-center gap-3 border-b border-slate-100 px-5 dark:border-slate-800">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-950 text-sm font-black tracking-tight text-white dark:bg-blue-600">TB</div>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold tracking-wide text-slate-950 dark:text-white">THE BOYS MOBILE</p>
              <p className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.15em] text-slate-400">POS & Management</p>
            </div>
          </div>

          <div className="mx-4 mt-4 rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-left dark:border-blue-900/50 dark:bg-blue-950/30">
            <div className="flex items-center gap-2 text-xs font-bold text-blue-950 dark:text-blue-300">
              {connectivityMode === 'CLOUD_SYNC' ? <Cloud size={14} /> : <Smartphone size={14} />}
              {connectivityMode === 'CLOUD_SYNC' ? t('Cloud Sync Active', 'Cloud Sync ချိတ်ဆက်ထားသည်') : t('Single-Device Local Mode', 'Single-Device Local Mode')}
            </div>
            <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
              {t('Outbox pending', 'Sync စောင့်ဆိုင်း')}: {outboxCounts.pending} · {t('Failed', 'မအောင်မြင်')}: {outboxCounts.failed}
            </p>
          </div>

          <nav className="app-scrollbar mt-4 flex-1 space-y-5 overflow-y-auto px-3 pb-5">
            {(['main', 'operations', 'management'] as const).map((group) => {
              const items = navigation.filter((item) => item.group === group)
              return (
                <div key={group}>
                  <p className="mb-2 px-3 text-[10px] font-extrabold tracking-[0.16em] text-slate-400">{groupLabels[group][language]}</p>
                  <div className="space-y-1">
                    {items.map((item) => {
                      const Icon = item.icon
                      const active = activePage === item.key
                      return (
                        <button
                          key={item.key}
                          onClick={() => selectPage(item.key)}
                          className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${active ? 'bg-slate-900 text-white shadow-sm dark:bg-blue-600' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'}`}
                        >
                          <Icon size={17} className={active ? 'text-blue-300 dark:text-white' : 'text-slate-400 group-hover:text-slate-600'} />
                          <span className="truncate text-[13px] font-semibold">{language === 'my' ? item.labelMy : item.label}</span>
                          {item.key === 'pos' && <span className={`ml-auto rounded-md px-1.5 py-0.5 text-[9px] font-bold ${active ? 'bg-white/15 text-white' : 'bg-blue-50 text-blue-700'}`}>POS</span>}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </nav>

          <div className="border-t border-slate-100 p-4 dark:border-slate-800">
            <button onClick={() => setLoginModal(true)} className="flex w-full items-center gap-2 rounded-xl bg-slate-50 p-3 text-left hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-100 text-xs font-extrabold text-blue-800">{initials}</div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-bold text-slate-800 dark:text-white">{actor?.fullName}</p>
                <p className="mt-0.5 text-[10px] text-slate-400">{actor?.role}</p>
              </div>
              <ShieldCheck size={16} className="text-emerald-600" />
            </button>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="no-print fixed inset-0 z-50 bg-slate-950/40 lg:hidden" onClick={() => setMobileMenuOpen(false)}>
            <aside role="dialog" aria-modal="true" className="flex h-full w-[min(84vw,320px)] flex-col bg-white shadow-2xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
              <div className="flex h-[68px] items-center justify-between border-b border-slate-100 px-5 dark:border-slate-800">
                <div className="flex items-center gap-3"><div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-950 text-xs font-black text-white dark:bg-blue-600">TB</div><span className="text-sm font-extrabold">THE BOYS MOBILE</span></div>
                <button onClick={() => setMobileMenuOpen(false)} aria-label="Close menu" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X size={18} /></button>
              </div>
              <nav className="app-scrollbar flex-1 space-y-5 overflow-y-auto p-3">
                {(['main', 'operations', 'management'] as const).map((group) => (
                  <div key={group}>
                    <p className="mb-2 px-3 text-[10px] font-extrabold tracking-widest text-slate-400">{groupLabels[group][language]}</p>
                    {navigation.filter((item) => item.group === group).map((item) => {
                      const Icon = item.icon
                      return (
                        <button key={item.key} onClick={() => selectPage(item.key)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold ${activePage === item.key ? 'bg-slate-900 text-white dark:bg-blue-600' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                          <Icon size={17} />{language === 'my' ? item.labelMy : item.label}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </nav>
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col lg:pl-[258px]">
          {/* Header */}
          <header className="no-print sticky top-0 z-30 flex h-[68px] items-center justify-between border-b border-slate-200/80 bg-white/95 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button onClick={() => setMobileMenuOpen(true)} aria-label="Open menu" className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 lg:hidden"><Menu size={18} /></button>
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-slate-900 dark:text-white">{language === 'my' ? selectedItem.labelMy : selectedItem.label}</p>
                <p className="hidden text-[10px] text-slate-400 sm:block">The Boys Mobile / {selectedItem.label}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="hidden md:block"><StatusPill online={online} preview={false} /></div>
              <button
                type="button"
                onClick={() => void handleSyncClick()}
                title={t('Sync now', 'Sync လုပ်မည်')}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
              >
                <RefreshCw size={14} />
                <span className="hidden sm:inline">{outboxCounts.pending}</span>
              </button>
              <button
                type="button"
                onClick={() => setLanguage(language === 'my' ? 'en' : 'my')}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
              >
                <Globe size={14} />
                {language === 'my' ? 'မြန်မာ' : 'EN'}
              </button>
              <button
                type="button"
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                aria-label="Toggle theme"
                className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
              >
                {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
              </button>
              <button onClick={() => setLoginModal(true)} className="flex items-center gap-2 rounded-xl border border-slate-200 px-2 py-1.5 hover:bg-slate-50 dark:border-slate-700">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-[10px] font-black text-white dark:bg-blue-600">{initials}</span>
                <span className="hidden text-left sm:block"><span className="block text-[11px] font-bold text-slate-800 dark:text-white">{actor?.fullName}</span><span className="block text-[9px] text-slate-400">{actor?.role}</span></span>
                <ChevronDown size={14} className="hidden text-slate-400 sm:block" />
              </button>
            </div>
          </header>

          {syncNotice && (
            <div className="no-print border-b border-blue-200 bg-blue-50 px-6 py-2 text-xs font-medium text-blue-900 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-200">
              {syncNotice}
            </div>
          )}

          <main className="app-scrollbar flex-1 overflow-y-auto px-4 py-6 pb-24 sm:px-6 lg:px-8 lg:py-8 lg:pb-8">
            <div className="mx-auto max-w-[1480px]">
              {activePage === 'dashboard' ? <Dashboard onNavigate={selectPage} />
                : activePage === 'pos' ? <PosPage />
                : activePage === 'inventory' ? <InventoryPage />
                : activePage === 'stock' ? <StockRegistrationPage />
                : activePage === 'purchases' ? <PurchasesPage />
                : activePage === 'warehouse' ? <WarehousePage />
                : activePage === 'transfers' ? <TransfersPage />
                : activePage === 'tradein' ? <TradeInPage />
                : activePage === 'returns' ? <ReturnsWarrantyPage />
                : activePage === 'customers' ? <CustomersPage />
                : activePage === 'accounts' ? (
                    hasPermission(actor, 'ACCOUNTING_VIEW') ? <AccountsPage /> : (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm font-semibold text-amber-800">
                        {t('Access restricted: Accounts module requires Accountant, Branch Manager, or Owner permissions.', 'ခွင့်ပြုချက်မရှိပါ: ငွေစာရင်းကဏ္ဍကို စာရင်းကိုင်၊ ဆိုင်ခွဲမန်နေဂျာ သို့မဟုတ် ပိုင်ရှင်သာ ကြည့်ရှုနိုင်ပါသည်။')}
                      </div>
                    )
                  )
                : activePage === 'reports' ? (
                    hasPermission(actor, 'REPORTS_VIEW') ? <ReportsPage /> : (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm font-semibold text-amber-800">
                        {t('Access restricted: Financial reports require Manager, Accountant, or Owner permissions.', 'ခွင့်ပြုချက်မရှိပါ: ငွေကြေးအစီရင်ခံစာကို မန်နေဂျာ၊ စာရင်းကိုင် သို့မဟုတ် ပိုင်ရှင်သာ ကြည့်ရှုနိုင်ပါသည်။')}
                      </div>
                    )
                  )
                : activePage === 'team' ? (
                    hasPermission(actor, 'TEAM_MANAGE') ? <TeamPage /> : (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm font-semibold text-amber-800">
                        {t('Access restricted: Team & Roles management is Owner-only.', 'ခွင့်ပြုချက်မရှိပါ: ဝန်ထမ်းနှင့် ခွင့်ပြုချက်စီမံခြင်းကို ပိုင်ရှင်သာ ပြုလုပ်နိုင်ပါသည်။')}
                      </div>
                    )
                  )
                : <SettingsPage />}
            </div>
          </main>

          {/* Mobile Bottom Nav */}
          <nav className="no-print fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-slate-200 bg-white/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95 lg:hidden">
            {mobileNavigation.map((page) => {
              const item = navigation.find((entry) => entry.key === page)!
              const Icon = item.icon
              const active = activePage === page
              return (
                <button key={page} onClick={() => selectPage(page)} className={`flex min-w-0 flex-col items-center gap-1 rounded-xl py-1.5 ${active ? 'text-blue-700 dark:text-blue-400' : 'text-slate-400'}`}>
                  <Icon size={19} strokeWidth={active ? 2.5 : 1.8} />
                  <span className={`max-w-full truncate px-1 text-[10px] ${active ? 'font-bold' : 'font-medium'}`}>{language === 'my' ? item.labelMy : item.label}</span>
                </button>
              )
            })}
          </nav>
        </div>
      </div>

      {updateAvailable && (
        <div className="no-print fixed bottom-20 right-4 z-[60] max-w-sm rounded-2xl border border-slate-200 bg-white p-4 shadow-xl dark:border-slate-700 dark:bg-slate-900 lg:bottom-5">
          <p className="text-sm font-bold text-slate-900 dark:text-white">{t('App update available', 'ဗားရှင်းအသစ် ရရှိပါသည်')}</p>
          <p className="mt-1 text-xs text-slate-500">{t('Refresh to install the latest version.', 'နောက်ဆုံးဗားရှင်းသို့ အဆင့်မြှင့်တင်ပါ။')}</p>
          <div className="mt-3 flex gap-2">
            <button onClick={() => setUpdateAvailable(false)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600">{t('Later', 'နောက်မှ')}</button>
            <button onClick={() => applyUpdate?.()} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white">{t('Update now', 'ယခုအဆင့်မြှင့်')}</button>
          </div>
        </div>
      )}
    </div>
  )
}
