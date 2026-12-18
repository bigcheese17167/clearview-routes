// Financial reports: pure sums over invoices, payments, credit notes and unbilled visits.
// Shared by the Overview and Reports pages and the tests. All money is whole cents.
//
// Two kinds of numbers, kept apart on purpose:
// - Invoiced revenue: what was billed, by the invoice's issue date (before HST, after discounts, less credit notes).
// - Payments received: money that actually came in, by the payment date.
// Account credit used on an invoice (method 'credit') is not money received, a payment entered by mistake and its
// undo cancel out and are both left out, and Stripe test-mode payments are fake money and are left out too.
import type { CreditNote, Invoice, InvoiceLine, InvoiceStatus, Payment, PaymentMethod, ServiceRecord } from './billingTypes'
import { lineAmount } from './invoiceMath'
import { sum, type Cents } from './money'
import { isPastDue } from './reminders'

export interface Range { from: string; to: string } // yyyy-mm-dd, both days included

/** Issued (numbered) invoices that still count. Drafts were never sent; void ones never happened. */
export const ISSUED_STATUSES: InvoiceStatus[] = ['approved', 'sent', 'partial', 'paid', 'overdue']
export const isIssued = (i: Pick<Invoice, 'status' | 'issueDate'>) => ISSUED_STATUSES.includes(i.status) && !!i.issueDate

export const inRange = (date: string | undefined, r: Range) => !!date && date >= r.from && date <= r.to

export type PaymentKind = 'received' | 'refund' | 'credit' | 'reversed' | 'reversal' | 'test'

/** How a payment counts in the reports. Only 'received' and 'refund' are real money. */
export function paymentKind(p: Pick<Payment, 'method' | 'amount' | 'reversed' | 'reverses' | 'stripe'>): PaymentKind {
  if (p.method === 'credit') return 'credit'
  if (p.reverses) return 'reversal'
  if (p.reversed) return 'reversed'
  if (p.stripe?.test) return 'test'
  return p.amount < 0 ? 'refund' : 'received'
}

export const isRealMoney = (p: Parameters<typeof paymentKind>[0]) => {
  const k = paymentKind(p)
  return k === 'received' || k === 'refund'
}

/** Invoice revenue before HST: lines less discounts. */
export const invoiceRevenue = (i: Pick<Invoice, 'subtotal' | 'discountTotal'>) => i.subtotal - (i.discountTotal ?? 0)

type WithIdOpt<T> = T & { id?: string }

export interface Summary {
  invoiceCount: number
  invoiced: Cents // invoice totals including HST
  discounts: Cents
  revenue: Cents // before HST, after discounts, before credit notes
  hstCharged: Cents
  creditNotes: Cents // credit notes issued, HST included
  creditNoteHst: Cents
  netRevenue: Cents // revenue less credit notes (before HST)
  hstCollected: Cents // HST on invoices less HST given back on credit notes
  received: Cents // money in (gross)
  refunds: Cents // money given back, as a positive number
  netReceived: Cents
  fees: Cents // Stripe processing fees
  cardReceived: Cents
  cardNet: Cents // card payments after Stripe's fees
  byMethod: Partial<Record<PaymentMethod, Cents>> // money received (gross) by method
  creditUsed: Cents // account credit used on invoices (not money received)
  testLeftOut: { count: number; amount: Cents }
}

/**
 * Totals for a date range. Credit notes on invoices that are no longer issued are ignored, matching the invoice.
 * customerId narrows everything to one customer.
 */
