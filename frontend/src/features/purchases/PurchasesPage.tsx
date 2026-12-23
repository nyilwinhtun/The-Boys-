import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, ClipboardList, Plus, Truck } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import { db } from '../../data/local'
import type {
  PaymentMethod,
  ProductRecord,
  ProductVariantRecord,
  PurchaseItemRecord,
  PurchaseRecord,
  SupplierRecord,
  WarehouseRecord,
} from '../../data/local/types'
import { formatBusinessDateTime } from '../../lib/date'
import { formatMmk } from '../../lib/money'
import {
  createPurchaseOrder,
  createSupplier,
  listPurchases,
  listSuppliers,
  receivePurchaseOrder,
  recordSupplierPayment,
} from './purchaseService'

export function PurchasesPage() {
  const { actor, branches, language, t, refreshAppState } = useAppContext()
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([])
  const [purchases, setPurchases] = useState<Array<{ purchase: PurchaseRecord; items: PurchaseItemRecord[] }>>([])
  const [variants, setVariants] = useState<ProductVariantRecord[]>([])
  const [products, setProducts] = useState<ProductRecord[]>([])
  const [warehouses, setWarehouses] = useState<WarehouseRecord[]>([])

  const [supCode, setSupCode] = useState('')
  const [supName, setSupName] = useState('')
  const [supPhone, setSupPhone] = useState('')

  const [poSupplierId, setPoSupplierId] = useState('')
  const [poBranchId, setPoBranchId] = useState('')
  const [poWarehouseId, setPoWarehouseId] = useState('')
  const [poVariantId, setPoVariantId] = useState('')
  const [poQty, setPoQty] = useState('1')
  const [poUnitCost, setPoUnitCost] = useState('')
  const [poPayNow, setPoPayNow] = useState('')
  const [poPayMethod, setPoPayMethod] = useState<PaymentMethod>('CASH')

  const [receivingPo, setReceivingPo] = useState<{ purchase: PurchaseRecord; items: PurchaseItemRecord[] } | null>(null)
  const [recvQtyInput, setRecvQtyInput] = useState('')
  const [recvImeisInput, setRecvImeisInput] = useState('')

  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function loadData() {
    const [sups, pos, vars, prods, whs] = await Promise.all([
      listSuppliers(),
      listPurchases(),
      db.variants.where('status').equals('ACTIVE').toArray(),
      db.products.where('status').equals('ACTIVE').toArray(),
      db.warehouses.where('status').equals('ACTIVE').toArray(),
    ])
    setSuppliers(sups)
    setPurchases(pos)
    setVariants(vars)
    setProducts(prods)
    setWarehouses(whs)
    if (!poSupplierId && sups[0]) setPoSupplierId(sups[0].id)
    if (!poBranchId && branches[0]) setPoBranchId(branches[0].id)
    if (!poVariantId && vars[0]) setPoVariantId(vars[0].id)
  }

  useEffect(() => {
    void loadData()
  }, [branches])

  const branchWarehouses = useMemo(
    () => warehouses.filter((w) => w.branchId === poBranchId),
    [warehouses, poBranchId],
  )
  useEffect(() => {
    if (branchWarehouses[0] && !branchWarehouses.some((w) => w.id === poWarehouseId)) {
      setPoWarehouseId(branchWarehouses[0].id)
    }
  }, [branchWarehouses, poWarehouseId])

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const variantById = useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants])
  const supplierById = useMemo(() => new Map(suppliers.map((s) => [s.id, s])), [suppliers])

  async function handleCreateSupplier(e: React.FormEvent) {
    e.preventDefault()
    if (!actor) return
    setError('')
    setSuccess('')
    try {
      await createSupplier({ code: supCode, name: supName, phone: supPhone }, actor)
      setSupCode('')
      setSupName('')
      setSupPhone('')
      setSuccess(t('Supplier registered.', 'ပေးသွင်းသူ စာရင်းသွင်းပြီးပါပြီ။'))
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create supplier.')
    }
  }

  async function handleCreatePo(e: React.FormEvent) {
    e.preventDefault()
    if (!actor) return
    setError('')
    setSuccess('')
    try {
      const qty = Math.round(Number(poQty))
      const cost = Math.round(Number(poUnitCost))
      const paid = Math.round(Number(poPayNow) || 0)
      await createPurchaseOrder(
        {
          supplierId: poSupplierId,
          branchId: poBranchId,
          warehouseId: poWarehouseId,
          items: [{ variantId: poVariantId, orderedQty: qty, unitCost: cost }],
          ...(paid > 0 ? { initialPayment: { method: poPayMethod, amount: paid } } : {}),
        },
        actor,
      )
      setPoUnitCost('')
      setPoPayNow('')
      setSuccess(t('Purchase order created. Receive goods to add stock.', 'အဝယ်အော်ဒါ ဖန်တီးပြီးပါပြီ။ ပစ္စည်းလက်ခံမှသာ စတော့တိုးပါမည်။'))
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create purchase order.')
    }
  }

  async function handleReceiveSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!actor || !receivingPo) return
    setError('')
    setSuccess('')
    try {
      const item = receivingPo.items[0]
      if (!item) return
      if (item.trackingMode === 'IMEI') {
        const lines = recvImeisInput
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((line) => {
            const [imei, secondaryImei] = line.split(/[,\s]+/)
            return { imei: imei ?? '', ...(secondaryImei ? { secondaryImei } : {}) }
          })
        await receivePurchaseOrder(receivingPo.purchase.id, [{ purchaseItemId: item.id, imeis: lines }], actor)
      } else {
        const qty = Math.round(Number(recvQtyInput))
        await receivePurchaseOrder(receivingPo.purchase.id, [{ purchaseItemId: item.id, receiveQty: qty }], actor)
      }
      setReceivingPo(null)
      setRecvQtyInput('')
      setRecvImeisInput('')
      setSuccess(t('Goods received into inventory.', 'ပစ္စည်းလက်ခံပြီး စတော့ထည့်သွင်းပြီးပါပြီ။'))
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Receiving failed.')
    }
  }

  async function handlePaySupplier(po: PurchaseRecord) {
    if (!actor) return
    const rem = po.totalAmount - po.paidAmount
    const raw = window.prompt(t(`Pay supplier (Remaining: ${formatMmk(rem)}):`, `ပေးသွင်းသူသို့ ငွေချေရန် (ကျန်ငွေ ${formatMmk(rem)}):`), String(rem))
    if (!raw) return
    const amount = Math.round(Number(raw))
    if (!Number.isFinite(amount) || amount <= 0) return
    const method = (window.prompt('Method (CASH / KBZPAY / WAVEPAY):', 'CASH') || 'CASH').toUpperCase() as PaymentMethod
    try {
      await recordSupplierPayment({ purchaseId: po.id, method, amount }, actor)
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment failed.')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Purchases & Suppliers', 'ဝယ်ယူမှုနှင့် ပေးသွင်းသူများ')}</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">{t('Stock increases only after goods receiving confirmation.', 'ပစ္စည်းလက်ခံအတည်ပြုပြီးမှသာ စတော့တိုးပါမည်။')}</p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
      {success && <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700"><CheckCircle2 size={15} />{success}</div>}

      <div className="grid gap-5 lg:grid-cols-2">
        <form onSubmit={handleCreateSupplier} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><Plus size={16} /> {t('Register Supplier', 'ပေးသွင်းသူအသစ်ထည့်ရန်')}</h2>
          <div className="grid gap-2 sm:grid-cols-3">
            <input value={supCode} onChange={(e) => setSupCode(e.target.value)} placeholder="Code (SUP-01)" required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={supName} onChange={(e) => setSupName(e.target.value)} placeholder={t('Supplier name', 'အမည်')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input value={supPhone} onChange={(e) => setSupPhone(e.target.value)} placeholder={t('Phone', 'ဖုန်း')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white dark:bg-blue-600">{t('Save Supplier', 'သိမ်းဆည်းမည်')}</button>
        </form>

        <form onSubmit={handleCreatePo} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><ClipboardList size={16} /> {t('New Purchase Order', 'အဝယ်အော်ဒါအသစ်')}</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <select value={poSupplierId} onChange={(e) => setPoSupplierId(e.target.value)} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              <option value="">{t('Select Supplier', 'ပေးသွင်းသူရွေးပါ')}</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
            </select>
            <select value={poBranchId} onChange={(e) => setPoBranchId(e.target.value)} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <select value={poWarehouseId} onChange={(e) => setPoWarehouseId(e.target.value)} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {branchWarehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
            <select value={poVariantId} onChange={(e) => setPoVariantId(e.target.value)} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {variants.map((v) => {
                const p = productById.get(v.productId)
                return <option key={v.id} value={v.id}>{p?.name} · {v.sku}</option>
              })}
            </select>
            <input type="number" min={1} value={poQty} onChange={(e) => setPoQty(e.target.value)} placeholder="Qty" required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input type="number" min={0} value={poUnitCost} onChange={(e) => setPoUnitCost(e.target.value)} placeholder={t('Unit Cost (MMK)', 'တစ်ခုဝယ်ဈေး (MMK)')} required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input type="number" min={0} value={poPayNow} onChange={(e) => setPoPayNow(e.target.value)} placeholder={t('Initial Payment (optional)', 'စရန်/ပေးချေငွေ')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <select value={poPayMethod} onChange={(e) => setPoPayMethod(e.target.value as PaymentMethod)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              <option value="CASH">CASH</option>
              <option value="KBZPAY">KBZPAY</option>
              <option value="WAVEPAY">WAVEPAY</option>
            </select>
          </div>
          <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Create Purchase Order', 'အဝယ်အော်ဒါ ဖန်တီးမည်')}</button>
        </form>
      </div>

      {/* Purchase History */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Purchase History', 'အဝယ်မှတ်တမ်း')}</h2>
        {purchases.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">{t('No purchase orders yet.', 'အဝယ်အော်ဒါ မရှိသေးပါ။')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">PO #</th>
                  <th className="py-2 pr-3">Supplier</th>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Total / Paid</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {purchases.map(({ purchase: po, items }) => (
                  <tr key={po.id}>
                    <td className="py-2.5 pr-3 font-mono font-bold">{po.purchaseNumber}</td>
                    <td className="py-2.5 pr-3">{supplierById.get(po.supplierId)?.name ?? po.supplierId}</td>
                    <td className="py-2.5 pr-3 text-slate-500">{formatBusinessDateTime(po.occurredAt, language)}</td>
                    <td className="py-2.5 pr-3">{formatMmk(po.totalAmount)} / <span className="font-semibold text-emerald-700">{formatMmk(po.paidAmount)}</span></td>
                    <td className="py-2.5 pr-3"><span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">{po.status} · {po.paymentStatus}</span></td>
                    <td className="py-2.5 text-right space-x-2">
                      {(po.status === 'ORDERED' || po.status === 'PARTIAL_RECEIVED') && (
                        <button type="button" onClick={() => setReceivingPo({ purchase: po, items })} className="inline-flex items-center gap-1 font-bold text-blue-600 hover:underline">
                          <Truck size={12} /> {t('Receive', 'ပစ္စည်းလက်ခံ')}
                        </button>
                      )}
                      {po.paymentStatus !== 'PAID' && (
                        <button type="button" onClick={() => void handlePaySupplier(po)} className="font-bold text-emerald-600 hover:underline">
                          {t('Pay', 'ငွေချေ')}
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

      {receivingPo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={() => setReceivingPo(null)}>
          <form onSubmit={handleReceiveSubmit} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">{t('Receive Stock for', 'ပစ္စည်းလက်ခံရန် —')} {receivingPo.purchase.purchaseNumber}</h3>
            {receivingPo.items.map((item) => {
              const v = variantById.get(item.variantId)
              const p = v ? productById.get(v.productId) : undefined
              return (
                <div key={item.id} className="space-y-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800">
                  <p className="font-bold">{p?.name} · {v?.sku}</p>
                  <p>Ordered: {item.orderedQty} · Received: {item.receivedQty}</p>
                  {item.trackingMode === 'IMEI' ? (
                    <textarea
                      rows={4}
                      value={recvImeisInput}
                      onChange={(e) => setRecvImeisInput(e.target.value)}
                      placeholder={t('Enter 15-digit IMEI per line (optional ",IMEI2")', 'တစ်ကြောင်းလျှင် ၁၅ လုံး IMEI ထည့်ပါ (IMEI2 ပါလျှင် , ခံပါ)')}
                      required
                      className="w-full rounded-lg border border-slate-200 p-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  ) : (
                    <input
                      type="number"
                      min={1}
                      max={item.orderedQty - item.receivedQty}
                      value={recvQtyInput}
                      onChange={(e) => setRecvQtyInput(e.target.value)}
                      placeholder={t('Quantity received', 'လက်ခံရရှိသည့်အရေအတွက်')}
                      required
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  )}
                </div>
              )
            })}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReceivingPo(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold">{t('Cancel', 'မလုပ်တော့ပါ')}</button>
              <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Confirm Receiving', 'လက်ခံအတည်ပြုမည်')}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
