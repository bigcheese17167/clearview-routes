// Stage 3: a service record is written automatically when a crew completes a job,
// cancelled if the completion is undone, and corrected by an admin through a logged server call.
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore'
import { logger } from 'firebase-functions/v2'
import { getFirestore } from 'firebase-admin/firestore'
import { DEFAULT_BILLING_SETTINGS, FUNCTIONS_REGION, TRIGGER_REGION } from '../../shared/billingSettings'
import type { BillingProfile, Service, ServiceRecord } from '../../shared/billingTypes'
import { applyCorrection, CorrectionError, extraFromNote, newRecord, serviceIdFor, statusFor, withNewExtras, type JobForBilling, type NoteForBilling } from '../../shared/serviceRecords'
import { requireAdmin } from './auth'
import { audit } from './audit'
import { rebuildDraft } from './invoices'

const OPEN = new Set(['needs-price', 'unbilled'])
const ID = /^[A-Za-z0-9_-]{1,120}$/

async function autoRecordsOn() {
  const s = (await getFirestore().doc('settings/billing').get()).data()
  return (s?.autoServiceRecords as boolean | undefined) ?? DEFAULT_BILLING_SETTINGS.autoServiceRecords
}

/**
 * Brings serviceRecords/{jobId} in line with the job as it is now. Safe to run any number of times,
 * so retries and out-of-order events can't create duplicates or lose an undo.
 */
export async function syncServiceRecord(jobId: string) {
  const result = await syncRecord(jobId)
  // A visit that was on a draft invoice and got cancelled comes off that draft.
  const rec = (await getFirestore().doc(`serviceRecords/${jobId}`).get()).data() as ServiceRecord | undefined
  if (result === 'cancelled' && rec?.invoiceId) await rebuildDraft(rec.invoiceId)
  return result
}

async function syncRecord(jobId: string) {
  const db = getFirestore()
  const enabled = await autoRecordsOn()
  const jobRef = db.doc(`jobs/${jobId}`)
  const recRef = db.doc(`serviceRecords/${jobId}`)
  return db.runTransaction(async (tx) => {
    const [jobSnap, recSnap] = await Promise.all([tx.get(jobRef), tx.get(recRef)])
    const job = jobSnap.data() as (JobForBilling & { status?: string }) | undefined
    const rec = recSnap.data() as ServiceRecord | undefined
    const completed = job?.status === 'completed'

    if (completed && !rec) {
      if (!enabled) return 'off'
      const [customer, profile, notes] = await Promise.all([
        tx.get(db.doc(`customers/${job.customerId}`)),
        tx.get(db.doc(`billingProfiles/${job.customerId}`)),
        tx.get(db.collection('jobNotes').where('jobId', '==', jobId).where('extra', '==', true)),
      ])
      const serviceId = serviceIdFor(job, customer.data())
      const service = serviceId ? (await tx.get(db.doc(`services/${serviceId}`))).data() as Service | undefined : undefined
      const extras = notes.docs.map((n) => extraFromNote(n.id, n.data() as NoteForBilling, service?.tax ?? 'taxable'))
      tx.create(recRef, newRecord(jobId, job, customer.data(), profile.data() as BillingProfile | undefined, service, extras))
      return 'created'
    }
    if (completed && rec?.status === 'cancelled' && rec.cancelReason === 'job-undone') {
      const { cancelReason: _, ...rest } = rec
      const after = { ...rest, status: statusFor({ ...rest, status: 'needs-price' }) }
      tx.set(recRef, after)
      audit({ actor: 'system', action: 'serviceRecord.restore', target: recRef.path, before: rec, after, reason: 'Job marked completed again' }, tx)
      return 'restored'
    }
    if (!completed && rec && OPEN.has(rec.status)) {
      const after: ServiceRecord = { ...rec, status: 'cancelled', cancelReason: 'job-undone' }
      tx.set(recRef, after)
      audit({ actor: 'system', action: 'serviceRecord.cancel', target: recRef.path, before: rec, after, reason: job ? `Job changed to ${job.status}` : 'Job deleted' }, tx)
      return 'cancelled'
    }
    if (!completed && rec?.status === 'invoiced') {
      // Already billed: never change the invoice by itself. Leave a note in the log for the admin.
      logger.warn('Job un-completed after it was invoiced', { jobId, invoiceId: rec.invoiceId })
      audit({ actor: 'system', action: 'serviceRecord.jobUndoneAfterInvoice', target: recRef.path, reason: 'Job is no longer completed but is already on an invoice' }, tx)
      return 'invoiced'
    }
    return 'unchanged'
  })
}

