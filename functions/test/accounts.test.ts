// Stage 7 against the Firestore emulator: npm run test:functions. Stripe and the mailer are fakes.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getFirestore } from 'firebase-admin/firestore'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { approveInvoices, createCreditNote, pdfStore, runMonthlyBilling, voidInvoice } from '../src/invoices'
import { mailer, type OutgoingEmail } from '../src/emails'
import { handleStripeEvent, stripeApi, type StripeEvent } from '../src/payments'
import { applyCredit, changeAccountCredit, recordPayment, runDailyBilling, sendPaymentReminder, undoPayment } from '../src/accounts'
import { todayInToronto, addDays } from '../../shared/dates'
import '../src/index'

process.env.GCLOUD_PROJECT ??= 'demo-clearview'
process.env.RESEND_API_KEY = 're_test_key'
process.env.STRIPE_SECRET_KEY = 'sk_test_fake'
const db = () => getFirestore()
const ADMIN = 'owner@example.com'
const MONTH = '2027-05'
const C1 = `${MONTH}_c1`
const TODAY = todayInToronto()

type Fn = { run: (r: CallableRequest<unknown>) => unknown }
const admin = <T = Record<string, unknown>>(fn: Fn, data: unknown) =>
  fn.run({ data, auth: { uid: ADMIN, token: { email: ADMIN, email_verified: true } } } as unknown as CallableRequest<unknown>) as Promise<T>
const inv = async (id = C1) => (await db().doc(`invoices/${id}`).get()).data()!
const profile = async () => (await db().doc('billingProfiles/c1').get()).data()!
const payments = async () => (await db().collection('payments').get()).docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown> & { method: string }) }))
let sent: OutgoingEmail[] = []
let expired: string[] = []
let n = 0
let req = 0
const rid = () => `req-${Date.now()}-${++req}`
const pay = (amount: number, extra: Record<string, unknown> = {}) =>
  admin<{ status: string; paymentId: string; balance: number; toCredit: number }>(recordPayment, { invoiceId: C1, amount, method: 'etransfer', date: TODAY, requestId: rid(), ...extra })

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under the Firestore emulator')
  const stored = new Map<string, Uint8Array>()
  pdfStore.save = async (p, b) => { stored.set(p, b) }
  pdfStore.load = async (p) => stored.get(p) ?? null
  mailer.pause = 0
  mailer.send = async (email) => { sent.push(email); return { id: `msg_${++n}` } }
  stripeApi.expireCheckout = async (id) => { expired.push(id); return { id } }
  stripeApi.paymentIntent = async (id) => ({ id, latest_charge: { id: 'ch_1', balance_transaction: { fee: 320, net: 9680 } } })
})

beforeEach(async () => {
  sent = []; expired = []; n = 0
  const cols = ['users', 'customers', 'billingProfiles', 'auditLog', 'settings', 'serviceRecords', 'invoices', 'billingRuns', 'counters', 'creditNotes',
    'emailQueue', 'emailMessages', 'emailEvents', 'invoiceLinks', 'payments', 'stripeEvents', 'creditAdjustments']
  for (const c of cols) for (const d of (await db().collection(c).get()).docs) await d.ref.delete()
  await db().doc(`users/${ADMIN}`).set({ email: ADMIN, role: 'admin', active: true, crew: 'crew1', name: 'Liam' })
  await db().doc('customers/c1').set({ name: 'Pat Jones', address: '1 Main St', schedule: 'weekly', active: true })
  await db().doc('settings/billing').set({ autoServiceRecords: true })
  await db().doc('billingProfiles/c1').set({ emails: ['pat@example.com'], arrangement: 'per-visit', prices: {}, termsDays: 15, creditBalance: 0, prepaidBalance: 0, onHold: false })
  await db().doc('serviceRecords/r1').set({
    customerId: 'c1', customerName: 'Pat Jones', jobId: 'r1', date: '2027-05-03', address: '1 Main St', kind: 'regular', serviceId: 'weekly-mowing',
    description: 'Weekly mowing', price: 10000, extras: [], tax: 'taxable', status: 'unbilled',
  })
  await runMonthlyBilling(MONTH, ADMIN)
})

const issue = async () => { await admin(approveInvoices, { invoiceIds: [C1] }) }
/** Pretend the invoice was emailed and is due on the given date. */
const emailedAndDue = (dueDate: string, extra: Record<string, unknown> = {}) =>
  db().doc(`invoices/${C1}`).update({ status: 'sent', dueDate, issueDate: addDays(dueDate, -15), email: { state: 'delivered', to: ['pat@example.com'], attempt: 1, messageId: 'msg_x' }, ...extra })

