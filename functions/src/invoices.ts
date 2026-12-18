// Stage 4: draft invoices, the month-end run, approval with numbering and PDFs, voids, credit notes and copies.
// Every write happens in a transaction on the server and is audit-logged.
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { logger } from 'firebase-functions/v2'
import { FieldValue, getFirestore, type DocumentReference, type Transaction } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { DEFAULT_BILLING_SETTINGS, FUNCTIONS_REGION } from '../../shared/billingSettings'
import type { BillingProfile, BillingRun, BillingSettings, CreditNote, Invoice, ServiceRecord } from '../../shared/billingTypes'
import { addDays, previousMonth, todayInToronto } from '../../shared/dates'
import { formatInvoiceNumber } from '../../shared/invoiceMath'
import { buildLines, creditNoteAmounts, formatCreditNoteNumber, hstFor, InvoiceError, isBillable, totalsFor, validateDraftEdit, type Period, type RecordWithId } from '../../shared/invoices'
import { requireAdmin } from './auth'
import { audit } from './audit'
import { invoicePdf } from './pdf'
import { processEmailQueue, queueInvoiceEmails } from './emails'
import { RESEND_API_KEY } from './secrets'
import { addPayLink } from './payLinks'
import { applyPayment, creditToApply, paymentLogLine } from '../../shared/payments'

const ID = /^[A-Za-z0-9_-]{1,120}$/
const db = () => getFirestore()
const invRef = (id: string) => db().doc(`invoices/${id}`)
const recRef = (id: string) => db().doc(`serviceRecords/${id}`)
export const ISSUED = new Set(['approved', 'sent', 'partial', 'paid', 'overdue'])

/** Where PDFs are kept. Swapped out in tests, which have no Cloud Storage emulator. */
export const pdfStore = {
  save: async (path: string, bytes: Uint8Array) => { await getStorage().bucket().file(path).save(Buffer.from(bytes), { contentType: 'application/pdf', resumable: false }) },
  load: async (path: string): Promise<Uint8Array | null> => {
    const f = getStorage().bucket().file(path)
    return (await f.exists())[0] ? (await f.download())[0] : null
  },
}

export async function settings(tx?: Transaction): Promise<BillingSettings> {
  const ref = db().doc('settings/billing')
  const s = (tx ? await tx.get(ref) : await ref.get()).data()
  return { ...DEFAULT_BILLING_SETTINGS, ...(s ?? {}) } as BillingSettings
}

const fail = (e: unknown): never => {
  if (e instanceof InvoiceError) throw new HttpsError('failed-precondition', e.message)
  throw e
}
const idArg = (v: unknown, what = 'invoice') => {
  if (typeof v !== 'string' || !ID.test(v)) throw new HttpsError('invalid-argument', `Unknown ${what}.`)
  return v
}

/** Customer details frozen onto the invoice. */
function billTo(customer: { name?: string; address?: string } | undefined, profile: BillingProfile | undefined): Pick<Invoice, 'billTo' | 'serviceAddress'> {
  return {
    billTo: {
      name: profile?.billingName || customer?.name || 'Customer',
      emails: profile?.emails ?? [],
      ...(profile?.billingAddress || customer?.address ? { address: profile?.billingAddress || customer?.address } : {}),
    },
    serviceAddress: customer?.address ?? '',
  }
}

/** Drops undefined values (Firestore rejects them) while leaving Timestamps and other special values as they are. */
export function strip<T>(o: T): T {
  if (Array.isArray(o)) return o.map(strip) as T
  if (o && typeof o === 'object' && Object.getPrototypeOf(o) === Object.prototype)
    return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, strip(v)])) as T
  return o
}

interface DraftOptions { source: Invoice['source']; period?: Period; runId?: string; includeVisits: boolean; recordFilter?: (r: RecordWithId) => boolean }

/**
 * Reads everything a new draft needs inside the transaction and returns the writes to make, or null if
 * there is nothing to bill. Reserving each visit (invoiceId) in the same transaction is what stops a visit
 * landing on two invoices.
 */
