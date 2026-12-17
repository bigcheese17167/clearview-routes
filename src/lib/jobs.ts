import { useEffect, useState } from 'react'
import {
  collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, orderBy, query, runTransaction, serverTimestamp,
  setDoc, where, writeBatch, type Timestamp,
} from 'firebase/firestore'
import { db } from './firebase'
import { addDays, nextWorkingDay } from './dates'
import { isDue } from './schedule'
import { jobId, routeId, type AppUser, type Customer, type Job, type JobKind } from './types'
import type { WithId } from './data'

/** Live list of one crew's jobs for one day, in stop order. */
export function useDayJobs(date: string, crew: string) {
  const key = `${date}_${crew}`
  // Tagged with the day it belongs to, so switching days never shows the previous day's jobs.
  const [state, setState] = useState<{ key: string; jobs: WithId<Job>[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'jobs'), where('crew', '==', crew), where('date', '==', date), orderBy('order')),
        (snap) => setState({ key: `${date}_${crew}`, jobs: snap.docs.map((d) => ({ id: d.id, ...(d.data() as Job) })) }),
        (e) => setError(e.message),
      ),
    [date, crew],
  )
  return { jobs: state?.key === key ? state.jobs : null, error }
}

/** Minutes between start and finish, from Google's server times. */
export function durationMin(j: Job): number | null {
  if (!j.startedAt || !j.finishedAt) return null
  return Math.max(1, Math.round((j.finishedAt.toMillis() - j.startedAt.toMillis()) / 60000))
}

export const timeOf = (t?: Timestamp) =>
  t ? t.toDate().toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Toronto' }) : ''

const snapshotOf = (c: WithId<Customer>) => ({ customerId: c.id, customerName: c.name, address: c.address })

/**
 * Creates a day's route from the weekly schedule. Safe to run twice: customers
 * already on the day are skipped, because each job's id is date + customer.
 */
export async function buildRouteFromSchedule(date: string, crew: string, customers: WithId<Customer>[], team: AppUser[]) {
  // Most recent completed cut per customer, for bi-weekly timing.
  const recent = await getDocs(query(collection(db, 'jobs'), where('date', '>=', addDays(date, -28)), where('date', '<', date)))
  const last = new Map<string, string>()
  recent.docs.forEach((d) => {
    const j = d.data() as Job
    if (j.status === 'completed' && (last.get(j.customerId) ?? '') < j.date) last.set(j.customerId, j.date)
  })

  const existing = await getDocs(query(collection(db, 'jobs'), where('crew', '==', crew), where('date', '==', date)))
  const have = new Set(existing.docs.map((d) => d.id))
  let order = Math.max(0, ...existing.docs.map((d) => (d.data() as Job).order ?? 0))

  const due = customers
    .filter((c) => (c.crew ?? 'crew1') === crew && isDue(c, date, last.get(c.id)))
    .sort((a, b) => (a.routeOrder ?? 999) - (b.routeOrder ?? 999))

  const batch = writeBatch(db)
  batch.set(doc(db, 'routes', routeId(date, crew)), {
    date, crew, status: 'planned',
    assignedTo: team.filter((u) => u.active && u.role === 'employee' && u.crew === crew).map((u) => u.email),
  }, { merge: true })
  let added = 0
  for (const c of due) {
    const id = jobId(date, c.id)
    if (have.has(id)) continue
    const job: Job = { date, crew, ...snapshotOf(c), kind: 'regular', order: ++order, status: 'scheduled' }
    if (c.notes) job.notes = c.notes
    batch.set(doc(db, 'jobs', id), job)
    added++
  }
  await batch.commit()
  return { added, due: due.length }
}

/** Adds a one-time cut or side job to a day. A second job for the same customer gets a _side{n} id. */
export async function addJob(date: string, crew: string, c: WithId<Customer>, kind: JobKind, description: string, order: number) {
  let id = jobId(date, c.id)
  for (let n = 1; (await getDoc(doc(db, 'jobs', id))).exists(); n++) id = jobId(date, c.id, n)
  const job: Job = { date, crew, ...snapshotOf(c), kind, order, status: 'scheduled' }
  if (description.trim()) job.description = description.trim()
  if (c.notes) job.notes = c.notes
  await setDoc(doc(db, 'jobs', id), job)
  await setDoc(doc(db, 'routes', routeId(date, crew)), { date, crew, status: 'planned' }, { merge: true })
}

export async function saveJobOrder(ids: string[]) {
  const batch = writeBatch(db)
  ids.forEach((id, i) => batch.update(doc(db, 'jobs', id), { order: i + 1 }))
  await batch.commit()
}

export const removeJob = (id: string) => deleteDoc(doc(db, 'jobs', id))

// ---- Crew actions. Each runs in a transaction so a double tap or a retry can't record twice. ----

export class JobChangedError extends Error {}

export async function startJob(id: string) {
  const ref = doc(db, 'jobs', id)
  await runTransaction(db, async (tx) => {
    const j = (await tx.get(ref)).data() as Job | undefined
    if (j?.status !== 'scheduled') throw new JobChangedError('This job was already started or finished.')
    tx.update(ref, { status: 'in_progress', startedAt: serverTimestamp() })
  })
}

export async function finishJob(id: string, status: 'completed' | 'skipped' | 'postponed', notes: string, email: string) {
  const ref = doc(db, 'jobs', id)
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref)
    const j = snap.data() as Job | undefined
    if (!j || (j.status !== 'scheduled' && j.status !== 'in_progress')) throw new JobChangedError('This job was already finished.')

    // Postponed: carry the job to the end of the next working day's route.
    let carry: { ref: ReturnType<typeof doc>; job: Job; route?: ReturnType<typeof doc> } | null = null
    if (status === 'postponed') {
      const next = nextWorkingDay(j.date)
      const nextRef = doc(db, 'jobs', next + id.slice(j.date.length))
      const routeRef = doc(db, 'routes', routeId(next, j.crew))
      const [nextSnap, routeSnap] = await Promise.all([tx.get(nextRef), tx.get(routeRef)])
      if (!nextSnap.exists()) {
        const job: Job = {
          date: next, crew: j.crew, customerId: j.customerId, customerName: j.customerName, address: j.address,
          kind: j.kind, order: 1000 + (j.order % 1000), status: 'scheduled', movedFrom: j.date,
        }
        if (j.description) job.description = j.description
        carry = { ref: nextRef, job, route: routeSnap.exists() ? undefined : routeRef }
      }
    }

    const update: Record<string, unknown> = { status, finishedAt: serverTimestamp(), completedBy: email }
    if (notes.trim()) update.notes = notes.trim()
    tx.update(ref, update)
    if (carry) {
      tx.set(carry.ref, carry.job)
      if (carry.route) tx.set(carry.route, { date: carry.job.date, crew: carry.job.crew, assignedTo: [email], status: 'planned' })
    }
  })
}
