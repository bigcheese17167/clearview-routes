// Runs against the Firestore emulator: npm run test:functions (from the repo root). Nothing is really charged or
// emailed: Stripe and the mailer are replaced with fakes.
import { createHmac } from 'node:crypto'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getFirestore } from 'firebase-admin/firestore'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { approveInvoices, pdfStore, runMonthlyBilling, voidInvoice } from '../src/invoices'
import { mailer, processEmailQueue, queueInvoiceEmails, type OutgoingEmail } from '../src/emails'
import { getPublicInvoice, getPublicInvoicePdf, handleStripeEvent, startCardPayment, stripeApi, stripeForm, verifyStripeSignature, type StripeEvent } from '../src/payments'
import '../src/index'

process.env.GCLOUD_PROJECT ??= 'demo-clearview'
process.env.RESEND_API_KEY = 're_test_key'
process.env.STRIPE_SECRET_KEY = 'sk_test_fake'
const db = () => getFirestore()
const ADMIN = 'owner@example.com'
const MONTH = '2027-05'
const C1 = `${MONTH}_c1`

type Fn = { run: (r: CallableRequest<unknown>) => unknown }
const anon = <T = Record<string, unknown>>(fn: Fn, data: unknown) => fn.run({ data } as unknown as CallableRequest<unknown>) as Promise<T>
const admin = (fn: Fn, data: unknown) => fn.run({ data, auth: { uid: ADMIN, token: { email: ADMIN, email_verified: true } } } as unknown as CallableRequest<unknown>)
const inv = async (id = C1) => (await db().doc(`invoices/${id}`).get()).data()!
let sent: OutgoingEmail[] = []
let sessions: { params: Record<string, unknown>; key: string }[] = []
let n = 0

const paidEvent = (id: string, amount: number, pi = 'pi_1', invoiceId = C1): StripeEvent => ({
  id, type: 'checkout.session.completed', livemode: false,
  data: { object: { id: `cs_${id}`, payment_status: 'paid', amount_total: amount, currency: 'cad', payment_intent: pi, metadata: { invoiceId } } },
})

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under the Firestore emulator')
  const stored = new Map<string, Uint8Array>()
  pdfStore.save = async (p, b) => { stored.set(p, b) }
  pdfStore.load = async (p) => stored.get(p) ?? null
  mailer.pause = 0
  mailer.send = async (email) => { sent.push(email); return { id: `msg_${++n}` } }
  stripeApi.createCheckout = async (params, key) => {
    const s = sessions.find((x) => x.key === key)
    if (s) return { id: `cs_${sessions.indexOf(s)}`, url: `https://checkout.stripe.test/${sessions.indexOf(s)}`, expires_at: Math.floor(Date.now() / 1000) + 3600 }
    sessions.push({ params, key })
    return { id: `cs_${sessions.length - 1}`, url: `https://checkout.stripe.test/${sessions.length - 1}`, expires_at: Math.floor(Date.now() / 1000) + 3600 }
  }
  stripeApi.paymentIntent = async (id) => ({ id, latest_charge: { id: 'ch_1', balance_transaction: { fee: 320, net: 9680 } } })
})

