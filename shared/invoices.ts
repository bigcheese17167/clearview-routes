// Draft invoices: turns a customer's unbilled visits into invoice lines for each billing arrangement,
// checks edits from the review screen, and works out totals. Pure functions, shared by the server and tests.
import type { BillingProfile, Invoice, InvoiceLine, ServiceRecord, TaxTreatment } from './billingTypes'
import { invoiceTotals, ONTARIO_HST_BP } from './invoiceMath'
import { assertCents, divRound, formatCAD, type Cents } from './money'

export type RecordWithId = ServiceRecord & { id: string }
export type Period = { from: string; to: string }

const monthName = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' })
/** "May 2027" for 2027-05 or 2027-05-14. */
export const formatMonth = (ym: string) => monthName.format(new Date(`${ym.slice(0, 7)}-01T00:00:00Z`))

/** Whole months from a (yyyy-mm) to b (yyyy-mm). */
export const monthsBetween = (a: string, b: string) =>
  (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7))

/** The instalment for a month of a seasonal contract, or null outside the season. The last instalment takes the leftover cents. */
export function seasonalInstalment(season: NonNullable<BillingProfile['season']>, month: string): { index: number; amount: Cents } | null {
  const i = monthsBetween(season.firstMonth, month)
  if (i < 0 || i >= season.instalments) return null
  const base = Math.floor(season.total / season.instalments)
  const amount = i === season.instalments - 1 ? season.total - base * (season.instalments - 1) : base
  return { index: i + 1, amount }
}

/** Can this record go on a new draft? Priced, not cancelled or billed, and not already on another draft. */
export const isBillable = (r: ServiceRecord, invoiceId?: string) =>
  r.status === 'unbilled' && r.price != null && r.extras.every((e) => e.amount != null) && (!r.invoiceId || r.invoiceId === invoiceId)

const visitLine = (r: RecordWithId, unitPrice: Cents, detail?: string): InvoiceLine => ({
  date: r.date, description: r.description, quantity: 1, unitPrice, tax: r.tax, serviceRecordId: r.id, ...(detail ? { detail } : {}),
})
const extraLines = (r: RecordWithId, amountFor: (a: Cents) => { unitPrice: Cents; detail?: string } = (a) => ({ unitPrice: a })) =>
  r.extras.map((e): InvoiceLine => {
    const { unitPrice, detail } = amountFor(e.amount ?? 0)
    return { date: r.date, description: e.description, detail: detail ?? 'Extra work', quantity: 1, unitPrice, tax: e.tax, serviceRecordId: r.id }
  })

export interface BuiltLines {
  lines: InvoiceLine[]
  prepaidUsed: Cents
}

/**
 * Invoice lines for one customer under their arrangement. Records must already be billable.
 * period is the month being billed; without one (a one-time invoice) only the visits and extras are charged.
 */
export function buildLines(profile: Pick<BillingProfile, 'arrangement' | 'monthlyFee' | 'season' | 'prepaidBalance'>, records: RecordWithId[], period?: Period): BuiltLines {
  const recs = [...records].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  const lines: InvoiceLine[] = []
  const month = period?.from.slice(0, 7)
  const inPeriod = period ? recs.filter((r) => r.date >= period.from && r.date <= period.to).length : 0
  const tax: TaxTreatment = recs[0]?.tax ?? 'taxable'

  switch (profile.arrangement) {
    case 'monthly': {
      // The fee is charged for a month that had at least one visit, so a quiet winter month isn't billed by mistake.
      if (month && inPeriod > 0 && profile.monthlyFee) {
        lines.push({ description: `Monthly lawn service, ${formatMonth(month)}`, detail: `${inPeriod} visit${inPeriod === 1 ? '' : 's'} included`, quantity: 1, unitPrice: profile.monthlyFee, tax })
      }
      for (const r of recs) lines.push(visitLine(r, 0, 'Included'), ...extraLines(r))
      return { lines, prepaidUsed: 0 }
    }
    case 'seasonal': {
      const inst = month && profile.season ? seasonalInstalment(profile.season, month) : null
      if (inst) {
        lines.push({ description: `Seasonal contract, ${formatMonth(month!)}`, detail: `Instalment ${inst.index} of ${profile.season!.instalments}`, quantity: 1, unitPrice: inst.amount, tax })
      }
      for (const r of recs) lines.push(visitLine(r, 0, 'Included'), ...extraLines(r))
      return { lines, prepaidUsed: 0 }
    }
    case 'prepaid': {
      let left = Math.max(0, profile.prepaidBalance ?? 0)
      let used = 0
      const draw = (amount: Cents) => {
        const covered = Math.min(left, amount)
        left -= covered
        used += covered
        return { unitPrice: amount - covered, detail: covered ? `${formatCAD(covered)} from prepaid balance` : undefined }
      }
      for (const r of recs) {
        const v = draw(r.price ?? 0)
        lines.push(visitLine(r, v.unitPrice, v.detail), ...extraLines(r, draw))
      }
      return { lines, prepaidUsed: used }
    }
    default: // per-visit, and one-time projects' visits
      for (const r of recs) lines.push(visitLine(r, r.price ?? 0), ...extraLines(r))
      return { lines, prepaidUsed: 0 }
  }
}

