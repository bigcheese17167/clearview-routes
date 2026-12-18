// Stage 5: emailing invoices through Resend. Emails wait in a queue (emailQueue/{invoiceId}) and go out
// within the daily limit; whatever doesn't fit goes at 8 a.m. the next day. Resend's delivery reports
// (webhook) mark each email delivered, bounced or marked as spam.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https'
import { logger } from 'firebase-functions/v2'
import { FieldValue, getFirestore, type Transaction } from 'firebase-admin/firestore'
import { FUNCTIONS_REGION } from '../../shared/billingSettings'
import type { BillingSettings, EmailLogEntry, Invoice, InvoiceEmail } from '../../shared/billingTypes'
import { todayInToronto } from '../../shared/dates'
import { applyEmailEvent, isEmail, recipients, renderInvoiceEmail, RESEND_EVENTS } from '../../shared/emails'
import { audit } from './audit'
import { requireAdmin } from './auth'
import { ISSUED, pdfStore, settings, strip } from './invoices'
import { invoicePdf } from './pdf'
import { RESEND_API_KEY, RESEND_WEBHOOK_SECRET, secretValue } from './secrets'
import { ensurePayLink } from './payLinks'
import { payUrl } from '../../shared/payments'

const ID = /^[A-Za-z0-9_-]{1,120}$/
const db = () => getFirestore()
const invRef = (id: string) => db().doc(`invoices/${id}`)
const queueRef = (id: string) => db().doc(`emailQueue/${id}`)
const LOG_MAX = 50
/** A send that has said "sending" this long probably crashed; Send again is allowed. */
const STUCK_MS = 10 * 60_000

export interface OutgoingEmail {
  from: string; to: string[]; reply_to: string; subject: string; html: string; text: string
  attachments: { filename: string; content: string }[]
  tags: { name: string; value: string }[]
}

export class MailError extends Error {}

/** Talks to Resend. Swapped out in tests so nothing is ever really sent. */
export const mailer = {
  pause: 600, // Resend allows a few requests a second
  send: async (email: OutgoingEmail, idempotencyKey: string, apiKey: string): Promise<{ id: string }> => {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(email),
    })
    const body = await res.json().catch(() => ({})) as { id?: string; message?: string }
    if (!res.ok || !body.id) {
      if (res.status === 429) throw new MailError('Resend is busy or the daily limit was reached. Press Send again later.')
      throw new MailError(`Resend refused the email: ${body.message ?? res.statusText}`)
    }
    return { id: body.id }
  },
}

const now = () => new Date().toISOString()
const logged = (inv: Invoice, ...entries: EmailLogEntry[]) => [...(inv.emailLog ?? []), ...entries.map(strip)].slice(-LOG_MAX)

export type QueueResult = { invoiceId: string; status: 'queued' | 'already-queued' | 'already-sent' | 'error'; message?: string }

/**
 * Puts invoices in the email queue. An invoice is only queued once at a time, and one that was already
 * emailed is only emailed again when `again` is set (the Send again button), so a double click never sends twice.
 */
export async function queueInvoiceEmails(ids: string[], actor: string, again = false): Promise<QueueResult[]> {
  const results: QueueResult[] = []
  for (const invoiceId of ids) {
    try {
      results.push(await db().runTransaction(async (tx): Promise<QueueResult> => {
        const [snap, q] = await Promise.all([tx.get(invRef(invoiceId)), tx.get(queueRef(invoiceId))])
        const inv = snap.data() as Invoice | undefined
        if (!inv) return { invoiceId, status: 'error', message: 'That invoice no longer exists.' }
        if (!ISSUED.has(inv.status)) return { invoiceId, status: 'error', message: inv.status === 'void' ? `${inv.number ?? 'This invoice'} is void.` : 'Approve the draft before emailing it.' }
        if (q.exists) return { invoiceId, status: 'already-queued' }
        const e = inv.email
        if (e?.state === 'sending' && Date.parse(e.sentAt ?? e.queuedAt ?? '') > Date.now() - STUCK_MS) return { invoiceId, status: 'already-queued' }
        if (e && e.state !== 'failed' && e.state !== 'queued' && !again) return { invoiceId, status: 'already-sent' }
        if (!inv.billTo.emails.some(isEmail)) return { invoiceId, status: 'error', message: `${inv.billTo.name} has no email address. Add one on their Billing card, then send again.` }
        const at = now()
        const email: InvoiceEmail = { state: 'queued', to: [], attempt: (e?.attempt ?? 0) + 1, queuedAt: at }
        tx.create(queueRef(invoiceId), { invoiceId, kind: 'invoice', queuedAt: FieldValue.serverTimestamp(), by: actor })
        tx.update(invRef(invoiceId), { email, emailLog: logged(inv, { at, event: again ? 'Send again requested' : 'Queued', by: actor }) })
        return { invoiceId, status: 'queued' }
      }))
    } catch (err) {
      logger.error('Could not queue email', { invoiceId, error: (err as Error).message })
      results.push({ invoiceId, status: 'error', message: 'Something went wrong. Try again.' })
    }
  }
  return results
}

