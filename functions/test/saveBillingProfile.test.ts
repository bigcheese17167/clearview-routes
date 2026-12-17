// Runs against the Firestore emulator: npm run test:functions (from the repo root).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getFirestore } from 'firebase-admin/firestore'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { saveBillingProfile } from '../src/billingProfiles'
import '../src/index'

process.env.GCLOUD_PROJECT ??= 'demo-clearview'
const db = () => getFirestore()
const ADMIN = 'owner@example.com'
const EMP = 'crew1guy@example.com'

const call = (email: string | null, data: unknown) =>
  saveBillingProfile.run({ data, auth: email ? { uid: email, token: { email, email_verified: true } } : undefined } as unknown as CallableRequest<unknown>)
const profile = (over: Record<string, unknown> = {}) => ({ emails: ['pat@example.com'], arrangement: 'per-visit', prices: { 'weekly-mowing': 4500 }, termsDays: 15, onHold: false, ...over })

beforeAll(() => { if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under the Firestore emulator') })
beforeEach(async () => {
  const cols = ['users', 'customers', 'services', 'billingProfiles', 'auditLog', 'settings']
  for (const c of cols) for (const d of (await db().collection(c).get()).docs) await d.ref.delete()
  await db().doc(`users/${ADMIN}`).set({ email: ADMIN, role: 'admin', active: true, crew: 'crew1', name: 'Liam' })
  await db().doc(`users/${EMP}`).set({ email: EMP, role: 'employee', active: true, crew: 'crew1', name: 'Emp' })
  await db().doc('customers/c1').set({ name: 'Pat', address: '1 Main St', crew: 'crew1', active: true })
  await db().doc('services/weekly-mowing').set({ name: 'Weekly mowing', category: 'mowing', defaultPrice: 5000, tax: 'taxable', active: true })
})

describe('saveBillingProfile', () => {
  it('saves a new profile with zero balances and logs it', async () => {
    await call(ADMIN, { customerId: 'c1', profile: profile() })
    const saved = (await db().doc('billingProfiles/c1').get()).data()
    expect(saved).toMatchObject({ emails: ['pat@example.com'], prices: { 'weekly-mowing': 4500 }, creditBalance: 0, prepaidBalance: 0 })
    const log = (await db().collection('auditLog').get()).docs.map((d) => d.data())
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ actor: ADMIN, action: 'billingProfile.create', target: 'billingProfiles/c1' })
  })
  it('keeps balances when the profile is edited, and logs before and after', async () => {
    await db().doc('billingProfiles/c1').set({ ...profile(), creditBalance: 1200, prepaidBalance: 5000 })
    await call(ADMIN, { customerId: 'c1', profile: { ...profile({ termsDays: 30 }), creditBalance: 0 } })
    expect((await db().doc('billingProfiles/c1').get()).data()).toMatchObject({ termsDays: 30, creditBalance: 1200, prepaidBalance: 5000 })
    const [entry] = (await db().collection('auditLog').get()).docs.map((d) => d.data())
    expect(entry).toMatchObject({ action: 'billingProfile.update', before: { termsDays: 15 }, after: { termsDays: 30 } })
  })
  it('refuses crews and signed-out callers', async () => {
    await expect(call(EMP, { customerId: 'c1', profile: profile() })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(null, { customerId: 'c1', profile: profile() })).rejects.toMatchObject({ code: 'unauthenticated' })
    expect((await db().doc('billingProfiles/c1').get()).exists).toBe(false)
  })
  it('refuses a deactivated admin', async () => {
    await db().doc(`users/${ADMIN}`).update({ active: false })
    await expect(call(ADMIN, { customerId: 'c1', profile: profile() })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('refuses unknown customers and bad input, saving nothing', async () => {
    await expect(call(ADMIN, { customerId: 'ghost', profile: profile() })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call(ADMIN, { customerId: '../users/x', profile: profile() })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(ADMIN, { customerId: 'c1', profile: profile({ prices: { 'weekly-mowing': -1 } }) })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect((await db().collection('auditLog').get()).size).toBe(0)
  })
})
