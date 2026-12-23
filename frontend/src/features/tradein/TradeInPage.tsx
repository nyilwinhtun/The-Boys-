import { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, CheckCircle2 } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import { db } from '../../data/local'
import type { ProductRecord, ProductVariantRecord, TradeInRecord, WarehouseRecord } from '../../data/local/types'
import { formatMmk } from '../../lib/money'
import {
  createTradeIn,
  listTradeIns,
  markTradeInInspecting,
  registerApprovedTradeInToStock,
  reviewTradeIn,
} from './tradeInService'

export function TradeInPage() {
  const { actor, branches, activeBranchId, t, refreshAppState } = useAppContext()
  const shopBranches = useMemo(() => branches.filter((b) => b.type === 'BRANCH'), [branches])

  const [tradeIns, setTradeIns] = useState<TradeInRecord[]>([])
  const [warehouses, setWarehouses] = useState<WarehouseRecord[]>([])
  const [variants, setVariants] = useState<ProductVariantRecord[]>([])
  const [products, setProducts] = useState<ProductRecord[]>([])

  const [branchId, setBranchId] = useState(activeBranchId)
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [imei, setImei] = useState('')
  const [secondaryImei, setSecondaryImei] = useState('')
  const [brand, setBrand] = useState('')
  const [model, setModel] = useState('')
  const [condition, setCondition] = useState('')
  const [estimatedValue, setEstimatedValue] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function loadData() {
    const [tiRows, whRows, varRows, prodRows] = await Promise.all([
      listTradeIns(),
      db.warehouses.where('status').equals('ACTIVE').toArray(),
      db.variants.where('status').equals('ACTIVE').toArray(),
      db.products.where('status').equals('ACTIVE').toArray(),
    ])
    setTradeIns(tiRows)
    setWarehouses(whRows)
    setVariants(varRows)
    setProducts(prodRows)
    if (!branchId && shopBranches[0]) setBranchId(shopBranches[0].id)
  }

  useEffect(() => {
    void loadData()
  }, [shopBranches])

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!actor) return
    setError('')
    setSuccess('')
    try {
      const wh = warehouses.find((w) => w.branchId === branchId)
      if (!wh) throw new Error('Select a branch with an active warehouse.')
      await createTradeIn(
        {
          branchId,
          warehouseId: wh.id,
          customerName,
          customerPhone,
          imei,
          secondaryImei: secondaryImei || undefined,
          brand,
          model,
          condition,
          estimatedValue: Math.round(Number(estimatedValue)),
          inspectionNotes: notes,
        },
        actor,
      )
      setCustomerName('')
      setCustomerPhone('')
      setImei('')
      setSecondaryImei('')
      setBrand('')
      setModel('')
      setCondition('')
      setEstimatedValue('')
      setNotes('')
      setSuccess(t('Trade-in submitted as PENDING.', 'အလဲအထပ်စာရင်း PENDING အဖြစ် သိမ်းဆည်းပြီးပါပြီ။'))
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create trade-in.')
    }
  }

  async function handleApprove(ti: TradeInRecord) {
    if (!actor) return
    const raw = window.prompt(t('Approved acquisition cost (MMK):', 'အတည်ပြုဝယ်ဈေး (MMK):'), String(ti.estimatedValue))
    if (!raw) return
    try {
      await reviewTradeIn({ tradeInId: ti.id, approved: true, approvedCost: Math.round(Number(raw)) }, actor)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval failed.')
    }
  }

  async function handleReject(ti: TradeInRecord) {
    if (!actor) return
    const reason = window.prompt(t('Rejection reason:', 'ငြင်းပယ်ရသည့်အကြောင်းရင်း:'))
    if (!reason?.trim()) return
    try {
      await reviewTradeIn({ tradeInId: ti.id, approved: false, rejectionReason: reason }, actor)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rejection failed.')
    }
  }

  async function handleRegisterStock(ti: TradeInRecord) {
    if (!actor) return
    const imeiVariants = variants.filter((v) => productById.get(v.productId)?.trackingMode === 'IMEI')
    if (!imeiVariants.length) {
      setError(t('Create an IMEI-tracked phone product in Inventory first.', 'ပစ္စည်းအမျိုးအစားတွင် IMEI ဖုန်းတစ်မျိုး အရင်ဖန်တီးပါ။'))
      return
    }
    const listText = imeiVariants.map((v, idx) => `${idx + 1}. ${productById.get(v.productId)?.name} (${v.sku})`).join('\n')
    const pick = window.prompt(`Select variant number to stock:\n${listText}`, '1')
    if (!pick) return
    const chosen = imeiVariants[Number(pick) - 1]
    if (!chosen) return
    try {
      await registerApprovedTradeInToStock(ti.id, chosen.id, actor)
      setSuccess(t('Approved trade-in registered to sellable stock.', 'အတည်ပြုပြီးဖုန်းကို ရောင်းချနိုင်သော စတော့ထဲ ထည့်သွင်းပြီးပါပြီ။'))
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stock registration failed.')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Used-Phone Trade-In', 'ဖုန်းအလဲအထပ် စီမံခန့်ခွဲမှု')}</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">{t('PENDING → INSPECTING → APPROVED → STOCK REGISTERED', 'စစ်ဆေးအတည်ပြုပြီးမှသာ စတော့ထဲ ထည့်သွင်းနိုင်ပါသည်။')}</p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
      {success && <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700"><CheckCircle2 size={15} />{success}</div>}

      <form onSubmit={handleCreate} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><ArrowLeftRight size={16} /> {t('New Trade-In Intake', 'အလဲအထပ်အသစ် လက်ခံရန်')}</h2>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            {shopBranches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder={t('Customer name', 'ဖောက်သည်အမည်')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder={t('Phone', 'ဖုန်း')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={imei} onChange={(e) => setImei(e.target.value)} placeholder="IMEI 1 (15 digits)" required className="rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={secondaryImei} onChange={(e) => setSecondaryImei(e.target.value)} placeholder="IMEI 2 (optional)" className="rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder={t('Brand (e.g. Apple)', 'တံဆိပ်')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={t('Model (e.g. iPhone 13)', 'မော်ဒယ်')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={condition} onChange={(e) => setCondition(e.target.value)} placeholder={t('Condition (e.g. 88% batt)', 'အခြေအနေ')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input type="number" min={0} value={estimatedValue} onChange={(e) => setEstimatedValue(e.target.value)} placeholder={t('Estimated Value (MMK)', 'ခန့်မှန်းတန်ဖိုး')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('Inspection notes', 'စစ်ဆေးချက်မှတ်ချက်')} className="sm:col-span-3 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
        </div>
        <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Submit Trade-In', 'တင်သွင်းမည်')}</button>
      </form>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Trade-In History', 'အလဲအထပ်မှတ်တမ်း')}</h2>
        {tradeIns.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">{t('No trade-ins yet.', 'အလဲအထပ်မှတ်တမ်း မရှိသေးပါ။')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">#</th>
                  <th className="py-2 pr-3">Device & IMEI</th>
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Value / Cost</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {tradeIns.map((ti) => (
                  <tr key={ti.id}>
                    <td className="py-2.5 pr-3 font-mono font-bold">{ti.tradeInNumber}</td>
                    <td className="py-2.5 pr-3">{ti.brand} {ti.model}<div className="font-mono text-[10px] text-slate-500">{ti.imei}</div></td>
                    <td className="py-2.5 pr-3">{ti.customerName}</td>
                    <td className="py-2.5 pr-3">{formatMmk(ti.approvedCost ?? ti.estimatedValue)}</td>
                    <td className="py-2.5 pr-3"><span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">{ti.status}</span></td>
                    <td className="py-2.5 text-right space-x-2">
                      {ti.status === 'PENDING' && actor && (
                        <button type="button" onClick={() => void markTradeInInspecting(ti.id, 'Inspecting device', actor).then(loadData)} className="text-slate-600 hover:underline">
                          {t('Inspect', 'စစ်ဆေး')}
                        </button>
                      )}
                      {(ti.status === 'PENDING' || ti.status === 'INSPECTING') && (
                        <>
                          <button type="button" onClick={() => void handleApprove(ti)} className="font-bold text-emerald-600 hover:underline">{t('Approve', 'အတည်ပြု')}</button>
                          <button type="button" onClick={() => void handleReject(ti)} className="font-bold text-rose-600 hover:underline">{t('Reject', 'ငြင်းပယ်')}</button>
                        </>
                      )}
                      {ti.status === 'APPROVED' && (
                        <button type="button" onClick={() => void handleRegisterStock(ti)} className="font-bold text-blue-600 hover:underline">
                          {t('Register Stock', 'စတော့သွင်း')}
                        </button>
                      )}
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