async function prepareDraft(tx: Transaction, customerId: string, ref: DocumentReference, o: DraftOptions) {
  const [customer, profileSnap, recSnap, s] = await Promise.all([
    tx.get(db().doc(`customers/${customerId}`)),
    tx.get(db().doc(`billingProfiles/${customerId}`)),
    o.includeVisits ? tx.get(db().collection('serviceRecords').where('customerId', '==', customerId).where('status', '==', 'unbilled')) : null,
    settings(tx),
  ])
  if (!customer.exists) throw new HttpsError('not-found', 'That customer no longer exists.')
  const profile = profileSnap.data() as BillingProfile | undefined
  const records = (recSnap?.docs ?? []).map((d) => ({ id: d.id, ...(d.data() as ServiceRecord) }))
    .filter((r) => isBillable(r) && (o.recordFilter?.(r) ?? true))
  const built = buildLines({ arrangement: profile?.arrangement ?? 'per-visit', monthlyFee: profile?.monthlyFee, season: profile?.season, prepaidBalance: profile?.prepaidBalance ?? 0 }, records, o.period)
  const inv: Invoice = {
    customerId, ...billTo(customer.data(), profile), lines: built.lines, discounts: [], credits: [],
    hst: hstFor(s.hstNumber), subtotal: 0, hstAmount: 0, total: 0, paid: 0, balance: 0, discountTotal: 0, creditNoteTotal: 0,
    status: 'draft', source: o.source, recordIds: records.map((r) => r.id), prepaidUsed: built.prepaidUsed,
    ...(o.period ? { period: o.period } : {}), ...(o.runId ? { runId: o.runId } : {}),
  }
  Object.assign(inv, totalsFor(inv))
  return {
    invoice: inv,
    empty: built.lines.length === 0,
    write: () => {
      tx.create(ref, { ...strip(inv), createdAt: FieldValue.serverTimestamp() })
      for (const r of records) tx.update(recRef(r.id), { invoiceId: ref.id })
    },
  }
}

/** Builds last month's (or the given month's) drafts. Safe to run again: customers already drafted that month are skipped. */
export async function runMonthlyBilling(month: string | undefined, actor: string) {
  // previousMonth of a day early in the following month gives that month's first and last day.
  const period = previousMonth(month ? addDays(`${month}-28`, 7) : todayInToronto())
  const runId = period.from.slice(0, 7)
  const runRef = db().doc(`billingRuns/${runId}`)
  const [profiles, unbilled] = await Promise.all([db().collection('billingProfiles').get(), db().collection('serviceRecords').where('status', '==', 'unbilled').select('customerId').get()])
  // Everyone with a billing profile (contracts bill even without visits), plus anyone with visits but no profile yet (billed per visit).
  const arrangement = new Map(profiles.docs.map((d) => [d.id, (d.data() as BillingProfile).arrangement]))
  const customerIds = new Set([...arrangement.keys(), ...unbilled.docs.map((d) => d.get('customerId') as string)])
  const result = { runId, created: [] as string[], alreadyDone: 0, nothingToBill: 0, needsPrice: 0 }
  for (const customerId of [...customerIds].sort()) {
    if (arrangement.get(customerId) === 'one-time' || typeof customerId !== 'string' || !ID.test(customerId)) continue
    const p = { id: customerId }
    const ref = invRef(`${runId}_${p.id}`)
    const outcome = await db().runTransaction(async (tx) => {
      const run = (await tx.get(runRef)).data() as BillingRun | undefined
      if (run?.done?.[p.id] || (await tx.get(ref)).exists) return 'done'
      const d = await prepareDraft(tx, p.id, ref, { source: 'monthly', period, runId, includeVisits: true, recordFilter: (r) => r.date <= period.to })
      if (d.empty) return 'empty'
      d.write()
      tx.set(runRef, { period, done: { [p.id]: ref.id }, lastRunAt: FieldValue.serverTimestamp(), lastRunBy: actor }, { merge: true })
      audit({ actor, action: 'invoice.draft', target: ref.path, after: { total: d.invoice.total, recordIds: d.invoice.recordIds }, reason: `Month-end run ${runId}` }, tx)
      return 'created'
    })
    if (outcome === 'created') result.created.push(ref.id)
    else if (outcome === 'done') result.alreadyDone++
    else result.nothingToBill++
  }
  const waiting = await db().collection('serviceRecords').where('status', '==', 'needs-price').get()
  result.needsPrice = waiting.docs.filter((d) => (d.data() as ServiceRecord).date <= period.to).length
  return result
}