/**
 * Reserves room for n emails in today's count, inside the caller's transaction. False when today's limit
 * (Resend's free plan: 100 a day) would be passed; the email then waits for tomorrow.
 */
export async function takeEmailRoom(tx: Transaction, n: number, s: Pick<BillingSettings, 'dailyEmailLimit'>): Promise<boolean> {
  const counter = db().doc(`counters/email-${todayInToronto()}`)
  const count = ((await tx.get(counter)).data()?.count as number | undefined) ?? 0
  const limit = typeof s.dailyEmailLimit === 'number' && s.dailyEmailLimit > 0 ? s.dailyEmailLimit : 90
  if (count + n > limit) return false
  tx.set(counter, { count: count + n })
  return true
}

type Claim = { inv: Invoice; s: BillingSettings; to: string[]; intended: string[]; test: boolean; attempt: number }

/**
 * Takes one invoice off the queue and reserves room for it in today's count, all in one transaction, so two
 * runs at once can't send it twice or go over the limit. Returns 'limit' when today's allowance is used up.
 */
async function claim(invoiceId: string, s: BillingSettings): Promise<Claim | 'limit' | null> {
  const counter = db().doc(`counters/email-${todayInToronto()}`)
  return db().runTransaction(async (tx) => {
    const [q, snap, c] = await Promise.all([tx.get(queueRef(invoiceId)), tx.get(invRef(invoiceId)), tx.get(counter)])
    if (!q.exists) return null
    const inv = snap.data() as Invoice | undefined
    const at = now()
    const drop = (why: string) => {
      tx.delete(q.ref)
      if (inv) tx.update(snap.ref, { email: { ...inv.email, state: 'failed', error: why }, emailLog: logged(inv, { at, event: 'Not sent', detail: why }) })
      return null
    }
    if (!inv) { tx.delete(q.ref); return null }
    if (!ISSUED.has(inv.status)) return drop('The invoice was voided before it was sent.')
    const r = recipients(inv, s)
    if (!r.intended.length) return drop('No email address on file.')
    const count = (c.data()?.count as number | undefined) ?? 0
    const limit = typeof s.dailyEmailLimit === 'number' && s.dailyEmailLimit > 0 ? s.dailyEmailLimit : 90
    if (count + r.to.length > limit) return 'limit'
    const attempt = inv.email?.attempt ?? 1
    tx.set(counter, { count: count + r.to.length })
    tx.delete(q.ref)
    tx.update(snap.ref, { email: strip({ state: 'sending', to: r.to, intended: r.test ? r.intended : undefined, test: r.test, attempt, queuedAt: inv.email?.queuedAt, sentAt: at }) })
    return { inv, s, ...r, attempt }
  })
}

