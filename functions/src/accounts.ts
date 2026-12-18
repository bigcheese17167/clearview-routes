// Stage 7: money entered by hand (e-Transfer, cash, cheque), account credit, overdue invoices and payment reminders.
// Every change runs in a transaction on the server and is audit-logged. Nothing here marks an e-Transfer as received
// by itself: a payment only exists once an admin enters it.
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { logger } from 'firebase-functions/v2'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { FUNCTIONS_REGION } from '../../shared/billingSettings'
import type { BillingProfile, BillingSettings, EmailLogEntry, Invoice, Payment } from '../../shared/billingTypes'
import { todayInToronto } from '../../shared/dates'
import { formatCAD } from '../../shared/money'
import { recipients, renderReminderEmail } from '../../shared/emails'
import { applyPayment, creditToApply, METHOD_LABEL, PaymentInputError, paymentLogLine, payUrl, validateManualPayment } from '../../shared/payments'
import { afterReminder, daysOverdue, HOLD_AFTER_DAYS, isOpen, isPastDue, manualReminderKind, OPEN_STATUSES, reminderDue, type ReminderKind } from '../../shared/reminders'
import { audit } from './audit'
import { requireAdmin } from './auth'
import { MailError, mailer, processEmailQueue, takeEmailRoom } from './emails'
import { ISSUED, settings, strip } from './invoices'
import { ensurePayLink } from './payLinks'
import { sendReceipt, stripeApi, stripeKey } from './payments'
import { RESEND_API_KEY, secretValue, STRIPE_SECRET_KEY } from './secrets'

const ID = /^[A-Za-z0-9_-]{1,120}$/
const db = () => getFirestore()
const invRef = (id: string) => db().doc(`invoices/${id}`)
const profileRef = (customerId: string) => db().doc(`billingProfiles/${customerId}`)
const LOG_MAX = 50
const now = () => new Date().toISOString()
const logged = (inv: Invoice, ...entries: EmailLogEntry[]) => [...(inv.emailLog ?? []), ...entries.map(strip)].slice(-LOG_MAX)
const idArg = (v: unknown, what = 'invoice') => {
  if (typeof v !== 'string' || !ID.test(v)) throw new HttpsError('invalid-argument', `Unknown ${what}.`)
  return v
}

/** A card checkout page opened for the old balance is closed, so a customer can't pay what's already settled. */
async function closeCheckout(invoiceId: string, sessionId: string | undefined) {
  const key = stripeKey()
  if (!sessionId || !key) return
  await stripeApi.expireCheckout(sessionId, key).catch((e: Error) => logger.info('Checkout page not closed (probably already finished)', { invoiceId, error: e.message }))
}

// ---- Payments entered by hand ----

export type ManualResult = { status: 'recorded' | 'duplicate'; paymentId: string; balance: number; toCredit: number }

/**
 * Records an e-Transfer, cash, cheque or other payment. Partial payments leave the rest owing; paying more than
 * is owed puts the extra on the customer's account credit. The form's request id is the payment id, so pressing
 * Save twice records it once.
 */
