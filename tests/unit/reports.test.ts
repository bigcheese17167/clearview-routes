import { describe, expect, it } from 'vitest'
import type { CreditNote, Invoice, InvoiceLine, Payment, ServiceRecord } from '../../shared/billingTypes'
import {
  byCustomer, byService, invoicesCsv, monthly, outstanding, paymentKind, paymentsCsv, serviceName, summarize, summaryCsv, toCsv, unbilled, yearly,
} from '../../shared/reports'

const line = (description: string, unitPrice: number, extra: Partial<InvoiceLine> = {}): InvoiceLine => ({ description, quantity: 1, unitPrice, tax: 'taxable', ...extra })
const inv = (id: string, o: Partial<Invoice> = {}): Invoice & { id: string } => ({
  id, number: `CV-2027-${id}`, customerId: 'c1', billTo: { name: 'Ann Lee', emails: [] }, serviceAddress: '1 Main St',
  issueDate: '2027-09-30', dueDate: '2027-10-15', lines: [line('Weekly mowing', 5000), line('Weekly mowing', 5000)], discounts: [], credits: [],
  hst: { enabled: true, rateBp: 1300 }, subtotal: 10000, discountTotal: 0, hstAmount: 1300, total: 11300, paid: 0, balance: 11300,
  status: 'sent', source: 'monthly', recordIds: [], prepaidUsed: 0, creditNoteTotal: 0, ...o,
})
const pay = (o: Partial<Payment>): Payment => ({ invoiceId: '1', customerId: 'c1', amount: 1000, method: 'etransfer', date: '2027-10-05', recordedBy: 'liam', ...o })
const SEPT = { from: '2027-09-01', to: '2027-09-30' }
const OCT = { from: '2027-10-01', to: '2027-10-31' }
const YEAR = { from: '2027-01-01', to: '2027-12-31' }

describe('invoiced revenue', () => {
  it('counts issued invoices by issue date, before HST and after discounts; drafts and void invoices never count', () => {
    const invoices = [
      inv('1'),
      inv('2', { subtotal: 26000, discountTotal: 1000, hstAmount: 3250, total: 28250, balance: 28250 }),
      inv('3', { status: 'draft', issueDate: undefined }),
      inv('4', { status: 'void' }),
      inv('5', { issueDate: '2027-10-01' }),
    ]
    const s = summarize(invoices, [], [], SEPT)
    expect(s.invoiceCount).toBe(2)
    expect(s.revenue).toBe(10000 + 25000)
    expect(s.discounts).toBe(1000)
    expect(s.hstCharged).toBe(1300 + 3250)
    expect(s.invoiced).toBe(11300 + 28250)
  })
  it('credit notes come off revenue and HST in the month they are issued, unless their invoice was voided', () => {
    const cn = (invoiceId: string): CreditNote => ({ number: 'CN-1', invoiceId, invoiceNumber: 'x', customerId: 'c1', date: '2027-10-03', amount: 1130, hstAmount: 130, reason: 'r', createdBy: 'liam' })
    const invoices = [inv('1'), inv('9', { status: 'void' })]
    const s = summarize(invoices, [], [cn('1'), cn('9')], OCT)
    expect(s.creditNotes).toBe(1130)
    expect(s.netRevenue).toBe(-1000)
    expect(s.hstCollected).toBe(-130)
    expect(summarize(invoices, [], [cn('1')], YEAR)).toMatchObject({ netRevenue: 9000, hstCollected: 1170 })
  })
  it('can be narrowed to one customer', () => {
    const invoices = [inv('1'), inv('2', { customerId: 'c2' })]
    expect(summarize(invoices, [], [], SEPT, 'c2').invoiceCount).toBe(1)
  })
})

describe('payments received', () => {
  const payments = [
    pay({ amount: 11300, method: 'card', stripe: { fee: 358, net: 10942 } }),
    pay({ amount: 5000, method: 'cash' }),
    pay({ amount: 2000, method: 'etransfer', reversed: { by: 'liam', at: 'x', reason: 'typo', paymentId: 'r' } }),
    pay({ amount: -2000, method: 'etransfer', reverses: 'p3' }),
    pay({ amount: 3000, method: 'credit' }),
    pay({ amount: -1300, method: 'card', stripe: {} }),
    pay({ amount: 9999, method: 'card', stripe: { test: true, fee: 300 } }),
    pay({ amount: 7000, date: '2027-11-02' }),
  ]
  it('counts real money only: account credit, mistakes and their undo, and Stripe test payments are left out', () => {
    expect(payments.map(paymentKind)).toEqual(['received', 'received', 'reversed', 'reversal', 'credit', 'refund', 'test', 'received'])
    const s = summarize([], payments, [], OCT)
    expect(s.received).toBe(16300)
    expect(s.refunds).toBe(1300)
    expect(s.netReceived).toBe(15000)
    expect(s.fees).toBe(358)
    expect(s.cardReceived).toBe(11300)
    expect(s.cardNet).toBe(10942)
    expect(s.byMethod).toEqual({ card: 10000, cash: 5000 })
    expect(s.creditUsed).toBe(3000)
    expect(s.testLeftOut).toEqual({ count: 1, amount: 9999 })
  })
  it('monthly and yearly totals keep invoiced revenue and money received apart', () => {
    const m = monthly([inv('1')], payments, [], 2027)
    expect(m).toHaveLength(12)
    expect(m[8]).toEqual({ month: '2027-09', revenue: 10000, received: 0 })
    expect(m[9]).toEqual({ month: '2027-10', revenue: 0, received: 15000 })
    expect(m[10].received).toBe(7000)
    expect(yearly([inv('1'), inv('2', { issueDate: '2026-11-30' })], payments, [])).toEqual([
      { year: 2026, revenue: 10000, received: 0 }, { year: 2027, revenue: 10000, received: 22000 },
    ])
  })
})