export interface StoredTotals {
  subtotal: Cents
  discountTotal: Cents
  hstAmount: Cents
  total: Cents
  balance: Cents
}

/** Totals stored on the invoice. Credit notes and payments come off the balance, never the total. */
export function totalsFor(inv: Pick<Invoice, 'lines' | 'discounts' | 'hst' | 'paid' | 'creditNoteTotal'>): StoredTotals {
  const t = invoiceTotals({
    lines: inv.lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, taxable: l.tax === 'taxable' })),
    discounts: inv.discounts.map((d) => d.amount),
    hst: { enabled: inv.hst.enabled, rateBp: inv.hst.rateBp },
  })
  return { subtotal: t.subtotal, discountTotal: t.discount, hstAmount: t.hst, total: t.total, balance: t.total - (inv.creditNoteTotal ?? 0) - (inv.paid ?? 0) }
}

export const hstFor = (hstNumber?: string): Invoice['hst'] => {
  const n = hstNumber?.trim()
  return n ? { enabled: true, rateBp: ONTARIO_HST_BP, number: n } : { enabled: false, rateBp: ONTARIO_HST_BP }
}

export class InvoiceError extends Error {}

const isCents = (v: unknown, max = 10_000_000) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max
const text = (v: unknown, max: number, label: string, required = true) => {
  if (v == null || v === '') { if (required) throw new InvoiceError(`${label} is missing.`); return undefined }
  if (typeof v !== 'string' || v.trim().length > max) throw new InvoiceError(`${label} must be text up to ${max} characters.`)
  const t = v.trim()
  if (required && !t) throw new InvoiceError(`${label} is missing.`)
  return t || undefined
}

export interface DraftEdit {
  manualLines: InvoiceLine[]
  discounts: { description: string; amount: Cents }[]
  removeRecordIds: string[]
  note?: string
}

/** Checks what the review screen sends when a draft is edited. Throws InvoiceError in plain words. */
export function validateDraftEdit(raw: unknown): DraftEdit {
  const r = (raw ?? {}) as Record<string, unknown>
  const list = (v: unknown, max: number, label: string) => {
    if (v == null) return []
    if (!Array.isArray(v) || v.length > max) throw new InvoiceError(`Too many ${label}.`)
    return v as unknown[]
  }
  const manualLines = list(r.manualLines, 50, 'lines').map((x): InvoiceLine => {
    const l = (x ?? {}) as Record<string, unknown>
    const quantity = Number(l.quantity ?? 1)
    if (!(quantity > 0 && quantity <= 1000 && Math.round(quantity * 100) === quantity * 100)) throw new InvoiceError('Quantity must be more than 0 (up to 2 decimals).')
    if (!isCents(l.unitPrice)) throw new InvoiceError('Each line needs a price from $0 to $100,000.')
    const date = l.date == null || l.date === '' ? undefined : String(l.date)
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new InvoiceError('Line dates must be yyyy-mm-dd.')
    const detail = text(l.detail, 200, 'Line detail', false)
    return {
      description: text(l.description, 200, 'Line description')!, quantity, unitPrice: l.unitPrice as Cents,
      tax: l.tax === 'exempt' ? 'exempt' : 'taxable', manual: true, ...(date ? { date } : {}), ...(detail ? { detail } : {}),
    }
  })
  const discounts = list(r.discounts, 10, 'discounts').map((x) => {
    const d = (x ?? {}) as Record<string, unknown>
    if (!isCents(d.amount) || (d.amount as number) === 0) throw new InvoiceError('Each discount needs an amount above $0.')
    return { description: text(d.description, 120, 'Discount description')!, amount: d.amount as Cents }
  })
  const removeRecordIds = list(r.removeRecordIds, 200, 'visits').map((id) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new InvoiceError('Unknown visit.')
    return id
  })
  const note = text(r.note, 500, 'Note', false)
  return { manualLines, discounts, removeRecordIds, ...(note ? { note } : {}) }
}

/** A credit note: the amount (HST included) and the HST part of it, in proportion to the invoice. */
export function creditNoteAmounts(inv: Pick<Invoice, 'total' | 'hstAmount' | 'balance' | 'status'>, amount: unknown): { amount: Cents; hstAmount: Cents } {
  if (inv.status === 'draft' || inv.status === 'void') throw new InvoiceError('Credit notes are only for issued invoices.')
  if (!isCents(amount) || (amount as number) === 0) throw new InvoiceError('Enter an amount above $0.')
  const a = assertCents(amount as number)
  if (a > inv.balance) throw new InvoiceError(`That's more than the ${formatCAD(inv.balance)} still owing.`)
  return { amount: a, hstAmount: inv.total > 0 ? divRound(a * inv.hstAmount, inv.total) : 0 }
}

/** CN-2027-0001 */
export const formatCreditNoteNumber = (year: number, seq: number) => `CN-${year}-${String(seq).padStart(4, '0')}`
