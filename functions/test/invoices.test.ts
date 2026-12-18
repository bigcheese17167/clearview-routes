// Runs against the Firestore emulator: npm run test:functions (from the repo root).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getFirestore } from 'firebase-admin/firestore'
import type { CallableRequest } from 'firebase-functions/v2/https'
import {
  approveInvoices, createCreditNote, createInvoiceDraft, deleteInvoiceDraft, duplicateInvoice, getInvoicePdf, pdfStore,
  refreshInvoiceDraft, runMonthlyBilling, updateInvoiceDraft, voidInvoice,
} from '../src/invoices'
import { correctServiceRecord, syncServiceRecord } from '../src/serviceRecords'
import { previousMonth, todayInToronto } from '../../shared/dates'
import '../src/index'

process.env.GCLOUD_PROJECT ??= 'demo-clearview'
const db = () => getFirestore()
const ADMIN = 'owner@example.com'
const EMP = 'crew1guy@example.com'
const YEAR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' }).slice(0, 4)
const MONTH = '2027-05'

type Fn = { run: (r: CallableRequest<unknown>) => unknown }
const call = <T = Record<string, unknown>>(fn: Fn, data: unknown, email = ADMIN) =>
  fn.run({ data, auth: { uid: email, token: { email, email_verified: true } } } as unknown as CallableRequest<unknown>) as Promise<T>
const inv = async (id: string) => (await db().doc(`invoices/${id}`).get()).data()!
const rec = async (id: string) => (await db().doc(`serviceRecords/${id}`).get()).data()!
const stored = new Map<string, Uint8Array>()

const record = (id: string, customerId: string, date: string, price: number | null, over: Record<string, unknown> = {}) =>
  db().doc(`serviceRecords/${id}`).set({
    customerId, customerName: customerId, jobId: id, date, address: `${customerId} St`, kind: 'regular', serviceId: 'weekly-mowing',
    description: 'Weekly mowing', price, extras: [], tax: 'taxable', status: price == null ? 'needs-price' : 'unbilled', ...over,
  })
const profile = (id: string, over: Record<string, unknown> = {}) =>
  db().doc(`billingProfiles/${id}`).set({ emails: [`${id}@example.com`], arrangement: 'per-visit', prices: {}, termsDays: 15, creditBalance: 0, prepaidBalance: 0, onHold: false, ...over })

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under the Firestore emulator')
  pdfStore.save = async (p, b) => { stored.set(p, b) }
  pdfStore.load = async (p) => stored.get(p) ?? null
})
beforeEach(async () => {
  stored.clear()
  const cols = ['users', 'customers', 'services', 'billingProfiles', 'auditLog', 'settings', 'jobs', 'jobNotes', 'serviceRecords', 'invoices', 'billingRuns', 'counters', 'creditNotes']
  for (const c of cols) for (const d of (await db().collection(c).get()).docs) await d.ref.delete()
  await db().doc(`users/${ADMIN}`).set({ email: ADMIN, role: 'admin', active: true, crew: 'crew1', name: 'Liam' })
  await db().doc(`users/${EMP}`).set({ email: EMP, role: 'employee', active: true, crew: 'crew1', name: 'Emp' })
  for (const c of ['c1', 'c2', 'c3']) await db().doc(`customers/${c}`).set({ name: c.toUpperCase(), address: `${c} St`, schedule: 'weekly', active: true })
  await db().doc('settings/billing').set({ hstNumber: '123456789 RT0001', autoServiceRecords: true })
  await profile('c1')
  await profile('c2', { arrangement: 'monthly', monthlyFee: 16000 })
  await profile('c3', { arrangement: 'one-time' })
  await record('r1', 'c1', '2027-05-03', 4500)
  await record('r2', 'c1', '2027-05-10', 4500)
  await record('r3', 'c1', '2027-06-02', 4500) // next month: not on May's invoice
  await record('r4', 'c2', '2027-05-04', 4000)
  await record('r5', 'c1', '2027-05-17', null) // needs a price
  await record('r6', 'c3', '2027-05-05', 9000)
})

