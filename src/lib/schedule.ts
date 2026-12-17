import { daysBetween, weekdayOf } from './dates'
import type { Customer } from './types'

/**
 * Bi-weekly customers are due when their last completed cut was at least 11 days ago.
 * Counting from the last *completed* cut (not a fixed calendar) means a cut that slips
 * a few days just moves the cycle forward instead of breaking the route.
 */
export const BIWEEKLY_MIN_GAP = 11

export function isDue(c: Customer, date: string, lastCompleted?: string): boolean {
  if (!c.active || c.schedule === 'one-time' || c.day !== weekdayOf(date)) return false
  if (c.schedule === 'weekly') return true
  const last = lastCompleted ?? c.lastCompleted
  return !last || daysBetween(last, date) >= BIWEEKLY_MIN_GAP
}