export function summarize(invoices: WithIdOpt<Invoice>[], payments: Payment[], notes: CreditNote[], r: Range, customerId?: string): Summary {
  const mine = <T extends { customerId: string }>(x: T) => !customerId || x.customerId === customerId
  const issuedIds = new Set(invoices.filter(isIssued).map((i) => i.id).filter(Boolean) as string[])
  const inv = invoices.filter((i) => isIssued(i) && mine(i) && inRange(i.issueDate, r))
  const cns = notes.filter((n) => mine(n) && inRange(n.date, r) && (!invoices.some((i) => i.id) || issuedIds.has(n.invoiceId)))
  const pays = payments.filter((p) => mine(p) && inRange(p.date, r))
  const real = pays.filter(isRealMoney)
  const received = sum(real.filter((p) => p.amount > 0).map((p) => p.amount))
  const refunds = -sum(real.filter((p) => p.amount < 0).map((p) => p.amount))
  const card = real.filter((p) => p.method === 'card' && p.amount > 0)
  const fees = sum(card.map((p) => p.stripe?.fee ?? 0))
  const byMethod: Summary['byMethod'] = {}
  for (const p of real.filter((x) => x.amount > 0)) byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amount
  const tests = pays.filter((p) => paymentKind(p) === 'test')
  const revenue = sum(inv.map(invoiceRevenue))
  const hstCharged = sum(inv.map((i) => i.hstAmount))
  const creditNotes = sum(cns.map((n) => n.amount))
  const creditNoteHst = sum(cns.map((n) => n.hstAmount))
  const cardReceived = sum(card.map((p) => p.amount))
  return {
    invoiceCount: inv.length,
    invoiced: sum(inv.map((i) => i.total)),
    discounts: sum(inv.map((i) => i.discountTotal ?? 0)),
    revenue,
    hstCharged,
    creditNotes,
    creditNoteHst,
    netRevenue: revenue - (creditNotes - creditNoteHst),
    hstCollected: hstCharged - creditNoteHst,
    received,
    refunds,
    netReceived: received - refunds,
    fees,
    cardReceived,
    cardNet: cardReceived - fees,
    byMethod,
    creditUsed: sum(pays.filter((p) => paymentKind(p) === 'credit').map((p) => p.amount)),
    testLeftOut: { count: tests.length, amount: sum(tests.map((p) => p.amount)) },
  }
}

/** What's owed right now on issued invoices, and how much of it is past due. */
export function outstanding(invoices: Invoice[], today: string, customerId?: string) {
  const open = invoices.filter((i) => isIssued(i) && i.balance > 0 && (!customerId || i.customerId === customerId))
  const late = open.filter((i) => isPastDue(i, today))
  return { count: open.length, amount: sum(open.map((i) => i.balance)), overdueCount: late.length, overdueAmount: sum(late.map((i) => i.balance)) }
}

/** Completed visits not on an issued invoice yet. Visits still waiting for a price count toward needsPrice. */
export function unbilled(records: ServiceRecord[], customerId?: string) {
  const open = records.filter((r) => (r.status === 'unbilled' || r.status === 'needs-price') && (!customerId || r.customerId === customerId))
  const value = (r: ServiceRecord) => (r.price ?? 0) + sum(r.extras.map((e) => e.amount ?? 0))
  return { count: open.length, amount: sum(open.map(value)), needsPrice: open.filter((r) => r.status === 'needs-price').length }
}

export interface MonthTotals { month: string; revenue: Cents; received: Cents }

/** Net revenue and money received for each month of a year (12 entries, yyyy-mm). */
export function monthly(invoices: WithIdOpt<Invoice>[], payments: Payment[], notes: CreditNote[], year: number, customerId?: string): MonthTotals[] {
  return Array.from({ length: 12 }, (_, m) => {
    const month = `${year}-${String(m + 1).padStart(2, '0')}`
    const s = summarize(invoices, payments, notes, { from: `${month}-01`, to: `${month}-31` }, customerId)
    return { month, revenue: s.netRevenue, received: s.netReceived }
  })
}

/** Net revenue and money received per year, oldest first, for every year that has any activity. */
export function yearly(invoices: WithIdOpt<Invoice>[], payments: Payment[], notes: CreditNote[], customerId?: string): { year: number; revenue: Cents; received: Cents }[] {
  const years = new Set<number>()
  for (const i of invoices) if (isIssued(i)) years.add(Number(i.issueDate!.slice(0, 4)))
  for (const p of payments) if (isRealMoney(p)) years.add(Number(p.date.slice(0, 4)))
  return [...years].sort().map((year) => {
    const s = summarize(invoices, payments, notes, { from: `${year}-01-01`, to: `${year}-12-31` }, customerId)
    return { year, revenue: s.netRevenue, received: s.netReceived }
  })
}