/** Brings a draft's visit lines up to date (after a visit is corrected, cancelled or removed). Hand-added lines and discounts stay. */
export async function rebuildDraft(invoiceId: string, remove: string[] = [], edit?: { manualLines?: Invoice['lines']; discounts?: Invoice['discounts']; note?: string | null }, actor = 'system', pickUp = false) {
  const ref = invRef(invoiceId)
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const inv = snap.data() as Invoice | undefined
    if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
    if (inv.status !== 'draft') return 'locked'
    const ids = inv.recordIds ?? []
    const [recSnaps, profileSnap, s, fresh] = await Promise.all([
      ids.length ? tx.getAll(...ids.map(recRef)) : Promise.resolve([]),
      tx.get(db().doc(`billingProfiles/${inv.customerId}`)),
      settings(tx),
      // A refreshed month-end draft also picks up that month's visits priced since it was built.
      pickUp && inv.source === 'monthly' && inv.period
        ? tx.get(db().collection('serviceRecords').where('customerId', '==', inv.customerId).where('status', '==', 'unbilled'))
        : null,
    ])
    const profile = profileSnap.data() as BillingProfile | undefined
    const keep: RecordWithId[] = []
    const release: string[] = []
    for (const r of recSnaps) {
      const rec = r.data() as ServiceRecord | undefined
      if (!rec) continue
      if (remove.includes(r.id) || !isBillable(rec, invoiceId)) { if (rec.invoiceId === invoiceId) release.push(r.id) }
      else keep.push({ id: r.id, ...rec })
    }
    const added = (fresh?.docs ?? []).map((d) => ({ id: d.id, ...(d.data() as ServiceRecord) }))
      .filter((r) => !r.invoiceId && isBillable(r) && r.date <= inv.period!.to && !remove.includes(r.id))
    keep.push(...added)
    const built = buildLines({ arrangement: profile?.arrangement ?? 'per-visit', monthlyFee: profile?.monthlyFee, season: profile?.season, prepaidBalance: profile?.prepaidBalance ?? 0 },
      inv.source === 'duplicate' ? [] : keep, inv.source === 'monthly' ? inv.period : undefined)
    const manual = edit?.manualLines ?? inv.lines.filter((l) => l.manual)
    const next: Invoice = {
      ...inv,
      lines: inv.source === 'duplicate' ? manual : [...built.lines, ...manual],
      discounts: edit?.discounts ?? inv.discounts,
      recordIds: keep.map((r) => r.id),
      prepaidUsed: built.prepaidUsed,
      hst: hstFor(s.hstNumber),
    }
    if (edit && 'note' in edit) { if (edit.note) next.note = edit.note; else delete next.note }
    try { Object.assign(next, totalsFor(next)) } catch (e) { throw new HttpsError('failed-precondition', (e as Error).message) }
    tx.set(ref, strip(next))
    for (const id of release) tx.update(recRef(id), { invoiceId: FieldValue.delete() })
    for (const r of added) tx.update(recRef(r.id), { invoiceId })
    if (actor !== 'system' || release.length) audit({ actor, action: 'invoice.edit', target: ref.path, before: { lines: inv.lines, discounts: inv.discounts, total: inv.total }, after: { lines: next.lines, discounts: next.discounts, total: next.total }, ...(release.length ? { reason: `Visits taken off: ${release.join(', ')}` } : {}) }, tx)
    return 'rebuilt'
  })
}

