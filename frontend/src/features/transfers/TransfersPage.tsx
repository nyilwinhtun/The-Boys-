import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Truck } from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import { db } from '../../data/local'
import type {
  ProductRecord,
  ProductVariantRecord,
  TransferItemRecord,
  TransferRecord,
  WarehouseRecord,
} from '../../data/local/types'
import { formatBusinessDateTime } from '../../lib/date'
import {
  approveTransfer,
  dispatchTransfer,
  listTransfers,
  receiveTransfer,
  requestTransfer,
} from './transferService'

export function TransfersPage() {
  const { actor, branches, language, t, refreshAppState } = useAppContext()
  const [transfers, setTransfers] = useState<Array<{ transfer: TransferRecord; items: TransferItemRecord[] }>>([])
  const [warehouses, setWarehouses] = useState<WarehouseRecord[]>([])
  const [variants, setVariants] = useState<ProductVariantRecord[]>([])
  const [products, setProducts] = useState<ProductRecord[]>([])

  const [fromBranchId, setFromBranchId] = useState('')
  const [toBranchId, setToBranchId] = useState('')
  const [variantId, setVariantId] = useState('')
  const [imeiInput, setImeiInput] = useState('')
  const [qtyInput, setQtyInput] = useState('1')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function loadData() {
    const [trfRows, whRows, varRows, prodRows] = await Promise.all([
      listTransfers(),
      db.warehouses.where('status').equals('ACTIVE').toArray(),
      db.variants.where('status').equals('ACTIVE').toArray(),
      db.products.where('status').equals('ACTIVE').toArray(),
    ])
    setTransfers(trfRows)
    setWarehouses(whRows)
    setVariants(varRows)
    setProducts(prodRows)
    if (!fromBranchId && branches[0]) setFromBranchId(branches[0].id)
    if (!toBranchId && branches[1]) setToBranchId(branches[1].id)
    if (!variantId && varRows[0]) setVariantId(varRows[0].id)
  }

  useEffect(() => {
    void loadData()
  }, [branches])

  const branchById = useMemo(() => new Map(branches.map((b) => [b.id, b])), [branches])
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const variantById = useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants])

  const selectedVariant = variantById.get(variantId)
  const selectedProduct = selectedVariant ? productById.get(selectedVariant.productId) : undefined

  async function handleRequest(e: React.FormEvent) {
    e.preventDefault()
    if (!actor || !selectedVariant || !selectedProduct) return
    setError('')
    setSuccess('')
    try {
      const fromWh = warehouses.find((w) => w.branchId === fromBranchId)
      const toWh = warehouses.find((w) => w.branchId === toBranchId)
      if (!fromWh || !toWh) throw new Error('Source or destination warehouse not found.')
      await requestTransfer(
        {
          fromBranchId,
          fromWarehouseId: fromWh.id,
          toBranchId,
          toWarehouseId: toWh.id,
          items: [
            selectedProduct.trackingMode === 'IMEI'
              ? { variantId: selectedVariant.id, trackingMode: 'IMEI', imei: imeiInput, requestedQty: 1 }
              : { variantId: selectedVariant.id, trackingMode: 'QUANTITY', requestedQty: Math.round(Number(qtyInput)) },
          ],
          notes,
        },
        actor,
      )
      setImeiInput('')
      setNotes('')
      setSuccess(t('Transfer requested.', 'ပစ္စည်းလွှဲပြောင်းမှု တောင်းဆိုပြီးပါပြီ။'))
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.')
    }
  }

  async function handleAction(fn: () => Promise<unknown>, msg: string) {
    setError('')
    setSuccess('')
    try {
      await fn()
      setSuccess(msg)
      await loadData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.')
    }
  }

  async function handleReceive(trf: TransferRecord, items: TransferItemRecord[]) {
    if (!actor) return
    const item = items[0]
    if (!item) return
    const raw = window.prompt(
      t(`Confirm received quantity (Dispatched: ${item.dispatchedQty}):`, `လက်ခံရရှိသည့်အရေအတွက် (ပို့လိုက်သည်: ${item.dispatchedQty}):`),
      String(item.dispatchedQty),
    )
    if (raw === null) return
    const receivedQty = Math.round(Number(raw))
    const discrepancyNote =
      receivedQty < item.dispatchedQty
        ? window.prompt(t('Discrepancy note (required for shortage):', 'ကွာဟချက်မှတ်ချက် ထည့်ပါ:')) || 'Shortage reported'
        : undefined
    await handleAction(
      () => receiveTransfer(trf.id, [{ transferItemId: item.id, receivedQty, discrepancyNote }], actor),
      t('Transfer receiving confirmed.', 'လွှဲပြောင်းပစ္စည်း လက်ခံအတည်ပြုပြီးပါပြီ။'),
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Stock Transfers', 'ဆိုင်ခွဲပစ္စည်းလွှဲပြောင်းမှု')}</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">{t('Destination stock increases only upon receiving confirmation.', 'လက်ခံအတည်ပြုပြီးမှသာ လက်ခံဆိုင်ခွဲစတော့ တိုးပါမည်။')}</p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
      {success && <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700"><CheckCircle2 size={15} />{success}</div>}

      <form onSubmit={handleRequest} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><Truck size={16} /> {t('Request Stock Transfer', 'ပစ္စည်းလွှဲပြောင်းမှု တောင်းဆိုရန်')}</h2>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select value={fromBranchId} onChange={(e) => setFromBranchId(e.target.value)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            {branches.map((b) => <option key={b.id} value={b.id}>From: {b.name}</option>)}
          </select>
          <select value={toBranchId} onChange={(e) => setToBranchId(e.target.value)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            {branches.map((b) => <option key={b.id} value={b.id}>To: {b.name}</option>)}
          </select>
          <select value={variantId} onChange={(e) => setVariantId(e.target.value)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            {variants.map((v) => {
              const p = productById.get(v.productId)
              return <option key={v.id} value={v.id}>{p?.name} · {v.sku}</option>
            })}
          </select>
          {selectedProduct?.trackingMode === 'IMEI' ? (
            <input value={imeiInput} onChange={(e) => setImeiInput(e.target.value)} placeholder="15-digit IMEI" required className="rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          ) : (
            <input type="number" min={1} value={qtyInput} onChange={(e) => setQtyInput(e.target.value)} placeholder="Qty" required className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('Notes (optional)', 'မှတ်ချက်')} className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          <button type="submit" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white">{t('Submit Request', 'တောင်းဆိုမည်')}</button>
        </div>
      </form>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('Transfer History', 'လွှဲပြောင်းမှုမှတ်တမ်း')}</h2>
        {transfers.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">{t('No transfers yet.', 'လွှဲပြောင်းမှု မရှိသေးပါ။')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">Transfer #</th>
                  <th className="py-2 pr-3">Route</th>
                  <th className="py-2 pr-3">Item</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Updated</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {transfers.map(({ transfer: trf, items }) => {
                  const first = items[0]
                  const v = first ? variantById.get(first.variantId) : undefined
                  const p = v ? productById.get(v.productId) : undefined
                  return (
                    <tr key={trf.id}>
                      <td className="py-2.5 pr-3 font-mono font-bold">{trf.transferNumber}</td>
                      <td className="py-2.5 pr-3">{branchById.get(trf.fromBranchId)?.name} → {branchById.get(trf.toBranchId)?.name}</td>
                      <td className="py-2.5 pr-3">{p?.name} {first?.imei ? `(${first.imei})` : `x${first?.requestedQty ?? 0}`}</td>
                      <td className="py-2.5 pr-3"><span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">{trf.status}</span></td>
                      <td className="py-2.5 pr-3 text-slate-500">{formatBusinessDateTime(trf.updatedAt, language)}</td>
                      <td className="py-2.5 text-right space-x-2">
                        {trf.status === 'REQUESTED' && actor && (
                          <button type="button" onClick={() => void handleAction(() => approveTransfer(trf.id, actor), 'Approved')} className="font-bold text-blue-600 hover:underline">
                            {t('Approve', 'ခွင့်ပြု')}
                          </button>
                        )}
                        {trf.status === 'APPROVED' && actor && (
                          <button type="button" onClick={() => void handleAction(() => dispatchTransfer(trf.id, actor), 'Dispatched (in transit)')} className="font-bold text-amber-600 hover:underline">
                            {t('Dispatch', 'ပို့ဆောင်')}
                          </button>
                        )}
                        {trf.status === 'DISPATCHED' && actor && (
                          <button type="button" onClick={() => void handleReceive(trf, items)} className="font-bold text-emerald-600 hover:underline">
                            {t('Confirm Receive', 'လက်ခံအတည်ပြု')}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
