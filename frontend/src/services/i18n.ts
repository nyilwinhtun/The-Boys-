export type AppLanguage = 'my' | 'en'

export function pickLang(lang: AppLanguage, en: string, my: string): string {
  return lang === 'my' ? my : en
}

export const ROLE_LABELS: Record<string, { en: string; my: string }> = {
  OWNER: { en: 'Owner', my: 'ဆိုင်ရှင်' },
  ACCOUNTANT: { en: 'Accountant', my: 'စာရင်းကိုင်' },
  BRANCH_MANAGER: { en: 'Branch Manager', my: 'ဆိုင်ခွဲမန်နေဂျာ' },
  SALES_STAFF: { en: 'Sales Staff', my: 'အရောင်းဝန်ထမ်း' },
  STOCK_STAFF: { en: 'Stock Staff', my: 'စတော့ဝန်ထမ်း' },
}