describe('month-end run', () => {
  it('drafts one invoice per customer with that month’s billable visits, and reserves them', async () => {
    const r = await runMonthlyBilling(MONTH, ADMIN)
    expect(r.created.sort()).toEqual([`${MONTH}_c1`, `${MONTH}_c2`])
    expect(r.needsPrice).toBe(1)
    const a = await inv(`${MONTH}_c1`)
    expect(a).toMatchObject({ status: 'draft', recordIds: ['r1', 'r2'], subtotal: 9000, hstAmount: 1170, total: 10170, period: { from: '2027-05-01', to: '2027-05-31' } })
    expect((await inv(`${MONTH}_c2`)).total).toBe(18080) // $160 fee + 13%
    expect((await rec('r1')).invoiceId).toBe(`${MONTH}_c1`)
    expect((await rec('r3')).invoiceId).toBeUndefined()
    expect((await rec('r6')).invoiceId).toBeUndefined() // one-time customers aren't in the run
  })
  it('bills a customer with visits but no billing profile yet, per visit', async () => {
    await db().doc('billingProfiles/c1').delete()
    const r = await runMonthlyBilling(MONTH, ADMIN)
    expect(r.created).toContain(`${MONTH}_c1`)
    expect((await inv(`${MONTH}_c1`)).billTo).toEqual({ name: 'C1', emails: [], address: 'c1 St' })
  })
  it('running again, even at the same time, never makes a second set', async () => {
    await Promise.all([runMonthlyBilling(MONTH, ADMIN), runMonthlyBilling(MONTH, ADMIN)])
    const again = await runMonthlyBilling(MONTH, ADMIN)
    expect(again.created).toEqual([])
    expect((await db().collection('invoices').get()).size).toBe(2)
  }, 30_000) // two runs fighting over the same documents: the emulator's transaction retries can take several seconds on CI
  it('a deleted draft frees its visits and a rerun doesn’t bring it back', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    await call(deleteInvoiceDraft, { invoiceId: `${MONTH}_c1` })
    expect((await rec('r1')).invoiceId).toBeUndefined()
    expect((await runMonthlyBilling(MONTH, ADMIN)).created).toEqual([])
  })
})

describe('one customer’s month invoice', () => {
  it('shares the run’s record, so the month-end run won’t bill that month again', async () => {
    const ym = previousMonth(todayInToronto()).label // Windsor's last month, whatever the machine's time zone
    await record('m1', 'c2', `${ym}-05`, 4000)
    const { invoiceId } = await call<{ invoiceId: string }>(createInvoiceDraft, { customerId: 'c2', type: 'month' })
    expect(invoiceId).toBe(`${ym}_c2`)
    await expect(call(createInvoiceDraft, { customerId: 'c2', type: 'month' })).rejects.toThrow('already has')
    const r = await runMonthlyBilling(undefined, ADMIN)
    expect(r.created).not.toContain(`${ym}_c2`)
  })
})

describe('editing drafts', () => {
  it('a corrected visit updates its draft; a cancelled one comes off it', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    await call(correctServiceRecord, { jobId: 'r1', price: 5000, reason: 'New price' })
    expect((await inv(`${MONTH}_c1`)).subtotal).toBe(9500)
    await call(correctServiceRecord, { jobId: 'r2', cancel: true, reason: 'Rained out' })
    const a = await inv(`${MONTH}_c1`)
    expect(a.recordIds).toEqual(['r1'])
    expect((await rec('r2')).invoiceId).toBeUndefined()
  })
  it('refresh picks up a visit priced after the draft was built', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    await call(correctServiceRecord, { jobId: 'r5', price: 4500, reason: 'Priced' })
    await call(refreshInvoiceDraft, { invoiceId: `${MONTH}_c1` })
    expect((await inv(`${MONTH}_c1`)).recordIds.sort()).toEqual(['r1', 'r2', 'r5'])
  })
  it('hand-added lines, discounts and removed visits', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    await call(updateInvoiceDraft, { invoiceId: `${MONTH}_c1`, manualLines: [{ description: 'Mulch', quantity: 2, unitPrice: 4000, tax: 'taxable' }], discounts: [{ description: 'Loyalty', amount: 1000 }], removeRecordIds: ['r2'] })
    const a = await inv(`${MONTH}_c1`)
    expect(a.lines.map((l: { description: string }) => l.description)).toEqual(['Weekly mowing', 'Mulch'])
    expect(a).toMatchObject({ subtotal: 12500, discountTotal: 1000, hstAmount: 1495, total: 12995 })
    expect((await rec('r2')).invoiceId).toBeUndefined()
  })
})

