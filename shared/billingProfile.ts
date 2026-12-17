// Checks a billing profile sent from the admin app before the server saves it.
// Balances (credit, prepaid) are never taken from the browser: payments change those.
import type { BillingArrangement, BillingProfile, PaymentMethod } from './billingTypes'
import { assertCents } from './money'

export const ARRANGEMENTS: { value: BillingArrangement; label: string; hint: string }[] = [
  { value: 'per-visit', label: 'Per visit', hint: 'Each completed visit is billed at its price.' },
  { value: 'monthly', label: 'Fixed monthly', hint: 'A set fee each month; visits are included.' },
  { value: 'seasonal', label: 'Seasonal contract', hint: 'A season price split into monthly instalments.' },
  { value: 'prepaid', label: 'Prepaid', hint: 'Visits come off a prepaid balance first.' },
  { value: 'one-time', label: 'One-time project', hint: 'Billed with one-time invoices only.' },
]
export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'etransfer', label: 'Interac e-Transfer' },
  { value: 'card', label: 'Card (online)' },
  { value: 'cash', label: 'Cash' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
]

/** What the admin app may send: everything except the balances. */
export type BillingProfileInput = Omit<BillingProfile, 'creditBalance' | 'prepaidBalance'>

export const emptyProfile = (termsDays: number): BillingProfile => ({
  emails: [], arrangement: 'per-visit', prices: {}, termsDays, creditBalance: 0, prepaidBalance: 0, onHold: false,
})

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export class ValidationError extends Error {
  problems: string[]
  constructor(problems: string[]) {
    super(problems.join(' '))
    this.problems = problems
  }
}

/** Returns a clean profile input, or throws ValidationError listing every problem in plain words. */
export function validateProfileInput(raw: unknown, serviceIds: Set<string>): BillingProfileInput {
  const p: string[] = []
  const r = (raw ?? {}) as Record<string, unknown>
  const text = (v: unknown, max: number, label: string) => {
    if (v == null || v === '') return undefined
    if (typeof v !== 'string') { p.push(`${label} must be text.`); return undefined }
    const t = v.trim()
    if (t.length > max) p.push(`${label} is too long (${max} characters at most).`)
    return t || undefined
  }
  const cents = (v: unknown, label: string) => {
    try { if (assertCents(v as number, label) < 0) p.push(`${label} can't be negative.`) } catch { p.push(`${label} must be a dollar amount.`) }
    return v as number
  }

  const emails = Array.isArray(r.emails) ? r.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean) : []
  if (!Array.isArray(r.emails)) p.push('Emails must be a list.')
  for (const e of emails) if (!EMAIL.test(e)) p.push(`"${e}" isn't a valid email address.`)
  if (emails.length > 5) p.push('Up to 5 billing emails.')

  const arrangement = r.arrangement as BillingArrangement
  if (!ARRANGEMENTS.some((a) => a.value === arrangement)) p.push('Pick a billing arrangement.')

  const prices: Record<string, number> = {}
  if (r.prices && typeof r.prices === 'object') {
    for (const [id, v] of Object.entries(r.prices as Record<string, unknown>)) {
      if (!serviceIds.has(id)) { p.push(`Unknown service "${id}".`); continue }
      prices[id] = cents(v, 'A service price')
    }
  }

  let monthlyFee: number | undefined
  if (arrangement === 'monthly') {
    if (r.monthlyFee == null) p.push('A fixed monthly contract needs a monthly fee.')
    else monthlyFee = cents(r.monthlyFee, 'Monthly fee')
  }

  let season: BillingProfile['season']
  if (arrangement === 'seasonal') {
    const s = (r.season ?? {}) as Record<string, unknown>
    const instalments = Number(s.instalments)
    const firstMonth = String(s.firstMonth ?? '')
    if (s.total == null) p.push('A seasonal contract needs a season price.')
    if (!Number.isInteger(instalments) || instalments < 1 || instalments > 12) p.push('Instalments must be 1 to 12.')
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(firstMonth)) p.push('Pick the first billing month.')
    season = { total: cents(s.total, 'Season price'), instalments, firstMonth }
  }

  const termsDays = Number(r.termsDays)
  if (!Number.isInteger(termsDays) || termsDays < 0 || termsDays > 90) p.push('Payment terms must be 0 to 90 days.')

  const preferredMethod = r.preferredMethod == null || r.preferredMethod === '' ? undefined : (r.preferredMethod as PaymentMethod)
  if (preferredMethod && !PAYMENT_METHODS.some((m) => m.value === preferredMethod)) p.push('Unknown payment method.')
  if (typeof r.onHold !== 'boolean') p.push('On hold must be yes or no.')

  const out: BillingProfileInput = {
    billingName: text(r.billingName, 120, 'Billing name'),
    emails,
    billingAddress: text(r.billingAddress, 200, 'Billing address'),
    arrangement,
    prices,
    monthlyFee,
    season,
    termsDays,
    preferredMethod,
    onHold: r.onHold as boolean,
    notes: text(r.notes, 1000, 'Billing notes'),
  }
  if (p.length) throw new ValidationError(p)
  // Firestore rejects undefined, so drop the empty optional fields.
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as BillingProfileInput
}

/** The standard ClearView services, loaded once into the catalogue. Prices are set by the admin. */
export const STANDARD_SERVICES: { id: string; name: string; category: import('./billingTypes').Service['category'] }[] = [
  { id: 'weekly-mowing', name: 'Weekly mowing', category: 'mowing' },
  { id: 'biweekly-mowing', name: 'Bi-weekly mowing', category: 'mowing' },
  { id: 'one-time-mowing', name: 'One-time lawn mowing', category: 'mowing' },
  { id: 'aeration', name: 'Aeration', category: 'lawn-care' },
  { id: 'overseeding', name: 'Overseeding', category: 'lawn-care' },
  { id: 'fertilizing', name: 'Fertilizing', category: 'lawn-care' },
  { id: 'dethatching', name: 'Dethatching', category: 'lawn-care' },
  { id: 'spring-cleanup', name: 'Spring cleanup', category: 'cleanup' },
  { id: 'fall-cleanup', name: 'Fall cleanup', category: 'cleanup' },
  { id: 'mulch-installation', name: 'Mulch installation', category: 'landscaping' },
  { id: 'sod-installation', name: 'Sod installation', category: 'landscaping' },
  { id: 'hedge-trimming', name: 'Hedge trimming', category: 'landscaping' },
  { id: 'snow-removal', name: 'Snow removal', category: 'winter' },
  { id: 'salting', name: 'Salting', category: 'winter' },
  { id: 'bagging', name: 'Bagging clippings', category: 'extra' },
  { id: 'overgrown-grass', name: 'Overgrown grass charge', category: 'extra' },
]
