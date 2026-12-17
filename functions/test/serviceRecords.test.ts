// Runs against the Firestore emulator: npm run test:functions (from the repo root).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getFirestore } from 'firebase-admin/firestore'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { addExtraFromNote, correctServiceRecord, syncServiceRecord } from '../src/serviceRecords'
import '../src/index'

process.env.GCLOUD_PROJECT ??= 'demo-clearview'
const db = () => getFirestore()
const ADMIN = 'owner@example.com'
const EMP = 'crew1guy@example.com'
const JOB = '2027-05-03_c1'
const rec = async () => (await db().doc(`serviceRecords/${JOB}`).get()).data()
const log = async () => (await db().collection('auditLog').get()).docs.map((d) => d.data())
const call = (email: string, data: unknown) =>
  correctServiceRecord.run({ data, auth: { uid: email, token: { email, email_verified: true } } } as unknown as CallableRequest<unknown>)
const setJob = (over: Record<string, unknown> = {}) => db().doc(`jobs/${JOB}`).set({
  date: '2027-05-03', crew: 'crew1', customerId: 'c1', customerName: 'Pat', address: '1 Main St', kind: 'regular', order: 1, status: 'completed', completedBy: EMP, ...over,
})

beforeAll(() => { if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under the Firestore emulator') })
beforeEach(async () => {
  const cols = ['users', 'customers', 'services', 'billingProfiles', 'auditLog', 'settings', 'jobs', 'jobNotes', 'serviceRecords']
  for (const c of cols) for (const d of (await db().collection(c).get()).docs) await d.ref.delete()
  await db().doc(`users/${ADMIN}`).set({ email: ADMIN, role: 'admin', active: true, crew: 'crew1', name: 'Liam' })
  await db().doc(`users/${EMP}`).set({ email: EMP, role: 'employee', active: true, crew: 'crew1', name: 'Emp' })
  await db().doc('customers/c1').set({ name: 'Pat', address: '1 Main St', schedule: 'weekly', active: true })
  await db().doc('services/weekly-mowing').set({ name: 'Weekly mowing', category: 'mowing', defaultPrice: 5000, tax: 'taxable', active: true })
  await db().doc('billingProfiles/c1').set({ emails: [], arrangement: 'per-visit', prices: { 'weekly-mowing': 4500 }, termsDays: 15, creditBalance: 0, prepaidBalance: 0, onHold: false })
  await db().doc('settings/billing').set({ autoServiceRecords: true })
})

describe('automatic service records', () => {
  it('does nothing while the switch is off', async () => {
    await db().doc('settings/billing').set({ autoServiceRecords: false })
    await setJob()
    expect(await syncServiceRecord(JOB)).toBe('off')
    expect(await rec()).toBeUndefined()
  })
  it('creates one record with the customer price, however many times it runs', async () => {
    await setJob()
    await Promise.all([syncServiceRecord(JOB), syncServiceRecord(JOB), syncServiceRecord(JOB)])
    expect(await rec()).toMatchObject({ customerId: 'c1', serviceId: 'weekly-mowing', price: 4500, status: 'unbilled', completedBy: EMP })
    expect((await db().collection('serviceRecords').get()).size).toBe(1)
  })
  it('keeps the price from the day when prices change later', async () => {
    await setJob()
    await syncServiceRecord(JOB)
    await db().doc('billingProfiles/c1').update({ 'prices.weekly-mowing': 6000 })
    await syncServiceRecord(JOB)
    expect((await rec())?.price).toBe(4500)
  })
  it('picks up extra-work notes from before and after completion, once each', async () => {
    await db().doc('jobNotes/n1').set({ jobId: JOB, customerId: 'c1', text: 'Bagged clippings', extra: true })
    await db().doc('jobNotes/n0').set({ jobId: JOB, customerId: 'c1', text: 'Dog in yard', extra: false })
    await setJob()
    await syncServiceRecord(JOB)
    await db().doc('jobNotes/n2').set({ jobId: JOB, customerId: 'c1', text: 'Trimmed hedges', extra: true, amount: 20 })
    await addExtraFromNote('n2')
    await addExtraFromNote('n2')
    const r = await rec()
    expect(r?.status).toBe('needs-price')
    expect(r?.extras.map((e: { noteId: string; amount: null }) => [e.noteId, e.amount])).toEqual([['n1', null], ['n2', null]])
  })
  it('an extra note on a job with no record yet creates the record once the job is completed', async () => {
    await setJob()
    await db().doc('jobNotes/n1').set({ jobId: JOB, customerId: 'c1', text: 'Hedges', extra: true })
    expect(await addExtraFromNote('n1')).toBe('created')
    expect((await rec())?.extras).toHaveLength(1)
  })
  it('cancels when completion is undone and restores when completed again', async () => {
    await setJob()
    await syncServiceRecord(JOB)
    await setJob({ status: 'in_progress' })
    expect(await syncServiceRecord(JOB)).toBe('cancelled')
    expect(await rec()).toMatchObject({ status: 'cancelled', cancelReason: 'job-undone' })
    await setJob()
    expect(await syncServiceRecord(JOB)).toBe('restored')
    expect((await rec())?.status).toBe('unbilled')
    expect((await log()).map((e) => e.action).sort()).toEqual(['serviceRecord.cancel', 'serviceRecord.restore'])
  })
  it('never touches an invoiced record when the job is undone or deleted', async () => {
    await setJob()
    await syncServiceRecord(JOB)
    await db().doc(`serviceRecords/${JOB}`).update({ status: 'invoiced', invoiceId: 'inv1' })
    await db().doc(`jobs/${JOB}`).delete()
    expect(await syncServiceRecord(JOB)).toBe('invoiced')
    expect((await rec())?.status).toBe('invoiced')
  })
  it('a cancelled-by-admin record stays cancelled', async () => {
    await setJob()
    await syncServiceRecord(JOB)
    await call(ADMIN, { jobId: JOB, cancel: true, reason: 'Free cut' })
    await syncServiceRecord(JOB)
    expect(await rec()).toMatchObject({ status: 'cancelled', cancelReason: 'admin' })
  })
  it('side jobs need a price, and the admin prices them with a logged correction', async () => {
    await setJob({ kind: 'side-job', description: 'Mulch beds' })
    await syncServiceRecord(JOB)
    expect(await rec()).toMatchObject({ serviceId: null, price: null, status: 'needs-price', description: 'Mulch beds' })
    await call(ADMIN, { jobId: JOB, price: 25000, reason: 'Quoted $250' })
    expect(await rec()).toMatchObject({ price: 25000, status: 'unbilled', corrected: true })
    const [entry] = await log()
    expect(entry).toMatchObject({ actor: ADMIN, action: 'serviceRecord.correct', before: { price: null }, after: { price: 25000 }, reason: 'Quoted $250' })
  })
  it('corrections are admin only and refuse bad input', async () => {
    await setJob()
    await syncServiceRecord(JOB)
    await expect(call(EMP, { jobId: JOB, price: 1, reason: 'x' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(ADMIN, { jobId: JOB, price: -5, reason: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call(ADMIN, { jobId: '../x', price: 1, reason: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(ADMIN, { jobId: 'nope', price: 1, reason: 'x' })).rejects.toMatchObject({ code: 'not-found' })
    expect((await rec())?.price).toBe(4500)
    expect(await log()).toHaveLength(0)
  })
})
