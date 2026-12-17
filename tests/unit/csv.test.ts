import { describe, expect, it } from 'vitest'
import { jobsToCsv } from '../../src/lib/csv'
import type { Job } from '../../src/lib/types'

describe('jobsToCsv', () => {
  it('quotes commas, quotes and new lines', () => {
    const j: Job = { date: '2027-05-03', crew: 'crew1', customerId: 'c', customerName: 'Smith, J', address: '1 "Main" St',
      kind: 'regular', order: 1, status: 'completed', notes: 'line1\nline2' }
    const [, row] = jobsToCsv([j]).split('\r\n')
    expect(row.startsWith('2027-05-03,"Smith, J","1 ""Main"" St",regular')).toBe(true)
    expect(row).toContain('"line1\nline2"')
  })
})