beforeEach(async () => {
  sent = []; sessions = []; n = 0
  const cols = ['users', 'customers', 'billingProfiles', 'auditLog', 'settings', 'serviceRecords', 'invoices', 'billingRuns', 'counters', 'creditNotes',
    'emailQueue', 'emailMessages', 'emailEvents', 'invoiceLinks', 'payments', 'stripeEvents']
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

const issue = async () => { await admin(approveInvoices, { invoiceIds: [C1] }); return (await inv()).payToken as string }

describe('customer page link', () => {
  it('is made when the invoice is issued, not for drafts, and opens only that invoice without private details', async () => {
    expect((await inv()).payToken).toBeUndefined()
    const token = await issue()
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect((await db().collection('invoiceLinks').get()).size).toBe(1)
    const v = await anon(getPublicInvoice, { token })
    expect(v).toMatchObject({ number: (await inv()).number, balance: 10000, state: 'open', card: true, cardTest: true, billToName: 'Pat Jones' })
    expect(JSON.stringify(v)).not.toContain('pat@example.com')
    const pdf = await anon<{ base64: string }>(getPublicInvoicePdf, { token })
    expect(Buffer.from(pdf.base64, 'base64').subarray(0, 4).toString()).toBe('%PDF')
  })
  it('refuses wrong, malformed and replaced tokens', async () => {
    const token = await issue()
    for (const bad of ['', 'x', 'A'.repeat(22), `${token}x`, null]) await expect(anon(getPublicInvoice, { token: bad })).rejects.toThrow(/isn't valid/)
    await db().doc(`invoices/${C1}`).update({ payToken: 'B'.repeat(22) })
    await expect(anon(getPublicInvoice, { token })).rejects.toThrow(/isn't valid/)
  })
  it('the invoice email carries the link', async () => {
    const token = await issue()
    await queueInvoiceEmails([C1], ADMIN)
    await processEmailQueue('re_test_key')
    expect(sent[0].text).toContain(`/i/${token}`)
  })
  it('an invoice issued before links existed gets one when emailed', async () => {
    await issue()
    await db().doc(`invoices/${C1}`).update({ payToken: (await import('firebase-admin/firestore')).FieldValue.delete() })
    await queueInvoiceEmails([C1], ADMIN)
    await processEmailQueue('re_test_key')
    const token = (await inv()).payToken as string
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(sent[0].text).toContain(`/i/${token}`)
  })
})

describe('paying by card', () => {
  it('opens one Stripe checkout for the balance, in CAD, and reuses it on a second click', async () => {
    const token = await issue()
    const a = await startCardPayment(token, 'sk_test_fake')
    const b = await startCardPayment(token, 'sk_test_fake')
    expect(b.url).toBe(a.url)
    expect(sessions).toHaveLength(1)
    const p = sessions[0].params as { line_items: { price_data: { currency: string; unit_amount: number } }[]; metadata: { invoiceId: string }; success_url: string }
    expect(p.line_items[0].price_data).toMatchObject({ currency: 'cad', unit_amount: 10000 })
    expect(p.metadata.invoiceId).toBe(C1)
    expect(p.success_url).toBe(`https://clearview-routes.web.app/i/${token}?paid=1`)
    expect(stripeForm({ line_items: [{ price_data: { unit_amount: 5 } }] })).toEqual(['line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=5'])
  })
  it('refuses without a test key, for void or paid invoices, and when card payments are off', async () => {
    const token = await issue()
    await expect(startCardPayment(token, '')).rejects.toThrow(/isn't available/)
    await db().doc('settings/billing').set({ cardPaymentsEnabled: false }, { merge: true })
    await expect(startCardPayment(token, 'sk_test_fake')).rejects.toThrow(/isn't available/)
    await db().doc('settings/billing').set({ cardPaymentsEnabled: true }, { merge: true })
    await admin(voidInvoice, { invoiceId: C1, reason: 'test' })
    await expect(startCardPayment(token, 'sk_test_fake')).rejects.toThrow(/cancelled/)
    expect(sessions).toHaveLength(0)
  })
  it('a paid checkout records the payment once with the fee, marks the invoice paid and emails a receipt', async () => {
    const token = await issue()
    await startCardPayment(token, 'sk_test_fake')
    expect(await handleStripeEvent(paidEvent('evt_1', 10000), 'sk_test_fake')).toBe('applied')
    expect(await handleStripeEvent(paidEvent('evt_1', 10000), 'sk_test_fake')).toBe('duplicate')
    expect(await handleStripeEvent(paidEvent('evt_2', 10000), 'sk_test_fake')).toBe('duplicate') // same payment, different event
    const payments = await db().collection('payments').get()
    expect(payments.size).toBe(1)
    expect(payments.docs[0].id).toBe('stripe_pi_1')
    expect(payments.docs[0].data()).toMatchObject({ amount: 10000, method: 'card', recordedBy: 'stripe', stripe: { fee: 320, net: 9680, chargeId: 'ch_1', test: true } })
    const i = await inv()
    expect(i).toMatchObject({ paid: 10000, balance: 0, status: 'paid' })
    expect(i.checkout).toBeUndefined()
    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toMatch(/^\[TEST for pat@example.com\] Payment received/)
    expect(sent[0].to).toEqual(['clearviewlawns519@gmail.com'])
    expect((i.emailLog as { event: string }[]).map((e) => e.event)).toEqual(expect.arrayContaining(['Paid by card', 'Receipt sent (test mode)']))
    expect(await anon(getPublicInvoice, { token })).toMatchObject({ state: 'paid', card: false })
    expect((await db().collection('auditLog').where('action', '==', 'payment.card').get()).size).toBe(1)
  })
  it('an overpayment goes to account credit; refunds are recorded once each and reopen the balance', async () => {
    await issue()
    await handleStripeEvent(paidEvent('evt_1', 12000), 'sk_test_fake')
    expect(await inv()).toMatchObject({ paid: 10000, balance: 0, status: 'paid' })
    expect((await db().doc('billingProfiles/c1').get()).data()!.creditBalance).toBe(2000)
    const refund = (id: string, refunded: number): StripeEvent => ({ id, type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_1', amount_refunded: refunded } } })
    expect(await handleStripeEvent(refund('evt_r1', 3000))).toBe('applied')
    expect(await inv()).toMatchObject({ paid: 7000, balance: 3000, status: 'partial' })
    expect(await handleStripeEvent(refund('evt_r1', 3000))).toBe('duplicate')
    expect(await handleStripeEvent(refund('evt_r2', 12000))).toBe('applied') // cumulative: 9000 more
    expect(await inv()).toMatchObject({ paid: 0, balance: 10000 })
    expect((await db().doc('billingProfiles/c1').get()).data()!.creditBalance).toBe(0)
    expect((await db().collection('payments').get()).docs.map((d) => d.data().amount).sort((a, b) => a - b)).toEqual([-9000, -3000, 12000])
  })
  it('disputes are flagged; live events and unpaid or unknown checkouts are ignored', async () => {
    await issue()
    await handleStripeEvent(paidEvent('evt_1', 10000), 'sk_test_fake')
    expect(await handleStripeEvent({ id: 'evt_d', type: 'charge.dispute.created', data: { object: { payment_intent: 'pi_1', amount: 10000, reason: 'fraudulent' } } })).toBe('applied')
    expect((await db().doc('payments/stripe_pi_1').get()).data()!.stripe.disputed).toBe(true)
    expect(await handleStripeEvent({ ...paidEvent('evt_live', 10000, 'pi_2'), livemode: true })).toBe('ignored')
    const unpaid = paidEvent('evt_u', 10000, 'pi_3'); unpaid.data.object.payment_status = 'unpaid'
    expect(await handleStripeEvent(unpaid)).toBe('ignored')
    expect(await handleStripeEvent(paidEvent('evt_x', 10000, 'pi_4', 'nope'))).toBe('duplicate')
    expect((await db().collection('payments').get()).size).toBe(1)
  })
  it('checks the webhook signature and refuses old or altered requests', () => {
    const secret = 'whsec_abc'
    const body = '{"id":"evt_1"}'
    const t = 1_800_000_000
    const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
    expect(verifyStripeSignature(secret, `t=${t},v1=${sig}`, body, t + 10)).toBe(true)
    expect(verifyStripeSignature(secret, `t=${t},v1=${sig}`, body, t + 400)).toBe(false)
    expect(verifyStripeSignature(secret, `t=${t},v1=${sig}`, body + ' ', t)).toBe(false)
    expect(verifyStripeSignature('', `t=${t},v1=${sig}`, body, t)).toBe(false)
    expect(verifyStripeSignature(secret, undefined, body, t)).toBe(false)
  })
})
