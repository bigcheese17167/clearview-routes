import { describe, expect, it } from 'vitest'
import { groupNotes, jobsToCsv } from '../../src/lib/csv'
import type { Job, JobNote } from '../../src/lib/types'

describe('jobsToCsv', () => {
  it('quotes commas, quotes and new lines', () => {
    const j: Job = { date: '2027-05-03', crew: 'crew1', customerId: 'c', customerName: 'Smith, J', address: '1 "Main" St',
      kind: 'regular', order: 1, status: 'completed', notes: 'line1\nline2' }
    const [, row] = jobsToCsv([j]).split('\r\n')
    expect(row.startsWith('2027-05-03,"1 ""Main"" St","Smith, J",regular')).toBe(true)
    expect(row).toContain('"line1\nline2"')
  })
  it('adds property notes and sums extra work', () => {
    const j = { id: 'j1', date: '2027-05-03', crew: 'crew1', customerId: 'c', customerName: 'A', address: '1 Main St',
      kind: 'regular', order: 1, status: 'completed' } as Job & { id: string }
    const n = (text: string, extra: boolean, amount?: number) =>
      ({ jobId: 'j1', customerId: 'c', date: '2027-05-03', crew: 'crew1', author: 'e', authorName: 'Josh', text, extra, amount }) as JobNote
    const [, row] = jobsToCsv([j], groupNotes([n('Hedges', true, 50), n('Mulch', true, 25), n('Dog out', false)])).split('\r\n')
    expect(row).toContain('[Extra] Hedges ($50.00) (Josh) | [Extra] Mulch ($25.00) (Josh) | Dog out (Josh)')
    expect(row.endsWith(',Yes,75.00')).toBe(true)
  })
})
