// Runs against the Firestore emulator: npm run test:functions (from the repo root). Nothing is really emailed:
// the mailer is replaced with a fake that records what would have been sent.
import { createHmac } from 'node:crypto'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getFirestore } from 'firebase-admin/firestore'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { approveInvoices, pdfStore, runMonthlyBilling, voidInvoice } from '../src/invoices'
import { handleResendEvent, MailError, mailer, processEmailQueue, sendInvoiceEmails, verifyWebhook, type OutgoingEmail } from '../src/emails'
import '../src/index'

process.env.GCLOUD_PROJECT ??= 'demo-clearview'
process.env.RESEND_API_KEY = 're_test_key'
const db = () => getFirestore()
const ADMIN = 'owner@example.com'
const MONTH = '2027-05'
const BUSINESS = 'clearviewlawns519@gmail.com'

type Fn = { run: (r: CallableRequest<unknown>) => unknown }
const call = <T = Record<string, unknown>>(fn: Fn, data: unknown, email = ADMIN) =>
  fn.run({ data, auth: { uid: email, token: { email, email_verified: true } } } as unknown as CallableRequest<unknown>) as Promise<T>
const inv = async (id: string) => (await db().doc(`invoices/${id}`).get()).data()!
const stored = new Map<string, Uint8Array>()
let sent: { email: OutgoingEmail; key: string }[] = []
let failNext: Error | null = null
let n = 0

const record = (id: string, customerId: string, date: string, price: number) =>
  db().doc(`serviceRecords/${id}`).set({
    customerId, customerName: customerId, jobId: id, date, address: `${customerId} St`, kind: 'regular', serviceId: 'weekly-mowing',
    description: 'Weekly mowing', price, extras: [], tax: 'taxable', status: 'unbilled',
  })
const profile = (id: string, emails: string[]) =>
  db().doc(`billingProfiles/${id}`).set({ emails, arrangement: 'per-visit', prices: {}, termsDays: 15, creditBalance: 0, prepaidBalance: 0, onHold: false })
const C1 = `${MONTH}_c1`
const C2 = `${MONTH}_c2`
const C3 = `${MONTH}_c3`

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under the Firestore emulator')
  pdfStore.save = async (p, b) => { stored.set(p, b) }
  pdfStore.load = async (p) => stored.get(p) ?? null
  mailer.pause = 0
  mailer.send = async (email, key) => {
    if (failNext) { const e = failNext; failNext = null; throw e }
    sent.push({ email, key })
    return { id: `msg_${++n}` }
  }
})
beforeEach(async () => {
  stored.clear(); sent = []; failNext = null; n = 0
  const cols = ['users', 'customers', 'billingProfiles', 'auditLog', 'settings', 'serviceRecords', 'invoices', 'billingRuns', 'counters', 'creditNotes', 'emailQueue', 'emailMessages', 'emailEvents']
  for (const c of cols) for (const d of (await db().collection(c).get()).docs) await d.ref.delete()
  await db().doc(`users/${ADMIN}`).set({ email: ADMIN, role: 'admin', active: true, crew: 'crew1', name: 'Liam' })
  for (const c of ['c1', 'c2', 'c3']) await db().doc(`customers/${c}`).set({ name: `Pat ${c.toUpperCase()}`, address: `${c} St`, schedule: 'weekly', active: true })
  await db().doc('settings/billing').set({ autoServiceRecords: true })
  await profile('c1', ['pat@example.com'])
  await profile('c2', ['sam@example.com', 'sam2@example.com'])
  await profile('c3', [])
  await record('r1', 'c1', '2027-05-03', 4500)
  await record('r2', 'c2', '2027-05-04', 4000)
  await record('r3', 'c3', '2027-05-05', 4000)
  await runMonthlyBilling(MONTH, ADMIN)
})

