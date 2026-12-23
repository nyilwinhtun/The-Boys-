import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Package,
  Plus,
  RefreshCw,
  Smartphone,
  Warehouse,
} from 'lucide-react'
import { useAppContext } from '../../app/AppContext'
import { db } from '../../data/local'
import type {
  ProductRecord,
  ProductVariantRecord,
  WarehouseRecord,
} from '../../data/local'
import {
  listLocations,
  type LocationWithWarehouses,
} from '../warehouse/warehouseService'
import {
  listBranchStockBalances,
  listRecentBranchStockMovements,
  registerImeiOpeningStock,
  registerQuantityOpeningStock,
  type BranchStockBalance,
} from './stockService'

const inputClass = 'mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-400'
const labelClass = 'block text-xs font-semibold text-slate-600'
const primaryButton = 'inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50'
const secondaryButton = 'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50'

interface VariantOption {
  product: ProductRecord
  variant: ProductVariantRecord
}

function variantLabel(option: VariantOption): string {
  const details = [option.variant.model, option.variant.color, option.variant.storage].filter(Boolean).join(' · ')
  return `${option.product.name}${details ? ` · ${details}` : ''} · ${option.variant.sku}`
}

function getVariantDescription(row: BranchStockBalance): string {
  return [row.model, row.color, row.storage].filter(Boolean).join(' · ') || row.variantSku
}

function applyImeiInput(
  rawValue: string,
  label: string,
  setValue: (next: string) => void,
  setWarning: (message: string) => void,
) {
  const digits = rawValue.replace(/\D/g, '')
  if (digits.length > 15) {
    setValue(digits.slice(0, 15))
    setWarning(`${label} had ${digits.length} digits and was trimmed to 15 digits. Verify the number before saving.`)
    return
  }
  setValue(digits)
  setWarning('')
}

