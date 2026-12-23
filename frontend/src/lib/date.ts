/** Business timezone & date helpers for Myanmar (Asia/Yangon, UTC+06:30). */

export const BUSINESS_TIMEZONE = 'Asia/Yangon'
const YANGON_OFFSET_MS = (6 * 60 + 30) * 60 * 1000

/** Returns YYYY-MM-DD in Asia/Yangon local business time. */
export function getBusinessDateString(isoOrDate?: string | Date): string {
  const date = isoOrDate instanceof Date ? isoOrDate : isoOrDate ? new Date(isoOrDate) : new Date()
  const shifted = new Date(date.getTime() + YANGON_OFFSET_MS)
  return shifted.toISOString().slice(0, 10)
}

export function getBusinessMonthString(isoOrDate?: string | Date): string {
  return getBusinessDateString(isoOrDate).slice(0, 7)
}

export function isSameBusinessDate(isoA: string, isoB: string): boolean {
  return getBusinessDateString(isoA) === getBusinessDateString(isoB)
}

export function formatBusinessDateTime(iso: string, locale: 'en' | 'my' = 'en'): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return new Intl.DateTimeFormat(locale === 'my' ? 'my-MM' : 'en-GB', {
      timeZone: BUSINESS_TIMEZONE,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return getBusinessDateString(date) + ' ' + date.toISOString().slice(11, 16)
  }
}

export function addMonthsIso(iso: string, months: number): string {
  const date = new Date(iso)
  const target = new Date(date.getTime())
  target.setUTCMonth(target.getUTCMonth() + months)
  return target.toISOString()
}