/** Issues one draft: next number, due date, visits marked invoiced, prepaid balance used. All or nothing. */
export async function approveInvoice(invoiceId: string, actor: string) {
  const ref = invRef(invoiceId)
  const issued = await db().runTransaction(async (tx) => {
    const inv = (await tx.get(ref)).data() as Invoice | undefined
    if (!inv) throw new InvoiceError('That invoice no longer exists.')
    if (inv.status !== 'draft') return null // already issued: approving twice does nothing
    if (!inv.lines.length) throw new InvoiceError('This invoice has no lines.')
    const today = todayInToronto()
    const year = Number(today.slice(0, 4))
    const counterRef = db().doc(`counters/invoice-${year}`)
    const profileRef = db().doc(`billingProfiles/${inv.customerId}`)
    const [counter, profileSnap, customer, s, recSnaps] = await Promise.all([
      tx.get(counterRef), tx.get(profileRef), tx.get(db().doc(`customers/${inv.customerId}`)), settings(tx),
      inv.recordIds.length ? tx.getAll(...inv.recordIds.map(recRef)) : Promise.resolve([]),
    ])
    for (const r of recSnaps) {
      const rec = r.data() as ServiceRecord | undefined
      if (!rec || !isBillable(rec, invoiceId)) throw new InvoiceError('A visit on this draft changed since it was built. Open the draft to refresh it, then approve again.')
    }
    const profile = profileSnap.data() as BillingProfile | undefined
    if (inv.prepaidUsed > (profile?.prepaidBalance ?? 0)) throw new InvoiceError('The prepaid balance changed. Open the draft to refresh it, then approve again.')
    const seq = ((counter.data()?.next as number | undefined) ?? 1)
    const next: Invoice = {
      ...inv, ...billTo(customer.data(), profile), hst: hstFor(s.hstNumber),
      number: formatInvoiceNumber(year, seq), issueDate: today, dueDate: addDays(today, profile?.termsDays ?? s.defaultTermsDays),
      status: 'approved', issuedBy: actor, pdfPath: `invoices/${invoiceId}.pdf`,
      payToken: inv.payToken ?? addPayLink(tx, invoiceId),
    }
    Object.assign(next, totalsFor(next))
    if (next.total < 0) throw new InvoiceError('The total can\'t be below $0.')
    // Account credit (overpayments, goodwill) is used up first, as a payment from credit on the new invoice.
    const credit = creditToApply(next.balance, profile?.creditBalance ?? 0)
    if (credit) {
      const r = applyPayment(next, credit, today)
      // Still approved (issued, not emailed) when part is left owing; emailing it makes it partial.
      Object.assign(next, { paid: r.paid, balance: r.balance, status: r.status === 'paid' ? 'paid' : 'approved' })
      next.emailLog = [...(next.emailLog ?? []), { at: new Date().toISOString(), event: paymentLogLine(credit, 'credit'), by: actor }].slice(-50)
      tx.create(db().doc(`payments/credit_${invoiceId}`), { invoiceId, customerId: inv.customerId, amount: credit, method: 'credit', date: today, recordedBy: actor, notes: 'Used when the invoice was issued', createdAt: FieldValue.serverTimestamp() })
    }
    tx.set(counterRef, { next: seq + 1 })
    tx.set(ref, { ...strip(next), issuedAt: FieldValue.serverTimestamp() })
    for (const r of recSnaps) tx.update(r.ref, { status: 'invoiced', invoiceId })
    const balances = {
      ...(inv.prepaidUsed && profile ? { prepaidBalance: profile.prepaidBalance - inv.prepaidUsed } : {}),
      ...(credit && profile ? { creditBalance: profile.creditBalance - credit } : {}),
    }
    if (Object.keys(balances).length) tx.update(profileRef, balances)
    audit({ actor, action: 'invoice.approve', target: ref.path, after: { number: next.number, total: next.total, prepaidUsed: next.prepaidUsed, creditUsed: credit } }, tx)
    return { next, s }
  })
  if (!issued) return { invoiceId, status: 'already-issued' as const }
  // The PDF is made after the number is safely stored. If storing fails, it is made again when first opened.
  try {
    await pdfStore.save(issued.next.pdfPath!, await invoicePdf(issued.next, issued.s))
  } catch (e) {
    logger.error('Could not store invoice PDF', { invoiceId, error: (e as Error).message })
  }
  return { invoiceId, status: 'approved' as const, number: issued.next.number }
}

// ---- Callables for the admin app ----

const opts = { region: FUNCTIONS_REGION, timeoutSeconds: 300 }

export const buildMonthlyDrafts = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const month = (req.data as { month?: unknown } | null)?.month
  if (month != null && (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) throw new HttpsError('invalid-argument', 'Pick a month.')
  return runMonthlyBilling(month as string | undefined, admin)
})

