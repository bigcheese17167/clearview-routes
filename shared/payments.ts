// Stage 6: the customer's invoice page and card payments. Pure functions shared by the server and the browser.
import type { BillingSettings, Invoice, InvoiceStatus, ManualMethod, PaymentMethod } from './billingTypes'
import { assertCents, formatCAD, type Cents } from './money'

/** Stripe won't take a card payment under 50 cents (CAD). */
export const MIN_CARD_PAYMENT = 50

/** Link tokens are 128 random bits written as 22 URL-safe characters. */
export const PAY_TOKEN = /^[A-Za-z0-9_-]{22}$/

export const DEFAULT_APP_URL = 'https://clearview-routes.web.app'

/** The customer's page for an invoice. */
export function payUrl(appUrl: string | undefined, token: string): string {
  const base = (appUrl?.trim() || DEFAULT_APP_URL).replace(/\/+$/, '')
  return `${base}/i/${token}`
}

/**
 * Only Stripe test keys are used until Liam approves live payments. A live key is refused, so no real card can
 * be charged by mistake. (Switching to live later is a one-line change here, made only once he says so.)
 */
export type StripeKeyState = 'not-set' | 'test' | 'live-refused'
export function stripeKeyState(key: string): StripeKeyState {
  if (!key) return 'not-set'
  if (/^(sk|rk)_test_/.test(key)) return 'test'
  return 'live-refused'
}

export interface PaymentResult {
  paid: Cents
  balance: Cents
  status: InvoiceStatus
  /**
   * Change to the customer's account credit. Positive: paid beyond what was owed. Negative: a refund bigger than
   * what was paid on this invoice (the overpayment that went to credit is taken back).
   */
  toCredit: Cents
}

/**
 * The invoice after money comes in (positive) or goes back out as a refund (negative). The invoice's paid amount
 * never goes above what was owed or below zero; the rest moves the customer's account credit. A void invoice
 * keeps its status and zero balance, so anything paid on it becomes credit. With today's date, an invoice still
 * owing after its due date is marked overdue.
 */
export function applyPayment(
  inv: Pick<Invoice, 'total' | 'paid' | 'creditNoteTotal' | 'status' | 'email'> & { dueDate?: string }, amount: Cents, today?: string,
): PaymentResult {
  const due = inv.status === 'void' ? inv.paid : inv.total - (inv.creditNoteTotal ?? 0)
  const paid = Math.min(Math.max(due, inv.paid), Math.max(0, inv.paid + amount))
  const toCredit = amount - (paid - inv.paid)
  if (inv.status === 'void') return { paid, balance: 0, status: 'void', toCredit }
  const balance = Math.max(0, due - paid)
  let status: InvoiceStatus
  if (balance === 0) status = 'paid'
  else if (inv.status === 'overdue' || (today && inv.dueDate && inv.dueDate < today)) status = 'overdue'
  else if (paid > 0) status = 'partial'
  else status = inv.email ? 'sent' : 'approved'
  return { paid, balance, status, toCredit }
}

/** What the customer's page shows. Nothing private (emails, customer id, history) leaves the server. */
export interface PublicInvoice {
  business: { name: string; address: string; phone: string; email: string }
  number: string
  issueDate?: string
  dueDate?: string
  period?: { from: string; to: string }
  billToName: string
  serviceAddress: string
  lines: { date?: string; description: string; detail?: string; quantity: number; unitPrice: Cents; exempt: boolean }[]
  discounts: { description: string; amount: Cents }[]
  hst: { enabled: boolean; rateBp: number; number?: string }
  subtotal: Cents
  hstAmount: Cents
  total: Cents
  creditNoteTotal: Cents
  paid: Cents
  balance: Cents
  state: 'open' | 'paid' | 'void'
  note?: string
  etransfer: { email: string; autoDeposit: boolean }
  /** Card payment is offered (switched on, Stripe set up, and enough owing). */
  card: boolean
  /** Card payments are in Stripe test mode: only test cards work. */
  cardTest: boolean
}

