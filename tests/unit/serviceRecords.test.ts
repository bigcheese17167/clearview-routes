import { describe, expect, it } from 'vitest'
import { applyCorrection, extraFromNote, newRecord, priceFor, serviceIdFor, statusFor, withNewExtras } from '../../shared/serviceRecords'
import type { Service, ServiceRecord } from '../../shared/billingTypes'

const weekly: Service = { name: 'Weekly mowing', category: 'mowing', defaultPrice: 5000, tax: 'taxable', active: true }
const job = { date: '2027-05-03', customerId: 'c1', customerName: 'Pat', address: '1 Main St', kind: 'regular' as const }
const ids = new Set(['weekly-mowing', 'hedge-trimming'])

describe('service records', () => {
  it('picks the service from the job kind and schedule', () => {
    expect(serviceIdFor({ kind: 'regular' }, { schedule: 'weekly' })).toBe('weekly-mowing')
    expect(serviceIdFor({ kind: 'regular' }, { schedule: 'biweekly' })).toBe('biweekly-mowing')
    expect(serviceIdFor({ kind: 'one-time' }, { schedule: 'weekly' })).toBe('one-time-mowing')
    expect(serviceIdFor({ kind: 'side-job' }, { schedule: 'weekly' })).toBeNull()
  })
  it('uses the customer price, then the default, else needs a price', () => {
    expect(priceFor('weekly-mowing', { prices: { 'weekly-mowing': 4500 } }, weekly)).toBe(4500)
    expect(priceFor('weekly-mowing', { prices: {} }, weekly)).toBe(5000)
    expect(priceFor('weekly-mowing', undefined, { ...weekly, defaultPrice: null })).toBeNull()
    expect(priceFor(null, { prices: {} }, weekly)).toBeNull()
  })
  it('builds a priced record, and a side job that needs a price', () => {
    const r = newRecord('j1', job, { schedule: 'weekly' }, { prices: {} }, weekly, [])
    expect(r).toMatchObject({ jobId: 'j1', serviceId: 'weekly-mowing', description: 'Weekly mowing', price: 5000, status: 'unbilled' })
    const s = newRecord('j2', { ...job, kind: 'side-job', description: 'Hedges' }, undefined, undefined, undefined, [])
    expect(s).toMatchObject({ serviceId: null, description: 'Hedges', price: null, status: 'needs-price' })
  })
  it('extra-work notes need a price and are only added once', () => {
    const x = extraFromNote('n1', { text: 'Trimmed hedges', extra: true, amount: 20 }, 'taxable')
    expect(x).toEqual({ noteId: 'n1', description: 'Trimmed hedges (crew noted $20.00 collected)', amount: null, tax: 'taxable' })
    const r = newRecord('j1', job, { schedule: 'weekly' }, undefined, weekly, [x])
    expect(r.status).toBe('needs-price')
    expect(withNewExtras(r, [x])).toBeNull()
    expect(statusFor({ ...r, status: 'invoiced' })).toBe('invoiced')
  })
  it('corrections price things, cancel and restore, and refuse invoiced records', () => {
    const r = newRecord('j1', job, { schedule: 'weekly' }, undefined, weekly, [extraFromNote('n1', { text: 'Hedges', extra: true }, 'taxable')])
    const fixed = applyCorrection(r, { extras: [{ noteId: 'n1', description: 'Hedge trimming', amount: 3000 }], reason: 'Priced extra' }, ids)
    expect(fixed).toMatchObject({ status: 'unbilled', corrected: true, extras: [{ noteId: 'n1', amount: 3000 }] })
    const cancelled = applyCorrection(fixed, { cancel: true, reason: 'Customer not charged' }, ids)
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'admin' })
    expect(applyCorrection(cancelled, { price: 4000, reason: 'edit' }, ids).status).toBe('cancelled')
    const back = applyCorrection(cancelled, { cancel: false, reason: 'Oops' }, ids)
    expect(back.status).toBe('unbilled')
    expect(back.cancelReason).toBeUndefined()
    expect(() => applyCorrection({ ...r, status: 'invoiced' } as ServiceRecord, { price: 1, reason: 'x' }, ids)).toThrow(/invoice/)
    expect(() => applyCorrection(r, { price: 1 }, ids)).toThrow(/why/)
    expect(() => applyCorrection(r, { price: 10.5, reason: 'x' }, ids)).toThrow(/Price/)
    expect(() => applyCorrection(r, { serviceId: 'nope', reason: 'x' }, ids)).toThrow(/service/)
  })
})
