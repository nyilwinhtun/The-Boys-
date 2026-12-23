import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import type { CustomerRecord } from '../../data/local/types'
import { formatMmk } from '../../lib/money'
import { createCustomer, listCustomers } from '../accounting/accountingService'
import { listSales, type SaleWithDetails } from '../pos/posService'

export function CustomersPage() {
  const { actor, t } = useAppContext()
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [creditSales, setCreditSales] = useState<SaleWithDetails[]>([])
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [creditLimit, setCreditLimit] = useState('')
  const [error, setError] = useState('')

  async function loadData() {
    const [custRows, saleRows] = await Promise.all([listCustomers(), listSales()])
    setCustomers(custRows)
    setCreditSales(saleRows.filter((s) => s.sale.status !== 'VOIDED' && s.sale.paymentStatus !== 'PAID'))
  }

  useEffect(() => {
    void loadData()
  }, [])

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!actor) return
    setError('')
    try {
      await createCustomer(
        {
          name,
          phone,
          ...(creditLimit ? { creditLimit: Math.round(Number(creditLimit)) } : {}),
        },
        actor.id,
      )
      setName('')
      setPhone('')
      setCreditLimit('')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create customer.')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Customers & Receivables', 'ဖောက်သည်များနှင့် ရရန်ရှိငွေများ')}</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">{t('Manage customer profiles, credit limits, and outstanding balances.', 'ဖောက်သည်စာရင်းနှင့် အကြွေးလက်ကျန်များ စီမံခန့်ခွဲပါ။')}</p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}

      <form onSubmit={handleCreate} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><Users size={16} /> {t('Add Customer', 'ဖောက်သည်အသစ်ထည့်ရန်')}</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('Customer name', 'အမည်')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t('Phone', 'ဖုန်း')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input type="number" min={0} value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} placeholder={t('Credit Limit (MMK)', 'အကြွေးကန့်သတ်ချက်')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
        </div>
        <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Save Customer', 'သိမ်းဆည်းမည်')}</button>
      </form>

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Customer Directory', 'ဖောက်သည်စာရင်း')} ({customers.length})</h2>
          {customers.length === 0 ? (
            <p className="py-5 text-center text-xs text-slate-400">{t('No customers saved yet.', 'ဖောက်သည်စာရင်း မရှိသေးပါ။')}</p>
          ) : (
            <div className="space-y-2 text-xs">
              {customers.map((c) => (
                <div key={c.id} className="flex justify-between rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800">
                  <div><p className="font-bold">{c.name}</p><p className="text-[11px] text-slate-500">{c.phone || '—'}</p></div>
                  {c.creditLimit !== undefined && <span className="font-semibold text-slate-600">Limit: {formatMmk(c.creditLimit)}</span>}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Outstanding Credit Sales', 'ပေးချေရန်ကျန်ရှိသော အရောင်းများ')} ({creditSales.length})</h2>
          {creditSales.length === 0 ? (
            <p className="py-5 text-center text-xs text-slate-400">{t('No outstanding receivables.', 'ရရန်ရှိအကြွေး မရှိပါ။')}</p>
          ) : (
            <div className="space-y-2 text-xs">
              {creditSales.map((s) => (
                <div key={s.sale.id} className="flex justify-between rounded-xl bg-amber-50 p-2.5 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  <div><p className="font-bold">{s.sale.receiptNumber} · {s.sale.customerName || 'Customer'}</p><p className="text-[11px]">Total: {formatMmk(s.sale.totalAmount)} · Paid: {formatMmk(s.sale.paidAmount)}</p></div>
                  <span className="font-extrabold">Due: {formatMmk(s.sale.totalAmount - s.sale.paidAmount)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
