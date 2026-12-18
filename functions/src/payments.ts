// Stage 6: the customer's invoice page (/i/<token>) and card payments through Stripe Checkout.
// The page talks to three public functions that only ever see one invoice, found by its secret link token.
// Stripe tells us about payments, refunds and disputes through a signed webhook; each event is processed once
// (stripeEvents/{id}) and each payment is stored once (payments/stripe_{paymentIntentId}).
import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https'
import { logger } from 'firebase-functions/v2'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { FUNCTIONS_REGION } from '../../shared/billingSettings'
import type { BillingSettings, EmailLogEntry, Invoice, Payment } from '../../shared/billingTypes'
import { todayInToronto } from '../../shared/dates'
import { formatCAD } from '../../shared/money'
import { recipients, renderReceiptEmail } from '../../shared/emails'
import { applyPayment, MIN_CARD_PAYMENT, payUrl, publicInvoice, reusableCheckout, stripeKeyState } from '../../shared/payments'
import { audit } from './audit'
import { MailError, mailer } from './emails'
import { ISSUED, pdfStore, settings, strip } from './invoices'
import { invoiceForToken } from './payLinks'
import { invoicePdf } from './pdf'
import { RESEND_API_KEY, secretValue, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET } from './secrets'

const db = () => getFirestore()
const invRef = (id: string) => db().doc(`invoices/${id}`)
const LOG_MAX = 50
const now = () => new Date().toISOString()
const logged = (inv: Invoice, ...entries: EmailLogEntry[]) => [...(inv.emailLog ?? []), ...entries.map(strip)].slice(-LOG_MAX)

/** The Stripe key to use: '' when it isn't set, or when it's a live key (refused until live payments are approved). */
export function stripeKey(raw = secretValue(STRIPE_SECRET_KEY)): string {
  return stripeKeyState(raw) === 'test' ? raw : ''
}

export class StripeError extends Error {}

/** Form-encodes nested objects the way Stripe's API expects (a[b][0]=c). */
export function stripeForm(o: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) => {
    const key = prefix ? `${prefix}[${k}]` : k
    if (v === undefined || v === null) return []
    if (typeof v === 'object') return stripeForm(v as Record<string, unknown>, key)
    return [`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`]
  })
}

export interface CheckoutSession { id: string; url: string; expires_at: number }
interface BalanceTx { fee?: number; net?: number }
export interface PaymentIntentInfo { id: string; latest_charge?: { id: string; balance_transaction?: BalanceTx | string | null } | string | null }

