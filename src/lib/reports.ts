// Data for the financial Overview and Reports pages: read once (with a Reload button) to keep Firestore reads low.
import { useCallback, useEffect, useState } from 'react'
import { collection, getDocs, query, where } from 'firebase/firestore'
import { db } from './firebase'
import type { WithId } from './data'
import type { CreditNote, Invoice, Payment, ServiceRecord } from '../../shared/billingTypes'
import { ISSUED_STATUSES, type Range } from '../../shared/reports'
import { formatLongDate } from '../../shared/dates'

export interface FinanceData {
  invoices: WithId<Invoice>[]
  payments: WithId<Payment>[]
  creditNotes: WithId<CreditNote>[]
  records: WithId<ServiceRecord>[]
  loadedAt: Date
}

const rows = <T,>(s: { docs: { id: string; data: () => unknown }[] }) => s.docs.map((d) => ({ id: d.id, ...(d.data() as T) }))

async function fetchFinance(): Promise<FinanceData> {
  const [inv, pay, cn, rec] = await Promise.all([
    getDocs(query(collection(db, 'invoices'), where('status', 'in', ISSUED_STATUSES))),
    getDocs(collection(db, 'payments')),
    getDocs(collection(db, 'creditNotes')),
    getDocs(query(collection(db, 'serviceRecords'), where('status', 'in', ['unbilled', 'needs-price']))),
  ])
  return { invoices: rows<Invoice>(inv), payments: rows<Payment>(pay), creditNotes: rows<CreditNote>(cn), records: rows<ServiceRecord>(rec), loadedAt: new Date() }
}

export function useFinanceData() {
  const [data, setData] = useState<FinanceData | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const finish = useCallback((p: Promise<FinanceData>) => p.then((d) => { setData(d); setError('') }, (e: Error) => setError(e.message)).finally(() => setLoading(false)), [])
  useEffect(() => { void finish(fetchFinance()) }, [finish])
  const reload = useCallback(() => { setLoading(true); return finish(fetchFinance()) }, [finish])
  return { data, error, loading, reload }
}

export type Preset = 'this-month' | 'last-month' | 'this-year' | 'last-year' | 'all' | 'custom'

export const PRESETS: { value: Preset; label: string }[] = [
  { value: 'this-month', label: 'This month' }, { value: 'last-month', label: 'Last month' },
  { value: 'this-year', label: 'This year' }, { value: 'last-year', label: 'Last year' },
  { value: 'all', label: 'All time' }, { value: 'custom', label: 'Pick dates' },
]

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()

/** The date range for a preset, counted from today in Windsor (yyyy-mm-dd). */
export function presetRange(p: Preset, today: string, custom: Range): Range {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7))
  const ym = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}`
  switch (p) {
    case 'this-month': return { from: `${ym(y, m)}-01`, to: `${ym(y, m)}-${lastDay(y, m)}` }
    case 'last-month': {
      const [ly, lm] = m === 1 ? [y - 1, 12] : [y, m - 1]
      return { from: `${ym(ly, lm)}-01`, to: `${ym(ly, lm)}-${lastDay(ly, lm)}` }
    }
    case 'this-year': return { from: `${y}-01-01`, to: `${y}-12-31` }
    case 'last-year': return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` }
    case 'all': return { from: '2000-01-01', to: '2999-12-31' }
    default: return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from }
  }
}

export const rangeLabel = (p: Preset, r: Range) =>
  p === 'all' ? 'All time' : p === 'custom' ? `${formatLongDate(r.from)} to ${formatLongDate(r.to)}` : PRESETS.find((x) => x.value === p)!.label