export async function recordManualPayment(invoiceId: string, data: unknown, actor: string): Promise<ManualResult> {
  const today = todayInToronto()
  let input
  try { input = validateManualPayment(data, today) } catch (e) {
    if (e instanceof PaymentInputError) throw new HttpsError('invalid-argument', e.message)
    throw e
  }
  const payRef = db().doc(`payments/manual_${input.requestId}`)
  const r = await db().runTransaction(async (tx) => {
    const [pay, snap] = await Promise.all([tx.get(payRef), tx.get(invRef(invoiceId))])
    const inv = snap.data() as Invoice | undefined
    if (pay.exists) {
      const p = pay.data() as Payment
      if (p.invoiceId !== invoiceId) throw new HttpsError('invalid-argument', 'Reload the page and try again.')
      return { duplicate: true as const, balance: inv?.balance ?? 0, toCredit: p.toCredit ?? 0 }
    }
    if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
    if (inv.status === 'void') throw new HttpsError('failed-precondition', 'This invoice is void. Add the money as account credit on the customer\'s billing card instead.')
    if (!ISSUED.has(inv.status)) throw new HttpsError('failed-precondition', 'Approve the draft before recording a payment on it.')
    const profile = await tx.get(profileRef(inv.customerId))
    const res = applyPayment(inv, input.amount, today)
    if (res.toCredit > 0 && !profile.exists) {
      throw new HttpsError('failed-precondition', `That's ${formatCAD(res.toCredit)} more than is owing. Set up billing for this customer first so the extra can be kept as account credit, or enter ${formatCAD(inv.balance)}.`)
    }
    const payment: Payment = strip({
      invoiceId, customerId: inv.customerId, amount: input.amount, method: input.method, date: input.date, notes: input.notes, recordedBy: actor,
      ...(res.toCredit ? { toCredit: res.toCredit } : {}),
    })
    tx.create(payRef, { ...payment, createdAt: FieldValue.serverTimestamp() })
    tx.update(snap.ref, {
      paid: res.paid, balance: res.balance, status: res.status, checkout: FieldValue.delete(),
      emailLog: logged(inv, {
        at: now(), event: paymentLogLine(input.amount, input.method), by: actor,
        detail: [input.date !== today ? `received ${input.date}` : '', res.toCredit ? `${formatCAD(res.toCredit)} more than owed, added to account credit` : '', input.notes ?? ''].filter(Boolean).join('; ') || undefined,
      }),
    })
    if (res.toCredit) tx.update(profile.ref, { creditBalance: FieldValue.increment(res.toCredit) })
    audit({ actor, action: `payment.${input.method}`, target: payRef.path, before: { paid: inv.paid, balance: inv.balance, status: inv.status }, after: { amount: input.amount, date: input.date, paid: res.paid, balance: res.balance, status: res.status, toCredit: res.toCredit } }, tx)
    return { duplicate: false as const, inv: { ...inv, paid: res.paid, balance: res.balance, status: res.status }, balance: res.balance, toCredit: res.toCredit, checkout: inv.checkout?.sessionId }
  })
  if (r.duplicate) return { status: 'duplicate', paymentId: payRef.id, balance: r.balance, toCredit: r.toCredit }
  await closeCheckout(invoiceId, r.checkout)
  if (input.sendReceipt) await sendReceipt(invoiceId, r.inv, payRef.id, input.amount, input.date, input.method)
  return { status: 'recorded', paymentId: payRef.id, balance: r.balance, toCredit: r.toCredit }
}

/**
 * Undoes a payment entered by mistake (or account credit used on an invoice). Nothing is deleted: a matching
 * negative payment is added and the original is marked reversed. Card payments are refunded in Stripe instead.
 */
export async function reversePayment(paymentId: string, reason: string, actor: string) {
  const payRef = db().doc(`payments/${paymentId}`)
  const revRef = db().doc(`payments/${paymentId}_reversal`)
  const today = todayInToronto()
  return db().runTransaction(async (tx) => {
    const p = (await tx.get(payRef)).data() as Payment | undefined
    if (!p) throw new HttpsError('not-found', 'That payment no longer exists.')
    if (p.reversed || p.reverses) throw new HttpsError('failed-precondition', p.reverses ? 'This entry already undoes another payment.' : 'This payment was already undone.')
    if (p.method === 'card') throw new HttpsError('failed-precondition', 'Card payments are refunded from your Stripe dashboard; the invoice updates by itself.')
    if (p.amount <= 0) throw new HttpsError('failed-precondition', 'Only payments can be undone.')
    const snap = await tx.get(invRef(p.invoiceId))
    const inv = snap.data() as Invoice | undefined
    if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
    const profile = await tx.get(profileRef(p.customerId))
    const res = applyPayment(inv, -p.amount, today)
    // Credit used on the invoice goes back on account; an overpayment that went to credit comes back off it.
    const creditDelta = res.toCredit + (p.method === 'credit' ? p.amount : 0)
    const credit = (profile.data() as BillingProfile | undefined)?.creditBalance ?? 0
    if (creditDelta < 0 && credit + creditDelta < 0) {
      throw new HttpsError('failed-precondition', `${formatCAD(-creditDelta)} of this payment went to account credit and has since been used. Undo that first.`)
    }
    if (creditDelta && !profile.exists) throw new HttpsError('failed-precondition', 'Set up billing for this customer first.')
    const reversal: Payment = strip({
      invoiceId: p.invoiceId, customerId: p.customerId, amount: -p.amount, method: p.method, date: today, notes: reason, recordedBy: actor, reverses: paymentId,
      ...(res.toCredit ? { toCredit: res.toCredit } : {}),
    })
    tx.create(revRef, { ...reversal, createdAt: FieldValue.serverTimestamp() })
    tx.update(payRef, { reversed: { by: actor, at: now(), reason, paymentId: revRef.id } })
    tx.update(snap.ref, {
      paid: res.paid, balance: res.balance, status: res.status,
      emailLog: logged(inv, { at: now(), event: `${METHOD_LABEL[p.method]} entry of ${formatCAD(p.amount)} (${p.date}) undone`, detail: reason, by: actor }),
    })
    if (creditDelta) tx.update(profile.ref, { creditBalance: FieldValue.increment(creditDelta) })
    audit({ actor, action: 'payment.reverse', target: payRef.path, before: { amount: p.amount, paid: inv.paid, balance: inv.balance, status: inv.status }, after: { paid: res.paid, balance: res.balance, status: res.status, creditDelta }, reason }, tx)
    return { balance: res.balance }
  })
}

