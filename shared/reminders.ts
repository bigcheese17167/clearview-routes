// Stage 7: overdue invoices and payment reminders. Pure functions, shared by the daily server job and the admin app.
import type { BillingSettings, Invoice, InvoiceStatus } from './billingTypes'
import { daysBetween } from './dates'

/** Issued invoices that can still be owing money. */
export const OPEN_STATUSES: InvoiceStatus[] = ['approved', 'sent', 'partial', 'overdue']

/** Automatic overdue reminders stop after this many; you can still send more by hand. */
export const MAX_AUTO_OVERDUE_REMINDERS = 4

/** With "hold overdue customers" switched on, recurring visits pause once an invoice is this many days overdue. */
export const HOLD_AFTER_DAYS = 30

type Owing = Pick<Invoice, 'status' | 'balance' | 'dueDate'>

export const isOpen = (inv: Pick<Invoice, 'status' | 'balance'>) => OPEN_STATUSES.includes(inv.status) && inv.balance > 0

/** Still owing after the due date. */
export const isPastDue = (inv: Owing, today: string) => isOpen(inv) && !!inv.dueDate && inv.dueDate < today

/** Whole days past the due date (0 if not yet due). */
export const daysOverdue = (inv: Owing, today: string) => (isPastDue(inv, today) ? daysBetween(inv.dueDate!, today) : 0)

/** The invoice reached the customer by email (so reminders make sense). */
export const wasEmailed = (inv: Pick<Invoice, 'email'>) => !!inv.email && ['sent', 'delivered', 'delayed'].includes(inv.email.state)

export type ReminderKind = 'upcoming' | 'overdue'

/** Which reminder is due today, if any. Never two on the same day, never for an invoice that wasn't emailed. */
export function reminderDue(
  inv: Owing & Pick<Invoice, 'email' | 'reminders' | 'issueDate'>, today: string,
  s: Pick<BillingSettings, 'autoReminders' | 'reminderEveryDays' | 'upcomingReminderDays'>,
): ReminderKind | null {
  if (!s.autoReminders || !isOpen(inv) || !inv.dueDate || !wasEmailed(inv)) return null
  const r = inv.reminders ?? { overdueCount: 0 }
  if (r.lastAt && r.lastAt >= today) return null
  if (inv.dueDate >= today) {
    const before = Math.max(0, Math.floor(s.upcomingReminderDays ?? 0))
    if (!before || r.upcomingAt || daysBetween(today, inv.dueDate) > before) return null
    if (inv.issueDate && daysBetween(inv.issueDate, today) < 2) return null // just sent the invoice itself
    return 'upcoming'
  }
  if (r.overdueCount >= MAX_AUTO_OVERDUE_REMINDERS) return null
  const every = Math.max(1, Math.floor(s.reminderEveryDays || 7))
  if (r.lastAt && daysBetween(r.lastAt, today) < every) return null
  return 'overdue'
}

/** The reminder kind for a reminder sent by hand: overdue once past the due date, otherwise a friendly "due soon". */
export const manualReminderKind = (inv: Owing, today: string): ReminderKind => (isPastDue(inv, today) ? 'overdue' : 'upcoming')

/** The invoice's reminder state after a reminder goes out. */
export function afterReminder(r: Invoice['reminders'], kind: ReminderKind, today: string): NonNullable<Invoice['reminders']> {
  const cur = r ?? { overdueCount: 0 }
  return kind === 'upcoming'
    ? { ...cur, upcomingAt: today, lastAt: today }
    : { ...cur, overdueCount: cur.overdueCount + 1, lastAt: today }
}
