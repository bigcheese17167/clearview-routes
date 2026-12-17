import { durationMin, timeOf } from './jobs'
import type { Job } from './types'

const cell = (v: unknown) => {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function jobsToCsv(jobs: Job[]): string {
  const head = ['Date', 'Customer', 'Address', 'Job type', 'Description', 'Status', 'Start', 'Finish', 'Minutes', 'Done by', 'Crew', 'Moved from', 'Notes']
  const rows = jobs.map((j) => [
    j.date, j.customerName, j.address, j.kind, j.description, j.status, timeOf(j.startedAt), timeOf(j.finishedAt),
    durationMin(j), j.completedBy, j.crew, j.movedFrom, j.notes,
  ])
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')
}

export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  URL.revokeObjectURL(url)
}
