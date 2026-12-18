import { describe, expect, it } from 'vitest'
import { applyPayment, payUrl, publicInvoice, reusableCheckout, stripeKeyState } from '../../shared/payments'
import { renderInvoiceEmail, renderReceiptEmail } from '../../shared/emails'
import { DEFAULT_BILLING_SETTINGS } from '../../shared/billingSettings'
import type { Invoice } from '../../shared/billingTypes'

const s = DEFAULT_BILLING_SETTINGS
const base = { total: 10000, paid: 0, creditNoteTotal: 0, status: 'sent' as const, email: undefined }

describe('payments on an invoice', () => {
  it('a full payment marks it paid; part of it marks it partly paid', () => {
    expect(applyPayment(base, 10000)).toEqual({ paid: 10000, balance: 0, status: 'paid', toCredit: 0 })
    expect(applyPayment(base, 4000)).toEqual({ paid: 4000, balance: 6000, status: 'partial', toCredit: 0 })
  })
  it('credit notes count toward what is owed', () => {
    expect(applyPayment({ ...base, creditNoteTotal: 2500 }, 7500)).toMatchObject({ balance: 0, status: 'paid', toCredit: 0 })
  })
  it('paying too much puts the extra on account credit, and a refund takes it back first from the invoice then credit', () => {
    const over = applyPayment(base, 12000)
    expect(over).toEqual({ paid: 10000, balance: 0, status: 'paid', toCredit: 2000 })
    expect(applyPayment({ ...base, paid: 10000, status: 'paid' }, -12000)).toEqual({ paid: 0, balance: 10000, status: 'approved', toCredit: -2000 })
  })
  it('a partial refund reopens the balance; a full refund goes back to sent if it was emailed', () => {
    const emailed = { ...base, paid: 10000, status: 'paid' as const, email: { state: 'delivered' as const, to: [], attempt: 1 } }
    expect(applyPayment(emailed, -3000)).toEqual({ paid: 7000, balance: 3000, status: 'partial', toCredit: 0 })
    expect(applyPayment(emailed, -10000)).toMatchObject({ paid: 0, status: 'sent' })
  })
  it('money paid on a void invoice goes to account credit', () => {
    expect(applyPayment({ ...base, status: 'void' }, 5000)).toEqual({ paid: 0, balance: 0, status: 'void', toCredit: 5000 })
  })
})

describe('customer page', () => {
  it('only Stripe test keys are used; live keys are refused until approved', () => {
    expect(stripeKeyState('')).toBe('not-set')
    expect(stripeKeyState('sk_test_abc')).toBe('test')
    expect(stripeKeyState('rk_test_abc')).toBe('test')
    expect(stripeKeyState('sk_live_abc')).toBe('live-refused')
  })
  it('builds the link from the app address', () => {
    expect(payUrl('https://app.example.com/', 'abc')).toBe('https://app.example.com/i/abc')
    expect(payUrl('', 'abc')).toBe('https://clearview-routes.web.app/i/abc')
  })
  const inv: Invoice = {
    number: 'CV-2027-0001', customerId: 'c1', billTo: { name: 'Pat', emails: ['pat@example.com'] }, serviceAddress: '1 Main St',
    lines: [{ description: 'Mowing', quantity: 1, unitPrice: 5000, tax: 'taxable' }], discounts: [], credits: [], hst: { enabled: false, rateBp: 1300 },
    subtotal: 5000, hstAmount: 0, total: 5000, paid: 0, balance: 5000, status: 'sent', source: 'monthly', recordIds: ['r1'],
    discountTotal: 0, prepaidUsed: 0, creditNoteTotal: 0, payToken: 'secret', issuedBy: 'owner@example.com',
  }
  it('shows nothing private and offers card payment only when it can work', () => {
    const v = publicInvoice(inv, s, 'test')
    expect(JSON.stringify(v)).not.toMatch(/pat@example.com|c1|secret|owner@/)
    expect(v).toMatchObject({ state: 'open', balance: 5000, card: true, cardTest: true })
    expect(publicInvoice(inv, s, 'not-set').card).toBe(false)
    expect(publicInvoice(inv, s, 'live-refused').card).toBe(false)
    expect(publicInvoice(inv, { ...s, cardPaymentsEnabled: false }, 'test').card).toBe(false)
    expect(publicInvoice({ ...inv, balance: 40 }, s, 'test').card).toBe(false)
    expect(publicInvoice({ ...inv, status: 'paid', balance: 0, paid: 5000 }, s, 'test')).toMatchObject({ state: 'paid', card: false })
    expect(publicInvoice({ ...inv, status: 'void', balance: 0 }, s, 'test')).toMatchObject({ state: 'void', balance: 0, card: false })
  })
  it('reuses an open checkout only for the same amount and not close to expiring', () => {
    const now = 1_800_000_000_000
    const c = { sessionId: 'cs', url: 'u', amount: 5000, expiresAt: now / 1000 + 3600 }
    expect(reusableCheckout(c, 5000, now)).toBe(true)
    expect(reusableCheckout(c, 4000, now)).toBe(false)
    expect(reusableCheckout({ ...c, expiresAt: now / 1000 + 60 }, 5000, now)).toBe(false)
    expect(reusableCheckout(undefined, 5000, now)).toBe(false)
  })
})

describe('emails with the pay link', () => {
  const inv = { number: 'CV-2027-0004', billTo: { name: 'Pat Jones', emails: ['pat@example.com'] }, total: 9000, balance: 9000, issueDate: '2027-06-01', dueDate: '2027-06-16' }
  it('the invoice email has the link and a button', () => {
    const r = renderInvoiceEmail(inv, s, [], { url: 'https://x.test/i/abc', card: true })
    expect(r.text).toContain('Pay by credit or debit card, or view your invoice, online: https://x.test/i/abc')
    expect(r.html).toContain('href="https://x.test/i/abc"')
    expect(r.html).toContain('View and pay online')
    expect(r.text).toContain('e-Transfer')
  })
  it('the receipt thanks the customer and shows what is still owing', () => {
    const r = renderReceiptEmail({ ...inv, balance: 0 }, 9000, '2027-06-05', { ...s, emailTestMode: false }, ['pat@example.com'], 'https://x.test/i/abc')
    expect(r.subject).toBe('Payment received for invoice CV-2027-0004, thank you')
    expect(r.text).toContain('Hi Pat,')
    expect(r.text).toContain('$90.00 by card on June 5, 2027')
    expect(r.text).toContain('Still owing: $0.00')
    expect(renderReceiptEmail(inv, 9000, '2027-06-05', s, ['pat@example.com']).subject).toMatch(/^\[TEST for pat@example.com\]/)
  })
})
