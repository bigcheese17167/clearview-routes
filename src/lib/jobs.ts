import { useEffect, useState } from 'react'
import {
  addDoc, collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, orderBy, query, runTransaction, serverTimestamp,
  setDoc, where, writeBatch,
} from 'firebase/firestore'
import { db } from './firebase'
import { addDays, nextWorkingDay, todayLocal } from './dates'
import { isDue } from './schedule'
import { jobId, routeId, type AppUser, type Customer, type Job, type JobKind, type JobNote } from './types'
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

export { durationMin, timeOf } from './time'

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

  // Customers whose recurring visits you've put on billing hold are left off.
  const held = new Set(
    (await getDocs(query(collection(db, 'billingProfiles'), where('onHold', '==', true))).catch(() => null))?.docs.map((d) => d.id) ?? [],
  )

  const due = customers
    .filter((c) => (c.crew ?? 'crew1') === crew && isDue(c, date, last.get(c.id)) && !held.has(c.id))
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
    if (c.notes) job.info = c.notes
    batch.set(doc(db, 'jobs', id), job)
    added++
  }
  await batch.commit()
  const heldDue = customers.filter((c) => (c.crew ?? 'crew1') === crew && held.has(c.id) && isDue(c, date, last.get(c.id))).length
  return { added, due: due.length, held: heldDue }
}

/** Adds a one-time cut or side job to a day. A second job for the same customer gets a _side{n} id. */
export async function addJob(date: string, crew: string, c: WithId<Customer>, kind: JobKind, description: string, order: number) {
  let id = jobId(date, c.id)
  for (let n = 1; (await getDoc(doc(db, 'jobs', id))).exists(); n++) id = jobId(date, c.id, n)
  const job: Job = { date, crew, ...snapshotOf(c), kind, order, status: 'scheduled' }
  if (description.trim()) job.description = description.trim()
  if (c.notes) job.info = c.notes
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
        if (j.info) job.info = j.info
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

/**
 * Rain delay: moves every job on a day that isn't finished to another day (normally the
 * next working day), added after that day's existing stops. Completed, skipped and
 * postponed records are never touched. Each moved job's original stays in history as
 * "postponed" with a rain note, and the new job remembers the date it came from.
 */
export async function rainDelay(date: string, crew: string | null, target: string) {
  const base = query(collection(db, 'jobs'), where('date', '==', date))
  const all = (await getDocs(crew ? query(base, where('crew', '==', crew)) : base)).docs
  const toMove = all
    .map((d) => ({ id: d.id, ...(d.data() as Job) }))
    .filter((j) => j.status === 'scheduled' || j.status === 'in_progress')
    .sort((a, b) => a.order - b.order)
  if (toMove.length === 0) return { moved: 0, alreadyThere: 0 }

  const targetJobs = (await getDocs(query(collection(db, 'jobs'), where('date', '==', target)))).docs
  const have = new Set(targetJobs.map((d) => d.id))
  const maxOrder = new Map<string, number>()
  targetJobs.forEach((d) => {
    const j = d.data() as Job
    maxOrder.set(j.crew, Math.max(maxOrder.get(j.crew) ?? 0, j.order % 1000))
  })
  const routes = new Map((await getDocs(query(collection(db, 'routes'), where('date', '==', date)))).docs.map((d) => [d.id, d.data()]))

  const batch = writeBatch(db)
  let moved = 0, alreadyThere = 0
  for (const j of toMove) {
    const newId = target + j.id.slice(j.date.length)
    batch.update(doc(db, 'jobs', j.id), {
      status: 'postponed',
      notes: j.notes ? `${j.notes} · Rain delay to ${target}` : `Rain delay to ${target}`,
    })
    if (have.has(newId)) { alreadyThere++; continue }
    const order = (maxOrder.get(j.crew) ?? 0) + 1
    maxOrder.set(j.crew, order)
    const job: Job = {
      date: target, crew: j.crew, customerId: j.customerId, customerName: j.customerName, address: j.address,
      kind: j.kind, order, status: 'scheduled', movedFrom: date,
    }
    if (j.description) job.description = j.description
    if (j.info) job.info = j.info
    batch.set(doc(db, 'jobs', newId), job)
    const fromRoute = routes.get(routeId(date, j.crew))
    batch.set(doc(db, 'routes', routeId(target, j.crew)), {
      date: target, crew: j.crew, status: 'planned', ...(fromRoute?.assignedTo ? { assignedTo: fromRoute.assignedTo } : {}),
    }, { merge: true })
    moved++
  }
  await batch.commit()
  return { moved, alreadyThere }
}

/** A customer's full service history, newest first. */
export function useCustomerHistory(customerId: string) {
  const [state, setState] = useState<{ id: string; jobs: WithId<Job>[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'jobs'), where('customerId', '==', customerId), orderBy('date', 'desc')),
        (snap) => setState({ id: customerId, jobs: snap.docs.map((d) => ({ id: d.id, ...(d.data() as Job) })) }),
        (e) => setError(e.message),
      ),
    [customerId],
  )
  return { jobs: state?.id === customerId ? state.jobs : null, error }
}

/** Live view of every crew's jobs on one day (for the dashboard). */
export function useAllJobsOn(date: string) {
  const [state, setState] = useState<{ date: string; jobs: WithId<Job>[] } | null>(null)
  useEffect(
    () =>
      onSnapshot(query(collection(db, 'jobs'), where('date', '==', date)), (snap) =>
        setState({ date, jobs: snap.docs.map((d) => ({ id: d.id, ...(d.data() as Job) })).sort((a, b) => a.order - b.order) })),
    [date],
  )
  return state?.date === date ? state.jobs : null
}

