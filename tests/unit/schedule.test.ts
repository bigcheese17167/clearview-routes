import { describe, expect, it } from 'vitest'
import { addDays, nextWorkingDay, weekdayOf } from '../../src/lib/dates'
import { isDue } from '../../src/lib/schedule'
import type { Customer } from '../../src/lib/types'

const c = (o: Partial<Customer>): Customer => ({ name: 'A', address: 'x', type: 'residential', schedule: 'weekly', day: 'mon', active: true, ...o })

describe('dates', () => {
  it('knows weekdays', () => {
    expect(weekdayOf('2027-05-03')).toBe('mon')
    expect(weekdayOf('2027-05-09')).toBe('sun')
  })
  it('skips Sunday for the next working day', () => {
    expect(nextWorkingDay('2027-05-07')).toBe('2027-05-08') // Fri -> Sat
    expect(nextWorkingDay('2027-05-08')).toBe('2027-05-10') // Sat -> Mon
  })
  it('handles the DST change', () => {
    expect(addDays('2027-03-13', 1)).toBe('2027-03-14')
    expect(addDays('2027-03-14', 1)).toBe('2027-03-15')
  })
})

describe('isDue', () => {
  it('weekly customers are due on their day only', () => {
    expect(isDue(c({}), '2027-05-03')).toBe(true)
    expect(isDue(c({}), '2027-05-04')).toBe(false)
  })
  it('skips inactive and one-time customers', () => {
    expect(isDue(c({ active: false }), '2027-05-03')).toBe(false)
    expect(isDue(c({ schedule: 'one-time' }), '2027-05-03')).toBe(false)
  })
  it('bi-weekly alternates weeks from the last completed cut', () => {
    const b = c({ schedule: 'biweekly' })
    expect(isDue(b, '2027-05-03')).toBe(true) // never cut
    expect(isDue(b, '2027-05-10', '2027-05-03')).toBe(false)
    expect(isDue(b, '2027-05-17', '2027-05-03')).toBe(true)
  })
  it('a bi-weekly cut that slipped two days still comes back on the right week', () => {
    const b = c({ schedule: 'biweekly' })
    expect(isDue(b, '2027-05-17', '2027-05-05')).toBe(true) // 12 days later
    expect(isDue(b, '2027-05-10', '2027-05-05')).toBe(false)
  })
  it('a skipped bi-weekly visit comes back the next week, then the cycle restarts from that cut', () => {
    const b = c({ schedule: 'biweekly' })
    // Cut May 3, due May 17 but skipped (last completed is still May 3).
    expect(isDue(b, '2027-05-17', '2027-05-03')).toBe(true)
    expect(isDue(b, '2027-05-24', '2027-05-03')).toBe(true) // comes back the very next week
    // Cut on May 24: next due two weeks after that, not the week after.
    expect(isDue(b, '2027-05-31', '2027-05-24')).toBe(false)
    expect(isDue(b, '2027-06-07', '2027-05-24')).toBe(true)
  })
})

describe('dateThisWeek', () => {
  it('finds this week\'s date for a weekday', async () => {
    const { dateThisWeek } = await import('../../src/lib/schedule')
    expect(dateThisWeek('mon', '2027-05-05')).toBe('2027-05-03')
    expect(dateThisWeek('sat', '2027-05-05')).toBe('2027-05-08')
    expect(dateThisWeek('mon', '2027-05-09')).toBe('2027-05-10') // Sunday looks ahead
  })
})