/** Talks to Stripe. Swapped out in tests so nothing is ever really charged. */
export const stripeApi = {
  async request<T>(method: 'GET' | 'POST', path: string, key: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
    const res = await fetch(`https://api.stripe.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? stripeForm(body).join('&') : undefined,
    })
    const json = await res.json().catch(() => ({})) as T & { error?: { message?: string } }
    if (!res.ok) throw new StripeError(json.error?.message ?? res.statusText)
    return json
  },
  createCheckout: (params: Record<string, unknown>, idempotencyKey: string, key: string) =>
    stripeApi.request<CheckoutSession>('POST', 'checkout/sessions', key, params, idempotencyKey),
  paymentIntent: (id: string, key: string) =>
    stripeApi.request<PaymentIntentInfo>('GET', `payment_intents/${encodeURIComponent(id)}?expand[]=latest_charge.balance_transaction`, key),
}

// ---- The customer's page ----

const pub = { region: FUNCTIONS_REGION, maxInstances: 3, secrets: [STRIPE_SECRET_KEY] }
const NOT_FOUND = 'This invoice link isn\'t valid. Please check the link in your email, or contact us.'

async function found(data: unknown) {
  const r = await invoiceForToken((data as { token?: unknown } | null)?.token)
  if (!r) throw new HttpsError('not-found', NOT_FOUND)
  return r
}

/** The invoice for the customer's page: no sign-in, only the secret link. */
export const getPublicInvoice = onCall(pub, async (req) => {
  const { inv } = await found(req.data)
  return publicInvoice(inv, await settings(), stripeKeyState(secretValue(STRIPE_SECRET_KEY)))
})

/** The invoice PDF for the customer's page, as base64. */
export const getPublicInvoicePdf = onCall({ ...pub, secrets: [] }, async (req) => {
  const { inv } = await found(req.data)
  let bytes = ISSUED.has(inv.status) && inv.pdfPath ? await pdfStore.load(inv.pdfPath).catch(() => null) : null
  if (!bytes) bytes = await invoicePdf(inv, await settings())
  return { filename: `${inv.number ?? 'invoice'}.pdf`, base64: Buffer.from(bytes).toString('base64') }
})

/**
 * Opens a Stripe checkout page for what's still owing and returns its address. An open checkout page for the same
 * amount is reused, and two clicks at once get the same page from Stripe (same idempotency key), so a customer
 * isn't sent to pay twice.
 */
export async function startCardPayment(token: unknown, key = stripeKey()): Promise<{ url: string }> {
  const { id, inv } = await found({ token })
  const s = await settings()
  if (!key || s.cardPaymentsEnabled === false) throw new HttpsError('failed-precondition', 'Card payment isn\'t available for this invoice. You can pay by e-Transfer instead.')
  if (!ISSUED.has(inv.status)) throw new HttpsError('failed-precondition', 'This invoice has been cancelled, so there\'s nothing to pay.')
  if (inv.balance <= 0 || inv.status === 'paid') throw new HttpsError('failed-precondition', 'This invoice is already paid. Thank you!')
  if (inv.balance < MIN_CARD_PAYMENT) throw new HttpsError('failed-precondition', 'The amount owing is too small for a card payment. Please pay by e-Transfer.')
  if (reusableCheckout(inv.checkout, inv.balance)) return { url: inv.checkout!.url }

  const page = payUrl(s.appUrl, inv.payToken!)
  const slot = Math.floor(Date.now() / (20 * 60_000))
  const session = await stripeApi.createCheckout({
    mode: 'payment',
    payment_method_types: ['card'],
    line_items: [{
      quantity: 1,
      price_data: { currency: 'cad', unit_amount: inv.balance, product_data: { name: `Invoice ${inv.number ?? ''} - ${s.businessName}` } },
    }],
    client_reference_id: id,
    metadata: { invoiceId: id, invoiceNumber: inv.number ?? '' },
    payment_intent_data: { metadata: { invoiceId: id, invoiceNumber: inv.number ?? '' }, description: `Invoice ${inv.number ?? ''}` },
    customer_email: inv.billTo.emails[0],
    success_url: `${page}?paid=1`,
    cancel_url: page,
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
  }, `checkout-${id}-${inv.balance}-${slot}`, key).catch((e: Error) => {
    logger.error('Stripe checkout failed', { invoiceId: id, error: e.message })
    throw new HttpsError('unavailable', 'Card payment isn\'t working right now. Please try again in a few minutes, or pay by e-Transfer.')
  })
  await invRef(id).update({ checkout: { sessionId: session.id, url: session.url, amount: inv.balance, expiresAt: session.expires_at } })
  return { url: session.url }
}

export const startInvoicePayment = onCall(pub, async (req) => startCardPayment((req.data as { token?: unknown } | null)?.token))

// ---- Stripe webhook ----

/** Checks the Stripe-Signature header: HMAC-SHA256 of "timestamp.body" with the whsec_ secret, at most 5 minutes old. */
export function verifyStripeSignature(secret: string, header: string | undefined, body: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!secret || !header) return false
  const parts = header.split(',').map((p) => p.trim().split('='))
  const t = parts.find(([k]) => k === 't')?.[1]
  if (!t || !/^\d+$/.test(t) || Math.abs(nowSec - Number(t)) > 300) return false
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest()
  return parts.some(([k, v]) => {
    if (k !== 'v1' || !v || !/^[0-9a-f]+$/i.test(v)) return false
    const got = Buffer.from(v, 'hex')
    return got.length === expected.length && timingSafeEqual(got, expected)
  })
}

export interface StripeEvent { id: string; type: string; livemode?: boolean; data: { object: Record<string, unknown> } }

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined)
const ID = /^[A-Za-z0-9_-]{1,120}$/

async function fees(paymentIntentId: string, key: string) {
  try {
    const pi = await stripeApi.paymentIntent(paymentIntentId, key)
    const charge = typeof pi.latest_charge === 'object' ? pi.latest_charge : null
    const bt = charge && typeof charge.balance_transaction === 'object' ? charge.balance_transaction : null
    return { chargeId: charge?.id ?? (typeof pi.latest_charge === 'string' ? pi.latest_charge : undefined), fee: num(bt?.fee), net: num(bt?.net) }
  } catch (e) {
    logger.warn('Could not read Stripe fee', { paymentIntentId, error: (e as Error).message })
    return {}
  }
}

type Outcome = 'duplicate' | 'ignored' | 'applied'

/** Records money in (a paid checkout) or out (a refund) on the invoice, once. Returns the new payment, if any. */
async function recordStripeMoney(eventId: string, invoiceId: string, paymentId: string, amount: number, stripe: Payment['stripe'], label: string) {
  const eventRef = db().doc(`stripeEvents/${eventId}`)
  const payRef = db().doc(`payments/${paymentId}`)
  return db().runTransaction(async (tx) => {
    const [ev, pay, snap] = await Promise.all([tx.get(eventRef), tx.get(payRef), tx.get(invRef(invoiceId))])
    const inv = snap.data() as Invoice | undefined
    const profileRef = db().doc(`billingProfiles/${inv?.customerId ?? '_none'}`)
    const profile = inv ? await tx.get(profileRef) : null
    if (ev.exists) return null
    tx.create(eventRef, { invoiceId, paymentId, at: FieldValue.serverTimestamp() })
    if (pay.exists || !inv) {
      if (!inv) logger.error('Stripe payment for an unknown invoice', { invoiceId, paymentId })
      return null
    }
    const r = applyPayment(inv, amount)
    const date = todayInToronto()
    const payment: Payment = strip({
      invoiceId, customerId: inv.customerId, amount, method: 'card', date, stripe, recordedBy: 'stripe',
      ...(r.toCredit ? { toCredit: r.toCredit } : {}),
    })
    tx.create(payRef, { ...payment, createdAt: FieldValue.serverTimestamp() })
    tx.update(snap.ref, {
      paid: r.paid, balance: r.balance, status: r.status,
      ...(amount > 0 ? { checkout: FieldValue.delete() } : {}),
      emailLog: logged(inv, { at: now(), event: label, detail: r.toCredit ? `${formatCAD(Math.abs(r.toCredit))} ${r.toCredit > 0 ? 'more than owed, added to' : 'taken back from'} the customer's account credit` : undefined }),
    })
    // Account credit lives on the billing profile. Without one, the amount is still in the payment and the audit log.
    if (r.toCredit && profile?.exists) tx.update(profileRef, { creditBalance: FieldValue.increment(r.toCredit) })
    audit({ actor: 'stripe', action: amount > 0 ? 'payment.card' : 'payment.refund', target: payRef.path, before: { paid: inv.paid, balance: inv.balance, status: inv.status }, after: { amount, paid: r.paid, balance: r.balance, status: r.status, toCredit: r.toCredit } }, tx)
    return { inv: { ...inv, paid: r.paid, balance: r.balance, status: r.status }, paymentId, amount, date }
  })
}

