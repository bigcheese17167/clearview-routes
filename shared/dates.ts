// Canadian date formatting for invoices. Dates are stored as yyyy-mm-dd in Windsor's time zone.

const long = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
const short = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' })

const parse = (ymd: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) throw new Error(`Not a date: ${ymd}`)
  return new Date(`${ymd}T00:00:00Z`)
}

/** October 1, 2026 */
export const formatLongDate = (ymd: string) => long.format(parse(ymd))
/** Oct 1 */
export const formatShortDate = (ymd: string) => short.format(parse(ymd)).replace('.', '')

export function addDays(ymd: string, days: number): string {
  const d = parse(ymd)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Whole days from a to b (positive when b is later). */
export const daysBetween = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000)

/** Today's date in Windsor, Ontario. */
export const todayInToronto = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

/** First and last day of the month before the given date, for the monthly billing run. */
export function previousMonth(ymd: string): { from: string; to: string; label: string } {
  const d = parse(ymd)
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1))
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0))
  const iso = (x: Date) => x.toISOString().slice(0, 10)
  return { from: iso(first), to: iso(last), label: iso(first).slice(0, 7) }
}
