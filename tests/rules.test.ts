import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { addDoc, collection, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, Timestamp } from 'firebase/firestore'

let env: RulesTestEnvironment
const ADMIN = 'owner@example.com'
const EMP = 'crew1guy@example.com'
const OTHER = 'crew2guy@example.com'
const STRANGER = 'stranger@example.com'

const as = (email: string) => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const job = (over: Record<string, unknown> = {}) => ({
  date: '2027-05-03', crew: 'crew1', customerId: 'c1', customerName: 'Smith', address: '1 Main St',
  kind: 'regular', order: 1, status: 'scheduled', ...over,
})

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-clearview',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  })
})
afterAll(() => env.cleanup())
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, 'users', ADMIN), { email: ADMIN, name: 'Liam', role: 'admin', crew: 'crew1', active: true })
    await setDoc(doc(db, 'users', EMP), { email: EMP, name: 'Emp', role: 'employee', crew: 'crew1', active: true })
    await setDoc(doc(db, 'users', OTHER), { email: OTHER, name: 'Other', role: 'employee', crew: 'crew2', active: true })
    await setDoc(doc(db, 'customers', 'c1'), { name: 'Smith', address: '1 Main St', crew: 'crew1', active: true })
    await setDoc(doc(db, 'customers', 'c9'), { name: 'Other', address: '9 Main St', crew: 'crew2', active: true })
    await setDoc(doc(db, 'jobs', '2027-05-03_c1'), job())
    await setDoc(doc(db, 'jobs', '2027-05-03_c2'), job({ customerId: 'c2', status: 'completed', finishedAt: Timestamp.now() }))
  })
})

describe('access', () => {
  it('blocks accounts not on the approved list', async () => {
    await assertFails(getDoc(doc(as(STRANGER), 'jobs', '2027-05-03_c1')))
    await assertFails(getDoc(doc(as(STRANGER), 'customers', 'c1')))
    await assertFails(getDoc(doc(as(STRANGER), 'customers', 'c9')))
  })
  it('blocks deactivated users', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'users', EMP), { active: false }))
    await assertFails(getDoc(doc(as(EMP), 'jobs', '2027-05-03_c1')))
  })
  it('lets a user read only their own approved-list entry', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'users', EMP)))
    await assertFails(getDoc(doc(as(EMP), 'users', ADMIN)))
  })
  it('lets crews read only their own crew\'s customers, and never change them', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'customers', 'c1')))
    await assertFails(getDoc(doc(as(EMP), 'customers', 'c9')))
    await assertFails(updateDoc(doc(as(EMP), 'customers', 'c1'), { notes: 'x' }))
    await assertSucceeds(getDocs(query(collection(as(EMP), 'customers'), where('crew', '==', 'crew1'))))
    await assertFails(getDocs(collection(as(EMP), 'customers')))
  })
  it('keeps the user list admin-only', async () => {
    await assertFails(setDoc(doc(as(EMP), 'users', EMP), { role: 'admin', crew: 'crew1', active: true }))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'customers', 'c3'), { name: 'New', active: true }))
  })
  it("hides other crews' jobs", async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'jobs', '2027-05-03_c1')))
    await assertFails(getDoc(doc(as(OTHER), 'jobs', '2027-05-03_c1')))
  })
})