describe('sending invoices', () => {
  it('Approve and email: numbers, PDF attached, status sent; test mode sends to the business address only', async () => {
    const r = await call<{ emails: { sent: number; results: { status: string }[] } }>(approveInvoices, { invoiceIds: [C1], send: true })
    expect(r.emails.sent).toBe(1)
    expect(sent).toHaveLength(1)
    const { email, key } = sent[0]
    expect(email.to).toEqual([BUSINESS])
    expect(email.subject).toMatch(/^\[TEST for pat@example.com\] Invoice CV-\d{4}-0001 from ClearView Lawns$/)
    expect(email.from).toBe('ClearView Lawns <billing@clearviewlawns.ca>')
    expect(email.reply_to).toBe(BUSINESS)
    expect(email.attachments[0].filename).toMatch(/^CV-\d{4}-0001\.pdf$/)
    expect(Buffer.from(email.attachments[0].content, 'base64').subarray(0, 4).toString()).toBe('%PDF')
    expect(email.text).toContain('e-Transfer')
    expect(key).toBe(`invoice-${C1}-1`)
    const i = await inv(C1)
    expect(i.status).toBe('sent')
    expect(i.email).toMatchObject({ state: 'sent', messageId: 'msg_1', to: [BUSINESS], intended: ['pat@example.com'], test: true, attempt: 1 })
    expect(i.emailLog.map((l: { event: string }) => l.event)).toEqual(['Queued', 'Sent (test mode)'])
    expect((await db().doc('emailMessages/msg_1').get()).data()).toMatchObject({ invoiceId: C1 })
  })

  it('with test mode off, goes to every address on file', async () => {
    await db().doc('settings/billing').set({ emailTestMode: false }, { merge: true })
    await call(approveInvoices, { invoiceIds: [C2], send: true })
    expect(sent[0].email.to).toEqual(['sam@example.com', 'sam2@example.com'])
    expect(sent[0].email.subject).not.toContain('TEST')
    expect((await inv(C2)).email.test).toBe(false)
  })

  it('never emails twice by accident; Send again sends a new copy with a new idempotency key', async () => {
    await call(approveInvoices, { invoiceIds: [C1] })
    const first = await call<{ results: { status: string }[] }>(sendInvoiceEmails, { invoiceIds: [C1, C1] })
    expect(first.results.map((r) => r.status)).toEqual(['queued'])
    const twice = await call<{ results: { status: string }[] }>(sendInvoiceEmails, { invoiceIds: [C1] })
    expect(twice.results[0].status).toBe('already-sent')
    expect(sent).toHaveLength(1)
    await call(sendInvoiceEmails, { invoiceIds: [C1], again: true })
    expect(sent.map((s) => s.key)).toEqual([`invoice-${C1}-1`, `invoice-${C1}-2`])
    expect((await inv(C1)).email).toMatchObject({ state: 'sent', attempt: 2, messageId: 'msg_2' })
  })

  it('refuses drafts, voided invoices and customers with no email', async () => {
    const r = await call<{ results: { status: string; message: string }[] }>(sendInvoiceEmails, { invoiceIds: [C1] })
    expect(r.results[0]).toMatchObject({ status: 'error', message: expect.stringContaining('Approve') })
    await call(approveInvoices, { invoiceIds: [C3] })
    const none = await call<{ results: { status: string; message: string }[] }>(sendInvoiceEmails, { invoiceIds: [C3] })
    expect(none.results[0].message).toMatch(/no email address/)
    expect(sent).toHaveLength(0)
  })

  it('an invoice voided while waiting in the queue is not sent', async () => {
    await call(approveInvoices, { invoiceIds: [C1] })
    await call(sendInvoiceEmails, { invoiceIds: [C1] }).catch(() => null)
    expect(sent).toHaveLength(1) // control: sends normally
    sent = []
    await db().doc('settings/billing').set({ dailyEmailLimit: 1 }, { merge: true })
    await call(approveInvoices, { invoiceIds: [C2], send: true }) // over today's limit: waits
    await call(voidInvoice, { invoiceId: C2, reason: 'Wrong customer' })
    await db().doc(`counters/email-${new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })}`).delete()
    await processEmailQueue()
    expect(sent).toHaveLength(0)
    expect((await inv(C2)).email).toMatchObject({ state: 'failed', error: expect.stringContaining('voided') })
  })

  it('stays under the daily limit; the rest wait in the queue for the next run', async () => {
    await db().doc('settings/billing').set({ dailyEmailLimit: 1 }, { merge: true })
    const r = await call<{ emails: { sent: number; waiting: number } }>(approveInvoices, { invoiceIds: [C1, C2], send: true })
    expect(r.emails).toMatchObject({ sent: 1, waiting: 1 })
    expect((await inv(C2)).email.state).toBe('queued')
    expect((await inv(C2)).status).toBe('approved')
    // Next morning: a new day's count.
    await db().doc(`counters/email-${new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })}`).delete()
    expect(await processEmailQueue()).toMatchObject({ sent: 1, waiting: 0 })
    expect((await inv(C2)).status).toBe('sent')
  })

  it('a refused send shows the reason and can be sent again', async () => {
    failNext = new MailError('Resend refused the email: domain not verified')
    await call(approveInvoices, { invoiceIds: [C1], send: true })
    expect((await inv(C1)).email).toMatchObject({ state: 'failed', error: expect.stringContaining('domain not verified') })
    expect((await inv(C1)).status).toBe('approved')
    const r = await call<{ results: { status: string }[] }>(sendInvoiceEmails, { invoiceIds: [C1] })
    expect(r.results[0].status).toBe('queued')
    expect((await inv(C1)).status).toBe('sent')
  })

  it('without a Resend key nothing is lost: invoices wait in the queue', async () => {
    await call(approveInvoices, { invoiceIds: [C1] })
    process.env.RESEND_API_KEY = 'not-set'
    try {
      const r = await call<{ notSetUp: boolean; waiting: number }>(sendInvoiceEmails, { invoiceIds: [C1] })
      expect(r).toMatchObject({ notSetUp: true, waiting: 1 })
    } finally { process.env.RESEND_API_KEY = 're_test_key' }
    expect(await processEmailQueue()).toMatchObject({ sent: 1, waiting: 0 })
  })
})