describe('approving', () => {
  it('numbers in order with no gaps or repeats when approved at the same time', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    const { invoiceId } = await call<{ invoiceId: string }>(createInvoiceDraft, { customerId: 'c3', type: 'one-time', includeVisits: true })
    const ids = [`${MONTH}_c1`, `${MONTH}_c2`, invoiceId]
    await Promise.all(ids.map((id) => call(approveInvoices, { invoiceIds: [id] })))
    const numbers = (await Promise.all(ids.map(inv))).map((i) => i.number).sort()
    expect(numbers).toEqual([`CV-${YEAR}-0001`, `CV-${YEAR}-0002`, `CV-${YEAR}-0003`])
  })
  it('locks the invoice, marks visits invoiced, stores the PDF, and approving twice does nothing', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    const id = `${MONTH}_c1`
    const res = await call<{ results: { status: string }[] }>(approveInvoices, { invoiceIds: [id, id] })
    expect(res.results.map((r) => r.status)).toEqual(['approved', 'already-issued'])
    const a = await inv(id)
    expect(a).toMatchObject({ status: 'approved', number: `CV-${YEAR}-0001`, issuedBy: ADMIN, pdfPath: `invoices/${id}.pdf` })
    expect(a.dueDate > a.issueDate).toBe(true)
    expect(typeof a.createdAt.toDate).toBe('function') // timestamps survive a rewrite
    expect(typeof a.issuedAt.toDate).toBe('function')
    expect((await rec('r1')).status).toBe('invoiced')
    expect(Buffer.from(stored.get(`invoices/${id}.pdf`)!).subarray(0, 5).toString()).toBe('%PDF-')
    await expect(call(updateInvoiceDraft, { invoiceId: id, manualLines: [] })).rejects.toThrow('already issued')
    // An invoiced visit can no longer be corrected, and undoing its job leaves the invoice alone.
    await expect(call(correctServiceRecord, { jobId: 'r1', price: 1, reason: 'x' })).rejects.toThrow('already on an invoice')
  })
  it('refuses a draft whose visit changed underneath it', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    await db().doc('serviceRecords/r1').update({ status: 'cancelled' })
    const res = await call<{ results: { status: string; message: string }[] }>(approveInvoices, { invoiceIds: [`${MONTH}_c1`] })
    expect(res.results[0]).toMatchObject({ status: 'error', message: expect.stringContaining('refresh') })
    expect((await inv(`${MONTH}_c1`)).status).toBe('draft')
  })
  it('prepaid customers: the balance is used when issued and given back if voided', async () => {
    await profile('c1', { arrangement: 'prepaid', prepaidBalance: 6000 })
    await runMonthlyBilling(MONTH, ADMIN)
    const id = `${MONTH}_c1`
    expect(await inv(id)).toMatchObject({ prepaidUsed: 6000, subtotal: 3000 })
    await call(approveInvoices, { invoiceIds: [id] })
    expect((await db().doc('billingProfiles/c1').get()).data()?.prepaidBalance).toBe(0)
    await call(voidInvoice, { invoiceId: id, reason: 'Wrong customer' })
    expect((await db().doc('billingProfiles/c1').get()).data()?.prepaidBalance).toBe(6000)
  })
  it('a job un-completed after invoicing leaves the invoice and record alone', async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    await call(approveInvoices, { invoiceIds: [`${MONTH}_c1`] })
    await db().doc('jobs/r1').set({ date: '2027-05-03', customerId: 'c1', status: 'skipped' })
    expect(await syncServiceRecord('r1')).toBe('invoiced')
    expect((await inv(`${MONTH}_c1`)).status).toBe('approved')
  })
})