// ---- Account credit ----

/** Uses the customer's account credit on an issued invoice (up to what's owing). */
export async function applyAccountCredit(invoiceId: string, actor: string) {
  const today = todayInToronto()
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(invRef(invoiceId))
    const inv = snap.data() as Invoice | undefined
    if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
    if (!ISSUED.has(inv.status) || inv.balance <= 0) throw new HttpsError('failed-precondition', 'Nothing is owing on this invoice.')
    const profile = await tx.get(profileRef(inv.customerId))
    const amount = creditToApply(inv.balance, (profile.data() as BillingProfile | undefined)?.creditBalance ?? 0)
    if (!amount) throw new HttpsError('failed-precondition', 'This customer has no account credit.')
    const res = applyPayment(inv, amount, today)
    const payRef = db().collection('payments').doc()
    tx.create(payRef, { ...strip<Payment>({ invoiceId, customerId: inv.customerId, amount, method: 'credit', date: today, recordedBy: actor }), createdAt: FieldValue.serverTimestamp() })
    tx.update(snap.ref, { paid: res.paid, balance: res.balance, status: res.status, checkout: FieldValue.delete(), emailLog: logged(inv, { at: now(), event: paymentLogLine(amount, 'credit'), by: actor }) })
    tx.update(profile.ref, { creditBalance: FieldValue.increment(-amount) })
    audit({ actor, action: 'payment.credit', target: payRef.path, before: { balance: inv.balance }, after: { amount, balance: res.balance, status: res.status } }, tx)
    return { amount, balance: res.balance, checkout: inv.checkout?.sessionId }
  }).then(async (r) => { await closeCheckout(invoiceId, r.checkout); return { amount: r.amount, balance: r.balance } })
}

/**
 * Adds account credit (goodwill, a payment with no invoice) or takes it off (credit paid back to the customer).
 * The request id stops a double click adding it twice; each change is kept in creditAdjustments.
 */
export async function adjustAccountCredit(customerId: string, amount: number, reason: string, requestId: string, actor: string) {
  const ref = db().doc(`creditAdjustments/${requestId}`)
  return db().runTransaction(async (tx) => {
    const [done, profile] = await Promise.all([tx.get(ref), tx.get(profileRef(customerId))])
    const p = profile.data() as BillingProfile | undefined
    if (done.exists) return { creditBalance: p?.creditBalance ?? 0 }
    if (!p) throw new HttpsError('failed-precondition', 'Set up billing for this customer first.')
    const next = p.creditBalance + amount
    if (next < 0) throw new HttpsError('failed-precondition', `They only have ${formatCAD(p.creditBalance)} of credit.`)
    tx.create(ref, { customerId, amount, reason, by: actor, before: p.creditBalance, after: next, at: FieldValue.serverTimestamp() })
    tx.update(profile.ref, { creditBalance: next })
    audit({ actor, action: 'credit.adjust', target: profile.ref.path, before: { creditBalance: p.creditBalance }, after: { creditBalance: next, amount }, reason }, tx)
    return { creditBalance: next }
  })
}

// ---- Payment reminders ----

export type ReminderResult = 'sent' | 'limit' | 'no-email' | 'not-due' | 'failed' | 'not-set-up'

/**
 * Sends one payment reminder. The reminder is written down (and room taken in today's email count) before it is
 * sent, so two runs can't both send it; if sending fails, that note is taken back and tomorrow's run tries again.
 */