/** A crew's extra-work note joins the visit's record (unpriced). If there's no record yet, creating it picks the note up. */
export async function addExtraFromNote(noteId: string) {
  const db = getFirestore()
  const noteSnap = await db.doc(`jobNotes/${noteId}`).get()
  const note = noteSnap.data() as (NoteForBilling & { jobId?: string }) | undefined
  if (!note?.extra || typeof note.jobId !== 'string' || !ID.test(note.jobId)) return 'ignored'
  const recRef = db.doc(`serviceRecords/${note.jobId}`)
  const result = await db.runTransaction(async (tx) => {
    const rec = (await tx.get(recRef)).data() as ServiceRecord | undefined
    if (!rec) return 'no-record'
    if (!OPEN.has(rec.status)) {
      if (rec.status === 'invoiced') audit({ actor: 'system', action: 'serviceRecord.extraAfterInvoice', target: recRef.path, after: { noteId, text: note.text }, reason: 'Extra work logged after the visit was invoiced' }, tx)
      return rec.status
    }
    const after = withNewExtras(rec, [extraFromNote(noteId, note, rec.tax)])
    if (!after) return 'unchanged'
    tx.set(recRef, after)
    return rec.invoiceId ? `added:${rec.invoiceId}` : 'added'
  })
  // New unpriced extra work on a visit that's on a draft: the visit comes off the draft until it's priced.
  if (result.startsWith('added:')) { await rebuildDraft(result.slice(6)); return 'added' }
  return result === 'no-record' ? syncServiceRecord(note.jobId) : result
}

// Firestore triggers must run in the database's region (see TRIGGER_REGION).
export const onJobWritten = onDocumentWritten({ document: 'jobs/{jobId}', region: TRIGGER_REGION }, async (event) => {
  const before = event.data?.before.data()?.status
  const after = event.data?.after.data()?.status
  if (before === after) return // only completion changes matter; most job writes stop here with no reads
  if (before !== 'completed' && after !== 'completed') return
  await syncServiceRecord(event.params.jobId)
})

export const onJobNoteCreated = onDocumentCreated({ document: 'jobNotes/{noteId}', region: TRIGGER_REGION }, async (event) => {
  if (event.data?.data()?.extra !== true) return
  await addExtraFromNote(event.params.noteId)
})

/** Admin fixes a record that isn't invoiced yet: price, description, extras, or cancel/restore. Logged with before and after. */
export const correctServiceRecord = onCall({ region: FUNCTIONS_REGION }, async (req) => {
  const admin = await requireAdmin(req)
  const { jobId, ...correction } = (req.data ?? {}) as { jobId?: unknown }
  if (typeof jobId !== 'string' || !ID.test(jobId)) throw new HttpsError('invalid-argument', 'Unknown visit.')
  const db = getFirestore()
  const serviceIds = new Set((await db.collection('services').select().get()).docs.map((d) => d.id))
  const ref = db.doc(`serviceRecords/${jobId}`)
  const draftId = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) throw new HttpsError('not-found', 'That visit has no service record.')
    const before = snap.data() as ServiceRecord
    let after: ServiceRecord
    try {
      after = applyCorrection(before, correction, serviceIds)
    } catch (e) {
      if (e instanceof CorrectionError) throw new HttpsError('failed-precondition', e.message)
      throw e
    }
    tx.set(ref, after)
    audit({ actor: admin, action: 'serviceRecord.correct', target: ref.path, before, after, reason: (correction as { reason?: string }).reason }, tx)
    return after.invoiceId
  })
  // The visit is on a draft invoice: bring that draft up to date (or take the visit off it if it no longer bills).
  if (draftId) await rebuildDraft(draftId)
  return { ok: true }
})
