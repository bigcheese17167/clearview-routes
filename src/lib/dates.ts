import type { Weekday } from './types'

/** Today's date as yyyy-mm-dd in Windsor's time zone. */
export function todayLocal(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(now)
}

// Dates are plain yyyy-mm-dd strings; do calendar maths at UTC noon so DST never shifts a day.
const parse = (d: string) => new Date(`${d}T12:00:00Z`)
const fmt = (d: Date) => d.toISOString().slice(0, 10)

export function addDays(date: string, n: number): string {
  const d = parse(date)
  d.setUTCDate(d.getUTCDate() + n)
  return fmt(d)
}

export const daysBetween = (from: string, to: string) => Math.round((parse(to).getTime() - parse(from).getTime()) / 86400000)

const KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export const weekdayOf = (date: string) => KEYS[parse(date).getUTCDay()] as Weekday | 'sun'

/** Next working day (Monday to Saturday) after the given date. */
export function nextWorkingDay(date: string): string {
  let d = addDays(date, 1)
  while (weekdayOf(d) === 'sun') d = addDays(d, 1)
  return d
}

export function prettyDate(date: string): string {
  return parse(date).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
}
