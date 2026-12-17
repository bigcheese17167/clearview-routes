import type { Timestamp } from 'firebase/firestore'

export type Role = 'admin' | 'employee'

/** users/{lowercased email}: the approved sign-in list. */
export interface AppUser {
  email: string
  name: string
  role: Role
  crew: string // e.g. "crew1"
  active: boolean
}

export type Schedule = 'weekly' | 'biweekly' | 'one-time'
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat'

/** customers/{auto id} */
export interface Customer {
  name: string
  address: string
  phone?: string
  type: 'residential' | 'commercial'
  schedule: Schedule
  day?: Weekday
  crew?: string
  routeOrder?: number
  notes?: string
  /** Last completed cut, yyyy-mm-dd. Bi-weekly due dates count from here. */
  lastCompleted?: string
  active: boolean
}

/** routes/{date}_{crew}: one per crew per day. */
export interface Route {
  date: string // yyyy-mm-dd, America/Toronto
  crew: string
  assignedTo: string[] // user emails
  status: 'planned' | 'in_progress' | 'done'
}

export type JobStatus = 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'postponed'
export type JobKind = 'regular' | 'one-time' | 'side-job'

/** jobs/{date}_{customerId}[_side{n}] */
export interface Job {
  date: string
  crew: string
  customerId: string
  customerName: string // snapshot, so history stays accurate
  address: string // snapshot
  kind: JobKind
  description?: string
  order: number
  status: JobStatus
  startedAt?: Timestamp // server time
  finishedAt?: Timestamp // server time
  /** Customer's standing notes for the crew (gate code, dog), copied when the job is created. */
  info?: string
  /** Note the crew left when finishing, or a rain-delay note. */
  notes?: string
  completedBy?: string
  movedFrom?: string // yyyy-mm-dd of the day it was rescheduled from
}

export const routeId = (date: string, crew: string) => `${date}_${crew}`
export const jobId = (date: string, customerId: string, sideJob?: number) =>
  sideJob ? `${date}_${customerId}_side${sideJob}` : `${date}_${customerId}`

/** jobNotes/{auto id}: a note or extra work an employee logs at a property. Never edited by crews. */
export interface JobNote {
  jobId: string
  customerId: string
  date: string
  crew: string
  author: string // email
  authorName: string
  text: string
  extra: boolean // extra work done, e.g. hedge trimming
  amount?: number // dollars collected for extra work, if any
  createdAt: Timestamp // server time
}