/** 6 a.m. on the 1st, Windsor time. Does nothing unless "Build drafts automatically" is on. */
export const monthlyDrafts = onSchedule({ schedule: '0 6 1 * *', timeZone: 'America/Toronto', region: FUNCTIONS_REGION, timeoutSeconds: 540 }, async () => {
  if (!(await settings()).autoMonthlyDrafts) return
  const r = await runMonthlyBilling(undefined, 'system')
  logger.info('Month-end drafts built', { runId: r.runId, created: r.created.length, needsPrice: r.needsPrice })
})

/** A draft for one customer: last month's invoice now, or a one-time invoice (side jobs, projects) with or without their unbilled visits. */
export const createInvoiceDraft = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as { customerId?: unknown; type?: unknown; includeVisits?: unknown }
  const customerId = idArg(d.customerId, 'customer')
  const monthly = d.type === 'month'
  const period = monthly ? previousMonth(todayInToronto()) : undefined
  const runId = period?.from.slice(0, 7)
  // A month invoice uses the same id and run record as the month-end run, so the run won't bill the month twice.
  const ref = runId ? invRef(`${runId}_${customerId}`) : db().collection('invoices').doc()
  const runRef = runId ? db().doc(`billingRuns/${runId}`) : null
  await db().runTransaction(async (tx) => {
    if (runRef) {
      const run = (await tx.get(runRef)).data() as BillingRun | undefined
      if (run?.done?.[customerId] || (await tx.get(ref)).exists) throw new HttpsError('already-exists', 'This customer already has an invoice for last month.')
    }
    const p = await prepareDraft(tx, customerId, ref, {
      source: monthly ? 'monthly' : 'one-time', period, runId, includeVisits: monthly || d.includeVisits === true,
      ...(period ? { recordFilter: (r: RecordWithId) => r.date <= period.to } : {}),
    })
    if (monthly && p.empty) throw new HttpsError('failed-precondition', 'Nothing to bill for this customer last month.')
    p.write()
    if (runRef) tx.set(runRef, { period, done: { [customerId]: ref.id } }, { merge: true })
    audit({ actor: admin, action: 'invoice.draft', target: ref.path, after: { total: p.invoice.total, recordIds: p.invoice.recordIds }, reason: monthly ? 'Month invoice for one customer' : 'One-time invoice' }, tx)
  })
  return { invoiceId: ref.id }
})

export const updateInvoiceDraft = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as Record<string, unknown>
  const invoiceId = idArg(d.invoiceId)
  let edit
  try { edit = validateDraftEdit(d) } catch (e) { fail(e) }
  const r = await rebuildDraft(invoiceId, edit!.removeRecordIds, { manualLines: edit!.manualLines, discounts: edit!.discounts, note: edit!.note ?? null }, admin)
  if (r === 'locked') throw new HttpsError('failed-precondition', 'This invoice is already issued and can\'t be edited. Void it or add a credit note.')
  return { ok: true }
})

/** Re-reads the visits and prepaid balance for a draft. */
export const refreshInvoiceDraft = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const r = await rebuildDraft(idArg((req.data as { invoiceId?: unknown } | null)?.invoiceId), [], undefined, admin, true)
  return { ok: r === 'rebuilt' }
})

/** Deletes a draft and frees its visits for the next invoice. A month-end rerun won't recreate it. */
export const deleteInvoiceDraft = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const ref = invRef(idArg((req.data as { invoiceId?: unknown } | null)?.invoiceId))
  await db().runTransaction(async (tx) => {
    const inv = (await tx.get(ref)).data() as Invoice | undefined
    if (!inv) return
    if (inv.status !== 'draft') throw new HttpsError('failed-precondition', 'Only drafts can be deleted. Void an issued invoice instead.')
    const recs = inv.recordIds.length ? await tx.getAll(...inv.recordIds.map(recRef)) : []
    tx.delete(ref)
    for (const r of recs) if ((r.data() as ServiceRecord | undefined)?.invoiceId === ref.id) tx.update(r.ref, { invoiceId: FieldValue.delete() })
    audit({ actor: admin, action: 'invoice.deleteDraft', target: ref.path, before: { total: inv.total, recordIds: inv.recordIds } }, tx)
  })
  return { ok: true }
})

