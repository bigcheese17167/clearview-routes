// Stage 6: the customer's invoice page and card payments. Pure functions shared by the server and the browser.
import type { BillingSettings, Invoice, InvoiceStatus } from './billingTypes'
import type { Cents } from './money'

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
 * keeps its status and zero balance, so anything paid on it becomes credit.
 */
export function applyPayment(inv: Pick<Invoice, 'total' | 'paid' | 'creditNoteTotal' | 'status' | 'email'>, amount: Cents): PaymentResult {
  const due = inv.status === 'void' ? inv.paid : inv.total - (inv.creditNoteTotal ?? 0)
  const paid = Math.min(Math.max(due, inv.paid), Math.max(0, inv.paid + amount))
  const toCredit = amount - (paid - inv.paid)
  if (inv.status === 'void') return { paid, balance: 0, status: 'void', toCredit }
  const balance = Math.max(0, due - paid)
  let status: InvoiceStatus
  if (balance === 0) status = 'paid'
  else if (paid > 0) status = 'partial'
  else status = inv.status === 'overdue' ? 'overdue' : inv.email ? 'sent' : 'approved'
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