describe('payments entered by hand', () => {
  it('records a partial e-Transfer, then the rest, with an audit entry and history line each', async () => {
    await issue()
    const a = await pay(4000)
    expect(a).toMatchObject({ status: 'recorded', balance: 6000, toCredit: 0 })
    expect(await inv()).toMatchObject({ paid: 4000, balance: 6000, status: 'partial' })
    await pay(6000, { method: 'cash', notes: 'Paid at the door' })
    expect(await inv()).toMatchObject({ paid: 10000, balance: 0, status: 'paid' })
    const ps = await payments()
    expect(ps.map((p) => p.method).sort()).toEqual(['cash', 'etransfer'])
    expect(ps.find((p) => p.method === 'cash')).toMatchObject({ notes: 'Paid at the door', recordedBy: ADMIN, date: TODAY })
    expect((await db().collection('auditLog').where('action', 'in', ['payment.etransfer', 'payment.cash']).get()).size).toBe(2)
    expect(((await inv()).emailLog as { event: string }[]).map((l) => l.event)).toContain('Paid $40.00 by e-Transfer')
  })

  it('records the same request only once (double click or retry)', async () => {
    await issue()
    const data = { invoiceId: C1, amount: 4000, method: 'cash', date: TODAY, requestId: 'same-request-1' }
    await admin(recordPayment, data)
    const again = await admin(recordPayment, data)
    expect(again).toMatchObject({ status: 'duplicate' })
    expect((await payments()).length).toBe(1)
    expect((await inv()).paid).toBe(4000)
  })

  it('puts an overpayment on account credit, which the next invoice uses up first', async () => {
    await issue()
    const r = await pay(12500)
    expect(r).toMatchObject({ balance: 0, toCredit: 2500 })
    expect((await profile()).creditBalance).toBe(2500)
    // June: a new visit and invoice; the $25 credit comes off it when it is issued.
    await db().doc('serviceRecords/r2').set({ customerId: 'c1', customerName: 'Pat Jones', jobId: 'r2', date: '2027-06-03', address: '1 Main St', kind: 'regular', serviceId: 'weekly-mowing', description: 'Weekly mowing', price: 10000, extras: [], tax: 'taxable', status: 'unbilled' })
    await runMonthlyBilling('2027-06', ADMIN)
    await admin(approveInvoices, { invoiceIds: ['2027-06_c1'] })
    expect(await inv('2027-06_c1')).toMatchObject({ paid: 2500, balance: 7500, status: 'approved' })
    expect((await profile()).creditBalance).toBe(0)
    expect((await db().doc('payments/credit_2027-06_c1').get()).data()).toMatchObject({ method: 'credit', amount: 2500 })
  })

  it('refuses an overpayment when there is no billing profile to keep the credit on', async () => {
    await issue()
    await db().doc('billingProfiles/c1').delete()
    await expect(pay(12000)).rejects.toThrow(/more than is owing/)
    await pay(10000)
    expect((await inv()).status).toBe('paid')
  })

  it('refuses drafts, void invoices, bad amounts and future dates', async () => {
    await expect(pay(1000)).rejects.toThrow(/Approve the draft/)
    await issue()
    await expect(pay(0)).rejects.toThrow(/above \$0/)
    await expect(pay(10.5)).rejects.toThrow(/above \$0/)
    await expect(pay(1000, { date: addDays(TODAY, 1) })).rejects.toThrow(/future/)
    await expect(pay(1000, { method: 'card' })).rejects.toThrow(/how it was paid/)
    await admin(voidInvoice, { invoiceId: C1, reason: 'Wrong customer' })
    await expect(pay(1000)).rejects.toThrow(/void/)
  })

  it('closes an open card checkout page so the settled balance cannot be paid again by card', async () => {
    await issue()
    await db().doc(`invoices/${C1}`).update({ checkout: { sessionId: 'cs_open', url: 'https://checkout.stripe.test/x', amount: 10000, expiresAt: Math.floor(Date.now() / 1000) + 3600 } })
    await pay(10000)
    expect(expired).toEqual(['cs_open'])
    expect((await inv()).checkout).toBeUndefined()
  })

  it('emails a receipt only when asked, naming the method', async () => {
    await issue()
    await pay(3000)
    expect(sent.length).toBe(0)
    await pay(3000, { sendReceipt: true })
    expect(sent.length).toBe(1)
    expect(sent[0].text).toContain('by Interac e-Transfer')
    expect(sent[0].to).toEqual(['clearviewlawns519@gmail.com']) // test mode
  })

  it('a card payment after a cash payment only pays what is left, the extra going to credit', async () => {
    await issue()
    await pay(6000)
    const ev: StripeEvent = { id: 'evt_1', type: 'checkout.session.completed', livemode: false, data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 10000, currency: 'cad', payment_intent: 'pi_1', metadata: { invoiceId: C1 } } } }
    await handleStripeEvent(ev, 'sk_test_fake')
    expect(await inv()).toMatchObject({ paid: 10000, balance: 0, status: 'paid' })
    expect((await profile()).creditBalance).toBe(6000)
  })
})