/** "Monthly lawn service, May 2027" -> "Monthly lawn service"; extras are grouped together. */
export function serviceName(l: Pick<InvoiceLine, 'description' | 'detail' | 'serviceRecordId'>): string {
  if (l.detail === 'Extra work' && l.serviceRecordId) return 'Extra work'
  return l.description.trim().replace(/,\s+[A-Z][a-z]+ \d{4}$/, '') || 'Other'
}

/** Revenue by service on invoices issued in the range, before discounts and HST. Biggest first. */
export function byService(invoices: Invoice[], r: Range, customerId?: string): { service: string; amount: Cents; count: number }[] {
  const m = new Map<string, { amount: Cents; count: number }>()
  for (const i of invoices) {
    if (!isIssued(i) || !inRange(i.issueDate, r) || (customerId && i.customerId !== customerId)) continue
    for (const l of i.lines) {
      const amount = lineAmount({ quantity: l.quantity, unitPrice: l.unitPrice, taxable: false })
      if (amount === 0) continue // visits included in a monthly or seasonal fee
      const k = serviceName(l)
      const cur = m.get(k) ?? { amount: 0, count: 0 }
      m.set(k, { amount: cur.amount + amount, count: cur.count + 1 })
    }
  }
  return [...m].map(([service, v]) => ({ service, ...v })).sort((a, b) => b.amount - a.amount || a.service.localeCompare(b.service))
}

export interface CustomerTotals { customerId: string; name: string; invoices: number; revenue: Cents; hst: Cents; invoiced: Cents; received: Cents; balance: Cents }

/** Per customer: revenue and HST billed in the range, money received in the range, and what they owe now. */
export function byCustomer(invoices: WithIdOpt<Invoice>[], payments: Payment[], notes: CreditNote[], r: Range): CustomerTotals[] {
  const names = new Map<string, string>()
  const ids = new Set<string>()
  for (const i of invoices) if (isIssued(i)) { names.set(i.customerId, i.billTo.name); if (inRange(i.issueDate, r) || i.balance > 0) ids.add(i.customerId) }
  for (const p of payments) if (isRealMoney(p) && inRange(p.date, r)) ids.add(p.customerId)
  return [...ids].map((id) => {
    const s = summarize(invoices, payments, notes, r, id)
    const bal = sum(invoices.filter((i) => isIssued(i) && i.customerId === id).map((i) => Math.max(0, i.balance)))
    return { customerId: id, name: names.get(id) ?? id, invoices: s.invoiceCount, revenue: s.netRevenue, hst: s.hstCollected, invoiced: s.invoiced - s.creditNotes, received: s.netReceived, balance: bal }
  }).sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name))
}

// CSV for the accountant: plain numbers in dollars with two decimals, dates yyyy-mm-dd.

export const dollars = (c: Cents) => (c / 100).toFixed(2)

const cell = (v: unknown) => {
  const s = String(v ?? '')
  // A leading = + - @ would be run as a formula by Excel; amounts are plain numbers so only text gets the guard.
  const safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(cell).join(',')).join('\r\n')

export const KIND_LABEL: Record<PaymentKind, string> = {
  received: 'Received', refund: 'Refund', credit: 'Account credit used (not money received)', reversed: 'Undone (entered by mistake)',
  reversal: 'Undo of a mistaken entry', test: 'Stripe test payment (not real money)',
}

const STATUS_TEXT: Record<InvoiceStatus, string> = { draft: 'Draft', approved: 'Issued', sent: 'Sent', partial: 'Partly paid', paid: 'Paid', overdue: 'Overdue', void: 'Void' }