export async function sendReminder(invoiceId: string, kind: ReminderKind | 'manual', actor: string, apiKey: string, s: BillingSettings): Promise<{ result: ReminderResult; message?: string }> {
  if (!apiKey) return { result: 'not-set-up' }
  const today = todayInToronto()
  const claim = await db().runTransaction(async (tx) => {
    const snap = await tx.get(invRef(invoiceId))
    const inv = snap.data() as Invoice | undefined
    if (!inv || !isOpen(inv)) return { result: 'not-due' as const, message: 'Nothing is owing on this invoice.' }
    const k: ReminderKind | null = kind === 'manual' ? manualReminderKind(inv, today) : reminderDue(inv, today, s)
    if (!k || (kind !== 'manual' && k !== kind)) return { result: 'not-due' as const }
    if (kind === 'manual' && inv.reminders?.lastAt === today) return { result: 'not-due' as const, message: 'A reminder already went out today.' }
    const r = recipients(inv, s)
    if (!r.intended.length) return { result: 'no-email' as const, message: `${inv.billTo.name} has no email address.` }
    if (!(await takeEmailRoom(tx, r.to.length, s))) return { result: 'limit' as const, message: 'Today\'s email limit was reached. Try again tomorrow.' }
    tx.update(snap.ref, { reminders: afterReminder(inv.reminders, k, today) })
    return { result: 'claimed' as const, inv, k, r, before: inv.reminders ?? null }
  })
  if (claim.result !== 'claimed') return claim
  const { inv, k, r } = claim
  try {
    const token = inv.payToken ?? await ensurePayLink(invoiceId)
    const e = renderReminderEmail(inv, k, daysOverdue(inv, today), s, r.intended, token ? { url: payUrl(s.appUrl, token), card: s.cardPaymentsEnabled !== false } : undefined)
    const label = k === 'upcoming' ? 'Due-soon reminder' : 'Overdue reminder'
    const { id } = await mailer.send({ from: e.from, to: r.to, reply_to: e.replyTo, subject: e.subject, html: e.html, text: e.text, attachments: [], tags: [{ name: 'reminder', value: invoiceId }] },
      `reminder-${invoiceId}-${k}-${today}`, apiKey)
    await db().runTransaction(async (tx) => {
      const cur = (await tx.get(invRef(invoiceId))).data() as Invoice
      tx.update(invRef(invoiceId), { emailLog: logged(cur, { at: now(), event: `${label} sent${r.test ? ' (test mode)' : ''}`, to: r.to, messageId: id, by: actor === 'system' ? undefined : actor }) })
      tx.set(db().doc(`emailMessages/${id}`), { invoiceId, kind: 'reminder', at: now() })
      audit({ actor, action: 'invoice.reminder', target: `invoices/${invoiceId}`, after: { kind: k, to: r.to, test: r.test, messageId: id } }, tx)
    })
    return { result: 'sent' }
  } catch (err) {
    const why = err instanceof MailError ? err.message : 'Something went wrong while sending.'
    if (!(err instanceof MailError)) logger.error('Reminder failed', { invoiceId, error: (err as Error).message })
    await db().runTransaction(async (tx) => {
      const cur = (await tx.get(invRef(invoiceId))).data() as Invoice
      tx.update(invRef(invoiceId), {
        ...(cur.reminders?.lastAt === today ? { reminders: claim.before ?? FieldValue.delete() } : {}),
        emailLog: logged(cur, { at: now(), event: 'Reminder not sent', detail: why }),
      })
    })
    return { result: 'failed', message: why }
  }
}

// ---- The daily run (8 a.m.) ----

/**
 * Once a day: marks invoices overdue, puts customers on hold (only with that setting on) or takes the hold off once
 * they've paid, sends emails left over from yesterday, then the reminders that are due.
 */
