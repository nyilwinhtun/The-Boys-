import { useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2, CreditCard, Plus, Printer, Receipt, Search,
  ShoppingCart, Trash2, XCircle,
} from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import { db } from '../../data/local'
import type {
  ImeiUnitRecord,
  PaymentMethod,
  ProductRecord,
  ProductVariantRecord,
  UserProfileRecord,
  WarehouseRecord,
} from '../../data/local/types'
import { formatBusinessDateTime } from '../../lib/date'
import { formatMmk } from '../../lib/money'
import { findCatalogueOrImeiByScan } from '../inventory/catalogueService'
import { listBranchStockBalances, type BranchStockBalance } from '../stock/stockService'
import {
  createSale,
  listSales,
  recordSaleDueCollection,
  voidSale,
  type PosCartItemInput,
  type PosPaymentInput,
  type SaleWithDetails,
} from './posService'

interface CartRow extends PosCartItemInput {
  key: string
  productName: string
  variantLabel: string
}

export function PosPage() {
  const { actor, branches, activeBranchId, setActiveBranchId, language, t, refreshAppState } = useAppContext()
  const shopBranches = useMemo(() => branches.filter((b) => b.type === 'BRANCH'), [branches])

  const [warehouses, setWarehouses] = useState<WarehouseRecord[]>([])
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('')
  const [balances, setBalances] = useState<BranchStockBalance[]>([])
  const [imeiUnits, setImeiUnits] = useState<ImeiUnitRecord[]>([])
  const [variants, setVariants] = useState<ProductVariantRecord[]>([])
  const [products, setProducts] = useState<ProductRecord[]>([])
  const [sales, setSales] = useState<SaleWithDetails[]>([])
  const [owners, setOwners] = useState<UserProfileRecord[]>([])

  const [scanInput, setScanInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [cart, setCart] = useState<CartRow[]>([])
  const [orderDiscount, setOrderDiscount] = useState('')
  const [discountReason, setDiscountReason] = useState('')
  const [ownerOverrideId, setOwnerOverrideId] = useState('')

  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [allowPartial, setAllowPartial] = useState(false)

  const [payCash, setPayCash] = useState('')
  const [payKbz, setPayKbz] = useState('')
  const [kbzRef, setKbzRef] = useState('')
  const [payWave, setPayWave] = useState('')
  const [waveRef, setWaveRef] = useState('')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')
  const [activeReceipt, setActiveReceipt] = useState<SaleWithDetails | null>(null)
  const [pickingImeiFor, setPickingImeiFor] = useState<BranchStockBalance | null>(null)

  const effectiveBranchId = useMemo(() => {
    if (shopBranches.some((b) => b.id === activeBranchId)) return activeBranchId
    return shopBranches[0]?.id ?? ''
  }, [shopBranches, activeBranchId])

  async function loadPosData() {
    if (!effectiveBranchId) return
    const [whRows, balRows, imeiRows, varRows, prodRows, saleRows, userRows] = await Promise.all([
      db.warehouses.where('branchId').equals(effectiveBranchId).toArray(),
      listBranchStockBalances(effectiveBranchId),
      db.imeiUnits.where('branchId').equals(effectiveBranchId).toArray(),
      db.variants.where('status').equals('ACTIVE').toArray(),
      db.products.where('status').equals('ACTIVE').toArray(),
      listSales(effectiveBranchId),
      db.users.where('role').equals('OWNER').toArray(),
    ])
    const activeWh = whRows.filter((w) => w.status === 'ACTIVE')
    setWarehouses(activeWh)
    setSelectedWarehouseId((prev) => (activeWh.some((w) => w.id === prev) ? prev : activeWh[0]?.id ?? ''))
    setBalances(balRows.filter((b) => b.quantityOnHand > 0))
    setImeiUnits(imeiRows.filter((u) => u.status === 'IN_STOCK'))
    setVariants(varRows)
    setProducts(prodRows)
    setSales(saleRows.slice(0, 20))
    setOwners(userRows.filter((u) => u.status === 'ACTIVE'))
  }

  useEffect(() => {
    void loadPosData()
  }, [effectiveBranchId])

  const variantById = useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants])
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  const subtotal = useMemo(
    () => cart.reduce((sum, item) => sum + item.unitPrice * item.quantity - (item.discountAmount ?? 0), 0),
    [cart],
  )
  const discountNum = Math.max(0, Math.round(Number(orderDiscount) || 0))
  const totalAmount = Math.max(0, subtotal - discountNum)

  const cashNum = Math.max(0, Math.round(Number(payCash) || 0))
  const kbzNum = Math.max(0, Math.round(Number(payKbz) || 0))
  const waveNum = Math.max(0, Math.round(Number(payWave) || 0))
  const totalPaid = cashNum + kbzNum + waveNum

  function addAccessoryToCart(variant: ProductVariantRecord, product: ProductRecord) {
    setError('')
    setCart((prev) => {
      const existing = prev.find((c) => c.variantId === variant.id && c.trackingMode === 'QUANTITY')
      if (existing) {
        return prev.map((c) => (c.key === existing.key ? { ...c, quantity: c.quantity + 1 } : c))
      }
      return [
        ...prev,
        {
          key: `qty:${variant.id}`,
          variantId: variant.id,
          trackingMode: 'QUANTITY',
          quantity: 1,
          unitPrice: variant.retailPrice,
          productName: product.name,
          variantLabel: [variant.model, variant.storage, variant.color].filter(Boolean).join(' · ') || variant.sku,
        },
      ]
    })
  }

  function addImeiToCart(unit: ImeiUnitRecord, variant: ProductVariantRecord, product: ProductRecord) {
    setError('')
    if (unit.branchId !== effectiveBranchId || unit.warehouseId !== selectedWarehouseId) {
      setError(t('This IMEI is not in the selected branch/warehouse.', 'ဤ IMEI သည် ရွေးချယ်ထားသော ဆိုင်ခွဲ/ဂိုဒေါင်တွင် မရှိပါ။'))
      return
    }
    setCart((prev) => {
      if (prev.some((c) => c.imei === unit.imei)) {
        setError(t('This IMEI is already in the cart.', 'ဤ IMEI ကို ခြင်းတောင်းထဲ ထည့်ပြီးသားဖြစ်သည်။'))
        return prev
      }
      return [
        ...prev,
        {
          key: `imei:${unit.imei}`,
          variantId: variant.id,
          trackingMode: 'IMEI',
          imei: unit.imei,
          quantity: 1,
          unitPrice: variant.retailPrice,
          warrantyMonths: 12,
          productName: product.name,
          variantLabel: [variant.model, variant.storage, variant.color].filter(Boolean).join(' · ') || variant.sku,
        },
      ]
    })
    setPickingImeiFor(null)
  }

  async function handleScanSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    const q = scanInput.trim()
    if (!q) return
    const res = await findCatalogueOrImeiByScan(q)
    if (!res) {
      setError(t(`No product or IMEI found for "${q}".`, `"${q}" နှင့်ကိုက်ညီသော ပစ္စည်း သို့မဟုတ် IMEI မတွေ့ပါ။`))
      return
    }
    if (res.type === 'IMEI') {
      const unit = await db.imeiUnits.get(res.imei)
      if (!unit || unit.status !== 'IN_STOCK') {
        setError(t(`IMEI ${res.imei} is not IN_STOCK.`, `IMEI ${res.imei} သည် လက်ကျန်မရှိပါ (${res.unitStatus})။`))
        return
      }
      addImeiToCart(unit, res.variant, res.product)
      setScanInput('')
    } else if (res.product.trackingMode === 'QUANTITY') {
      addAccessoryToCart(res.variant, res.product)
      setScanInput('')
    } else {
      const bal = balances.find((b) => b.variantId === res.variant.id)
      if (bal) setPickingImeiFor(bal)
      setScanInput('')
    }
  }

  function fillExactCash() {
    setPayCash(String(totalAmount))
    setPayKbz('')
    setPayWave('')
  }

  async function handleCheckout() {
    if (!actor) return
    setError('')
    setSuccessMsg('')
    setBusy(true)
    try {
      const payments: PosPaymentInput[] = []
      if (cashNum > 0) payments.push({ method: 'CASH', amount: cashNum })
      if (kbzNum > 0) payments.push({ method: 'KBZPAY', amount: kbzNum, referenceNumber: kbzRef })
      if (waveNum > 0) payments.push({ method: 'WAVEPAY', amount: waveNum, referenceNumber: waveRef })

      const overrideActor = ownerOverrideId ? owners.find((o) => o.id === ownerOverrideId) : undefined
      const result = await createSale(
        {
          branchId: effectiveBranchId,
          warehouseId: selectedWarehouseId,
          customerName,
          customerPhone,
          items: cart.map((c) => ({
            variantId: c.variantId,
            trackingMode: c.trackingMode,
            imei: c.imei,
            quantity: c.quantity,
            unitPrice: c.unitPrice,
            discountAmount: c.discountAmount,
            warrantyMonths: c.warrantyMonths,
          })),
          orderDiscountAmount: discountNum,
          discountReason,
          payments,
          allowPartialPayment: allowPartial,
        },
        actor,
        overrideActor,
      )

      setActiveReceipt(result)
      setCart([])
      setOrderDiscount('')
      setDiscountReason('')
      setPayCash('')
      setPayKbz('')
      setKbzRef('')
      setPayWave('')
      setWaveRef('')
      setCustomerName('')
      setCustomerPhone('')
      setAllowPartial(false)
      setSuccessMsg(t(`Sale ${result.sale.receiptNumber} completed!`, `အရောင်းဘောင်ချာ ${result.sale.receiptNumber} အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ။`))
      await loadPosData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed.')
    } finally {
      setBusy(false)
    }
  }

  async function handleVoidSale(saleId: string) {
    if (!actor) return
    const reason = window.prompt(t('Enter reason to void this sale:', 'အရောင်းပယ်ဖျက်ရသည့် အကြောင်းရင်း ထည့်ပါ:'))
    if (!reason?.trim()) return
    setError('')
    try {
      await voidSale(saleId, reason, actor)
      setSuccessMsg(t('Sale voided and stock restored.', 'အရောင်းပယ်ဖျက်ပြီး စတော့ပြန်လည်ထည့်သွင်းပြီးပါပြီ။'))
      await loadPosData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not void sale.')
    }
  }

  async function handleCollectDue(sale: SaleWithDetails) {
    if (!actor) return
    const remaining = sale.sale.totalAmount - sale.sale.paidAmount
    const raw = window.prompt(t(`Collect due payment (Remaining: ${formatMmk(remaining)}):`, `ကျန်ငွေကောက်ခံရန် (ကျန်ငွေ ${formatMmk(remaining)}):`), String(remaining))
    if (!raw) return
    const amount = Math.round(Number(raw))
    if (!Number.isFinite(amount) || amount <= 0) return
    const methodInput = (window.prompt('Method (CASH / KBZPAY / WAVEPAY):', 'CASH') || 'CASH').toUpperCase() as PaymentMethod
    try {
      await recordSaleDueCollection({ saleId: sale.sale.id, method: methodInput, amount }, actor)
      await loadPosData()
      await refreshAppState()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Collection failed.')
    }
  }

  const filteredBalances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return balances.filter((b) => {
      if (!q) return true
      return `${b.productName} ${b.variantSku} ${b.model ?? ''} ${b.barcode ?? ''}`.toLowerCase().includes(q)
    })
  }, [balances, searchQuery])

  if (shopBranches.length === 0) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
        {t('Create at least one Shop Branch in Branches/Warehouse before using POS.', 'POS အသုံးပြုရန် ဆိုင်ခွဲ (Branch) အနည်းဆုံး ၁ ခု အရင်ဖန်တီးပါ။')}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-950 dark:text-white">{t('Point of Sale (POS)', 'အရောင်းကောင်တာ (POS)')}</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">{t('Scan IMEI or barcode, select items, and accept Cash / KBZPay / WavePay.', 'IMEI သို့မဟုတ် Barcode စကန်ဖတ်၍ အရောင်းပြုလုပ်ပါ။')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            value={effectiveBranchId}
            onChange={(e) => setActiveBranchId(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            {shopBranches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
          <select
            value={selectedWarehouseId}
            onChange={(e) => setSelectedWarehouseId(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 size={15} /> {successMsg}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left: Scanner & Stock Picker */}
        <div className="space-y-4 lg:col-span-7">
          <form onSubmit={handleScanSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder={t('Scan 15-digit IMEI, Barcode, or SKU & press Enter…', 'IMEI (၁၅ လုံး)၊ Barcode သို့မဟုတ် SKU စကန်ဖတ်ပါ…')}
                className="w-full rounded-xl border border-slate-200 bg-white py-3 pl-10 pr-4 text-sm text-slate-900 shadow-xs outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <button type="submit" className="rounded-xl bg-slate-900 px-4 py-3 text-xs font-bold text-white hover:bg-slate-800 dark:bg-blue-600">
              {t('Add', 'ထည့်မည်')}
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">{t('Available Branch Stock', 'ဆိုင်ခွဲလက်ကျန်ပစ္စည်းများ')}</h2>
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('Filter products…', 'ပစ္စည်းရှာရန်…')}
                className="w-48 rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            {filteredBalances.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">{t('No stock available in this branch.', 'ဤဆိုင်ခွဲတွင် လက်ကျန်ပစ္စည်း မရှိသေးပါ။')}</p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {filteredBalances.map((item) => {
                  const variant = variantById.get(item.variantId)
                  const product = variant ? productById.get(variant.productId) : undefined
                  if (!variant || !product) return null
                  return (
                    <button
                      key={item.variantId}
                      type="button"
                      onClick={() => {
                        if (item.trackingMode === 'IMEI') setPickingImeiFor(item)
                        else addAccessoryToCart(variant, product)
                      }}
                      className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-left transition hover:border-blue-400 hover:bg-blue-50/40 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-slate-900 dark:text-white">{item.productName}</p>
                        <p className="mt-0.5 truncate text-[11px] text-slate-500">
                          {[item.model, item.storage, item.color].filter(Boolean).join(' · ') || item.variantSku}
                        </p>
                        <p className="mt-1 text-xs font-extrabold text-blue-700 dark:text-blue-400">{formatMmk(variant.retailPrice)}</p>
                      </div>
                      <div className="ml-2 text-right">
                        <span className="inline-block rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          {item.quantityOnHand} {item.trackingMode === 'IMEI' ? 'IMEI' : 'qty'}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Cart & Payment */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <ShoppingCart size={17} className="text-blue-600" />
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">{t('Current Cart', 'အရောင်းခြင်းတောင်း')} ({cart.length})</h2>
              </div>
              {cart.length > 0 && (
                <button type="button" onClick={() => setCart([])} className="text-xs font-semibold text-rose-600 hover:underline">
                  {t('Clear', 'ရှင်းမည်')}
                </button>
              )}
            </div>

            {cart.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">{t('Cart is empty. Scan or tap a product.', 'ပစ္စည်းရွေးချယ်ပါ သို့မဟုတ် စကန်ဖတ်ပါ။')}</p>
            ) : (
              <div className="mt-3 space-y-2.5">
                {cart.map((c) => (
                  <div key={c.key} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/70">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">{c.productName}</p>
                      <p className="truncate text-[11px] text-slate-500">
                        {c.variantLabel} {c.imei ? `· IMEI: ${c.imei}` : ''}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">{formatMmk(c.unitPrice)}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {c.trackingMode === 'QUANTITY' && (
                        <input
                          type="number"
                          min={1}
                          value={c.quantity}
                          onChange={(e) => {
                            const qty = Math.max(1, Math.round(Number(e.target.value) || 1))
                            setCart((prev) => prev.map((row) => (row.key === c.key ? { ...row, quantity: qty } : row)))
                          }}
                          className="w-14 rounded-lg border border-slate-200 bg-white px-2 py-1 text-center text-xs font-bold dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => setCart((prev) => prev.filter((row) => row.key !== c.key))}
                        className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Totals & Discount */}
            <div className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
              <div className="flex justify-between text-slate-600 dark:text-slate-400">
                <span>{t('Subtotal', 'စုစုပေါင်း')}</span>
                <span className="font-bold">{formatMmk(subtotal)}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={0}
                  value={orderDiscount}
                  onChange={(e) => setOrderDiscount(e.target.value)}
                  placeholder={t('Discount (MMK)', 'လျှော့ဈေး (MMK)')}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <input
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  placeholder={t('Discount note', 'လျှော့ဈေးမှတ်ချက်')}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              {discountNum > 0 && owners.length > 0 && actor?.role !== 'OWNER' && (
                <select
                  value={ownerOverrideId}
                  onChange={(e) => setOwnerOverrideId(e.target.value)}
                  className="w-full rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <option value="">{t('Optional: Owner Discount Approval', 'ရွေးချယ်ရန်: ဆိုင်ရှင်လျှော့ဈေးခွင့်ပြုချက်')}</option>
                  {owners.map((o) => (
                    <option key={o.id} value={o.id}>{o.fullName} (Owner)</option>
                  ))}
                </select>
              )}
              <div className="flex justify-between text-base font-extrabold text-slate-950 dark:text-white">
                <span>{t('Total Payable', 'ကျသင့်ငွေ')}</span>
                <span>{formatMmk(totalAmount)}</span>
              </div>
            </div>

            {/* Customer & Payment Splits */}
            <div className="mt-4 space-y-2.5 border-t border-slate-100 pt-3 dark:border-slate-800">
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder={t('Customer name (optional)', 'ဝယ်သူအမည်')}
                  className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <input
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder={t('Phone number', 'ဖုန်းနံပါတ်')}
                  className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">{t('Payment Split', 'ငွေပေးချေမှု')}</span>
                <button type="button" onClick={fillExactCash} className="text-[11px] font-bold text-blue-600 hover:underline">
                  {t('Full Cash', 'ငွေသားအပြည့်')}
                </button>
              </div>

              <div className="space-y-2 text-xs">
                <input
                  type="number"
                  min={0}
                  value={payCash}
                  onChange={(e) => setPayCash(e.target.value)}
                  placeholder={t('Cash (MMK)', 'ငွေသား (MMK)')}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={0}
                    value={payKbz}
                    onChange={(e) => setPayKbz(e.target.value)}
                    placeholder="KBZPay (MMK)"
                    className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                  <input
                    value={kbzRef}
                    onChange={(e) => setKbzRef(e.target.value)}
                    placeholder="KBZPay Ref #"
                    className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={0}
                    value={payWave}
                    onChange={(e) => setPayWave(e.target.value)}
                    placeholder="WavePay (MMK)"
                    className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                  <input
                    value={waveRef}
                    onChange={(e) => setWaveRef(e.target.value)}
                    placeholder="WavePay Ref #"
                    className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <input type="checkbox" checked={allowPartial} onChange={(e) => setAllowPartial(e.target.checked)} />
                {t('Allow partial/credit payment (requires customer name)', 'အကြွေး/တစ်စိတ်တစ်ပိုင်း ပေးချေမှု ခွင့်ပြုမည်')}
              </label>

              <div className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-400">
                <span>{t('Paid', 'ပေးချေငွေ')}: {formatMmk(totalPaid)}</span>
                <span>{t('Balance', 'ကျန်ငွေ')}: {formatMmk(Math.max(0, totalAmount - totalPaid))}</span>
              </div>

              <button
                type="button"
                disabled={busy || cart.length === 0}
                onClick={() => void handleCheckout()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-3.5 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
              >
                <CreditCard size={17} />
                {busy ? t('Processing…', 'သိမ်းဆည်းနေသည်…') : t('Complete Sale & Print Receipt', 'အရောင်းအတည်ပြုပြီး ဘောင်ချာထုတ်မည်')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* IMEI Picker Modal */}
      {pickingImeiFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={() => setPickingImeiFor(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              {t('Select IMEI for', 'IMEI ရွေးချယ်ပါ —')} {pickingImeiFor.productName}
            </h3>
            <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
              {imeiUnits
                .filter((u) => u.variantId === pickingImeiFor.variantId && u.warehouseId === selectedWarehouseId)
                .map((u) => {
                  const v = variantById.get(u.variantId)
                  const p = v ? productById.get(v.productId) : undefined
                  if (!v || !p) return null
                  return (
                    <button
                      key={u.imei}
                      type="button"
                      onClick={() => addImeiToCart(u, v, p)}
                      className="flex w-full items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 text-left text-xs hover:border-blue-500 hover:bg-blue-50 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      <div>
                        <p className="font-mono font-bold text-slate-900 dark:text-white">{u.imei}</p>
                        {u.secondaryImei && <p className="font-mono text-[11px] text-slate-400">IMEI 2: {u.secondaryImei}</p>}
                      </div>
                      <Plus size={15} className="text-blue-600" />
                    </button>
                  )
                })}
            </div>
          </div>
        </div>
      )}

      {/* Printable 80mm Receipt Modal */}
      {activeReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={() => setActiveReceipt(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="printable-receipt font-mono text-xs text-slate-900">
              <div className="border-b border-dashed border-slate-300 pb-2 text-center">
                <p className="text-sm font-extrabold">THE BOYS MOBILE</p>
                <p className="text-[11px]">{activeReceipt.sale.receiptNumber}</p>
                <p className="text-[10px] text-slate-500">{formatBusinessDateTime(activeReceipt.sale.occurredAt, language)}</p>
                {activeReceipt.sale.customerName && (
                  <p className="mt-1 text-[11px]">Customer: {activeReceipt.sale.customerName} {activeReceipt.sale.customerPhone ?? ''}</p>
                )}
              </div>
              <div className="my-2 space-y-1.5 border-b border-dashed border-slate-300 pb-2">
                {activeReceipt.items.map((item) => (
                  <div key={item.id}>
                    <div className="flex justify-between font-bold">
                      <span>{item.productName} x{item.quantity}</span>
                      <span>{formatMmk(item.subtotal)}</span>
                    </div>
                    {item.imei && <p className="text-[10px] text-slate-600">IMEI: {item.imei}</p>}
                  </div>
                ))}
              </div>
              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between"><span>Subtotal:</span><span>{formatMmk(activeReceipt.sale.subtotalAmount)}</span></div>
                {activeReceipt.sale.discountAmount > 0 && (
                  <div className="flex justify-between"><span>Discount:</span><span>-{formatMmk(activeReceipt.sale.discountAmount)}</span></div>
                )}
                <div className="flex justify-between text-sm font-extrabold"><span>TOTAL:</span><span>{formatMmk(activeReceipt.sale.totalAmount)}</span></div>
                <div className="flex justify-between"><span>Paid:</span><span>{formatMmk(activeReceipt.sale.paidAmount)}</span></div>
                {activeReceipt.sale.totalAmount > activeReceipt.sale.paidAmount && (
                  <div className="flex justify-between font-bold"><span>Balance Due:</span><span>{formatMmk(activeReceipt.sale.totalAmount - activeReceipt.sale.paidAmount)}</span></div>
                )}
              </div>
              <p className="mt-3 text-center text-[10px] text-slate-500">Thank you for shopping at The Boys Mobile!</p>
            </div>
            <div className="no-print mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 py-2.5 text-xs font-bold text-white"
              >
                <Printer size={14} /> {t('Print Receipt (80mm / A4)', 'ဘောင်ချာထုတ်မည်')}
              </button>
              <button type="button" onClick={() => setActiveReceipt(null)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-semibold text-slate-600">
                {t('Close', 'ပိတ်မည်')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Recent Sales History */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center gap-2">
          <Receipt size={16} className="text-slate-500" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">{t('Recent Sales', 'လတ်တလော အရောင်းစာရင်း')}</h2>
        </div>
        {sales.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">{t('No sales recorded yet.', 'အရောင်းစာရင်း မရှိသေးပါ။')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">Receipt</th>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Total</th>
                  <th className="py-2 pr-3">Payment</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {sales.map((s) => (
                  <tr key={s.sale.id}>
                    <td className="py-2.5 pr-3 font-mono font-bold text-slate-900 dark:text-white">{s.sale.receiptNumber}</td>
                    <td className="py-2.5 pr-3 text-slate-500">{formatBusinessDateTime(s.sale.occurredAt, language)}</td>
                    <td className="py-2.5 pr-3">{s.sale.customerName || 'Walk-in'}</td>
                    <td className="py-2.5 pr-3 font-bold">{formatMmk(s.sale.totalAmount)}</td>
                    <td className="py-2.5 pr-3">
                      <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${s.sale.paymentStatus === 'PAID' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                        {s.sale.paymentStatus} ({formatMmk(s.sale.paidAmount)})
                      </span>
                    </td>
                    <td className="py-2.5 pr-3">
                      <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${s.sale.status === 'VOIDED' ? 'bg-rose-50 text-rose-700' : 'bg-slate-100 text-slate-700'}`}>
                        {s.sale.status}
                      </span>
                    </td>
                    <td className="py-2.5 text-right space-x-2">
                      <button type="button" onClick={() => setActiveReceipt(s)} className="text-blue-600 hover:underline">
                        {t('Receipt', 'ဘောင်ချာ')}
                      </button>
                      {s.sale.status !== 'VOIDED' && s.sale.paymentStatus !== 'PAID' && (
                        <button type="button" onClick={() => void handleCollectDue(s)} className="text-emerald-600 hover:underline">
                          {t('Collect', 'ငွေကောက်')}
                        </button>
                      )}
                      {s.sale.status === 'COMPLETED' && (
                        <button type="button" onClick={() => void handleVoidSale(s.sale.id)} className="inline-flex items-center gap-0.5 text-rose-600 hover:underline">
                          <XCircle size={12} /> {t('Void', 'ပယ်ဖျက်')}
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