async function deliver(invoiceId: string, c: Claim, apiKey: string): Promise<boolean> {
  const { inv, s } = c
  try {
    const token = inv.payToken ?? await ensurePayLink(invoiceId)
    let pdf = inv.pdfPath ? await pdfStore.load(inv.pdfPath).catch(() => null) : null
    if (!pdf) pdf = await invoicePdf({ ...inv, payToken: token ?? undefined }, s)
    const r = renderInvoiceEmail(inv, s, c.intended, token ? { url: payUrl(s.appUrl, token), card: s.cardPaymentsEnabled !== false } : undefined)
    const { id } = await mailer.send({
      from: r.from, to: c.to, reply_to: r.replyTo, subject: r.subject, html: r.html, text: r.text,
      attachments: [{ filename: `${inv.number ?? 'invoice'}.pdf`, content: Buffer.from(pdf).toString('base64') }],
      tags: [{ name: 'invoice', value: invoiceId }],
    }, `invoice-${invoiceId}-${c.attempt}`, apiKey)
    await db().runTransaction(async (tx) => {
      const cur = (await tx.get(invRef(invoiceId))).data() as Invoice
      const at = now()
      tx.update(invRef(invoiceId), {
        email: { ...cur.email, state: 'sent', messageId: id, sentAt: at },
        emailLog: logged(cur, { at, event: c.test ? 'Sent (test mode)' : 'Sent', to: c.to, messageId: id }),
        ...(cur.status === 'approved' ? { status: cur.paid > 0 ? 'partial' : 'sent' } : {}),
      })
      tx.set(db().doc(`emailMessages/${id}`), { invoiceId, attempt: c.attempt, at })
      audit({ actor: 'system', action: 'invoice.email', target: `invoices/${invoiceId}`, after: { to: c.to, test: c.test, messageId: id, attempt: c.attempt } }, tx)
    })
    return true
  } catch (err) {
    const why = err instanceof MailError ? err.message : 'Something went wrong while sending. Press Send again.'
    if (!(err instanceof MailError)) logger.error('Email failed', { invoiceId, error: (err as Error).message })
    await db().runTransaction(async (tx) => {
      const cur = (await tx.get(invRef(invoiceId))).data() as Invoice
      tx.update(invRef(invoiceId), { email: { ...cur.email, state: 'failed', error: why }, emailLog: logged(cur, { at: now(), event: 'Not sent', detail: why }) })
    })
    return false
  }
}

/** Sends what's waiting, oldest first, until the queue is empty or today's limit is reached. */
export async function processEmailQueue(apiKey = secretValue(RESEND_API_KEY)) {
  const result = { sent: 0, failed: 0, waiting: 0, notSetUp: false }
  if (!apiKey) {
    result.notSetUp = true
    result.waiting = (await db().collection('emailQueue').count().get()).data().count
    return result
  }
  const s = await settings()
  let limited = false
  for (let round = 0; round < 10 && !limited; round++) {
    const batch = await db().collection('emailQueue').orderBy('queuedAt').limit(50).get()
    if (batch.empty) break
    for (const d of batch.docs) {
      const c = await claim(d.id, s).catch((err: Error) => { logger.error('Could not claim email', { invoiceId: d.id, error: err.message }); return null })
      if (c === 'limit') { limited = true; break }
      if (!c) continue
      if (await deliver(d.id, c, apiKey)) result.sent++
      else result.failed++
      if (mailer.pause) await new Promise((r) => setTimeout(r, mailer.pause))
    }
  }
  result.waiting = (await db().collection('emailQueue').count().get()).data().count
  return result
}

export const NOT_SET_UP = 'Email sending isn\'t set up yet (the Resend key is missing). The invoices are queued and will go out once it is.'

// ---- Admin app and schedule ----

const opts = { region: FUNCTIONS_REGION, timeoutSeconds: 540, secrets: [RESEND_API_KEY] }

/** Emails issued invoices. again = Send again (for an invoice that was already emailed). */
export const sendInvoiceEmails = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as { invoiceIds?: unknown; again?: unknown }
  if (!Array.isArray(d.invoiceIds) || !d.invoiceIds.length || d.invoiceIds.length > 300) throw new HttpsError('invalid-argument', 'Pick at least one invoice.')
  const ids = d.invoiceIds.map((i) => { if (typeof i !== 'string' || !ID.test(i)) throw new HttpsError('invalid-argument', 'Unknown invoice.'); return i })
  const results = await queueInvoiceEmails([...new Set(ids)], admin, d.again === true)
  const sending = await processEmailQueue()
  return { results, ...sending }
})