export function invoicesCsv(invoices: Invoice[]): string {
  return toCsv([
    ['Invoice', 'Issue date', 'Due date', 'Customer', 'Status', 'Subtotal', 'Discounts', 'Revenue before HST', 'HST', 'Total', 'Credit notes', 'Paid', 'Balance'],
    ...invoices.map((i) => [i.number ?? '', i.issueDate ?? '', i.dueDate ?? '', i.billTo.name, STATUS_TEXT[i.status], dollars(i.subtotal), dollars(i.discountTotal ?? 0),
      dollars(invoiceRevenue(i)), dollars(i.hstAmount), dollars(i.total), dollars(i.creditNoteTotal ?? 0), dollars(i.paid), dollars(i.balance)]),
  ])
}

export function paymentsCsv(payments: Payment[], invoiceNumber: (id: string) => string, customerName: (id: string) => string): string {
  return toCsv([
    ['Date', 'Invoice', 'Customer', 'Method', 'Counts as', 'Amount', 'Stripe fee', 'Net after fee', 'To account credit', 'Stripe payment', 'Notes'],
    ...payments.map((p) => {
      const fee = p.method === 'card' && p.amount > 0 ? p.stripe?.fee ?? null : null
      return [p.date, invoiceNumber(p.invoiceId), customerName(p.customerId), p.method, KIND_LABEL[paymentKind(p)], dollars(p.amount),
        fee == null ? '' : dollars(fee), fee == null ? '' : dollars(p.amount - fee), p.toCredit ? dollars(p.toCredit) : '', p.stripe?.paymentIntentId ?? '', p.notes ?? '']
    }),
  ])
}

export function creditNotesCsv(notes: CreditNote[], customerName: (id: string) => string): string {
  return toCsv([
    ['Credit note', 'Date', 'Invoice', 'Customer', 'Amount', 'HST part', 'Before HST', 'Reason'],
    ...notes.map((n) => [n.number, n.date, n.invoiceNumber, customerName(n.customerId), dollars(n.amount), dollars(n.hstAmount), dollars(n.amount - n.hstAmount), n.reason]),
  ])
}

export const customersCsv = (rows: CustomerTotals[]) => toCsv([
  ['Customer', 'Invoices', 'Revenue before HST', 'HST', 'Invoiced incl. HST', 'Payments received', 'Owing now'],
  ...rows.map((c) => [c.name, c.invoices, dollars(c.revenue), dollars(c.hst), dollars(c.invoiced), dollars(c.received), dollars(c.balance)]),
])

export const servicesCsv = (rows: ReturnType<typeof byService>) => toCsv([
  ['Service', 'Lines', 'Amount before discounts and HST'],
  ...rows.map((s) => [s.service, s.count, dollars(s.amount)]),
])

export function summaryCsv(s: Summary, r: Range): string {
  const METHOD: Record<PaymentMethod, string> = { card: 'Card (Stripe)', etransfer: 'Interac e-Transfer', cash: 'Cash', cheque: 'Cheque', other: 'Other', credit: 'Account credit' }
  return toCsv([
    ['ClearView Lawns summary', `${r.from} to ${r.to}`],
    [],
    ['Invoiced (by issue date)', ''],
    ['Invoices issued', s.invoiceCount],
    ['Revenue before discounts and HST', dollars(s.revenue + s.discounts)],
    ['Discounts', dollars(s.discounts)],
    ['Credit notes before HST', dollars(s.creditNotes - s.creditNoteHst)],
    ['Net revenue before HST', dollars(s.netRevenue)],
    ['HST charged', dollars(s.hstCharged)],
    ['HST on credit notes', dollars(s.creditNoteHst)],
    ['HST collected (net)', dollars(s.hstCollected)],
    [],
    ['Payments (by payment date)', ''],
    ['Money received (gross)', dollars(s.received)],
    ['Refunds', dollars(s.refunds)],
    ['Net received', dollars(s.netReceived)],
    ...Object.entries(s.byMethod).map(([m, c]) => [`  ${METHOD[m as PaymentMethod]}`, dollars(c ?? 0)]),
    ['Stripe processing fees', dollars(s.fees)],
    ['Card payments after fees', dollars(s.cardNet)],
    ['Account credit used on invoices (not money received)', dollars(s.creditUsed)],
  ])
}