export function StockRegistrationPage() {
  const { actor } = useAppContext()
  const [locations, setLocations] = useState<LocationWithWarehouses[]>([])
  const [products, setProducts] = useState<ProductRecord[]>([])
  const [variants, setVariants] = useState<ProductVariantRecord[]>([])
  const [branchId, setBranchId] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [imei, setImei] = useState('')
  const [secondaryImei, setSecondaryImei] = useState('')
  const [imeiWarning, setImeiWarning] = useState('')
  const [secondaryImeiWarning, setSecondaryImeiWarning] = useState('')
  const [costKnown, setCostKnown] = useState(false)
  const [unitCost, setUnitCost] = useState('')
  const [note, setNote] = useState('')
  const [balances, setBalances] = useState<BranchStockBalance[]>([])
  const [movements, setMovements] = useState<Awaited<ReturnType<typeof listRecentBranchStockMovements>>>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const baseRequestSeqRef = useRef(0)
  const branchRequestSeqRef = useRef(0)
  const branchIdRef = useRef(branchId)
  branchIdRef.current = branchId

  const activeLocations = useMemo(
    () => locations.filter(({ branch }) => branch.status === 'ACTIVE' && branch.type === 'BRANCH'),
    [locations],
  )

  const selectedLocation = activeLocations.find(({ branch }) => branch.id === branchId)
  const activeWarehouses = selectedLocation?.warehouses.filter((warehouse) => warehouse.status === 'ACTIVE') ?? []
  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products])
  const variantById = useMemo(() => new Map(variants.map((variant) => [variant.id, variant])), [variants])
  const selectedVariant = variantById.get(variantId)
  const selectedProduct = selectedVariant ? productById.get(selectedVariant.productId) : undefined
  const isImeiTracked = selectedProduct?.trackingMode === 'IMEI'

  const variantOptions = useMemo<VariantOption[]>(() => {
    return variants
      .filter((variant) => variant.status === 'ACTIVE')
      .flatMap((variant) => {
        const product = products.find((item) => item.id === variant.productId)
        return product?.status === 'ACTIVE' ? [{ product, variant }] : []
      })
      .sort((a, b) => a.product.name.localeCompare(b.product.name))
  }, [products, variants])

  async function reloadBranchData(targetBranchId: string) {
    const requestId = ++branchRequestSeqRef.current
    if (!targetBranchId) {
      setBalances([])
      setMovements([])
      return
    }
    try {
      const [nextBalances, nextMovements] = await Promise.all([
        listBranchStockBalances(targetBranchId),
        listRecentBranchStockMovements(targetBranchId),
      ])
      if (requestId !== branchRequestSeqRef.current) return
      setBalances(nextBalances)
      setMovements(nextMovements)
    } catch (cause) {
      if (requestId !== branchRequestSeqRef.current) return
      throw cause
    }
  }

  async function reloadBase(options?: { includeBranch?: boolean }) {
    const requestId = ++baseRequestSeqRef.current
    setLoading(true)
    setError('')
    try {
      const [nextLocations, nextProducts, nextVariants] = await Promise.all([
        listLocations(),
        db.products.toArray(),
        db.variants.toArray(),
      ])
      if (requestId !== baseRequestSeqRef.current) return
      setLocations(nextLocations)
      setProducts(nextProducts)
      setVariants(nextVariants)

      const currentBranchId = branchIdRef.current
      if (options?.includeBranch && currentBranchId) {
        const branchStillActive = nextLocations.some(
          ({ branch }) => branch.id === currentBranchId && branch.status === 'ACTIVE' && branch.type === 'BRANCH',
        )
        if (branchStillActive) {
          await reloadBranchData(currentBranchId)
        }
      }
    } catch (cause) {
      if (requestId !== baseRequestSeqRef.current) return
      setError(cause instanceof Error ? cause.message : 'Could not load local stock setup.')
    } finally {
      if (requestId === baseRequestSeqRef.current) {
        setLoading(false)
      }
    }
  }

  function handleRefresh() {
    setNotice('')
    void reloadBase({ includeBranch: true })
  }

  useEffect(() => { void reloadBase() }, [])
  useEffect(() => {
    if (branchId && !activeLocations.some(({ branch }) => branch.id === branchId)) {
      setBranchId('')
      setWarehouseId('')
    }
  }, [activeLocations, branchId])
  useEffect(() => {
    let active = true
    void reloadBranchData(branchId).catch((cause) => {
      if (!active) return
      setError(cause instanceof Error ? cause.message : 'Could not load this shop stock.')
    })
    return () => {
      active = false
    }
  }, [branchId])

  function handleBranchChange(nextBranchId: string) {
    setBranchId(nextBranchId)
    const location = activeLocations.find(({ branch }) => branch.id === nextBranchId)
    setWarehouseId(location?.warehouses.find((warehouse) => warehouse.status === 'ACTIVE')?.id ?? '')
    setVariantId('')
    setImeiWarning('')
    setSecondaryImeiWarning('')
    setError('')
    setNotice('')
  }

  async function submitOpeningStock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!branchId || !warehouseId || !selectedVariant || !selectedProduct) {
      setError('Please choose a shop, stock location and active product variant.')
      return
    }

    setSaving(true)
    setError('')
    setNotice('')
    try {
      const trimmedCost = unitCost.trim()
      if (costKnown && !trimmedCost) {
        throw new Error('Enter the unit acquisition cost or uncheck "Acquisition cost is known".')
      }
      const cost = costKnown ? Number(trimmedCost) : undefined
      const shared = {
        branchId,
        warehouseId,
        variantId: selectedVariant.id,
        costKnown,
        ...(costKnown ? { unitCost: cost } : {}),
        note,
      }

      if (selectedProduct.trackingMode === 'IMEI') {
        await registerImeiOpeningStock(
          {
            ...shared,
            imei,
            ...(secondaryImei.trim() ? { secondaryImei } : {}),
          },
          actor ?? undefined,
        )
        setNotice('Phone IMEI registered as opening stock in the selected shop.')
        setImei('')
        setSecondaryImei('')
        setImeiWarning('')
        setSecondaryImeiWarning('')
      } else {
        const trimmedQuantity = quantity.trim()
        if (!trimmedQuantity) {
          throw new Error('Physical quantity is required.')
        }
        await registerQuantityOpeningStock(
          {
            ...shared,
            quantity: Number(trimmedQuantity),
          },
          actor ?? undefined,
        )
        setNotice('Opening quantity stock was recorded in the selected shop.')
        setQuantity('1')
      }

      setNote('')
      setUnitCost('')
      setCostKnown(false)
      await reloadBranchData(branchId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not register opening stock.')
    } finally {
      setSaving(false)
    }
  }

  const filteredBalances = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return balances
    return balances.filter((row) =>
      [row.productName, row.productSku, row.category, row.variantSku, row.barcode, row.model, row.color, row.storage]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(term),
    )
  }, [balances, search])

  const totalUnits = balances.reduce((total, row) => total + row.quantityOnHand, 0)
  const stockedVariantCount = balances.filter((row) => row.quantityOnHand > 0).length
  const legacyLocations = locations.filter(({ branch }) => branch.status === 'ACTIVE' && branch.type === 'MAIN_WAREHOUSE')

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-700">Branch inventory</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Opening Stock Registration</h1>
          <p className="mt-1 text-sm text-slate-500">Register the stock already physically held by each shop.</p>
        </div>
        <button type="button" className={secondaryButton} onClick={handleRefresh} disabled={loading || saving}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" />
          <div>
            <p className="text-sm font-bold text-amber-950">Local preview — branch access is not secured yet</p>
            <p className="mt-1 text-xs leading-5 text-amber-900">
              ဒီအဆင့်မှာ Branch ကို ကိုယ်တိုင်ရွေးပြီး Local Device တစ်ခုထဲမှာ စာရင်းသွင်းတာဖြစ်ပါတယ်။ Login / Staff Permission / Firebase Sync မချိတ်ရသေးတဲ့အတွက် ဝန်ထမ်းတစ်ဦးကို မိမိဆိုင်တစ်ဆိုင်တည်းသာ မြင်ခွင့်ပေးနိုင်တဲ့ Security ကို မသတ်မှတ်ရသေးပါ။
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-100 bg-rose-50 p-3 text-xs leading-5 text-rose-700">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {error}
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-100 bg-emerald-50 p-3 text-xs leading-5 text-emerald-800">
          <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> {notice}
        </div>
      )}

      {legacyLocations.length > 0 && (
        <div className="rounded-xl border border-orange-200 bg-orange-50 p-3 text-xs leading-5 text-orange-900">
          {legacyLocations.length} ခုသော Legacy Main Warehouse record ရှိနေပါတယ်။ Stock မထည့်မီ Settings ထဲက Edit / Convert ကိုသုံးပြီး Shop Branch အဖြစ်ပြောင်းပါ။
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-center gap-2">
          <Warehouse size={18} className="text-blue-700" />
          <h2 className="font-bold text-slate-900">Shop workspace</h2>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className={labelClass}>
            Choose shop *
            <select className={inputClass} value={branchId} onChange={(event) => handleBranchChange(event.target.value)} disabled={loading || saving}>
              <option value="">Select Shop 1 or Shop 2</option>
              {activeLocations.map(({ branch }) => (
                <option key={branch.id} value={branch.id}>{branch.code} · {branch.name}</option>
              ))}
            </select>
          </label>
          <label className={labelClass}>
            Stock location *
            <select className={inputClass} value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)} disabled={!branchId || saving}>
              <option value="">Select stock location</option>
              {activeWarehouses.map((warehouse: WarehouseRecord) => (
                <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>
              ))}
            </select>
          </label>
        </div>
        {!loading && activeLocations.length === 0 && (
          <p className="mt-3 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">
            Active Shop Branch မတွေ့သေးပါ။ Warehouse menu မှာ Shop 1 / Shop 2 ကို ဖန်တီးပါ။ Legacy Main Warehouse ရှိနေပါက Settings မှ Edit / Convert လုပ်ပါ။
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-center gap-2">
          <Plus size={18} className="text-blue-700" />
          <h2 className="font-bold text-slate-900">Add opening stock</h2>
        </div>
        <p className="mt-1 text-xs leading-5 text-slate-500">This is for existing physical stock only. New supplier deliveries will use the Goods Receipt workflow in a later phase.</p>

        <form className="mt-4 space-y-4" onSubmit={(event) => void submitOpeningStock(event)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelClass}>
              Product / Variant *
              <select
                className={inputClass}
                value={variantId}
                onChange={(event) => {
                  setVariantId(event.target.value)
                  setImeiWarning('')
                  setSecondaryImeiWarning('')
                }}
                disabled={!branchId || loading}
              >
                <option value="">Select a product variant</option>
                {variantOptions.map((option) => (
                  <option key={option.variant.id} value={option.variant.id}>
                    {variantLabel(option)} · {option.product.trackingMode === 'IMEI' ? 'IMEI' : 'Quantity'}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-end">
              {selectedProduct && (
                <span className={`mb-1 inline-flex rounded-full px-3 py-2 text-xs font-bold ${isImeiTracked ? 'bg-violet-50 text-violet-700' : 'bg-blue-50 text-blue-700'}`}>
                  {isImeiTracked ? 'One phone · one IMEI record' : 'Quantity-tracked accessory'}
                </span>
              )}
            </div>
          </div>

          {selectedProduct?.trackingMode === 'IMEI' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass}>
                  IMEI 1 *
                  <input
                    className={inputClass}
                    value={imei}
                    onChange={(event) => applyImeiInput(event.target.value, 'IMEI 1', setImei, setImeiWarning)}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="15 digits"
                    required
                  />
                </label>
                <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                  <span className={imeiWarning ? 'font-medium text-amber-700' : 'text-slate-400'} role={imeiWarning ? 'alert' : undefined}>
                    {imeiWarning || 'Enter or scan 15 numeric digits'}
                  </span>
                  <span className="shrink-0 tabular-nums text-slate-400">{imei.length}/15</span>
                </div>
              </div>
              <div>
                <label className={labelClass}>
                  IMEI 2 (optional)
                  <input
                    className={inputClass}
                    value={secondaryImei}
                    onChange={(event) => applyImeiInput(event.target.value, 'IMEI 2', setSecondaryImei, setSecondaryImeiWarning)}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="15 digits if available"
                  />
                </label>
                <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                  <span className={secondaryImeiWarning ? 'font-medium text-amber-700' : 'text-slate-400'} role={secondaryImeiWarning ? 'alert' : undefined}>
                    {secondaryImeiWarning || 'Optional second slot IMEI'}
                  </span>
                  <span className="shrink-0 tabular-nums text-slate-400">{secondaryImei.length}/15</span>
                </div>
              </div>
            </div>
          ) : selectedProduct?.trackingMode === 'QUANTITY' ? (
            <label className={`${labelClass} max-w-xs`}>Physical quantity *<input className={inputClass} type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} required /></label>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-400">Choose a product variant to show the correct stock fields.</div>
          )}

          {selectedProduct && (
            <div className="rounded-xl bg-slate-50 p-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input type="checkbox" checked={costKnown} onChange={(event) => setCostKnown(event.target.checked)} />
                Acquisition cost is known
              </label>
              <div className="mt-3 max-w-xs">
                <label className={labelClass}>Cost per unit (MMK) {costKnown ? '*' : '(unknown)'}</label>
                <input className={inputClass} type="number" min="0" step="1" value={unitCost} onChange={(event) => setUnitCost(event.target.value)} disabled={!costKnown} required={costKnown} placeholder="Enter cost if known" />
              </div>
              {!costKnown && <p className="mt-2 text-[11px] leading-5 text-slate-500">Unknown cost ကို သုညတန်ဖိုးအဖြစ် အတုမထည့်ပါ။ Cost မသိသေးကြောင်း Flag သီးခြားသိမ်းထားပါမယ်။</p>}
            </div>
          )}

          <label className={labelClass}>Note (optional)<input className={inputClass} value={note} onChange={(event) => setNote(event.target.value)} maxLength={240} placeholder="e.g. Opening count on 4 Nov 2026" /></label>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <p className="text-[11px] text-slate-500">Records are saved to the selected branch and stock location only.</p>
            <button type="submit" className={primaryButton} disabled={saving || loading || !branchId || !warehouseId || !selectedVariant || !selectedProduct}>
              {saving ? 'Saving…' : isImeiTracked ? <><Smartphone size={15} /> Register phone</> : <><Package size={15} /> Add quantity stock</>}
            </button>
          </div>
        </form>
      </section>

      {branchId && selectedLocation && (
        <>
          <section className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Selected shop</p>
              <p className="mt-1 text-lg font-bold text-slate-900">{selectedLocation.branch.name}</p>
              <p className="text-[10px] text-slate-400">{selectedLocation.branch.code}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Current on-hand units</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{totalUnits.toLocaleString()}</p>
              <p className="text-[10px] text-slate-400">This shop only</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Variants with stock</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{stockedVariantCount}</p>
              <p className="text-[10px] text-slate-400">This shop only</p>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-bold text-slate-900">Stock in {selectedLocation.branch.name}</h2>
                <p className="mt-1 text-xs text-slate-500">{filteredBalances.length} stock lines · no other branch is included</p>
              </div>
              <input className={`${inputClass} mt-0 sm:max-w-xs`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product, SKU, barcode…" />
            </div>

            {filteredBalances.length === 0 ? (
              <div className="py-10 text-center">
                <Package size={24} className="mx-auto text-slate-300" />
                <p className="mt-2 text-sm font-semibold text-slate-700">No opening stock recorded for this shop</p>
                <p className="mt-1 text-xs text-slate-400">Choose a product above and add the physical count or register a phone IMEI.</p>
              </div>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[620px] text-left text-xs">
                  <thead><tr className="border-b border-slate-100 text-[10px] uppercase tracking-wide text-slate-400"><th className="px-3 py-3">Product / variant</th><th className="px-3 py-3">SKU / barcode</th><th className="px-3 py-3">Tracking</th><th className="px-3 py-3 text-right">On hand</th></tr></thead>
                  <tbody>
                    {filteredBalances.map((row) => (
                      <tr key={row.variantId} className="border-b border-slate-50 last:border-0">
                        <td className="px-3 py-3"><p className="font-semibold text-slate-800">{row.productName}</p><p className="mt-1 text-[10px] text-slate-500">{getVariantDescription(row)}</p></td>
                        <td className="px-3 py-3"><p className="text-slate-700">{row.variantSku}</p><p className="mt-1 text-[10px] text-slate-400">{row.barcode || 'No barcode'}</p></td>
                        <td className="px-3 py-3"><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${row.trackingMode === 'IMEI' ? 'bg-violet-50 text-violet-700' : 'bg-blue-50 text-blue-700'}`}>{row.trackingMode}</span></td>
                        <td className="px-3 py-3 text-right font-bold tabular-nums text-slate-900">{row.quantityOnHand.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex items-center gap-2"><ClipboardList size={17} className="text-slate-500" /><h2 className="font-bold text-slate-900">Recent stock entries</h2></div>
            {movements.length === 0 ? <p className="py-5 text-xs text-slate-400">No stock movements yet for this shop.</p> : (
              <div className="mt-3 space-y-2">
                {movements.map((movement) => {
                  const variant = variantById.get(movement.variantId)
                  const product = variant ? productById.get(variant.productId) : undefined
                  const variantSpecs = variant
                    ? [variant.model, variant.color, variant.storage].filter(Boolean).join(' · ')
                    : ''
                  const entryTitle = product
                    ? `${product.name}${variantSpecs ? ` · ${variantSpecs}` : ''}`
                    : movement.sourceType.replaceAll('_', ' ')
                  const skuText = variant ? `SKU ${variant.sku}` : `Variant ${movement.variantId}`

                  return (
                    <div key={movement.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-slate-800">{entryTitle}</p>
                        <p className="mt-1 text-[10px] text-slate-500">
                          {movement.sourceType.replaceAll('_', ' ')} · {skuText}
                          {movement.imei ? ` · IMEI ${movement.imei}` : ''} · {new Date(movement.occurredAt).toLocaleString()}
                        </p>
                      </div>
                      <span className={`text-xs font-bold tabular-nums ${movement.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{movement.quantityDelta > 0 ? '+' : ''}{movement.quantityDelta}</span>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