describe('delivery reports', () => {
  const secret = `whsec_${Buffer.from('a-test-signing-secret').toString('base64')}`
  const sign = (id: string, ts: string, body: string) =>
    `v1,${createHmac('sha256', Buffer.from('a-test-signing-secret')).update(`${id}.${ts}.${body}`).digest('base64')}`

  it('checks the signature and refuses old or altered requests', () => {
    const ts = String(Math.floor(Date.now() / 1000))
    const body = '{"type":"email.delivered"}'
    expect(verifyWebhook(secret, { id: 'msg_a', timestamp: ts, signature: `v1,bad ${sign('msg_a', ts, body)}` }, body)).toBe(true)
    expect(verifyWebhook(secret, { id: 'msg_a', timestamp: ts, signature: sign('msg_a', ts, body) }, `${body} `)).toBe(false)
    expect(verifyWebhook(secret, { id: 'msg_a', timestamp: String(Number(ts) - 600), signature: sign('msg_a', String(Number(ts) - 600), body) }, body)).toBe(false)
    expect(verifyWebhook('', { id: 'msg_a', timestamp: ts, signature: sign('msg_a', ts, body) }, body)).toBe(false)
  })

  it('marks delivered, ignores repeats and late out-of-order reports, and shows bounces', async () => {
    await call(approveInvoices, { invoiceIds: [C1], send: true })
    const ev = (type: string, extra = {}) => ({ type, data: { email_id: 'msg_1', to: [BUSINESS], ...extra } })
    expect(await handleResendEvent('evt_1', ev('email.delivered'))).toBe('applied')
    expect(await handleResendEvent('evt_1', ev('email.delivered'))).toBe('duplicate')
    await handleResendEvent('evt_2', ev('email.sent')) // arrives late
    expect((await inv(C1)).email.state).toBe('delivered')
    await handleResendEvent('evt_3', ev('email.bounced', { bounce: { message: 'Mailbox does not exist' } }))
    const i = await inv(C1)
    expect(i.email).toMatchObject({ state: 'bounced', error: 'Mailbox does not exist' })
    expect(i.emailLog.map((l: { event: string }) => l.event)).toEqual(['Queued', 'Sent (test mode)', 'Delivered', 'Accepted by Resend', 'Bounced'])
  })

  it('a report about an older copy only goes in the history', async () => {
    await call(approveInvoices, { invoiceIds: [C1], send: true })
    await call(sendInvoiceEmails, { invoiceIds: [C1], again: true })
    await handleResendEvent('evt_9', { type: 'email.bounced', data: { email_id: 'msg_1', bounce: { message: 'old' } } })
    const i = await inv(C1)
    expect(i.email).toMatchObject({ state: 'sent', messageId: 'msg_2' })
    expect(i.emailLog.at(-1)).toMatchObject({ event: 'Bounced', messageId: 'msg_1' })
  })

  it('reports for unknown emails are recorded and ignored', async () => {
    expect(await handleResendEvent('evt_x', { type: 'email.delivered', data: { email_id: 'nope' } })).toBe('ignored')
    expect((await db().doc('emailEvents/evt_x').get()).exists).toBe(true)
  })
})