export async function jobsBetween(from: string, to: string) {
  const snap = await getDocs(query(collection(db, 'jobs'), where('date', '>=', from), where('date', '<=', to), orderBy('date')))
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Job) }))
}

// ---- Property notes ----

function useNotesQuery(key: string, q: () => ReturnType<typeof query>) {
  const [state, setState] = useState<{ key: string; notes: WithId<JobNote>[] } | null>(null)
  useEffect(
    () => onSnapshot(q(), (snap) => setState({ key, notes: snap.docs.map((d) => ({ id: d.id, ...(d.data() as JobNote) })) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  return state?.key === key ? state.notes : null
}

/** Notes for one crew's day, grouped by job. */
export function useDayNotes(date: string, crew: string) {
  const notes = useNotesQuery(`${date}_${crew}`, () =>
    query(collection(db, 'jobNotes'), where('crew', '==', crew), where('date', '==', date)))
  return groupByJob(notes)
}

export function useCustomerNotes(customerId: string) {
  const notes = useNotesQuery(customerId, () => query(collection(db, 'jobNotes'), where('customerId', '==', customerId)))
  return groupByJob(notes)
}

function groupByJob(notes: WithId<JobNote>[] | null) {
  const m = new Map<string, WithId<JobNote>[]>()
  for (const n of [...(notes ?? [])].sort((a, b) => (a.createdAt?.toMillis() ?? Infinity) - (b.createdAt?.toMillis() ?? Infinity))) {
    m.set(n.jobId, [...(m.get(n.jobId) ?? []), n])
  }
  return m
}

export async function addNote(job: WithId<Job>, author: { email: string; name: string }, text: string, extra: boolean, amount?: number) {
  const note: Record<string, unknown> = {
    jobId: job.id, customerId: job.customerId, date: job.date, crew: job.crew,
    author: author.email, authorName: author.name, text: text.trim(), extra, createdAt: serverTimestamp(),
  }
  if (extra && amount && amount > 0) note.amount = Math.round(amount * 100) / 100
  await addDoc(collection(db, 'jobNotes'), note)
}

export async function notesBetween(from: string, to: string) {
  const snap = await getDocs(query(collection(db, 'jobNotes'), where('date', '>=', from), where('date', '<=', to)))
  return snap.docs.map((d) => d.data() as JobNote)
}

/** Every crew's property notes for one day, newest first (admin). */
export function useAllNotesOn(date: string) {
  const notes = useNotesQuery(`all_${date}`, () => query(collection(db, 'jobNotes'), where('date', '==', date)))
  return notes ? [...notes].sort((a, b) => (b.createdAt?.toMillis() ?? Infinity) - (a.createdAt?.toMillis() ?? Infinity)) : null
}

/** Last completed cut per customer over the past 6 weeks, for bi-weekly timing in the planner. */
export function useLastCompleted() {
  const [last, setLast] = useState<Map<string, string> | null>(null)
  useEffect(
    () =>
      onSnapshot(query(collection(db, 'jobs'), where('date', '>=', addDays(todayLocal(), -42))), (snap) => {
        const m = new Map<string, string>()
        snap.docs.forEach((d) => {
          const j = d.data() as Job
          if (j.status === 'completed' && (m.get(j.customerId) ?? '') < j.date) m.set(j.customerId, j.date)
        })
        setLast(m)
      }),
    [],
  )
  return last
}

// ---- Crew customer lookups (employees can only query within their crew) ----

export function useCrewCustomers(crew: string) {
  const [state, setState] = useState<{ crew: string; items: WithId<Customer>[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'customers'), where('crew', '==', crew)),
        (snap) => setState({ crew, items: snap.docs.map((d) => ({ id: d.id, ...(d.data() as Customer) })) }),
        (e) => setError(e.message),
      ),
    [crew],
  )
  return { items: state?.crew === crew ? state.items : null, error }
}

export function useCrewCustomer(id: string) {
  const [state, setState] = useState<{ id: string; c: WithId<Customer> | null } | null>(null)
  const [error, setError] = useState('')
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'customers', id),
        (d) => setState({ id, c: d.exists() ? { id: d.id, ...(d.data() as Customer) } : null }),
        (e) => setError(e.message),
      ),
    [id],
  )
  return { customer: state?.id === id ? state.c : undefined, error }
}

export function useCrewCustomerHistory(customerId: string, crew: string) {
  const key = `${crew}_${customerId}`
  const [state, setState] = useState<{ key: string; jobs: WithId<Job>[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'jobs'), where('crew', '==', crew), where('customerId', '==', customerId), orderBy('date', 'desc')),
        (snap) => setState({ key: `${crew}_${customerId}`, jobs: snap.docs.map((d) => ({ id: d.id, ...(d.data() as Job) })) }),
        (e) => setError(e.message),
      ),
    [crew, customerId],
  )
  return { jobs: state?.key === key ? state.jobs : null, error }
}

export function useCrewCustomerNotes(customerId: string, crew: string) {
  const notes = useNotesQuery(`crew_${crew}_${customerId}`, () =>
    query(collection(db, 'jobNotes'), where('crew', '==', crew), where('customerId', '==', customerId)))
  return groupByJob(notes)
}
