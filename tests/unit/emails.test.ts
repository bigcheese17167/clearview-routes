import { describe, expect, it } from 'vitest'
import { applyEmailEvent, fillTemplate, recipients, renderInvoiceEmail } from '../../shared/emails'
import { DEFAULT_BILLING_SETTINGS } from '../../shared/billingSettings'
import type { InvoiceEmail } from '../../shared/billingTypes'

const inv = {
  number: 'CV-2027-0004', billTo: { name: 'Pat <b>Jones</b>', emails: ['Pat@Example.com', 'pat@example.com', 'not an email'] },
  total: 9000, balance: 9000, issueDate: '2027-06-01', dueDate: '2027-06-16',
}
const s = DEFAULT_BILLING_SETTINGS

describe('invoice emails', () => {
  it('fills the placeholders', () => {
    expect(fillTemplate('{name}: {number} {total} due {due} – {business}', inv, s)).toBe('Pat: CV-2027-0004 $90.00 due June 16, 2027 – ClearView Lawns')
  })
  it('test mode (the default) sends to the business address and says who it was for', () => {
    const r = recipients(inv, s)
    expect(r).toEqual({ to: ['clearviewlawns519@gmail.com'], intended: ['pat@example.com'], test: true })
    expect(renderInvoiceEmail(inv, s, r.intended).subject).toBe('[TEST for pat@example.com] Invoice CV-2027-0004 from ClearView Lawns')
  })
  it('live mode sends to the customer’s valid addresses only', () => {
    expect(recipients(inv, { ...s, emailTestMode: false })).toMatchObject({ to: ['pat@example.com'], test: false })
  })
  it('escapes customer text in the HTML and includes how to pay', () => {
    const r = renderInvoiceEmail({ ...inv, billTo: { ...inv.billTo, name: '<script>x</script>' } }, { ...s, emailTestMode: false, invoiceEmailMessage: 'Hi {name}' })
    expect(r.html).not.toContain('<script>')
    expect(r.html).toContain('&lt;script&gt;')
    expect(r.text).toContain('e-Transfer to clearviewlawns519@gmail.com')
    expect(r.subject).toBe('Invoice CV-2027-0004 from ClearView Lawns')
  })
  it('delivery reports only move forward and only for the latest send', () => {
    const e: InvoiceEmail = { state: 'sent', to: ['a@b.co'], attempt: 1, messageId: 'm1' }
    const delivered = applyEmailEvent(e, 'm1', 'delivered')!
    expect(delivered.state).toBe('delivered')
    expect(applyEmailEvent(delivered, 'm1', 'sent')).toBeNull()
    expect(applyEmailEvent(delivered, 'm1', 'delayed')).toBeNull()
    expect(applyEmailEvent(delivered, 'm1', 'bounced', 'no such user')).toMatchObject({ state: 'bounced', error: 'no such user' })
    expect(applyEmailEvent(e, 'm0', 'bounced')).toBeNull()
    expect(applyEmailEvent(delivered, 'm1', 'failed')).toBeNull()
  })
})
