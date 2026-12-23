import { useEffect, useState } from 'react'
import { Building2, CheckCircle2, ShieldCheck, UserPlus } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import type { UserProfileRecord, UserRole } from '../../data/local/types'
import { createStaffProfile, listUsers } from '../../services/authService'
import { ROLE_LABELS } from '../../services/i18n'

const ROLES: UserRole[] = ['OWNER', 'ACCOUNTANT', 'BRANCH_MANAGER', 'SALES_STAFF', 'STOCK_STAFF']

export function TeamPage() {
  const { actor, branches, connectivityMode, language, switchLocalOperator, t } = useAppContext()
  const [users, setUsers] = useState<UserProfileRecord[]>([])
  const [username, setUsername] = useState('')
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<UserRole>('SALES_STAFF')
  const [branchId, setBranchId] = useState('')
  const [maxDiscount, setMaxDiscount] = useState('5')
  const [localPin, setLocalPin] = useState('')
  const [firebaseUid, setFirebaseUid] = useState('')
  const [canTradeIn, setCanTradeIn] = useState(false)
  const [canReturn, setCanReturn] = useState(false)
  const [canTransfer, setCanTransfer] = useState(false)

  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function loadUsers() {
    const rows = await listUsers()
    setUsers(rows)
  }

  useEffect(() => {
    void loadUsers()
  }, [])

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault()
    if (!actor) return
    setError('')
    setSuccess('')
    try {
      await createStaffProfile(
        {
          username,
          fullName,
          email: email || undefined,
          role,
          branchId: branchId || undefined,
          maxDiscountPercent: Number(maxDiscount) || 0,
          localPin: localPin || undefined,
          firebaseUid: firebaseUid || undefined,
          canApproveTradeIn: canTradeIn,
          canInspectReturn: canReturn,
          canApproveTransfer: canTransfer,
        },
        actor,
      )
      setUsername('')
      setFullName('')
      setEmail('')
      setLocalPin('')
      setFirebaseUid('')
      setSuccess(t('Staff profile created.', 'ဝန်ထမ်းအကောင့် ဖန်တီးပြီးပါပြီ။'))
      await loadUsers()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create staff profile.')
    }
  }

  async function handleSwitch(user: UserProfileRecord) {
    setError('')
    const pin = user.localPinHash ? window.prompt(`Enter local PIN for ${user.fullName}:`) ?? '' : undefined
    try {
      await switchLocalOperator(user.id, pin)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operator switch failed.')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Team, Roles & Permissions', 'ဝန်ထမ်းနှင့် ခွင့်ပြုချက်များ')}</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {connectivityMode === 'SINGLE_DEVICE_LOCAL'
            ? t('Single-Device Local Mode: Owner manages local staff profiles & PINs.', 'Single-Device Local Mode: ဆိုင်ရှင်မှ ဝန်ထမ်းများနှင့် PIN များကို စီမံခန့်ခွဲနိုင်ပါသည်။')
            : t('Cloud Sync Mode: Owner provisions staff profiles linked to Firebase Auth UIDs.', 'Cloud Sync Mode: Firebase Auth UID နှင့် ချိတ်ဆက်ထားသော ဝန်ထမ်းစာရင်း။')}
        </p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
      {success && <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700"><CheckCircle2 size={15} />{success}</div>}

      {actor?.role === 'OWNER' && (
        <form onSubmit={handleCreateStaff} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><UserPlus size={16} /> {t('Create Staff Account (Owner Only)', 'ဝန်ထမ်းအသစ်ထည့်ရန် (ဆိုင်ရှင်သာ)')}</h2>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username (e.g. aung)" required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder={t('Full name', 'အမည်အပြည့်အစုံ')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <select value={role} onChange={(e) => setRole(e.target.value as UserRole)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]?.[language] ?? r}</option>)}
            </select>
            <select value={branchId} onChange={(e) => setBranchId(e.target.value)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              <option value="">{t('All / Unassigned Branch', 'ဆိုင်ခွဲအားလုံး / မသတ်မှတ်')}</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <input type="number" min={0} max={100} value={maxDiscount} onChange={(e) => setMaxDiscount(e.target.value)} placeholder="Max Discount %" className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={localPin} onChange={(e) => setLocalPin(e.target.value)} placeholder={t('Local PIN (optional)', 'PIN နံပါတ် (ရွေးချယ်ရန်)')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email (optional)" className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={firebaseUid} onChange={(e) => setFirebaseUid(e.target.value)} placeholder="Firebase UID (if cloud)" className="rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-300">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={canTradeIn} onChange={(e) => setCanTradeIn(e.target.checked)} /> {t('Shop A: Trade-in Approval', 'Shop A: အလဲအထပ်ခွင့်ပြု')}</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={canReturn} onChange={(e) => setCanReturn(e.target.checked)} /> {t('Shop A: Return Inspection', 'Shop A: ပြန်အမ်းစစ်ဆေး')}</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={canTransfer} onChange={(e) => setCanTransfer(e.target.checked)} /> {t('Shop A: Transfer Approval', 'Shop A: လွှဲပြောင်းခွင့်ပြု')}</label>
          </div>
          <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Add Staff Member', 'ဝန်ထမ်းထည့်မည်')}</button>
        </form>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><Building2 size={16} /> {t('Staff Directory', 'ဝန်ထမ်းစာရင်း')}</h2>
        <div className="space-y-2 text-xs">
          {users.map((u) => {
            const isCurrent = actor?.id === u.id
            return (
              <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 p-3 dark:border-slate-800">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck size={16} className={isCurrent ? 'text-emerald-600' : 'text-slate-400'} />
                  <div>
                    <p className="font-bold text-slate-900 dark:text-white">{u.fullName} <span className="font-mono text-[11px] text-slate-400">@{u.username}</span></p>
                    <p className="text-[11px] text-slate-500">
                      {ROLE_LABELS[u.role]?.[language] ?? u.role} · Max Discount: {u.maxDiscountPercent}%
                      {u.canApproveTradeIn ? ' · Trade-in' : ''}
                      {u.canInspectReturn ? ' · Return' : ''}
                      {u.canApproveTransfer ? ' · Transfer' : ''}
                    </p>
                  </div>
                </div>
                {connectivityMode === 'SINGLE_DEVICE_LOCAL' && !isCurrent && (
                  <button type="button" onClick={() => void handleSwitch(u)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
                    {t('Switch Operator', 'အကောင့်ပြောင်း')}
                  </button>
                )}
                {isCurrent && <span className="rounded-md bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700">{t('Active', 'လက်ရှိ')}</span>}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
