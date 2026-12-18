import { describe, expect, it } from 'vitest'
import { afterReminder, daysOverdue, isPastDue, manualReminderKind, MAX_AUTO_OVERDUE_REMINDERS, reminderDue } from '../../shared/reminders'
import { applyPayment, creditToApply, validateManualPayment } from '../../shared/payments'
import { renderReceiptEmail, renderReminderEmail } from '../../shared/emails'
import { DEFAULT_BILLING_SETTINGS } from '../../shared/billingSettings'
import type { Invoice } from '../../shared/billingTypes'

const s = DEFAULT_BILLING_SETTINGS
const inv = (o: Partial<Invoice> = {}) => ({
  status: 'sent', balance: 10000, dueDate: '2027-06-15', issueDate: '2027-05-31',
  email: { state: 'delivered', to: ['a@b.ca'], attempt: 1 }, ...o,
}) as Invoice

describe('overdue', () => {
  it('counts days past the due date only while money is owing', () => {
    expect(isPastDue(inv(), '2027-06-15')).toBe(false)
    expect(daysOverdue(inv(), '2027-06-20')).toBe(5)
    expect(daysOverdue(inv({ balance: 0, status: 'paid' }), '2027-06-20')).toBe(0)
    expect(isPastDue(inv({ status: 'void' }), '2027-07-01')).toBe(false)
  })
  it('a payment on an overdue invoice keeps it overdue while some is still owing', () => {
    const base = { total: 10000, paid: 0, creditNoteTotal: 0, status: 'sent' as const, dueDate: '2027-06-15' }
    expect(applyPayment(base, 4000, '2027-06-20').status).toBe('overdue')
    expect(applyPayment(base, 4000, '2027-06-10').status).toBe('partial')
    expect(applyPayment(base, 10000, '2027-06-20').status).toBe('paid')
  })
})

describe('reminder schedule', () => {
  it('sends one due-soon reminder within the set days, not right after the invoice', () => {
    expect(reminderDue(inv(), '2027-06-11', s)).toBe(null) // 4 days before
    expect(reminderDue(inv(), '2027-06-12', s)).toBe('upcoming')
    expect(reminderDue(inv({ reminders: { overdueCount: 0, upcomingAt: '2027-06-12', lastAt: '2027-06-12' } }), '2027-06-13', s)).toBe(null)
    expect(reminderDue(inv({ issueDate: '2027-06-12' }), '2027-06-13', s)).toBe(null)
    expect(reminderDue(inv(), '2027-06-12', { ...s, upcomingReminderDays: 0 })).toBe(null)
  })
  it('sends overdue reminders the day after the due date and then every N days, up to the limit', () => {
    expect(reminderDue(inv(), '2027-06-16', s)).toBe('overdue')
    const one = { overdueCount: 1, lastAt: '2027-06-16' }
    expect(reminderDue(inv({ reminders: one }), '2027-06-22', s)).toBe(null)
    expect(reminderDue(inv({ reminders: one }), '2027-06-23', s)).toBe('overdue')
    expect(reminderDue(inv({ reminders: { overdueCount: MAX_AUTO_OVERDUE_REMINDERS, lastAt: '2027-06-01' } }), '2027-08-01', s)).toBe(null)
  })
  it('never reminds when switched off, when paid, or when the invoice was never emailed or bounced', () => {
    expect(reminderDue(inv(), '2027-06-16', { ...s, autoReminders: false })).toBe(null)
    expect(reminderDue(inv({ balance: 0, status: 'paid' }), '2027-06-16', s)).toBe(null)
    expect(reminderDue(inv({ email: undefined }), '2027-06-16', s)).toBe(null)
    expect(reminderDue(inv({ email: { state: 'bounced', to: [], attempt: 1 } }), '2027-06-16', s)).toBe(null)
  })
  it('tracks what was sent', () => {
    expect(afterReminder(undefined, 'upcoming', '2027-06-12')).toEqual({ overdueCount: 0, upcomingAt: '2027-06-12', lastAt: '2027-06-12' })
    expect(afterReminder({ overdueCount: 1, lastAt: 'x' }, 'overdue', '2027-06-20')).toEqual({ overdueCount: 2, lastAt: '2027-06-20' })
    expect(manualReminderKind(inv(), '2027-06-01')).toBe('upcoming')
    expect(manualReminderKind(inv(), '2027-06-30')).toBe('overdue')
  })
})

describe('payments typed in by hand', () => {
  const ok = { amount: 5000, method: 'etransfer', date: '2027-06-01', requestId: 'abcdefgh-1' }
  it('accepts a valid payment and trims the note', () => {
    expect(validateManualPayment({ ...ok, notes: '  ref 123 ', sendReceipt: true }, '2027-06-02')).toEqual({ ...ok, notes: 'ref 123', sendReceipt: true })
  })
  it('rejects bad amounts, methods, dates and request ids', () => {
    const bad = [{ amount: 0 }, { amount: -5 }, { amount: 12.5 }, { method: 'card' }, { method: 'credit' }, { date: '2027-06-03' }, { date: '06/01/2027' }, { requestId: 'x' }]
    for (const b of bad) expect(() => validateManualPayment({ ...ok, ...b }, '2027-06-02')).toThrow()
  })
  it('uses account credit only up to what is owing', () => {
    expect(creditToApply(10000, 2500)).toBe(2500)
    expect(creditToApply(1000, 2500)).toBe(1000)
    expect(creditToApply(1000, 0)).toBe(0)
  })
})

describe('reminder and receipt emails', () => {
  const e = { number: 'CV-2027-0001', billTo: { name: 'Pat Jones', emails: ['pat@example.com'] }, total: 10000, balance: 6000, dueDate: '2027-06-15', issueDate: '2027-05-31' }
  it('an overdue reminder shows what is owing, how late, and how to pay, with the customer wording', () => {
    const r = renderReminderEmail(e, 'overdue', 5, { ...s, emailTestMode: false }, ['pat@example.com'], { url: 'https://x.test/i/abc', card: true })
    expect(r.subject).toBe('Overdue: invoice CV-2027-0001 from ClearView Lawns')
    expect(r.text).toContain('$60.00 is still owing')
    expect(r.text).toContain('5 days ago')
    expect(r.text).toContain('e-Transfer to clearviewlawns519@gmail.com')
    expect(r.html).toContain('https://x.test/i/abc')
  })
  it('test mode marks the subject; a custom message is used and escaped', () => {
    const r = renderReminderEmail(e, 'upcoming', 0, { ...s, upcomingEmailMessage: 'Hi {name}, <b>{balance}</b> due {due}' }, ['pat@example.com'])
    expect(r.subject).toMatch(/^\[TEST for pat@example.com\] Reminder: invoice CV-2027-0001 is due June 15, 2027/)
    expect(r.text).toContain('Hi Pat, <b>$60.00</b> due June 15, 2027')
    expect(r.html).toContain('&lt;b&gt;$60.00&lt;/b&gt;')
  })
  it('receipts name how it was paid', () => {
    expect(renderReceiptEmail(e, 4000, '2027-06-01', s, [], undefined, 'cash').text).toContain('$40.00 in cash on')
    expect(renderReceiptEmail(e, 4000, '2027-06-01', s, [], undefined, 'other').text).toContain('payment of $40.00 on')
  })
})
