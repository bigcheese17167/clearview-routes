import { describe, expect, it } from 'vitest'
import { divRound, formatCAD, percentOf, toCents } from '../../shared/money'
import { formatInvoiceNumber, invoiceTotals, ONTARIO_HST_BP, paymentState } from '../../shared/invoiceMath'
import { addDays, daysBetween, formatLongDate, formatShortDate, previousMonth, todayInToronto } from '../../shared/dates'

const hst = { enabled: true, rateBp: ONTARIO_HST_BP }
const visit = (price: number, taxable = true) => ({ quantity: 1, unitPrice: price, taxable })

describe('toCents', () => {
  it('parses typed amounts exactly', () => {
    expect(toCents('50')).toBe(5000)
    expect(toCents('$1,234.5')).toBe(123450)
    expect(toCents('0.07')).toBe(7)
    expect(toCents('-10.00')).toBe(-1000)
    expect(toCents('.5')).toBe(50)
    expect(toCents(19.99)).toBe(1999)
  })
  it('rejects anything that is not an amount', () => {
    for (const bad of ['', 'abc', '1.234', '1.2.3', '$', '-']) expect(() => toCents(bad)).toThrow()
  })
})

describe('rounding', () => {
  it('rounds half a cent away from zero', () => {
    expect(divRound(5, 10)).toBe(1)
    expect(divRound(4, 10)).toBe(0)
    expect(divRound(-5, 10)).toBe(-1)
  })
  it('takes 13% to the nearest cent', () => {
    expect(percentOf(26000, 1300)).toBe(3380)
    expect(percentOf(4550, 1300)).toBe(592) // 591.5 rounds up
    expect(percentOf(4549, 1300)).toBe(591) // 591.37
  })
})

describe('formatting', () => {
  it('shows Canadian dollars', () => {
    expect(formatCAD(29380)).toBe('$293.80')
    expect(formatCAD(123456789)).toBe('$1,234,567.89')
    expect(formatCAD(-1000)).toMatch(/^-\$10\.00$/)
  })
  it('shows Canadian dates', () => {
    expect(formatLongDate('2026-10-01')).toBe('October 1, 2026')
    expect(formatShortDate('2026-09-04')).toBe('Sep 4')
  })
  it('numbers invoices by year', () => {
    expect(formatInvoiceNumber(2027, 1)).toBe('CV-2027-0001')
    expect(formatInvoiceNumber(2027, 12345)).toBe('CV-2027-12345')
  })
})

describe('invoiceTotals', () => {
  it('matches the September example from the brief', () => {
    const t = invoiceTotals({ lines: [visit(5000), visit(5000), visit(5000), visit(5000), visit(6000)], hst })
    expect(t).toMatchObject({ subtotal: 26000, hst: 3380, total: 29380, balance: 29380 })
    expect(paymentState(t)).toBe('unpaid')
  })
  it('leaves HST off when the business has no HST number', () => {
    const t = invoiceTotals({ lines: [visit(5000)], hst: { enabled: false, rateBp: ONTARIO_HST_BP } })
    expect(t).toMatchObject({ hst: 0, total: 5000 })
  })
  it('only taxes taxable lines', () => {
    const t = invoiceTotals({ lines: [visit(10000), visit(5000, false)], hst })
    expect(t).toMatchObject({ subtotal: 15000, taxableBase: 10000, hst: 1300, total: 16300 })
  })
  it('takes discounts off before tax, in proportion to the taxable part', () => {
    const t = invoiceTotals({ lines: [visit(10000), visit(10000, false)], discounts: [2000], hst })
    // $20 discount on a half-taxable invoice: $10 comes off the taxable part.
    expect(t).toMatchObject({ subtotal: 20000, discount: 2000, taxableBase: 9000, hst: 1170, total: 19170 })
  })
  it('applies credits and payments after tax', () => {
    const t = invoiceTotals({ lines: [visit(26000)], credits: [1000], payments: [10000], hst })
    expect(t).toMatchObject({ total: 29380, credit: 1000, paid: 10000, balance: 18380 })
    expect(paymentState(t)).toBe('partial')
  })
  it('shows a settled invoice as paid and an overpayment as negative balance', () => {
    expect(paymentState(invoiceTotals({ lines: [visit(5000)], payments: [5650], hst }))).toBe('paid')
    const over = invoiceTotals({ lines: [visit(5000)], payments: [5650, 5650], hst })
    expect(over.balance).toBe(-5650)
    expect(paymentState(over)).toBe('overpaid')
  })
  it('counts a refund as a negative payment', () => {
    const t = invoiceTotals({ lines: [visit(5000)], payments: [5650, -5650], hst })
    expect(t.balance).toBe(5650)
  })
  it('multiplies quantity and rounds each line to the cent', () => {
    const t = invoiceTotals({ lines: [{ quantity: 2.5, unitPrice: 333, taxable: true }], hst })
    expect(t.subtotal).toBe(833)
  })
  it('refuses fractions of a cent, negative or oversized discounts, and empty quantities', () => {
    expect(() => invoiceTotals({ lines: [visit(50.5)], hst })).toThrow()
    expect(() => invoiceTotals({ lines: [visit(5000)], discounts: [-100], hst })).toThrow()
    expect(() => invoiceTotals({ lines: [visit(5000)], discounts: [6000], hst })).toThrow()
    expect(() => invoiceTotals({ lines: [{ quantity: 0, unitPrice: 5000, taxable: true }], hst })).toThrow()
    expect(() => invoiceTotals({ lines: [visit(5000)], credits: [99999], hst })).toThrow()
  })
})

describe('dates', () => {
  it('adds days across months and years', () => {
    expect(addDays('2026-10-01', 15)).toBe('2026-10-16')
    expect(addDays('2026-12-25', 10)).toBe('2027-01-04')
    expect(daysBetween('2026-10-16', '2026-10-23')).toBe(7)
  })
  it('finds last month for the billing run', () => {
    expect(previousMonth('2026-10-01')).toEqual({ from: '2026-09-01', to: '2026-09-30', label: '2026-09' })
    expect(previousMonth('2027-01-01')).toEqual({ from: '2026-12-01', to: '2026-12-31', label: '2026-12' })
    expect(previousMonth('2028-03-01')).toEqual({ from: '2028-02-01', to: '2028-02-29', label: '2028-02' })
  })
  it('uses Windsor time, not UTC, for today', () => {
    // 11:30 p.m. Toronto on Sep 30 is already Oct 1 in UTC.
    expect(todayInToronto(new Date('2026-10-01T03:30:00Z'))).toBe('2026-09-30')
  })
})
