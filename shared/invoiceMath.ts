// Invoice totals. Pure functions shared by the admin app (previews) and the server (issued invoices).
import { assertCents, divRound, percentOf, sum, type Cents } from './money'

export const ONTARIO_HST_BP = 1300 // 13%

export interface LineInput {
  quantity: number // usually 1
  unitPrice: Cents
  taxable: boolean
}

export interface TotalsInput {
  lines: LineInput[]
  /** Discounts taken off the price before tax, each a positive number of cents. */
  discounts?: Cents[]
  /** Customer credit applied to this invoice after tax, positive cents. */
  credits?: Cents[]
  /** Payments received against this invoice, positive cents (refunds come in negative). */
  payments?: Cents[]
  /** HST is only added when the business has a registration number on file. */
  hst: { enabled: boolean; rateBp: number }
}

export interface Totals {
  subtotal: Cents
  discount: Cents
  taxableBase: Cents
  hst: Cents
  total: Cents
  credit: Cents
  paid: Cents
  /** What the customer still owes. Negative means they overpaid. */
  balance: Cents
}

export const lineAmount = (l: LineInput) => {
  if (!(l.quantity > 0)) throw new Error('Quantity must be more than zero')
  return Math.round(assertCents(l.unitPrice) * l.quantity)
}

export function invoiceTotals(t: TotalsInput): Totals {
  const amounts = t.lines.map(lineAmount)
  const subtotal = sum(amounts)
  const taxableSubtotal = sum(amounts.filter((_, i) => t.lines[i].taxable))
  const discount = sum((t.discounts ?? []).map((d) => assertCents(d, 'discount')))
  if (discount < 0) throw new Error('Discounts must be positive')
  if (discount > subtotal) throw new Error('Discount is larger than the subtotal')
  // A discount lowers the taxable part in proportion to how much of the invoice is taxable.
  const taxableDiscount = subtotal === 0 ? 0 : divRound(discount * taxableSubtotal, subtotal)
  const taxableBase = taxableSubtotal - taxableDiscount
  const hst = t.hst.enabled ? percentOf(taxableBase, t.hst.rateBp) : 0
  const total = subtotal - discount + hst
  const credit = sum((t.credits ?? []).map((c) => assertCents(c, 'credit')))
  if (credit < 0) throw new Error('Credits must be positive')
  if (credit > total) throw new Error('Credit is larger than the invoice total')
  const paid = sum((t.payments ?? []).map((p) => assertCents(p, 'payment')))
  return { subtotal, discount, taxableBase, hst, total, credit, paid, balance: total - credit - paid }
}

export type PaymentState = 'unpaid' | 'partial' | 'paid' | 'overpaid'
export function paymentState(t: Totals): PaymentState {
  if (t.balance < 0) return 'overpaid'
  if (t.balance === 0) return 'paid'
  return t.paid + t.credit > 0 ? 'partial' : 'unpaid'
}

/** CV-2027-0001: the year it was issued and a counter that runs through that year. */
export const formatInvoiceNumber = (year: number, seq: number) => `CV-${year}-${String(seq).padStart(4, '0')}`
