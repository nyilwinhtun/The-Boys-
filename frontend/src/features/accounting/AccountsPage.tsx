import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Lock, PlusCircle, Wallet } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import { db } from '../../data/local'
import type { CashAccountRecord, CashSessionRecord, ExpenseRecord, PaymentRecord } from '../../data/local/types'
import { formatBusinessDateTime } from '../../lib/date'
import { formatMmk } from '../../lib/money'
import {
  closeDailyCashSession,
  ensureBranchCashAccounts,
  getCashAccountBalances,
  recordExpense,
  reverseExpense,
  setAccountOpeningBalance,
} from './accountingService'

export function AccountsPage() {
  const { actor, branches, activeBranchId, setActiveBranchId, language, t, refreshAppState } = useAppContext()
  const [accounts, setAccounts] = useState<Array<CashAccountRecord & { currentBalance: number; totalIn: number; totalOut: number; totalExpenses: number }>>([])
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([])
  const [payments, setPayments] = useState<PaymentRecord[]>([])
  const [sessions, setSessions] = useState<CashSessionRecord[]>([])

  const [expAccountId, setExpAccountId] = useState('')
  const [expCategory, setExpCategory] = useState('Utilities')
  const [expDesc, setExpDesc] = useState('')
  const [expAmount, setExpAmount] = useState('')

  const [closeAccountId, setCloseAccountId] = useState('')
  const [actualCash, setActualCash] = useState('')
  const [closeNote, setCloseNote] = useState('')

  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const effectiveBranchId = useMemo(
    () => (branches.some((b) => b.id === activeBranchId) ? activeBranchId : branches[0]?.id ?? ''),
    [branches, activeBranchId],
  )

  async function loadData() {
    if (!effectiveBranchId) return
    await ensureBranchCashAccounts(effectiveBranchId)
    const [acctRows, expRows, payRows, sessRows] = await Promise.all([
      getCashAccountBalances(effectiveBranchId),
      db.expenses.where('branchId').equals(effectiveBranchId).toArray(),
      db.payments.where('branchId').equals(effectiveBranchId).toArray(),
      db.cashSessions.where('branchId').equals(effectiveBranchId).toArray(),
    ])
    setAccounts(acctRows)
    setExpenses(expRows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)))
    setPayments(payRows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 30))
    setSessions(sessRows.sort((a, b) => b.openedAt.localeCompare(a.openedAt)).slice(0, 15))
    if (!expAccountId && acctRows[0]) setExpAccountId(acctRows[0].id)
    if (!closeAccountId && acctRows[0]) setCloseAccountId(acctRows[0].id)
  }

  useEffect(() => {
    void loadData()
  }, [effectiveBranchId])

  async function handleSetOpening(acct: CashAccountRecord) {
    if (!actor) return
    const raw = window.prompt(`Opening balance for ${acct.name} (MMK):`, String(acct.openingBalance))
    if (raw === null) return
    try {
      await setAccountOpeningBalance(acct.id, Math.round(Number(raw)), actor)
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update opening balance.')
    }
  }

  async function handleRecordExpense(e: React.FormEvent) {
    e.preventDefault()
    if (!actor) return
    setError('')
    setSuccess('')
    try {
      await recordExpense(
        {
          branchId: effectiveBranchId,
          accountId: expAccountId,
          category: expCategory,
          description: expDesc,
          amount: Math.round(Number(expAmount)),
        },
        actor,
      )
      setExpDesc('')
      setExpAmount('')
      setSuccess(t('Expense recorded.', 'အသုံးစရိတ် မှတ်တမ်းတင်ပြီးပါပြီ။'))
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record expense.')
    }
  }

  async function handleReverseExpense(expId: string) {
    if (!actor) return
    const reason = window.prompt(t('Reversal reason (audit required):', 'ပြန်လည်ပယ်ဖျက်ရသည့်အကြောင်းရင်း:'))
    if (!reason?.trim()) return
    try {
      await reverseExpense(expId, reason, actor)
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reverse expense.')
    }
  }

  async function handleCloseCash(e: React.FormEvent) {
    e.preventDefault()
    if (!actor) return
    setError('')
    setSuccess('')
    try {
      const res = await closeDailyCashSession(
        {
          branchId: effectiveBranchId,
          accountId: closeAccountId,
          actualClosingBalance: Math.round(Number(actualCash)),
          notes: closeNote,
        },
        actor,
      )
      setActualCash('')
      setCloseNote('')
      setSuccess(t(`Daily closing saved. Discrepancy: ${formatMmk(res.discrepancyAmount ?? 0)}`, `နေ့စဉ်ငွေစာရင်းပိတ်ပြီးပါပြီ။ ကွာဟချက်: ${formatMmk(res.discrepancyAmount ?? 0)}`))
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Daily closing failed.')
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Accounting & Cash Accounts', 'ငွေစာရင်းနှင့် နေ့စဉ်ငွေပိတ်ခြင်း')}</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">{t('Cash, KBZPay & WavePay balances, expenses, reversals, and daily closing.', 'ငွေသား၊ KBZPay၊ WavePay လက်ကျန်များနှင့် အသုံးစရိတ်စာရင်းများ။')}</p>
        </div>
        <select value={effectiveBranchId} onChange={(e) => setActiveBranchId(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-white">
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
      {success && <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700"><CheckCircle2 size={15} />{success}</div>}

      <div className="grid gap-3 sm:grid-cols-3">
        {accounts.map((a) => (
          <div key={a.id} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-300"><Wallet size={14} /> {a.method}</span>
              <button type="button" onClick={() => void handleSetOpening(a)} className="text-[11px] font-semibold text-blue-600 hover:underline">{t('Set Opening', 'အဖွင့်လက်ကျန်')}</button>
            </div>
            <p className="mt-2 text-2xl font-extrabold text-slate-950 dark:text-white">{formatMmk(a.currentBalance)}</p>
            <p className="mt-1 text-[11px] text-slate-400">Open: {formatMmk(a.openingBalance)} · In: {formatMmk(a.totalIn)} · Out: {formatMmk(a.totalOut + a.totalExpenses)}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <form onSubmit={handleRecordExpense} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><PlusCircle size={16} /> {t('Record Expense', 'အသုံးစရိတ်ထည့်သွင်းရန်')}</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <select value={expAccountId} onChange={(e) => setExpAccountId(e.target.value)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <input value={expCategory} onChange={(e) => setExpCategory(e.target.value)} placeholder="Category" required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={expDesc} onChange={(e) => setExpDesc(e.target.value)} placeholder={t('Description', 'အကြောင်းအရာ')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input type="number" min={1} value={expAmount} onChange={(e) => setExpAmount(e.target.value)} placeholder="Amount (MMK)" required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white dark:bg-blue-600">{t('Save Expense', 'သိမ်းဆည်းမည်')}</button>
        </form>

        <form onSubmit={handleCloseCash} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><Lock size={16} /> {t('Daily Cash Closing', 'နေ့စဉ်ငွေစာရင်းပိတ်ရန်')}</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <select value={closeAccountId} onChange={(e) => setCloseAccountId(e.target.value)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({formatMmk(a.currentBalance)})</option>)}
            </select>
            <input type="number" min={0} value={actualCash} onChange={(e) => setActualCash(e.target.value)} placeholder={t('Actual counted balance (MMK)', 'လက်တွေ့ရေတွက်ငွေ')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={closeNote} onChange={(e) => setCloseNote(e.target.value)} placeholder={t('Closing notes', 'မှတ်ချက်')} className="sm:col-span-2 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Close Daily Session', 'စာရင်းပိတ်မည်')}</button>
        </form>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Expenses & Reversals', 'အသုံးစရိတ်မှတ်တမ်း')}</h2>
          {expenses.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-400">{t('No expenses recorded.', 'အသုံးစရိတ် မရှိသေးပါ။')}</p>
          ) : (
            <div className="space-y-2 text-xs">
              {expenses.map((ex) => (
                <div key={ex.id} className="flex items-center justify-between rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800">
                  <div>
                    <p className="font-bold">{ex.category} · {ex.description}</p>
                    <p className="text-[11px] text-slate-500">{ex.method} · {formatBusinessDateTime(ex.occurredAt, language)}</p>
                  </div>
                  <div className="text-right">
                    <p className={`font-bold ${ex.isReversal ? 'text-emerald-600' : 'text-rose-600'}`}>{ex.isReversal ? '+' : '-'}{formatMmk(ex.amount)}</p>
                    {!ex.isReversal && (
                      <button type="button" onClick={() => void handleReverseExpense(ex.id)} className="text-[10px] text-slate-500 hover:underline">
                        {t('Reverse', 'ပယ်ဖျက်')}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Daily Closing & Payment Log', 'ငွေပိတ်မှတ်တမ်းနှင့် ငွေဝင်/ထွက်')}</h2>
          <div className="space-y-2 text-xs">
            {sessions.map((s) => (
              <div key={s.id} className="flex items-center justify-between rounded-xl border border-slate-100 p-2.5 dark:border-slate-800">
                <div>
                  <p className="font-bold">{s.businessDate}</p>
                  <p className="text-[11px] text-slate-500">Expected: {formatMmk(s.expectedClosingBalance)} · Actual: {formatMmk(s.actualClosingBalance ?? 0)}</p>
                </div>
                <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${(s.discrepancyAmount ?? 0) === 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                  Diff: {formatMmk(s.discrepancyAmount ?? 0)}
                </span>
              </div>
            ))}
            {payments.slice(0, 8).map((p) => (
              <div key={p.id} className="flex items-center justify-between rounded-xl bg-slate-50 p-2 dark:bg-slate-800/60">
                <span className="truncate">{p.referenceType} · {p.method} {p.referenceNumber ? `(${p.referenceNumber})` : ''}</span>
                <span className={`font-bold ${p.direction === 'IN' ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {p.direction === 'IN' ? '+' : '-'}{formatMmk(p.amount)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
