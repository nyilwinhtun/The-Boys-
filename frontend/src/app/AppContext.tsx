import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { db } from '../data/local'
import type { BranchRecord, UserProfileRecord } from '../data/local/types'
import {
  ensureLocalDefaultOwner,
  getActiveLocalOperator,
  signOutFirebase,
  subscribeFirebaseAuth,
  verifyLocalOperatorSwitch,
} from '../services/authService'
import { getAppConnectivityMode, isFirebaseConfigured, type AppConnectivityMode } from '../services/firebase'
import { pickLang, type AppLanguage } from '../services/i18n'
import { getOutboxStatusCounts, runSyncCycle, type OutboxStatusCounts } from '../services/syncEngine'

export type AppTheme = 'light' | 'dark'

interface AppContextValue {
  actor: UserProfileRecord | null
  connectivityMode: AppConnectivityMode
  firebaseConfigured: boolean
  authLoading: boolean
  authError: string
  language: AppLanguage
  theme: AppTheme
  branches: BranchRecord[]
  activeBranchId: string
  outboxCounts: OutboxStatusCounts
  setLanguage: (lang: AppLanguage) => void
  setTheme: (theme: AppTheme) => void
  setActiveBranchId: (branchId: string) => void
  switchLocalOperator: (userId: string, pin?: string) => Promise<void>
  logout: () => Promise<void>
  refreshAppState: () => Promise<void>
  triggerManualSync: () => Promise<string>
  t: (en: string, my: string) => string
}

const AppContext = createContext<AppContextValue | null>(null)

const DEFAULT_OUTBOX: OutboxStatusCounts = {
  pending: 0,
  syncing: 0,
  synced: 0,
  failed: 0,
  conflict: 0,
  total: 0,
}

export function AppProvider({ children }: { children: ReactNode }) {
  const firebaseConfigured = isFirebaseConfigured()
  const connectivityMode = getAppConnectivityMode()

  const [actor, setActor] = useState<UserProfileRecord | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [authError, setAuthError] = useState('')
  const [language, setLanguageState] = useState<AppLanguage>(() => {
    const saved = localStorage.getItem('the_boys_lang')
    return saved === 'en' ? 'en' : 'my'
  })
  const [theme, setThemeState] = useState<AppTheme>(() => {
    const saved = localStorage.getItem('the_boys_theme')
    return saved === 'dark' ? 'dark' : 'light'
  })
  const [branches, setBranches] = useState<BranchRecord[]>([])
  const [activeBranchId, setActiveBranchIdState] = useState<string>(() => localStorage.getItem('the_boys_branch') || '')
  const [outboxCounts, setOutboxCounts] = useState<OutboxStatusCounts>(DEFAULT_OUTBOX)

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'dark') {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
    localStorage.setItem('the_boys_theme', theme)
  }, [theme])

  const setLanguage = useCallback((lang: AppLanguage) => {
    setLanguageState(lang)
    localStorage.setItem('the_boys_lang', lang)
  }, [])

  const setTheme = useCallback((nextTheme: AppTheme) => {
    setThemeState(nextTheme)
  }, [])

  const setActiveBranchId = useCallback((branchId: string) => {
    setActiveBranchIdState(branchId)
    localStorage.setItem('the_boys_branch', branchId)
  }, [])

  const refreshAppState = useCallback(async () => {
    await db.open()
    const [branchRows, counts] = await Promise.all([
      db.branches.where('status').equals('ACTIVE').toArray(),
      getOutboxStatusCounts(),
    ])
    const sortedBranches = branchRows.sort((a, b) => a.name.localeCompare(b.name))
    setBranches(sortedBranches)
    setOutboxCounts(counts)

    if (sortedBranches.length > 0) {
      setActiveBranchIdState((prev) => {
        if (prev && sortedBranches.some((b) => b.id === prev)) return prev
        const shopBranch = sortedBranches.find((b) => b.type === 'BRANCH') ?? sortedBranches[0]!
        localStorage.setItem('the_boys_branch', shopBranch.id)
        return shopBranch.id
      })
    }
  }, [])

  useEffect(() => {
    void refreshAppState()

    if (firebaseConfigured) {
      const unsub = subscribeFirebaseAuth((user, _fbUser, err) => {
        setActor(user)
        if (user && user.role !== 'OWNER' && user.role !== 'ACCOUNTANT' && user.branchId) {
          setActiveBranchIdState(user.branchId)
          localStorage.setItem('the_boys_branch', user.branchId)
        }
        setAuthError(err ?? '')
        setAuthLoading(false)
      })
      return unsub
    } else {
      void (async () => {
        try {
          await ensureLocalDefaultOwner()
          const localOp = await getActiveLocalOperator()
          setActor(localOp)
        } catch (err) {
          setAuthError(err instanceof Error ? err.message : 'Failed to initialize local operator.')
        } finally {
          setAuthLoading(false)
        }
      })()
      return undefined
    }
  }, [firebaseConfigured, refreshAppState])

  useEffect(() => {
    if (!firebaseConfigured || !actor) return
    const handleOnline = () => {
      void runSyncCycle().then(() => refreshAppState())
    }
    window.addEventListener('online', handleOnline)
    const retryTimer = window.setInterval(() => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        void runSyncCycle().then(() => refreshAppState())
      }
    }, 30_000)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.clearInterval(retryTimer)
    }
  }, [firebaseConfigured, actor, refreshAppState])

  const switchLocalOperator = useCallback(
    async (userId: string, pin?: string) => {
      const switched = await verifyLocalOperatorSwitch(userId, pin)
      setActor(switched)
      setAuthError('')
      await refreshAppState()
    },
    [refreshAppState],
  )

  const logout = useCallback(async () => {
    if (firebaseConfigured) {
      await signOutFirebase()
      setActor(null)
    }
  }, [firebaseConfigured])

  const triggerManualSync = useCallback(async () => {
    const res = await runSyncCycle()
    await refreshAppState()
    return res.message
  }, [refreshAppState])

  const t = useCallback((en: string, my: string) => pickLang(language, en, my), [language])

  return (
    <AppContext.Provider
      value={{
        actor,
        connectivityMode,
        firebaseConfigured,
        authLoading,
        authError,
        language,
        theme,
        branches,
        activeBranchId,
        outboxCounts,
        setLanguage,
        setTheme,
        setActiveBranchId,
        switchLocalOperator,
        logout,
        refreshAppState,
        triggerManualSync,
        t,
      }}
    >
      {children}
    </AppContext.Provider>
  )
}

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useAppContext must be used inside AppProvider.')
  return ctx
}
