// Turns a completed job into a service record (the line that later goes on an invoice).
// Pure functions, shared by the server trigger and the tests.
import type { BillingProfile, Service, ServiceExtra, ServiceRecord, ServiceRecordStatus, TaxTreatment } from './billingTypes'
import { assertCents, formatCAD, type Cents } from './money'

/** The fields of a job and customer that billing needs (kept loose so the server needn't import the app's types). */
export interface JobForBilling {
  date: string
  customerId: string
  customerName: string
  address: string
  kind: 'regular' | 'one-time' | 'side-job'
  description?: string
  completedBy?: string
}
export interface NoteForBilling { text: string; extra: boolean; amount?: number }

/** Which catalogue service a visit is. Side jobs are one-offs that Liam prices, so they have none. */
export function serviceIdFor(job: Pick<JobForBilling, 'kind'>, customer: { schedule?: string } | undefined): string | null {
  if (job.kind === 'side-job') return null
  if (job.kind === 'one-time' || customer?.schedule === 'one-time') return 'one-time-mowing'
  return customer?.schedule === 'biweekly' ? 'biweekly-mowing' : 'weekly-mowing'
}

/** Price on the day: the customer's own price first, then the catalogue default, else null (needs a price). */
export function priceFor(serviceId: string | null, profile: Pick<BillingProfile, 'prices'> | undefined, service: Service | undefined): Cents | null {
  if (!serviceId) return null
  const own = profile?.prices?.[serviceId]
  if (typeof own === 'number') return own
  return typeof service?.defaultPrice === 'number' ? service.defaultPrice : null
}

/** A crew's "extra work" note becomes an extra charge with no amount: Liam prices it. */
export function extraFromNote(noteId: string, note: NoteForBilling, tax: TaxTreatment): ServiceExtra {
  const collected = typeof note.amount === 'number' && note.amount > 0 ? ` (crew noted ${formatCAD(Math.round(note.amount * 100))} collected)` : ''
  return { noteId, description: `${note.text.trim() || 'Extra work'}${collected}`, amount: null, tax }
}

/** Needs a price while the visit or any extra has no amount. Invoiced and cancelled stay as they are. */
export function statusFor(r: Pick<ServiceRecord, 'price' | 'extras' | 'status'>): ServiceRecordStatus {
  if (r.status === 'invoiced' || r.status === 'cancelled') return r.status
  return r.price == null || r.extras.some((e) => e.amount == null) ? 'needs-price' : 'unbilled'
}

export function newRecord(jobId: string, job: JobForBilling, customer: { schedule?: string } | undefined,
  profile: Pick<BillingProfile, 'prices'> | undefined, service: Service | undefined, extras: ServiceExtra[]): ServiceRecord {
  const serviceId = serviceIdFor(job, customer)
  const price = priceFor(serviceId, profile, service)
  const description = job.kind === 'side-job' ? (job.description?.trim() || 'Side job') : (service?.name ?? job.description?.trim() ?? 'Lawn mowing')
  const r: ServiceRecord = {
    customerId: job.customerId, customerName: job.customerName, jobId, date: job.date, address: job.address, kind: job.kind,
    serviceId, description, price, extras, tax: service?.tax ?? 'taxable', status: 'needs-price',
    ...(job.completedBy ? { completedBy: job.completedBy } : {}),
  }
  r.status = statusFor(r)
  return r
}

/** Adds extras from notes that aren't on the record yet. Returns null when nothing changes. */
export function withNewExtras(r: ServiceRecord, extras: ServiceExtra[]): ServiceRecord | null {
  const have = new Set(r.extras.map((e) => e.noteId).filter(Boolean))
  const add = extras.filter((e) => !e.noteId || !have.has(e.noteId))
  if (!add.length) return null
  const next = { ...r, extras: [...r.extras, ...add] }
  return { ...next, status: statusFor(next) }
}

export class CorrectionError extends Error {}

/** What an admin can change on a record that isn't invoiced yet. */
export interface CorrectionInput {
  price?: Cents | null
  description?: string
  serviceId?: string | null
  tax?: TaxTreatment
  extras?: { noteId?: string; description: string; amount: Cents | null; tax?: TaxTreatment }[]
  cancel?: boolean // true cancels the charge, false restores a cancelled one
  reason: string
}

const isCents = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 10_000_000

/** Checks a correction and returns the corrected record. Throws CorrectionError with a plain-English reason. */
export function applyCorrection(r: ServiceRecord, raw: unknown, serviceIds: Set<string>): ServiceRecord {
  if (!raw || typeof raw !== 'object') throw new CorrectionError('Nothing to change.')
  const c = raw as Record<string, unknown>
  if (r.status === 'invoiced') throw new CorrectionError('This visit is already on an invoice. Fix it with a credit note or by voiding the invoice.')
  const reason = typeof c.reason === 'string' ? c.reason.trim() : ''
  if (!reason || reason.length > 300) throw new CorrectionError('Say briefly why you are changing it.')
  const next: ServiceRecord = { ...r, extras: [...r.extras] }
  if ('price' in c) {
    if (c.price !== null && !isCents(c.price)) throw new CorrectionError('Price must be $0 to $100,000.')
    next.price = c.price as Cents | null
  }
  if ('description' in c) {
    if (typeof c.description !== 'string' || !c.description.trim() || c.description.length > 200) throw new CorrectionError('Description must be 1 to 200 characters.')
    next.description = c.description.trim()
  }
  if ('serviceId' in c) {
    if (c.serviceId !== null && (typeof c.serviceId !== 'string' || !serviceIds.has(c.serviceId))) throw new CorrectionError('Unknown service.')
    next.serviceId = c.serviceId as string | null
  }
  if ('tax' in c) {
    if (c.tax !== 'taxable' && c.tax !== 'exempt') throw new CorrectionError('Tax must be taxable or exempt.')
    next.tax = c.tax
  }
  if ('extras' in c) {
    if (!Array.isArray(c.extras) || c.extras.length > 20) throw new CorrectionError('Too many extras.')
    next.extras = c.extras.map((e: unknown) => {
      const x = (e ?? {}) as Record<string, unknown>
      if (typeof x.description !== 'string' || !x.description.trim() || x.description.length > 200) throw new CorrectionError('Each extra needs a description.')
      if (x.amount !== null && !isCents(x.amount)) throw new CorrectionError('Extra amounts must be $0 to $100,000.')
      const tax = x.tax === 'exempt' ? 'exempt' : 'taxable'
      return { ...(typeof x.noteId === 'string' ? { noteId: x.noteId } : {}), description: x.description.trim(), amount: x.amount as Cents | null, tax }
    })
  }
  if (c.cancel === true) {
    next.status = 'cancelled'
    next.cancelReason = 'admin'
  } else if (c.cancel === false || r.status !== 'cancelled') {
    if (r.status === 'cancelled') delete next.cancelReason
    next.status = 'needs-price' // recomputed below
    next.status = statusFor(next)
  }
  if (next.price != null) assertCents(next.price)
  next.corrected = true
  return next
}