/**
 * Approves one or many drafts. Each is its own transaction, so one problem doesn't hold up the rest.
 * send = also email the ones just approved (Approve and email all).
 */
export const approveInvoices = onCall({ ...opts, timeoutSeconds: 540, secrets: [RESEND_API_KEY] }, async (req) => {
  const admin = await requireAdmin(req)
  const ids = (req.data as { invoiceIds?: unknown } | null)?.invoiceIds
  const send = (req.data as { send?: unknown } | null)?.send === true
  if (!Array.isArray(ids) || !ids.length || ids.length > 300) throw new HttpsError('invalid-argument', 'Pick at least one draft.')
  const results = []
  for (const id of ids.map((i) => idArg(i))) {
    try {
      results.push(await approveInvoice(id, admin))
    } catch (e) {
      if (!(e instanceof InvoiceError || e instanceof HttpsError)) logger.error('Approve failed', { id, error: (e as Error).message })
      results.push({ invoiceId: id, status: 'error' as const, message: e instanceof InvoiceError || e instanceof HttpsError ? e.message : 'Something went wrong. Try again.' })
    }
  }
  if (!send) return { results }
  const approved = results.filter((r) => r.status === 'approved').map((r) => r.invoiceId)
  const queued = await queueInvoiceEmails(approved, admin)
  return { results, emails: { results: queued, ...(await processEmailQueue()) } }
})

/** Voids an issued invoice that has no payments. Its visits either go back to "ready to bill" or are written off. */
export const voidInvoice = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as { invoiceId?: unknown; reason?: unknown; releaseVisits?: unknown }
  const ref = invRef(idArg(d.invoiceId))
  const reason = typeof d.reason === 'string' ? d.reason.trim() : ''
  if (!reason || reason.length > 300) throw new HttpsError('invalid-argument', 'Say briefly why it is being voided.')
  await db().runTransaction(async (tx) => {
    const inv = (await tx.get(ref)).data() as Invoice | undefined
    if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
    if (!ISSUED.has(inv.status)) throw new HttpsError('failed-precondition', inv.status === 'void' ? 'Already void.' : 'Drafts are deleted, not voided.')
    if (inv.paid !== 0) throw new HttpsError('failed-precondition', 'This invoice has payments. Refund or move them before voiding, or use a credit note.')
    const profileRef = db().doc(`billingProfiles/${inv.customerId}`)
    const [recs, profile] = await Promise.all([inv.recordIds.length ? tx.getAll(...inv.recordIds.map(recRef)) : Promise.resolve([]), tx.get(profileRef)])
    tx.update(ref, { status: 'void', voidReason: reason, balance: 0, voidedAt: FieldValue.serverTimestamp(), voidedBy: admin })
    for (const r of recs) {
      if ((r.data() as ServiceRecord | undefined)?.invoiceId !== ref.id) continue
      tx.update(r.ref, d.releaseVisits === false
        ? { status: 'cancelled', cancelReason: 'admin', invoiceId: FieldValue.delete() }
        : { status: 'unbilled', invoiceId: FieldValue.delete() })
    }
    if (inv.prepaidUsed && profile.exists) tx.update(profileRef, { prepaidBalance: FieldValue.increment(inv.prepaidUsed) })
    audit({ actor: admin, action: 'invoice.void', target: ref.path, before: { status: inv.status, balance: inv.balance }, after: { status: 'void', releaseVisits: d.releaseVisits !== false }, reason }, tx)
  })
  return { ok: true }
})

