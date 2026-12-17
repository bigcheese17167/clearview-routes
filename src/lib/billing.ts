import { useEffect, useState } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query, setDoc, where, writeBatch } from 'firebase/firestore'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { app, db } from './firebase'
import type { WithId } from './data'
import type { BillingProfile, BillingSettings, Service, ServiceRecord, ServiceRecordStatus } from '../../shared/billingTypes'
import type { CorrectionInput } from '../../shared/serviceRecords'
import type { BillingProfileInput } from '../../shared/billingProfile'
import { STANDARD_SERVICES } from '../../shared/billingProfile'
import { DEFAULT_BILLING_SETTINGS, FUNCTIONS_REGION } from '../../shared/billingSettings'

const functions = getFunctions(app, FUNCTIONS_REGION)

function useDoc<T>(path: string, enabled = true) {
  const [data, setData] = useState<T | null | undefined>(undefined) // undefined = loading, null = missing
  const [error, setError] = useState('')
  useEffect(() => {
    if (!enabled) return
    return onSnapshot(doc(db, path), (s) => setData(s.exists() ? (s.data() as T) : null), (e) => setError(e.message))
  }, [path, enabled])
  return { data, error }
}

export function useServices() {
  const [items, setItems] = useState<WithId<Service>[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => onSnapshot(query(collection(db, 'services'), orderBy('name')),
    (s) => setItems(s.docs.map((d) => ({ id: d.id, ...(d.data() as Service) }))),
    (e) => setError(e.message)), [])
  return { items, error }
}

export const saveService = (id: string, s: Service) => setDoc(doc(db, 'services', id), s)

/** Adds any standard service that isn't in the catalogue yet, without a price. Leaves existing ones alone. */
export async function addStandardServices(existing: Set<string>) {
  const batch = writeBatch(db)
  let n = 0
  for (const s of STANDARD_SERVICES) {
    if (existing.has(s.id)) continue
    batch.set(doc(db, 'services', s.id), { name: s.name, category: s.category, defaultPrice: null, tax: 'taxable', active: true } satisfies Service)
    n++
  }
  if (n) await batch.commit()
  return n
}

/** Billing settings, with the starting values filled in until the first save. */
export function useBillingSettings() {
  const { data, error } = useDoc<BillingSettings>('settings/billing')
  return { settings: data === undefined ? null : { ...DEFAULT_BILLING_SETTINGS, ...(data ?? {}) }, saved: !!data, error }
}

export const saveBillingSettings = (s: BillingSettings) =>
  setDoc(doc(db, 'settings', 'billing'), Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)))

export const useBillingProfile = (customerId: string) => useDoc<BillingProfile>(`billingProfiles/${customerId}`, !!customerId)

const saveProfileFn = httpsCallable<{ customerId: string; profile: BillingProfileInput }, { ok: boolean }>(functions, 'saveBillingProfile')

function serverError(e: unknown): Error {
  const err = e as { code?: string; message?: string; details?: { problems?: string[] } }
  if (err.details?.problems) return new Error(err.details.problems.join(' '))
  if (err.code === 'functions/not-found' || err.code === 'functions/internal' || err.code === 'functions/unavailable')
    return new Error('Billing isn\'t switched on yet: the server part needs the Firebase Blaze plan and a deploy.')
  return new Error(err.message ?? 'Could not save.')
}

/** Saved on the server, which checks it, keeps balances untouched and writes the audit log. */
export async function saveBillingProfile(customerId: string, profile: BillingProfileInput) {
  try {
    await saveProfileFn({ customerId, profile })
  } catch (e) {
    throw serverError(e)
  }
}

/** Service records by status (newest first), or the latest 200 of any status. Small sets, so sorted here, no index needed. */
export function useServiceRecords(status: ServiceRecordStatus | 'all') {
  const [loaded, setLoaded] = useState<{ status: string; items: WithId<ServiceRecord>[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const q = status === 'all'
      ? query(collection(db, 'serviceRecords'), orderBy('date', 'desc'), limit(200))
      : query(collection(db, 'serviceRecords'), where('status', '==', status))
    return onSnapshot(q, (s) => setLoaded({ status, items: s.docs.map((d) => ({ id: d.id, ...(d.data() as ServiceRecord) })).sort((a, b) => b.date.localeCompare(a.date) || a.customerName.localeCompare(b.customerName)) }),
      (e) => setError(e.message))
  }, [status])
  return { items: loaded?.status === status ? loaded.items : null, error }
}

const correctFn = httpsCallable<CorrectionInput & { jobId: string }, { ok: boolean }>(functions, 'correctServiceRecord')

/** Changes go through the server, which refuses invoiced visits and logs before and after. */
export async function correctServiceRecord(jobId: string, change: CorrectionInput) {
  try {
    await correctFn({ jobId, ...change })
  } catch (e) {
    throw serverError(e)
  }
}
