import { describe, expect, it } from 'vitest'
import { buildLines, creditNoteAmounts, formatMonth, hstFor, isBillable, seasonalInstalment, totalsFor, validateDraftEdit, type RecordWithId } from '../../shared/invoices'
import type { Invoice } from '../../shared/billingTypes'

const rec = (id: string, date: string, price: number | null, extras: { description: string; amount: number | null }[] = []): RecordWithId => ({
  id, customerId: 'c1', customerName: 'Pat', jobId: id, date, address: '1 Main St', kind: 'regular', serviceId: 'weekly-mowing',
  description: 'Weekly mowing', price, extras: extras.map((e) => ({ ...e, tax: 'taxable' as const })), tax: 'taxable', status: 'unbilled',
})
const may = { from: '2027-05-01', to: '2027-05-31' }
const base = { monthlyFee: undefined, season: undefined, prepaidBalance: 0 }
const amounts = (ls: { unitPrice: number }[]) => ls.map((l) => l.unitPrice)

describe('draft invoice lines', () => {
  it('per visit: each visit and extra at its price, oldest first', () => {
    const r = buildLines({ ...base, arrangement: 'per-visit' }, [rec('b', '2027-05-10', 4500), rec('a', '2027-05-03', 4500, [{ description: 'Bagging', amount: 1000 }])], may)
    expect(r.lines.map((l) => [l.date, l.description, l.unitPrice, l.serviceRecordId])).toEqual([
      ['2027-05-03', 'Weekly mowing', 4500, 'a'], ['2027-05-03', 'Bagging', 1000, 'a'], ['2027-05-10', 'Weekly mowing', 4500, 'b'],
    ])
  })
  it('fixed monthly: the fee once, visits included at $0, extras charged', () => {
    const r = buildLines({ ...base, arrangement: 'monthly', monthlyFee: 16000 }, [rec('a', '2027-05-03', 4500, [{ description: 'Hedges', amount: 3000 }]), rec('b', '2027-05-10', 4500)], may)
    expect(amounts(r.lines)).toEqual([16000, 0, 3000, 0])
    expect(r.lines[0]).toMatchObject({ description: 'Monthly lawn service, May 2027', detail: '2 visits included' })
  })
  it('fixed monthly: no fee for a month with no visits', () => {
    expect(buildLines({ ...base, arrangement: 'monthly', monthlyFee: 16000 }, [], may).lines).toEqual([])
  })
  it('seasonal: the month’s instalment, the last one takes the leftover cents', () => {
    const season = { total: 100000, instalments: 3, firstMonth: '2027-04' }
    expect(seasonalInstalment(season, '2027-03')).toBeNull()
    expect(seasonalInstalment(season, '2027-04')).toEqual({ index: 1, amount: 33333 })
    expect(seasonalInstalment(season, '2027-06')).toEqual({ index: 3, amount: 33334 })
    expect(seasonalInstalment(season, '2027-07')).toBeNull()
    const r = buildLines({ ...base, arrangement: 'seasonal', season }, [], may)
    expect(r.lines).toEqual([expect.objectContaining({ unitPrice: 33333, detail: 'Instalment 2 of 3' })])
  })
  it('prepaid: visits and extras come off the balance first, the rest is billed', () => {
    const r = buildLines({ ...base, arrangement: 'prepaid', prepaidBalance: 7000 }, [rec('a', '2027-05-03', 4500, [{ description: 'Bagging', amount: 1000 }]), rec('b', '2027-05-10', 4500)], may)
    expect(amounts(r.lines)).toEqual([0, 0, 3000])
    expect(r.prepaidUsed).toBe(7000)
    expect(r.lines[2].detail).toBe('$15.00 from prepaid balance')
  })
  it('only priced, unbilled visits not on another draft can be billed', () => {
    expect(isBillable(rec('a', '2027-05-03', 4500))).toBe(true)
    expect(isBillable(rec('a', '2027-05-03', null))).toBe(false)
    expect(isBillable({ ...rec('a', '2027-05-03', 4500), invoiceId: 'other' })).toBe(false)
    expect(isBillable({ ...rec('a', '2027-05-03', 4500), invoiceId: 'mine' }, 'mine')).toBe(true)
    expect(isBillable({ ...rec('a', '2027-05-03', 4500), status: 'invoiced' })).toBe(false)
    expect(isBillable(rec('a', '2027-05-03', 4500, [{ description: 'x', amount: null }]))).toBe(false)
  })
  it('formats months', () => expect(formatMonth('2027-05')).toBe('May 2027'))
})

describe('totals', () => {
  const inv = (over: Partial<Invoice> = {}) => ({
    lines: [{ description: 'Mow', quantity: 1, unitPrice: 5000, tax: 'taxable' as const }, { description: 'Sod', quantity: 2, unitPrice: 2500, tax: 'exempt' as const }],
    discounts: [], hst: hstFor('123456789 RT0001'), paid: 0, creditNoteTotal: 0, ...over,
  })
  it('charges HST only on taxable lines, only with a number', () => {
    expect(totalsFor(inv())).toEqual({ subtotal: 10000, discountTotal: 0, hstAmount: 650, total: 10650, balance: 10650 })
    expect(totalsFor(inv({ hst: hstFor('') })).total).toBe(10000)
  })
  it('credit notes and payments lower the balance, not the total', () => {
    expect(totalsFor(inv({ creditNoteTotal: 650, paid: 5000 }))).toMatchObject({ total: 10650, balance: 5000 })
  })
})

describe('draft edits', () => {
  it('accepts hand-added lines and discounts, marking lines manual', () => {
    const e = validateDraftEdit({ manualLines: [{ description: ' Mulch ', quantity: 3, unitPrice: 4000, tax: 'exempt' }], discounts: [{ description: 'Loyalty', amount: 500 }], note: 'Thanks!' })
    expect(e).toEqual({ manualLines: [{ description: 'Mulch', quantity: 3, unitPrice: 4000, tax: 'exempt', manual: true }], discounts: [{ description: 'Loyalty', amount: 500 }], removeRecordIds: [], note: 'Thanks!' })
  })
  it('refuses bad input in plain words', () => {
    expect(() => validateDraftEdit({ manualLines: [{ description: '', unitPrice: 100 }] })).toThrow('Line description is missing.')
    expect(() => validateDraftEdit({ manualLines: [{ description: 'x', unitPrice: -1 }] })).toThrow('price')
    expect(() => validateDraftEdit({ manualLines: [{ description: 'x', unitPrice: 1.5 }] })).toThrow('price')
    expect(() => validateDraftEdit({ discounts: [{ description: 'x', amount: 0 }] })).toThrow('above $0')
    expect(() => validateDraftEdit({ removeRecordIds: ['../x'] })).toThrow('Unknown visit')
  })
})

describe('credit notes', () => {
  const issued = { total: 11300, hstAmount: 1300, balance: 11300, status: 'approved' as const }
  it('splits out the HST part in proportion', () => {
    expect(creditNoteAmounts(issued, 5650)).toEqual({ amount: 5650, hstAmount: 650 })
  })
  it('can’t exceed what is owing or apply to drafts', () => {
    expect(() => creditNoteAmounts(issued, 11301)).toThrow('still owing')
    expect(() => creditNoteAmounts({ ...issued, status: 'draft' } as never, 100)).toThrow('issued')
  })
})