/** Applies one Stripe event. Anything other than payments, refunds and disputes is acknowledged and ignored. */
export async function handleStripeEvent(ev: StripeEvent, key = stripeKey()): Promise<Outcome> {
  if (ev.livemode) { logger.warn('Live Stripe event ignored: live payments are not switched on', { id: ev.id, type: ev.type }); return 'ignored' }
  const o = ev.data?.object ?? {}
  const meta = (o.metadata ?? {}) as Record<string, unknown>
  if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') {
    if (o.payment_status !== 'paid') return 'ignored'
    const invoiceId = str(meta.invoiceId) ?? str(o.client_reference_id)
    const pi = str(o.payment_intent)
    const amount = num(o.amount_total)
    if (!invoiceId || !ID.test(invoiceId) || !pi || !ID.test(pi) || !amount || str(o.currency) !== 'cad') return 'ignored'
    const f = key ? await fees(pi, key) : {}
    const r = await recordStripeMoney(ev.id, invoiceId, `stripe_${pi}`, amount,
      { checkoutSessionId: str(o.id), paymentIntentId: pi, ...f, test: true }, 'Paid by card')
    if (!r) return 'duplicate'
    await sendReceipt(invoiceId, r.inv, r.paymentId, r.amount, r.date)
    return 'applied'
  }
  if (ev.type === 'charge.refunded') {
    const pi = str(o.payment_intent)
    const refunded = num(o.amount_refunded)
    if (!pi || !ID.test(pi) || !refunded) return 'ignored'
    const original = (await db().doc(`payments/stripe_${pi}`).get()).data() as Payment | undefined
    if (!original) return 'ignored'
    // Refunds so far for this payment, so a second partial refund only records the new part.
    const earlier = await db().collection('payments').where('stripe.paymentIntentId', '==', pi).get()
    const already = earlier.docs.reduce((t, d) => t + Math.min(0, (d.data() as Payment).amount), 0)
    const delta = refunded + already
    if (delta <= 0) { await db().doc(`stripeEvents/${ev.id}`).create({ at: FieldValue.serverTimestamp(), ignored: true }).catch(() => {}); return 'duplicate' }
    const r = await recordStripeMoney(ev.id, original.invoiceId, `stripe_${pi}_refund_${refunded}`, -delta,
      { paymentIntentId: pi, chargeId: str(o.id), test: true }, 'Card payment refunded')
    return r ? 'applied' : 'duplicate'
  }
  if (ev.type === 'charge.dispute.created') {
    const pi = str(o.payment_intent)
    if (!pi || !ID.test(pi)) return 'ignored'
    const payRef = db().doc(`payments/stripe_${pi}`)
    return db().runTransaction(async (tx): Promise<Outcome> => {
      const eventRef = db().doc(`stripeEvents/${ev.id}`)
      const [e, pay] = await Promise.all([tx.get(eventRef), tx.get(payRef)])
      if (e.exists) return 'duplicate'
      const p = pay.data() as Payment | undefined
      const snap = p ? await tx.get(invRef(p.invoiceId)) : null
      tx.create(eventRef, { at: FieldValue.serverTimestamp() })
      if (!p || !snap) return 'ignored'
      tx.update(payRef, { 'stripe.disputed': true })
      const inv = snap.data() as Invoice | undefined
      if (inv) tx.update(snap.ref, { emailLog: logged(inv, { at: now(), event: 'Card payment disputed', detail: 'The customer disputed the charge with their bank. Check your Stripe dashboard.' }) })
      audit({ actor: 'stripe', action: 'payment.dispute', target: payRef.path, after: { amount: num(o.amount), reason: str(o.reason) } }, tx)
      return 'applied'
    })
  }
  return 'ignored'
}