describe('employee job updates', () => {
  const ref = () => doc(as(EMP), 'jobs', '2027-05-03_c1')

  it('starts and completes a job with server times', async () => {
    await assertSucceeds(updateDoc(ref(), { status: 'in_progress', startedAt: serverTimestamp() }))
    await assertSucceeds(
      updateDoc(ref(), { status: 'completed', finishedAt: serverTimestamp(), completedBy: EMP, notes: 'Gate locked' }),
    )
  })
  it('rejects times set from the phone clock', async () => {
    await assertFails(updateDoc(ref(), { status: 'in_progress', startedAt: Timestamp.fromDate(new Date(2020, 1, 1)) }))
  })
  it('can skip or postpone without starting', async () => {
    await assertSucceeds(updateDoc(ref(), { status: 'postponed', finishedAt: serverTimestamp(), completedBy: EMP }))
  })
  it('cannot change a finished job', async () => {
    await assertFails(updateDoc(doc(as(EMP), 'jobs', '2027-05-03_c2'), { notes: 'edit' }))
    await assertFails(updateDoc(doc(as(EMP), 'jobs', '2027-05-03_c2'), { status: 'in_progress', startedAt: serverTimestamp() }))
  })
  it('cannot complete twice', async () => {
    await updateDoc(ref(), { status: 'in_progress', startedAt: serverTimestamp() })
    await updateDoc(ref(), { status: 'completed', finishedAt: serverTimestamp(), completedBy: EMP })
    await assertFails(updateDoc(ref(), { status: 'completed', finishedAt: serverTimestamp(), completedBy: EMP }))
  })
  it('cannot edit other fields like the address or date', async () => {
    await assertFails(updateDoc(ref(), { date: '2027-05-04' }))
    await assertFails(updateDoc(ref(), { status: 'in_progress', startedAt: serverTimestamp(), address: 'x' }))
  })
  it('cannot sign a job as someone else', async () => {
    await assertFails(updateDoc(ref(), { status: 'skipped', finishedAt: serverTimestamp(), completedBy: ADMIN }))
  })
  it('can carry a postponed job forward but not create arbitrary jobs', async () => {
    const db = as(EMP)
    await assertSucceeds(setDoc(doc(db, 'jobs', '2027-05-04_c1'), job({ date: '2027-05-04', movedFrom: '2027-05-03' })))
    await assertFails(setDoc(doc(db, 'jobs', '2027-05-05_c1'), job({ date: '2027-05-05' })))
    await assertFails(setDoc(doc(db, 'jobs', '2027-05-06_c1'), job({ date: '2027-05-06', movedFrom: 'x', status: 'completed' })))
  })
  it('cannot delete jobs', async () => {
    await assertFails(
      (await import('firebase/firestore')).deleteDoc(ref()),
    )
  })
  it('can list their crew\'s day but not query everything', async () => {
    const db = as(EMP)
    await assertSucceeds(getDocs(query(collection(db, 'jobs'), where('crew', '==', 'crew1'), where('date', '==', '2027-05-03'))))
    await assertFails(getDocs(query(collection(db, 'jobs'), where('date', '==', '2027-05-03'))))
  })
  it('postpones with carry-over to a new route in one transaction', async () => {
    const db = as(EMP)
    await assertSucceeds(runTransaction(db, async (tx) => {
      await tx.get(doc(db, 'jobs', '2027-05-04_c1'))
      await tx.get(doc(db, 'routes', '2027-05-04_crew1'))
      tx.update(doc(db, 'jobs', '2027-05-03_c1'), { status: 'postponed', finishedAt: serverTimestamp(), completedBy: EMP })
      tx.set(doc(db, 'jobs', '2027-05-04_c1'), job({ date: '2027-05-04', order: 1001, movedFrom: '2027-05-03' }))
      tx.set(doc(db, 'routes', '2027-05-04_crew1'), { date: '2027-05-04', crew: 'crew1', assignedTo: [EMP], status: 'planned' })
    }))
  })
  it('cannot create a route for another crew', async () => {
    await assertFails(setDoc(doc(as(EMP), 'routes', '2027-05-04_crew2'), { date: '2027-05-04', crew: 'crew2', status: 'planned' }))
  })
})