export function publicInvoice(inv: Invoice, s: BillingSettings, stripe: StripeKeyState): PublicInvoice {
  const state = inv.status === 'void' ? 'void' : inv.status === 'paid' || inv.balance <= 0 ? 'paid' : 'open'
  return {
    business: { name: s.businessName, address: s.address, phone: s.phone, email: s.replyTo || s.email },
    number: inv.number ?? '',
    issueDate: inv.issueDate, dueDate: inv.dueDate, period: inv.period,
    billToName: inv.billTo.name,
    serviceAddress: inv.serviceAddress,
    lines: inv.lines.map((l) => ({ date: l.date, description: l.description, detail: l.detail, quantity: l.quantity, unitPrice: l.unitPrice, exempt: l.tax === 'exempt' })),
    discounts: inv.discounts,
    hst: inv.hst,
    subtotal: inv.subtotal, hstAmount: inv.hstAmount, total: inv.total,
    creditNoteTotal: inv.creditNoteTotal ?? 0, paid: inv.paid, balance: state === 'open' ? inv.balance : 0,
    state,
    note: inv.note,
    etransfer: { email: s.etransferEmail, autoDeposit: s.etransferAutoDeposit },
    card: state === 'open' && s.cardPaymentsEnabled !== false && stripe === 'test' && inv.balance >= MIN_CARD_PAYMENT,
    cardTest: stripe === 'test',
  }
}

/** A checkout page that can be reused instead of making a new one (same amount, not about to expire). */
export function reusableCheckout(c: Invoice['checkout'], balance: Cents, nowMs = Date.now()): boolean {
  return !!c && c.amount === balance && c.expiresAt * 1000 > nowMs + 5 * 60_000
}

// ---- Payments entered by hand (Stage 7) ----

export const MANUAL_METHODS: { value: ManualMethod; label: string }[] = [
  { value: 'etransfer', label: 'Interac e-Transfer' },
  { value: 'cash', label: 'Cash' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
]

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  card: 'Card', etransfer: 'e-Transfer', cash: 'Cash', cheque: 'Cheque', other: 'Other', credit: 'Account credit',
}

export class PaymentInputError extends Error {}

export interface ManualPayment { amount: Cents; method: ManualMethod; date: string; notes?: string; requestId: string; sendReceipt: boolean }

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/

/**
 * Checks a payment typed in by an admin. requestId comes from the form, so pressing Save twice (or a retry after
 * a dropped connection) records the payment only once.
 */
export function validateManualPayment(d: unknown, today: string): ManualPayment {
  const r = (d ?? {}) as Record<string, unknown>
  if (typeof r.requestId !== 'string' || !REQUEST_ID.test(r.requestId)) throw new PaymentInputError('Reload the page and try again.')
  if (typeof r.amount !== 'number' || !Number.isSafeInteger(r.amount) || r.amount <= 0) throw new PaymentInputError('Enter an amount above $0.')
  const amount = assertCents(r.amount)
  if (amount > 10_000_000) throw new PaymentInputError('That amount looks too large. Check it and try again.')
  if (!MANUAL_METHODS.some((m) => m.value === r.method)) throw new PaymentInputError('Pick how it was paid.')
  if (typeof r.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || Number.isNaN(Date.parse(r.date))) throw new PaymentInputError('Enter the date it was paid.')
  if (r.date > today) throw new PaymentInputError('The payment date can\'t be in the future.')
  if (r.date < '2020-01-01') throw new PaymentInputError('Check the payment date.')
  const notes = typeof r.notes === 'string' ? r.notes.trim() : ''
  if (notes.length > 300) throw new PaymentInputError('Keep the note under 300 characters.')
  return { amount, method: r.method as ManualMethod, date: r.date, requestId: r.requestId, sendReceipt: r.sendReceipt === true, ...(notes ? { notes } : {}) }
}

/** How much account credit can go on an invoice: as much as is owing, up to what the customer has. */
export const creditToApply = (balance: Cents, creditBalance: Cents) => Math.max(0, Math.min(balance, creditBalance))

/** One line for the invoice history, e.g. "Paid $50.00 by e-Transfer". */
export const paymentLogLine = (amount: Cents, method: PaymentMethod) =>
  method === 'credit' ? `${formatCAD(amount)} of account credit used` : `Paid ${formatCAD(amount)} by ${METHOD_LABEL[method]}`