/** Takes an amount off an issued invoice's balance with a numbered credit note. */
export const createCreditNote = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const d = (req.data ?? {}) as { invoiceId?: unknown; amount?: unknown; reason?: unknown }
  const ref = invRef(idArg(d.invoiceId))
  const reason = typeof d.reason === 'string' ? d.reason.trim() : ''
  if (!reason || reason.length > 300) throw new HttpsError('invalid-argument', 'Say briefly what the credit is for.')
  const noteRef = db().collection('creditNotes').doc()
  const number = await db().runTransaction(async (tx) => {
    const today = todayInToronto()
    const year = Number(today.slice(0, 4))
    const counterRef = db().doc(`counters/creditNote-${year}`)
    const [snap, counter] = await Promise.all([tx.get(ref), tx.get(counterRef)])
    const inv = snap.data() as Invoice | undefined
    if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
    let amounts
    try { amounts = creditNoteAmounts(inv, d.amount) } catch (e) { fail(e) }
    const seq = (counter.data()?.next as number | undefined) ?? 1
    const note: CreditNote = {
      number: formatCreditNoteNumber(year, seq), invoiceId: ref.id, invoiceNumber: inv.number ?? '', customerId: inv.customerId,
      date: today, amount: amounts!.amount, hstAmount: amounts!.hstAmount, reason, createdBy: admin,
    }
    tx.set(counterRef, { next: seq + 1 })
    tx.create(noteRef, note)
    tx.update(ref, { creditNoteTotal: (inv.creditNoteTotal ?? 0) + note.amount, balance: inv.balance - note.amount, ...(inv.balance - note.amount === 0 ? { status: 'paid' } : {}) })
    audit({ actor: admin, action: 'creditNote.create', target: noteRef.path, after: note, reason }, tx)
    return note.number
  })
  return { creditNoteId: noteRef.id, number }
})

/** Copies an invoice's lines into a new draft (no visits attached), e.g. to reissue a voided one. */
export const duplicateInvoice = onCall(opts, async (req) => {
  const admin = await requireAdmin(req)
  const src = invRef(idArg((req.data as { invoiceId?: unknown } | null)?.invoiceId))
  const ref = db().collection('invoices').doc()
  await db().runTransaction(async (tx) => {
    const inv = (await tx.get(src)).data() as Invoice | undefined
    if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
    const [customer, profile, s] = await Promise.all([tx.get(db().doc(`customers/${inv.customerId}`)), tx.get(db().doc(`billingProfiles/${inv.customerId}`)), settings(tx)])
    const copy: Invoice = {
      customerId: inv.customerId, ...billTo(customer.data() ?? { name: inv.billTo.name, address: inv.serviceAddress }, profile.data() as BillingProfile | undefined),
      lines: inv.lines.map(({ serviceRecordId: _, ...l }) => ({ ...l, manual: true })), discounts: inv.discounts, credits: [],
      hst: hstFor(s.hstNumber), subtotal: 0, hstAmount: 0, total: 0, paid: 0, balance: 0, discountTotal: 0, creditNoteTotal: 0,
      status: 'draft', source: 'duplicate', recordIds: [], prepaidUsed: 0, duplicateOf: src.id,
      ...(inv.period ? { period: inv.period } : {}), ...(inv.note ? { note: inv.note } : {}),
    }
    Object.assign(copy, totalsFor(copy))
    tx.create(ref, { ...strip(copy), createdAt: FieldValue.serverTimestamp() })
    audit({ actor: admin, action: 'invoice.duplicate', target: ref.path, after: { from: src.id, total: copy.total } }, tx)
  })
  return { invoiceId: ref.id }
})

/** The invoice PDF for the admin app, as base64. Drafts and voided invoices are drawn fresh with a stamp. */
export const getInvoicePdf = onCall(opts, async (req) => {
  await requireAdmin(req)
  const id = idArg((req.data as { invoiceId?: unknown } | null)?.invoiceId)
  const inv = (await invRef(id).get()).data() as Invoice | undefined
  if (!inv) throw new HttpsError('not-found', 'That invoice no longer exists.')
  let bytes: Uint8Array | null = null
  const stored = ISSUED.has(inv.status) && inv.pdfPath
  if (stored) bytes = await pdfStore.load(inv.pdfPath!).catch(() => null)
  if (!bytes) {
    bytes = await invoicePdf(inv, await settings())
    if (stored) await pdfStore.save(inv.pdfPath!, bytes).catch((e) => logger.warn('Could not store PDF', { id, error: (e as Error).message }))
  }
  return { filename: `${inv.number ?? 'draft-invoice'}.pdf`, base64: Buffer.from(bytes).toString('base64') }
})