// ---- Delivery reports from Resend ----

/**
 * Checks a webhook's signature (Resend signs with Svix): HMAC-SHA256 of "id.timestamp.body" with the
 * base64 secret after "whsec_". Rejects anything older than 5 minutes so a captured request can't be replayed.
 */
export function verifyWebhook(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, body: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const { id, timestamp, signature } = headers
  if (!secret || !id || !timestamp || !signature || !/^\d+$/.test(timestamp)) return false
  if (Math.abs(nowSec - Number(timestamp)) > 300) return false
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()
  return signature.split(' ').some((part) => {
    const [version, sig] = part.split(',')
    if (version !== 'v1' || !sig) return false
    const got = Buffer.from(sig, 'base64')
    return got.length === expected.length && timingSafeEqual(got, expected)
  })
}

interface ResendEvent { type?: string; created_at?: string; data?: { email_id?: string; to?: string[]; bounce?: { message?: string; type?: string }; failed?: { reason?: string } } }

/** Applies one delivery report. Each report is processed once (emailEvents/{id}); reports about an older send only go in the history. */
export async function handleResendEvent(eventId: string, ev: ResendEvent): Promise<'duplicate' | 'ignored' | 'applied'> {
  const state = ev.type ? RESEND_EVENTS[ev.type] : undefined
  const messageId = ev.data?.email_id
  const eventRef = db().doc(`emailEvents/${eventId}`)
  const link = messageId && ID.test(messageId) ? (await db().doc(`emailMessages/${messageId}`).get()).data() as { invoiceId?: string } | undefined : undefined
  return db().runTransaction(async (tx) => {
    if ((await tx.get(eventRef)).exists) return 'duplicate'
    const invoiceId = link?.invoiceId
    const snap = invoiceId ? await tx.get(invRef(invoiceId)) : null
    tx.create(eventRef, strip({ type: ev.type ?? 'unknown', messageId, invoiceId, at: FieldValue.serverTimestamp() }))
    const inv = snap?.data() as Invoice | undefined
    if (!state || !inv || !snap) return 'ignored'
    const detail = ev.data?.bounce?.message ?? ev.data?.failed?.reason
    const next = applyEmailEvent(inv.email, messageId!, state, state === 'bounced' || state === 'complained' || state === 'failed' ? detail ?? undefined : undefined)
    const labels: Record<string, string> = { sent: 'Accepted by Resend', delivered: 'Delivered', delayed: 'Delivery delayed', bounced: 'Bounced', complained: 'Marked as spam', failed: 'Failed' }
    tx.update(snap.ref, {
      ...(next ? { email: strip(next) } : {}),
      emailLog: logged(inv, { at: now(), event: labels[state] ?? state, to: ev.data?.to, detail: detail?.slice(0, 300), messageId }),
    })
    return 'applied'
  })
}

export const resendWebhook = onRequest({ region: FUNCTIONS_REGION, secrets: [RESEND_WEBHOOK_SECRET], maxInstances: 2 }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).send('POST only'); return }
  const raw = req.rawBody?.toString('utf8') ?? ''
  const id = req.get('svix-id') ?? req.get('webhook-id')
  const ok = verifyWebhook(secretValue(RESEND_WEBHOOK_SECRET), {
    id, timestamp: req.get('svix-timestamp') ?? req.get('webhook-timestamp'), signature: req.get('svix-signature') ?? req.get('webhook-signature'),
  }, raw)
  if (!ok || !id || !ID.test(id.replace(/[^A-Za-z0-9_-]/g, '_'))) { res.status(401).send('Bad signature'); return }
  try {
    const r = await handleResendEvent(id.replace(/[^A-Za-z0-9_-]/g, '_'), JSON.parse(raw) as ResendEvent)
    res.status(200).json({ ok: true, result: r })
  } catch (err) {
    logger.error('Resend webhook failed', { error: (err as Error).message })
    res.status(500).send('Try again') // Resend retries later
  }
})
