import { useEffect, useState } from 'react'
import { CheckCircle2, RotateCcw, Shield } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import type { RepairStatus, ReturnRecord, WarrantyRecord } from '../../data/local/types'
import { formatBusinessDateTime } from '../../lib/date'
import { formatMmk } from '../../lib/money'
import { listSales, type SaleWithDetails } from '../pos/posService'
import {
  createReturnRequest,
  inspectAndCompleteReturn,
  listReturns,
  listWarranties,
  updateWarrantyRepair,
} from './returnService'

export function ReturnsWarrantyPage() {
  const { actor, language, t, refreshAppState } = useAppContext()
  const [returns, setReturns] = useState<ReturnRecord[]>([])
  const [warranties, setWarranties] = useState<WarrantyRecord[]>([])
  const [sales, setSales] = useState<SaleWithDetails[]>([])

  const [selectedSaleId, setSelectedSaleId] = useState('')
  const [selectedItemId, setSelectedItemId] = useState('')
  const [reason, setReason] = useState('')
  const [refundAmount, setRefundAmount] = useState('')
  const [warrantySearch, setWarrantySearch] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function loadData() {
    const [retRows, warRows, saleRows] = await Promise.all([
      listReturns(),
      listWarranties(warrantySearch),
      listSales(),
    ])
    setReturns(retRows)
    setWarranties(warRows)
    setSales(saleRows.filter((s) => s.sale.status !== 'VOIDED'))
  }

  useEffect(() => {
    void loadData()
  }, [warrantySearch])

  const activeSale = sales.find((s) => s.sale.id === selectedSaleId)

  async function handleCreateReturn(e: React.FormEvent) {
    e.preventDefault()
    if (!actor || !activeSale) return
    setError('')
    setSuccess('')
    try {
      const item = activeSale.items.find((i) => i.id === selectedItemId) ?? activeSale.items[0]
      if (!item) throw new Error('Select a sale item.')
      await createReturnRequest(
        {
          saleId: activeSale.sale.id,
          saleItemId: item.id,
          quantity: 1,
          returnType: 'REFUND',
          reason,
          refundAmount: Math.round(Number(refundAmount) || item.subtotal),
          refundMethod: 'CASH',
        },
        actor,
      )
      setReason('')
      setRefundAmount('')
      setSuccess(t('Return request created (awaiting inspection before restocking).', 'ပြန်အမ်းတောင်းဆိုမှု ဖန်တီးပြီးပါပြီ (စစ်ဆေးပြီးမှသာ စတော့ပြန်ဝင်ပါမည်)။'))
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create return.')
    }
  }

  async function handleInspect(ret: ReturnRecord, passed: boolean) {
    if (!actor) return
    const notes = window.prompt(t('Inspection notes:', 'စစ်ဆေးချက်မှတ်ချက်:'), passed ? 'Good condition — restock' : 'Damaged — do not restock')
    if (!notes?.trim()) return
    setError('')
    try {
      await inspectAndCompleteReturn(
        {
          returnId: ret.id,
          approved: true,
          conditionPassed: passed,
          restockApproved: passed,
          inspectionNotes: notes,
        },
        actor,
      )
      setSuccess(t('Return inspection completed.', 'ပြန်အမ်းပစ္စည်း စစ်ဆေးမှုပြီးစီးပါပြီ။'))
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Inspection failed.')
    }
  }

  async function handleWarrantyUpdate(w: WarrantyRecord) {
    if (!actor) return
    const next = (window.prompt('Repair status (PENDING / IN_REPAIR / REPAIRED / REPLACED):', w.repairStatus) || '').toUpperCase() as RepairStatus
    if (!next) return
    const note = window.prompt('Repair notes:', w.repairNotes ?? '') ?? ''
    try {
      await updateWarrantyRepair(w.id, next, note, actor)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update warranty.')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Returns & Warranty', 'ပစ္စည်းပြန်အမ်းနှင့် အာမခံ')}</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">{t('Returned devices require inspection before entering sellable stock.', 'ပြန်အမ်းပစ္စည်းများကို စစ်ဆေးပြီးမှသာ စတော့ထဲ ပြန်ထည့်ပါမည်။')}</p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
      {success && <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700"><CheckCircle2 size={15} />{success}</div>}

      <form onSubmit={handleCreateReturn} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><RotateCcw size={16} /> {t('New Customer Return', 'ဖောက်သည်ပြန်အမ်းစာရင်းသွင်းရန်')}</h2>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select value={selectedSaleId} onChange={(e) => { setSelectedSaleId(e.target.value); setSelectedItemId('') }} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            <option value="">{t('Select Receipt', 'ဘောင်ချာရွေးပါ')}</option>
            {sales.map((s) => <option key={s.sale.id} value={s.sale.id}>{s.sale.receiptNumber} · {formatMmk(s.sale.totalAmount)}</option>)}
          </select>
          <select value={selectedItemId || activeSale?.items[0]?.id || ''} onChange={(e) => setSelectedItemId(e.target.value)} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            {(activeSale?.items ?? []).map((i) => <option key={i.id} value={i.id}>{i.productName} {i.imei ? `(${i.imei})` : `x${i.quantity}`}</option>)}
          </select>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Return reason', 'အကြောင်းရင်း')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input type="number" min={0} value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} placeholder={t('Refund amount (MMK)', 'ပြန်အမ်းငွေ')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
        </div>
        <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Create Return Request', 'ပြန်အမ်းတောင်းဆိုမည်')}</button>
      </form>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Return History', 'ပြန်အမ်းမှတ်တမ်း')}</h2>
        {returns.length === 0 ? (
          <p className="py-5 text-center text-xs text-slate-400">{t('No returns recorded.', 'ပြန်အမ်းမှတ်တမ်း မရှိသေးပါ။')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">Return #</th>
                  <th className="py-2 pr-3">IMEI / Qty</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 pr-3">Refund</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Inspection</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {returns.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 pr-3 font-mono font-bold">{r.returnNumber}</td>
                    <td className="py-2.5 pr-3 font-mono">{r.imei ?? `Qty ${r.quantity}`}</td>
                    <td className="py-2.5 pr-3">{r.reason}</td>
                    <td className="py-2.5 pr-3">{formatMmk(r.refundAmount)}</td>
                    <td className="py-2.5 pr-3"><span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">{r.status}</span></td>
                    <td className="py-2.5 text-right space-x-2">
                      {r.status === 'PENDING_INSPECTION' && (
                        <>
                          <button type="button" onClick={() => void handleInspect(r, true)} className="font-bold text-emerald-600 hover:underline">{t('Pass & Restock', 'ကောင်း/ပြန်သွင်း')}</button>
                          <button type="button" onClick={() => void handleInspect(r, false)} className="font-bold text-rose-600 hover:underline">{t('Damaged', 'ပျက်စီး')}</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><Shield size={16} /> {t('Warranty & Repair Records', 'အာမခံနှင့် ပြုပြင်မှုမှတ်တမ်း')}</h2>
          <input value={warrantySearch} onChange={(e) => setWarrantySearch(e.target.value)} placeholder={t('Search IMEI or customer…', 'IMEI သို့မဟုတ် ဖောက်သည်ရှာရန်…')} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
        </div>
        {warranties.length === 0 ? (
          <p className="py-5 text-center text-xs text-slate-400">{t('No warranty records yet.', 'အာမခံမှတ်တမ်း မရှိသေးပါ။')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">IMEI</th>
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Expiry</th>
                  <th className="py-2 pr-3">Repair Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {warranties.map((w) => (
                  <tr key={w.id}>
                    <td className="py-2.5 pr-3 font-mono font-bold">{w.imei}</td>
                    <td className="py-2.5 pr-3">{w.customerName || 'Walk-in'} {w.customerPhone ? `(${w.customerPhone})` : ''}</td>
                    <td className="py-2.5 pr-3">{formatBusinessDateTime(w.expiryDate, language)}</td>
                    <td className="py-2.5 pr-3"><span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">{w.repairStatus}</span></td>
                    <td className="py-2.5 text-right">
                      <button type="button" onClick={() => void handleWarrantyUpdate(w)} className="font-bold text-blue-600 hover:underline">{t('Update Repair', 'ပြင်ဆင်မှုပြောင်း')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