describe('after issuing', () => {
  const issue = async () => {
    await runMonthlyBilling(MONTH, ADMIN)
    await call(approveInvoices, { invoiceIds: [`${MONTH}_c1`] })
    return `${MONTH}_c1`
  }
  it('void frees the visits to bill again (or writes them off)', async () => {
    const id = await issue()
    await expect(call(voidInvoice, { invoiceId: id })).rejects.toThrow('why')
    await call(voidInvoice, { invoiceId: id, reason: 'Billed wrong address' })
    expect(await inv(id)).toMatchObject({ status: 'void', balance: 0, number: `CV-${YEAR}-0001` })
    expect(await rec('r1')).toMatchObject({ status: 'unbilled' })
    expect((await rec('r1')).invoiceId).toBeUndefined()
    const { invoiceId } = await call<{ invoiceId: string }>(createInvoiceDraft, { customerId: 'c1', type: 'one-time', includeVisits: true })
    expect((await inv(invoiceId)).recordIds.sort()).toEqual(['r1', 'r2', 'r3'])
  })
  it('credit notes are numbered, come off the balance, and can’t exceed it', async () => {
    const id = await issue()
    const r = await call<{ number: string }>(createCreditNote, { invoiceId: id, amount: 2260, reason: 'Missed a cut' })
    expect(r.number).toBe(`CN-${YEAR}-0001`)
    expect(await inv(id)).toMatchObject({ total: 10170, creditNoteTotal: 2260, balance: 7910 })
    const note = (await db().collection('creditNotes').get()).docs[0].data()
    expect(note).toMatchObject({ amount: 2260, hstAmount: 260, invoiceNumber: `CV-${YEAR}-0001` })
    await expect(call(createCreditNote, { invoiceId: id, amount: 7911, reason: 'x' })).rejects.toThrow('still owing')
  })
  it('duplicate makes a new draft with the same lines and no visits attached', async () => {
    const id = await issue()
    const { invoiceId } = await call<{ invoiceId: string }>(duplicateInvoice, { invoiceId: id })
    const d = await inv(invoiceId)
    expect(d).toMatchObject({ status: 'draft', source: 'duplicate', recordIds: [], total: 10170, duplicateOf: id })
    expect(d.lines.every((l: { manual: boolean; serviceRecordId?: string }) => l.manual && !l.serviceRecordId)).toBe(true)
  })
  it('the PDF is served from storage, or drawn again if it is missing', async () => {
    const id = await issue()
    stored.clear()
    const r = await call<{ filename: string; base64: string }>(getInvoicePdf, { invoiceId: id })
    expect(r.filename).toBe(`CV-${YEAR}-0001.pdf`)
    expect(Buffer.from(r.base64, 'base64').subarray(0, 5).toString()).toBe('%PDF-')
    expect(stored.has(`invoices/${id}.pdf`)).toBe(true)
  })
})

describe('permissions and one-time invoices', () => {
  it('employees can’t touch invoices', async () => {
    await expect(call(createInvoiceDraft, { customerId: 'c1', type: 'one-time' }, EMP)).rejects.toThrow('Only an admin')
    await expect(call(approveInvoices, { invoiceIds: ['x'] }, EMP)).rejects.toThrow('Only an admin')
  })
  it('a one-time invoice for a side job, built by hand', async () => {
    const { invoiceId } = await call<{ invoiceId: string }>(createInvoiceDraft, { customerId: 'c3', type: 'one-time', includeVisits: false })
    await call(updateInvoiceDraft, { invoiceId, manualLines: [{ description: 'Sod installation', quantity: 1, unitPrice: 50000, tax: 'taxable' }] })
    expect(await inv(invoiceId)).toMatchObject({ source: 'one-time', recordIds: [], total: 56500 })
  })
})