export async function runDailyBilling(apiKey = secretValue(RESEND_API_KEY), today = todayInToronto()) {
  const s = await settings()
  const out = { overdue: 0, held: 0, released: 0, reminders: 0, reminderProblems: 0, emails: null as Awaited<ReturnType<typeof processEmailQueue>> | null }
  const open = await db().collection('invoices').where('status', 'in', OPEN_STATUSES).get()

  for (const d of open.docs) {
    const inv = d.data() as Invoice
    if (inv.status === 'overdue' || !isPastDue(inv, today)) continue
    const changed = await db().runTransaction(async (tx) => {
      const cur = (await tx.get(d.ref)).data() as Invoice | undefined
      if (!cur || cur.status === 'overdue' || !isPastDue(cur, today)) return false
      tx.update(d.ref, { status: 'overdue', emailLog: logged(cur, { at: now(), event: 'Now overdue', detail: `${formatCAD(cur.balance)} still owing` }) })
      return true
    })
    if (changed) out.overdue++
  }

  // Customers with an invoice long overdue. Held only with the setting on; automatic holds lift once that's paid.
  const longOverdue = new Set(open.docs.map((d) => d.data() as Invoice).filter((i) => daysOverdue(i, today) >= HOLD_AFTER_DAYS).map((i) => i.customerId))
  if (s.holdOverdueAutomatically) {
    for (const customerId of longOverdue) {
      const held = await db().runTransaction(async (tx) => {
        const p = (await tx.get(profileRef(customerId))).data() as BillingProfile | undefined
        if (!p || p.onHold) return false
        tx.update(profileRef(customerId), { onHold: true, holdReason: 'overdue' })
        audit({ actor: 'system', action: 'billingProfile.hold', target: `billingProfiles/${customerId}`, after: { onHold: true }, reason: `An invoice is ${HOLD_AFTER_DAYS}+ days overdue` }, tx)
        return true
      })
      if (held) out.held++
    }
  }
  const autoHeld = await db().collection('billingProfiles').where('holdReason', '==', 'overdue').get()
  for (const p of autoHeld.docs) {
    if (longOverdue.has(p.id)) continue
    const released = await db().runTransaction(async (tx) => {
      const cur = (await tx.get(p.ref)).data() as BillingProfile | undefined
      if (!cur || cur.holdReason !== 'overdue') return false
      tx.update(p.ref, { onHold: false, holdReason: FieldValue.delete() })
      audit({ actor: 'system', action: 'billingProfile.release', target: p.ref.path, after: { onHold: false }, reason: 'Overdue invoices paid' }, tx)
      return true
    })
    if (released) out.released++
  }

  out.emails = await processEmailQueue(apiKey)
  if (s.autoReminders && apiKey) {
    const due = open.docs.map((d) => ({ id: d.id, inv: d.data() as Invoice }))
      .map((x) => ({ ...x, kind: reminderDue(x.inv, today, s) }))
      .filter((x) => x.kind)
    for (const x of due) {
      const r = await sendReminder(x.id, x.kind!, 'system', apiKey, s)
      if (r.result === 'sent') out.reminders++
      else if (r.result === 'limit') { out.reminderProblems++; break }
      else if (r.result !== 'not-due') out.reminderProblems++
      if (mailer.pause) await new Promise((res) => setTimeout(res, mailer.pause))
    }
  }
  return out
}

/** 8 a.m. every day, Windsor time. One scheduled job for all daily billing work keeps Cloud Scheduler on its free tier. */
export const dailyEmails = onSchedule({ schedule: '0 8 * * *', timeZone: 'America/Toronto', region: FUNCTIONS_REGION, timeoutSeconds: 540, secrets: [RESEND_API_KEY] }, async () => {
  const r = await runDailyBilling()
  logger.info('Daily billing', r)
})

// ---- Callables for the admin app ----

const opts = { region: FUNCTIONS_REGION, timeoutSeconds: 120 }

export const recordPayment = onCall({ ...opts, secrets: [RESEND_API_KEY, STRIPE_SECRET_KEY] }, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as { invoiceId?: unknown }
  return recordManualPayment(idArg(d.invoiceId), req.data, admin)
})

export const undoPayment = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as { paymentId?: unknown; reason?: unknown }
  const reason = typeof d.reason === 'string' ? d.reason.trim() : ''
  if (!reason || reason.length > 300) throw new HttpsError('invalid-argument', 'Say briefly why it is being undone.')
  return reversePayment(idArg(d.paymentId, 'payment'), reason, admin)
})

export const applyCredit = onCall({ ...opts, secrets: [STRIPE_SECRET_KEY] }, async (req) => {
  const admin = await requireAdmin(req)
  return applyAccountCredit(idArg((req.data as { invoiceId?: unknown } | null)?.invoiceId), admin)
})

export const changeAccountCredit = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as { customerId?: unknown; amount?: unknown; reason?: unknown; requestId?: unknown }
  const customerId = idArg(d.customerId, 'customer')
  const requestId = idArg(d.requestId, 'request')
  const reason = typeof d.reason === 'string' ? d.reason.trim() : ''
  if (typeof d.amount !== 'number' || !Number.isSafeInteger(d.amount) || d.amount === 0 || Math.abs(d.amount) > 10_000_000) throw new HttpsError('invalid-argument', 'Enter an amount.')
  if (!reason || reason.length > 300) throw new HttpsError('invalid-argument', 'Say briefly what the credit is for.')
  return adjustAccountCredit(customerId, d.amount, reason, requestId, admin)
})

export const sendPaymentReminder = onCall({ ...opts, secrets: [RESEND_API_KEY] }, async (req) => {
  const admin = await requireAdmin(req)
  const invoiceId = idArg((req.data as { invoiceId?: unknown } | null)?.invoiceId)
  const r = await sendReminder(invoiceId, 'manual', admin, secretValue(RESEND_API_KEY), await settings())
  if (r.result === 'not-set-up') throw new HttpsError('failed-precondition', 'Email sending isn\'t set up yet (the Resend key is missing).')
  if (r.result !== 'sent') throw new HttpsError('failed-precondition', r.message ?? 'The reminder couldn\'t be sent.')
  return { ok: true }
})