describe('owing and unbilled', () => {
  it('outstanding counts issued invoices with a balance; overdue ones are past their due date', () => {
    const invoices = [inv('1'), inv('2', { dueDate: '2027-10-30', balance: 500, status: 'partial' }), inv('3', { status: 'paid', balance: 0 }), inv('4', { status: 'draft', issueDate: undefined })]
    expect(outstanding(invoices, '2027-10-20')).toEqual({ count: 2, amount: 11800, overdueCount: 1, overdueAmount: 11300 })
  })
  it('unbilled visits add up their price and priced extras, and count the ones still needing a price', () => {
    const rec = (o: Partial<ServiceRecord>): ServiceRecord => ({ customerId: 'c1', customerName: 'Ann', jobId: 'j', date: '2027-10-01', address: 'a', kind: 'regular', serviceId: 's', description: 'Weekly mowing', price: 5000, extras: [], tax: 'taxable', status: 'unbilled', ...o })
    const r = unbilled([
      rec({ extras: [{ description: 'Bagging', amount: 1000, tax: 'taxable' }, { description: 'Other', amount: null, tax: 'taxable' }] }),
      rec({ status: 'needs-price', price: null }),
      rec({ status: 'invoiced' }), rec({ status: 'cancelled' }),
    ])
    expect(r).toEqual({ count: 2, amount: 6000, needsPrice: 1 })
  })
})

describe('revenue by service and by customer', () => {
  it('groups lines by service, strips the month off contract fees, groups extras and skips included visits', () => {
    expect(serviceName({ description: 'Monthly lawn service, May 2027' })).toBe('Monthly lawn service')
    expect(serviceName({ description: 'Bagging', detail: 'Extra work', serviceRecordId: 'j1' })).toBe('Extra work')
    const invoices = [
      inv('1'),
      inv('2', { lines: [line('Monthly lawn service, September 2027', 18000), line('Weekly mowing', 0, { detail: 'Included' }), line('Bagging', 1500, { detail: 'Extra work', serviceRecordId: 'j' }), line('Fall aeration', 6000, { quantity: 2 })] }),
      inv('3', { status: 'void' }),
    ]
    expect(byService(invoices, SEPT)).toEqual([
      { service: 'Monthly lawn service', amount: 18000, count: 1 },
      { service: 'Fall aeration', amount: 12000, count: 1 },
      { service: 'Weekly mowing', amount: 10000, count: 2 },
      { service: 'Extra work', amount: 1500, count: 1 },
    ])
  })
  it('per customer: revenue in the range, money received in the range, and what they owe now', () => {
    const invoices = [inv('1'), inv('2', { customerId: 'c2', billTo: { name: 'Bob', emails: [] }, issueDate: '2027-08-31', balance: 2000, status: 'partial' })]
    const rows = byCustomer(invoices, [pay({ customerId: 'c2', amount: 9300, date: '2027-09-10' })], [], SEPT)
    expect(rows).toEqual([
      { customerId: 'c1', name: 'Ann Lee', invoices: 1, revenue: 10000, hst: 1300, invoiced: 11300, received: 0, balance: 11300 },
      { customerId: 'c2', name: 'Bob', invoices: 0, revenue: 0, hst: 0, invoiced: 0, received: 9300, balance: 2000 },
    ])
  })
})

describe('CSV exports', () => {
  it('quotes commas and quotes, and stops text from running as a spreadsheet formula', () => {
    expect(toCsv([['a,b', 'say "hi"', '=SUM(A1)', '-12.50', -5, '@x']])).toBe('"a,b","say ""hi""",\'=SUM(A1),-12.50,-5,\'@x')
  })
  it('invoice and payment exports use dollars with two decimals', () => {
    const csv = invoicesCsv([inv('1')]).split('\r\n')
    expect(csv[0]).toMatch(/^Invoice,Issue date/)
    expect(csv[1]).toBe('CV-2027-1,2027-09-30,2027-10-15,Ann Lee,Sent,100.00,0.00,100.00,13.00,113.00,0.00,0.00,113.00')
    const p = paymentsCsv([pay({ amount: 11300, method: 'card', stripe: { fee: 358, paymentIntentId: 'pi_1' } })], () => 'CV-2027-1', () => 'Ann Lee').split('\r\n')
    expect(p[1]).toBe('2027-10-05,CV-2027-1,Ann Lee,card,Received,113.00,3.58,109.42,,pi_1,')
  })
  it('the summary lists revenue, HST and payments for the dates', () => {
    const csv = summaryCsv(summarize([inv('1')], [pay({ amount: 11300 })], [], YEAR), YEAR)
    expect(csv).toContain('Net revenue before HST,100.00')
    expect(csv).toContain('HST collected (net),13.00')
    expect(csv).toContain('Net received,113.00')
    expect(csv).toContain('  Interac e-Transfer,113.00')
  })
})