/**
 * Thanks the customer for a card payment. Uses the same Resend key, daily count and test mode as invoice emails.
 * A receipt that can't go out (email not set up, daily limit) is noted on the invoice and not retried.
 */
async function sendReceipt(invoiceId: string, inv: Invoice, paymentId: string, amount: number, date: string) {
  const note = async (event: string, detail?: string, to?: string[]) => {
    await db().runTransaction(async (tx) => {
      const cur = (await tx.get(invRef(invoiceId))).data() as Invoice | undefined
      if (cur) tx.update(invRef(invoiceId), { emailLog: logged(cur, { at: now(), event, detail, to }) })
    }).catch((e: Error) => logger.error('Could not note receipt', { invoiceId, error: e.message }))
  }
  try {
    const apiKey = secretValue(RESEND_API_KEY)
    if (!apiKey) return note('Receipt not sent', 'Email sending isn\'t set up yet.')
    const s: BillingSettings = await settings()
    const r = recipients(inv, s)
    if (!r.intended.length) return note('Receipt not sent', 'No email address on file.')
    const counter = db().doc(`counters/email-${todayInToronto()}`)
    const limit = typeof s.dailyEmailLimit === 'number' && s.dailyEmailLimit > 0 ? s.dailyEmailLimit : 90
    const room = await db().runTransaction(async (tx) => {
      const count = ((await tx.get(counter)).data()?.count as number | undefined) ?? 0
      if (count + r.to.length > limit) return false
      tx.set(counter, { count: count + r.to.length })
      return true
    })
    if (!room) return note('Receipt not sent', 'Today\'s email limit was reached.')
    const e = renderReceiptEmail(inv, amount, date, s, r.intended, inv.payToken ? payUrl(s.appUrl, inv.payToken) : undefined)
    await mailer.send({ from: e.from, to: r.to, reply_to: e.replyTo, subject: e.subject, html: e.html, text: e.text, attachments: [], tags: [{ name: 'receipt', value: invoiceId }] },
      `receipt-${paymentId}`, apiKey)
    await note(r.test ? 'Receipt sent (test mode)' : 'Receipt sent', undefined, r.to)
  } catch (err) {
    if (!(err instanceof MailError)) logger.error('Receipt failed', { invoiceId, error: (err as Error).message })
    await note('Receipt not sent', err instanceof MailError ? err.message : 'Something went wrong while sending.')
  }
}

export const stripeWebhook = onRequest({ region: FUNCTIONS_REGION, maxInstances: 2, secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, RESEND_API_KEY] }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).send('POST only'); return }
  const raw = req.rawBody?.toString('utf8') ?? ''
  if (!verifyStripeSignature(secretValue(STRIPE_WEBHOOK_SECRET), req.get('stripe-signature'), raw)) { res.status(401).send('Bad signature'); return }
  let ev: StripeEvent
  try { ev = JSON.parse(raw) as StripeEvent } catch { res.status(400).send('Bad body'); return }
  if (!ev.id || !ID.test(ev.id)) { res.status(400).send('Bad event'); return }
  try {
    const result = await handleStripeEvent(ev)
    res.status(200).json({ ok: true, result })
  } catch (err) {
    logger.error('Stripe webhook failed', { id: ev.id, type: ev.type, error: (err as Error).message })
    res.status(500).send('Try again') // Stripe retries for up to 3 days
  }
})
