import { describe, expect, it } from 'vitest'
import { validateProfileInput, ValidationError } from '../../shared/billingProfile'
import { HST_NUMBER, hstNumberOnInvoice } from '../../shared/billingSettings'

const services = new Set(['weekly-mowing', 'aeration'])
const base = { emails: ['Pat@Example.com '], arrangement: 'per-visit', prices: {}, termsDays: 15, onHold: false }
const problems = (raw: unknown) => {
  try { validateProfileInput(raw, services); return [] } catch (e) { return (e as ValidationError).problems }
}

describe('validateProfileInput', () => {
  it('cleans a valid per-visit profile', () => {
    const out = validateProfileInput({ ...base, billingName: '  Pat Smith ', prices: { 'weekly-mowing': 4500 }, notes: '' }, services)
    expect(out).toEqual({ emails: ['pat@example.com'], arrangement: 'per-visit', prices: { 'weekly-mowing': 4500 }, termsDays: 15, onHold: false, billingName: 'Pat Smith' })
  })
  it('never accepts balances from the browser', () => {
    const out = validateProfileInput({ ...base, creditBalance: 99999, prepaidBalance: 99999 }, services) as Record<string, unknown>
    expect(out.creditBalance).toBeUndefined()
    expect(out.prepaidBalance).toBeUndefined()
  })
  it('lists every problem in plain words', () => {
    const p = problems({ emails: ['nope'], arrangement: 'weird', prices: { 'weekly-mowing': 45.5, ghost: 100 }, termsDays: 200, onHold: 'yes' })
    expect(p).toEqual(expect.arrayContaining([
      '"nope" isn\'t a valid email address.',
      'Pick a billing arrangement.',
      'A service price must be a dollar amount.',
      'Unknown service "ghost".',
      'Payment terms must be 0 to 90 days.',
      'On hold must be yes or no.',
    ]))
  })
  it('refuses negative prices', () => {
    expect(problems({ ...base, prices: { aeration: -100 } })).toContain('A service price can\'t be negative.')
  })
  it('needs a fee for a monthly contract', () => {
    expect(problems({ ...base, arrangement: 'monthly' })).toContain('A fixed monthly contract needs a monthly fee.')
    expect(validateProfileInput({ ...base, arrangement: 'monthly', monthlyFee: 18000 }, services).monthlyFee).toBe(18000)
  })
  it('needs a price, instalments and a start month for a seasonal contract', () => {
    expect(problems({ ...base, arrangement: 'seasonal', season: { instalments: 20, firstMonth: '2027-13' } })).toEqual(expect.arrayContaining([
      'A seasonal contract needs a season price.', 'Instalments must be 1 to 12.', 'Pick the first billing month.',
    ]))
    const ok = validateProfileInput({ ...base, arrangement: 'seasonal', season: { total: 140000, instalments: 7, firstMonth: '2027-04' } }, services)
    expect(ok.season).toEqual({ total: 140000, instalments: 7, firstMonth: '2027-04' })
  })
  it('drops contract fields that do not apply to the arrangement', () => {
    const out = validateProfileInput({ ...base, monthlyFee: 5000, season: { total: 1 } }, services)
    expect(out.monthlyFee).toBeUndefined()
    expect(out.season).toBeUndefined()
  })
})

describe('HST settings', () => {
  it('prints the HST number only when one is saved', () => {
    expect(hstNumberOnInvoice({})).toBeNull()
    expect(hstNumberOnInvoice({ hstNumber: '  ' })).toBeNull()
    expect(hstNumberOnInvoice({ hstNumber: '123456789 RT0001' })).toBe('123456789 RT0001')
  })
  it('recognises the CRA number format', () => {
    expect(HST_NUMBER.test('123456789 RT0001')).toBe(true)
    expect(HST_NUMBER.test('123456789RT0001')).toBe(true)
    expect(HST_NUMBER.test('12345 RT01')).toBe(false)
  })
})
