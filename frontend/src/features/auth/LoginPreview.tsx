import { useEffect, useState } from 'react'
import { ArrowLeft, LockKeyhole, ShieldAlert, Smartphone } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import type { UserProfileRecord } from '../../data/local/types'
import { listUsers, signInWithFirebaseEmail } from '../../services/authService'
import { getMissingFirebaseEnvVars } from '../../services/firebase'

interface LoginPreviewProps {
  onBack: () => void
}

export function LoginPreview({ onBack }: LoginPreviewProps) {
  const { firebaseConfigured, switchLocalOperator, t } = useAppContext()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [localUsers, setLocalUsers] = useState<UserProfileRecord[]>([])
  const [selectedUserId, setSelectedUserId] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!firebaseConfigured) {
      void listUsers().then((rows) => {
        setLocalUsers(rows.filter((u) => u.status === 'ACTIVE'))
        if (rows[0]) setSelectedUserId(rows[0].id)
      })
    }
  }, [firebaseConfigured])

  async function handleFirebaseLogin(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await signInWithFirebaseEmail(email, password)
      onBack()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  async function handleLocalSwitch(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await switchLocalOperator(selectedUserId, pin || undefined)
      onBack()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch operator.')
    } finally {
      setBusy(false)
    }
  }

  const missingEnv = getMissingFirebaseEnvVars()

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f4f6fa] px-4 py-8 dark:bg-slate-950">
      <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 shadow-xl dark:border-slate-800 dark:bg-slate-900 sm:p-9">
        <button onClick={onBack} className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white">
          <ArrowLeft size={16} /> {t('Back to app', 'နောက်သို့')}
        </button>
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-lg font-black tracking-tight text-white dark:bg-blue-600">TB</div>
          <div>
            <div className="text-sm font-extrabold tracking-wide text-slate-900 dark:text-white">THE BOYS MOBILE</div>
            <div className="text-xs text-slate-500">POS & Management System</div>
          </div>
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-700">
            {error}
          </div>
        )}

        {firebaseConfigured ? (
          <>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">{t('Staff Sign In', 'ဝန်ထမ်းအကောင့်ဝင်ရန်')}</h1>
            <p className="mt-1 text-xs text-slate-500">{t('Sign in with your Owner-provisioned email & password.', 'ဆိုင်ရှင်မှ ဖန်တီးပေးထားသော Email နှင့် Password ဖြင့် ဝင်ရောက်ပါ။')}</p>
            <form className="mt-6 space-y-4" onSubmit={handleFirebaseLogin}>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Email</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="staff@theboysmobile.com"
                  className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Password</span>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </label>
              <button disabled={busy} type="submit" className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600">
                <LockKeyhole size={16} /> {busy ? t('Signing in…', 'ဝင်ရောက်နေသည်…') : t('Sign In', 'ဝင်ရောက်မည်')}
              </button>
            </form>
          </>
        ) : (
          <>
            <div className="mb-5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              <ShieldAlert size={16} className="mt-0.5 shrink-0" />
              <div>
                <p className="font-bold">{t('Single-Device Local Mode', 'Single-Device Local Mode')}</p>
                <p className="mt-0.5">
                  {t(
                    `Firebase is not configured (${missingEnv.join(', ')}). Cloud authentication and multi-device sync are disabled.`,
                    `Firebase ချိတ်ဆက်မထားပါ (${missingEnv.join(', ')})။ ဤစက်တစ်လုံးတည်းတွင်သာ အလုပ်လုပ်ပါမည်။`,
                  )}
                </p>
              </div>
            </div>

            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">{t('Switch Local Operator', 'လက်ရှိအသုံးပြုသူ ပြောင်းရန်')}</h1>
            <form className="mt-4 space-y-3" onSubmit={handleLocalSwitch}>
              <select
                value={selectedUserId}
                onChange={(e) => setSelectedUserId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {localUsers.map((u) => (
                  <option key={u.id} value={u.id}>{u.fullName} ({u.role})</option>
                ))}
              </select>
              <input
                type="password"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder={t('Local PIN (if set)', 'PIN နံပါတ် (သတ်မှတ်ထားလျှင်)')}
                className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <button disabled={busy} type="submit" className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white dark:bg-blue-600">
                <Smartphone size={16} /> {t('Use Selected Operator', 'ရွေးချယ်ထားသူဖြင့် ဆက်လုပ်မည်')}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
