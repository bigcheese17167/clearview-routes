import { durationMin, timeOf } from './time'
import type { Job, JobNote } from './types'

const cell = (v: unknown) => {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

type Noted = Job & { id?: string }

/** One row per job. Property notes are joined into one cell; extra-work amounts are summed. */
export function jobsToCsv(jobs: Noted[], notesByJob: Map<string, JobNote[]> = new Map()): string {
  const head = ['Date', 'Address', 'Customer', 'Job type', 'Description', 'Status', 'Start', 'Finish', 'Minutes', 'Done by', 'Crew',
    'Moved from', 'Finish notes', 'Property notes', 'Extra work', 'Extra work $']
  const rows = jobs.map((j) => {
    const notes = (j.id && notesByJob.get(j.id)) || []
    const extra = notes.filter((n) => n.extra)
    const total = extra.reduce((s, n) => s + (n.amount ?? 0), 0)
    return [
      j.date, j.address, j.customerName, j.kind, j.description, j.status, timeOf(j.startedAt), timeOf(j.finishedAt),
      durationMin(j), j.completedBy, j.crew, j.movedFrom, j.notes,
      notes.map((n) => `${n.extra ? '[Extra] ' : ''}${n.text}${n.amount ? ` ($${n.amount.toFixed(2)})` : ''} (${n.authorName})`).join(' | '),
      extra.length ? 'Yes' : '',
      total ? total.toFixed(2) : '',
    ]
  })
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')
}

export function groupNotes<T extends JobNote>(notes: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const n of notes) m.set(n.jobId, [...(m.get(n.jobId) ?? []), n])
  return m
}

export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  URL.revokeObjectURL(url)
}