describe('property notes', () => {
  const note = (over: Record<string, unknown> = {}) => ({
    jobId: '2027-05-03_c2', customerId: 'c2', date: '2027-05-03', crew: 'crew1', author: EMP, authorName: 'Emp',
    text: 'Did hedge trimming', extra: true, amount: 50, createdAt: serverTimestamp(), ...over,
  })
  it('lets crews add notes, even on a finished job', async () => {
    await assertSucceeds(addDoc(collection(as(EMP), 'jobNotes'), note()))
  })
  it('rejects notes signed as someone else, for another crew, or for a job that does not match', async () => {
    await assertFails(addDoc(collection(as(EMP), 'jobNotes'), note({ author: ADMIN })))
    await assertFails(addDoc(collection(as(OTHER), 'jobNotes'), note({ author: OTHER, crew: 'crew2' })))
    await assertFails(addDoc(collection(as(EMP), 'jobNotes'), note({ customerId: 'c1' })))
    await assertFails(addDoc(collection(as(EMP), 'jobNotes'), note({ createdAt: Timestamp.fromDate(new Date(2020, 1, 1)) })))
  })
  it('crews cannot edit notes; the admin can read them', async () => {
    let id = ''
    await env.withSecurityRulesDisabled(async (ctx) => { id = (await addDoc(collection(ctx.firestore(), 'jobNotes'), { ...note(), createdAt: Timestamp.now() })).id })
    await assertFails(updateDoc(doc(as(EMP), 'jobNotes', id), { amount: 500 }))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'jobNotes', id)))
    await assertFails(getDoc(doc(as(OTHER), 'jobNotes', id)))
  })
})

describe('billing data', () => {
  const adminOnly = ['billingProfiles', 'serviceRecords', 'invoices', 'payments', 'creditNotes', 'billingRuns', 'auditLog', 'creditAdjustments']
  const serverOnly = ['invoiceLinks', 'counters', 'stripeEvents', 'emailEvents', 'emailQueue', 'emailMessages']
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      for (const c of [...adminOnly, ...serverOnly, 'services', 'settings']) await setDoc(doc(db, c, 'x1'), { customerId: 'c1', crew: 'crew1', amount: 5000 })
    })
  })

  it('hides every billing collection from crews, even for their own customers', async () => {
    for (const c of [...adminOnly, ...serverOnly, 'services', 'settings']) {
      await assertFails(getDoc(doc(as(EMP), c, 'x1')))
      await assertFails(getDocs(query(collection(as(EMP), c), where('customerId', '==', 'c1'))))
      await assertFails(setDoc(doc(as(EMP), c, 'x2'), { customerId: 'c1', amount: 1 }))
    }
  })
  it('hides billing data from accounts not on the approved list', async () => {
    for (const c of [...adminOnly, ...serverOnly, 'services', 'settings']) await assertFails(getDoc(doc(as(STRANGER), c, 'x1')))
  })
  it('lets the admin read money records but never write them from the browser', async () => {
    for (const c of adminOnly) {
      await assertSucceeds(getDoc(doc(as(ADMIN), c, 'x1')))
      await assertFails(setDoc(doc(as(ADMIN), c, 'x2'), { customerId: 'c1', amount: 1 }))
      await assertFails(updateDoc(doc(as(ADMIN), c, 'x1'), { amount: 1 }))
    }
  })
  it('keeps payment links, counters and webhook logs server-only, even from the admin', async () => {
    for (const c of serverOnly) {
      await assertFails(getDoc(doc(as(ADMIN), c, 'x1')))
      await assertFails(setDoc(doc(as(ADMIN), c, 'x2'), { n: 1 }))
    }
  })
  it('lets the admin manage the service catalogue and billing settings', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'services', 'weekly-mowing'), { name: 'Weekly mowing', defaultPrice: 5000, tax: 'taxable', active: true }))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'settings', 'billing'), { defaultTermsDays: 15 }))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'settings', 'billing')))
  })
  it('cuts off a deactivated admin', async () => {
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'users', ADMIN), { active: false }))
    await assertFails(getDoc(doc(as(ADMIN), 'invoices', 'x1')))
  })
})
