import type { Schedule, Weekday } from './types'

export const WEEKDAYS: { value: Weekday; label: string }[] = [
  { value: 'mon', label: 'Monday' },
  { value: 'tue', label: 'Tuesday' },
  { value: 'wed', label: 'Wednesday' },
  { value: 'thu', label: 'Thursday' },
  { value: 'fri', label: 'Friday' },
  { value: 'sat', label: 'Saturday' },
]
export const dayLabel = (d?: Weekday) => WEEKDAYS.find((w) => w.value === d)?.label ?? 'No day'
export const SCHEDULES: { value: Schedule; label: string }[] = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Bi-weekly' },
  { value: 'one-time', label: 'One-time' },
]
export const scheduleLabel = (s: Schedule) => SCHEDULES.find((x) => x.value === s)?.label ?? s

/** Address as the crew says it: "4190 Mitchell Cres" rather than "4190 Mitchell Cres, Windsor, ON". */
export const shortAddress = (a: string) => a.replace(/,?\s*Windsor,?\s*(ON|Ontario)?\s*$/i, '').trim() || a