describe('undoing a payment', () => {
  it('adds a negative entry, keeps the original, and reopens the balance', async () => {
    await issue()
    const r = await pay(10000)
    await admin(undoPayment, { paymentId: r.paymentId, reason: 'Typed it on the wrong invoice' })
    expect(await inv()).toMatchObject({ paid: 0, balance: 10000 })
    const ps = await payments()
    expect(ps.length).toBe(2)
    expect(ps.find((p) => p.id === r.paymentId)).toHaveProperty('reversed.reason', 'Typed it on the wrong invoice')
    expect(ps.find((p) => p.id === `${r.paymentId}_reversal`)).toMatchObject({ amount: -10000, reverses: r.paymentId })
    await expect(admin(undoPayment, { paymentId: r.paymentId, reason: 'again' })).rejects.toThrow(/already undone/)
    await expect(admin(undoPayment, { paymentId: `${r.paymentId}_reversal`, reason: 'x' })).rejects.toThrow(/already undoes/)
  })

  it('takes back credit from an overpayment, unless that credit was already used', async () => {
    await issue()
    const r = await pay(12000)
    expect((await profile()).creditBalance).toBe(2000)
    await db().doc('billingProfiles/c1').update({ creditBalance: 500 }) // credit spent elsewhere
    await expect(admin(undoPayment, { paymentId: r.paymentId, reason: 'x' })).rejects.toThrow(/has since been used/)
    await db().doc('billingProfiles/c1').update({ creditBalance: 2000 })
    await admin(undoPayment, { paymentId: r.paymentId, reason: 'Bounced cheque' })
    expect((await profile()).creditBalance).toBe(0)
    expect(await inv()).toMatchObject({ paid: 0, balance: 10000 })
  })

  it('puts account credit back on account when a credit payment is undone, and refuses card payments', async () => {
    await issue()
    await db().doc('billingProfiles/c1').update({ creditBalance: 3000 })
    await admin(applyCredit, { invoiceId: C1 })
    expect(await inv()).toMatchObject({ paid: 3000, balance: 7000 })
    const credit = (await payments()).find((p) => p.method === 'credit')!
    await admin(undoPayment, { paymentId: credit.id, reason: 'Keep it for spring' })
    expect((await profile()).creditBalance).toBe(3000)
    expect(await inv()).toMatchObject({ paid: 0, balance: 10000 })
    await db().doc('payments/stripe_pi_9').set({ invoiceId: C1, customerId: 'c1', amount: 100, method: 'card', date: TODAY, recordedBy: 'stripe' })
    await expect(admin(undoPayment, { paymentId: 'stripe_pi_9', reason: 'x' })).rejects.toThrow(/Stripe/)
  })
})

describe('account credit', () => {
  it('uses only what is owing, and can be added or taken off with a reason, once per request', async () => {
    await issue()
    await admin(changeAccountCredit, { customerId: 'c1', amount: 15000, reason: 'Prepaid in cash for June', requestId: 'adj-1' })
    await admin(changeAccountCredit, { customerId: 'c1', amount: 15000, reason: 'Prepaid in cash for June', requestId: 'adj-1' })
    expect((await profile()).creditBalance).toBe(15000)
    const r = await admin(applyCredit, { invoiceId: C1 })
    expect(r).toMatchObject({ amount: 10000, balance: 0 })
    expect((await inv()).status).toBe('paid')
    expect((await profile()).creditBalance).toBe(5000)
    await expect(admin(applyCredit, { invoiceId: C1 })).rejects.toThrow(/Nothing is owing/)
    await expect(admin(changeAccountCredit, { customerId: 'c1', amount: -6000, reason: 'Paid back', requestId: 'adj-2' })).rejects.toThrow(/only have/)
    await admin(changeAccountCredit, { customerId: 'c1', amount: -5000, reason: 'Paid back by e-Transfer', requestId: 'adj-3' })
    expect((await profile()).creditBalance).toBe(0)
    expect((await db().collection('creditAdjustments').get()).size).toBe(2)
  })

  it('a credit note that clears the balance marks the invoice paid', async () => {
    await issue()
    await admin(createCreditNote, { invoiceId: C1, amount: 10000, reason: 'Missed cut' })
    expect(await inv()).toMatchObject({ balance: 0, status: 'paid' })
  })
})

