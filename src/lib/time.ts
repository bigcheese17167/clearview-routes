import type { Timestamp } from 'firebase/firestore'
import type { Job } from './types'

/** Minutes between start and finish, from Google's server times. */
export function durationMin(j: Job): number | null {
  if (!j.startedAt || !j.finishedAt) return null
  return Math.max(1, Math.round((j.finishedAt.toMillis() - j.startedAt.toMillis()) / 60000))
}

export const timeOf = (t?: Timestamp) =>
  t ? t.toDate().toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Toronto' }) : ''
