import type { LucideIcon } from 'lucide-react'
import {
  ArrowLeftRight, BarChart3, Boxes, Building2, ClipboardList, LayoutDashboard, Package,
  RotateCcw, Settings, ShoppingCart, Smartphone, Truck,
  Users, Wallet, Warehouse,
} from 'lucide-react'

export type PageKey =
  | 'dashboard'
  | 'pos'
  | 'inventory'
  | 'stock'
  | 'purchases'
  | 'warehouse'
  | 'transfers'
  | 'tradein'
  | 'returns'
  | 'customers'
  | 'accounts'
  | 'reports'
  | 'team'
  | 'settings'

export interface NavigationItem {
  key: PageKey
  label: string
  labelMy: string
  icon: LucideIcon
  group: 'main' | 'operations' | 'management'
}

export const navigation: NavigationItem[] = [
  { key: 'dashboard', label: 'Dashboard', labelMy: 'ပင်မစာမျက်နှာ', icon: LayoutDashboard, group: 'main' },
  { key: 'pos', label: 'POS & Sales', labelMy: 'အရောင်း (POS)', icon: ShoppingCart, group: 'operations' },
  { key: 'inventory', label: 'Inventory', labelMy: 'ပစ္စည်းအမျိုးအစား', icon: Package, group: 'operations' },
  { key: 'stock', label: 'Stock Register', labelMy: 'လက်ကျန်စာရင်း', icon: Boxes, group: 'operations' },
  { key: 'purchases', label: 'Purchases', labelMy: 'ဝယ်ယူမှုနှင့် ပေးသွင်းသူ', icon: ClipboardList, group: 'operations' },
  { key: 'warehouse', label: 'Branches', labelMy: 'ဆိုင်ခွဲနှင့် ဂိုဒေါင်', icon: Warehouse, group: 'operations' },
  { key: 'transfers', label: 'Transfers', labelMy: 'ပစ္စည်းလွှဲပြောင်းမှု', icon: Truck, group: 'operations' },
  { key: 'tradein', label: 'Trade-In', labelMy: 'ဖုန်းအလဲအထပ်', icon: ArrowLeftRight, group: 'operations' },
  { key: 'returns', label: 'Returns & Warranty', labelMy: 'ပြန်အမ်းနှင့် အာမခံ', icon: RotateCcw, group: 'operations' },
  { key: 'customers', label: 'Customers', labelMy: 'ဖောက်သည်', icon: Users, group: 'operations' },
  { key: 'accounts', label: 'Accounts', labelMy: 'ငွေစာရင်း', icon: Wallet, group: 'management' },
  { key: 'reports', label: 'Reports', labelMy: 'အစီရင်ခံစာ', icon: BarChart3, group: 'management' },
  { key: 'team', label: 'Team & Roles', labelMy: 'ဝန်ထမ်းနှင့် ခွင့်ပြုချက်', icon: Building2, group: 'management' },
  { key: 'settings', label: 'Settings & Sync', labelMy: 'ဆက်တင်နှင့် Sync', icon: Settings, group: 'management' },
]

export const groupLabels = {
  main: { en: 'OVERVIEW', my: 'အကျဉ်းချုပ်' },
  operations: { en: 'OPERATIONS', my: 'နေ့စဉ်လုပ်ငန်း' },
  management: { en: 'MANAGEMENT', my: 'စီမံခန့်ခွဲမှု' },
} as const

export const livePages: ReadonlySet<PageKey> = new Set<PageKey>([
  'dashboard',
  'pos',
  'inventory',
  'stock',
  'purchases',
  'warehouse',
  'transfers',
  'tradein',
  'returns',
  'customers',
  'accounts',
  'reports',
  'team',
  'settings',
])

const validPageKeys = new Set<PageKey>(navigation.map((item) => item.key))

export function parsePageFromHash(hash: string): PageKey {
  const cleaned = hash.replace(/^#\/?/, '').split('?')[0].trim()
  return validPageKeys.has(cleaned as PageKey) ? (cleaned as PageKey) : 'dashboard'
}

export function formatPageHash(page: PageKey): string {
  return `#/${page}`
}

export const mobileNavigation: PageKey[] = ['dashboard', 'pos', 'stock', 'transfers']

export { Smartphone }