describe('daily run: overdue, holds and reminders', () => {
  it('marks past-due invoices overdue and sends one overdue reminder, then waits the set number of days', async () => {
    await issue()
    await emailedAndDue(addDays(TODAY, -1))
    const r = await runDailyBilling('re_test_key', TODAY)
    expect(r).toMatchObject({ overdue: 1, reminders: 1 })
    expect(await inv()).toMatchObject({ status: 'overdue', reminders: { overdueCount: 1, lastAt: TODAY } })
    expect(sent.length).toBe(1)
    expect(sent[0].subject).toContain('Overdue: invoice')
    expect(sent[0].text).toContain('$100.00')
    expect((await db().collection('emailMessages').get()).docs[0].data()).toMatchObject({ invoiceId: C1, kind: 'reminder' })
    // Same day again: nothing new.
    await runDailyBilling('re_test_key', TODAY)
    expect(sent.length).toBe(1)
  })

  it('sends a due-soon reminder once, a few days before the due date', async () => {
    await issue()
    await emailedAndDue(addDays(TODAY, 2))
    await runDailyBilling('re_test_key', TODAY)
    expect(sent.length).toBe(1)
    expect(sent[0].subject).toContain('Reminder: invoice')
    expect((await inv()).reminders).toMatchObject({ upcomingAt: TODAY, overdueCount: 0 })
    expect((await inv()).status).toBe('sent')
  })

  it('sends no reminders when switched off, for paid or never-emailed invoices, or without an email key', async () => {
    await issue()
    await db().doc(`invoices/${C1}`).update({ dueDate: addDays(TODAY, -3) }) // issued but never emailed
    await runDailyBilling('re_test_key', TODAY)
    expect(sent.length).toBe(0)
    expect((await inv()).status).toBe('overdue') // still marked overdue
    await emailedAndDue(addDays(TODAY, -3))
    await db().doc('settings/billing').set({ autoReminders: false }, { merge: true })
    await runDailyBilling('re_test_key', TODAY)
    expect(sent.length).toBe(0)
    await db().doc('settings/billing').set({ autoReminders: true }, { merge: true })
    await runDailyBilling('', TODAY)
    expect(sent.length).toBe(0)
    await pay(10000)
    await runDailyBilling('re_test_key', TODAY)
    expect(sent.length).toBe(0)
  })

  it('keeps a partly paid overdue invoice overdue', async () => {
    await issue()
    await emailedAndDue(addDays(TODAY, -5))
    await pay(2000)
    expect(await inv()).toMatchObject({ status: 'overdue', balance: 8000 })
  })

  it('a reminder that fails to send is taken back so tomorrow tries again', async () => {
    await issue()
    await emailedAndDue(addDays(TODAY, -1))
    const real = mailer.send
    mailer.send = async () => { throw new (await import('../src/emails')).MailError('Resend is busy') }
    try { await runDailyBilling('re_test_key', TODAY) } finally { mailer.send = real }
    const i = await inv()
    expect(i.reminders).toBeUndefined()
    expect((i.emailLog as { event: string }[]).at(-1)!.event).toBe('Reminder not sent')
  })

  it('sends a reminder by hand, but not twice the same day', async () => {
    await issue()
    await emailedAndDue(addDays(TODAY, 5))
    await admin(sendPaymentReminder, { invoiceId: C1 })
    expect(sent.length).toBe(1)
    await expect(admin(sendPaymentReminder, { invoiceId: C1 })).rejects.toThrow(/already went out today/)
  })

  it('holds a customer 30+ days overdue only with the setting on, and lifts that hold once paid', async () => {
    await issue()
    await emailedAndDue(addDays(TODAY, -31))
    await runDailyBilling('re_test_key', TODAY)
    expect((await profile()).onHold).toBe(false)
    await db().doc('settings/billing').set({ holdOverdueAutomatically: true }, { merge: true })
    const r = await runDailyBilling('re_test_key', TODAY)
    expect(r.held).toBe(1)
    expect(await profile()).toMatchObject({ onHold: true, holdReason: 'overdue' })
    await pay(10000)
    const r2 = await runDailyBilling('re_test_key', TODAY)
    expect(r2.released).toBe(1)
    expect((await profile()).onHold).toBe(false)
    expect((await profile()).holdReason).toBeUndefined()
  })

  it('never lifts a hold the admin set by hand', async () => {
    await db().doc('billingProfiles/c1').update({ onHold: true })
    await runDailyBilling('re_test_key', TODAY)
    expect((await profile()).onHold).toBe(true)
  })
})
