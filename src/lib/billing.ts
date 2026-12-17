import { useEffect, useState } from 'react'
import { collection, doc, onSnapshot, orderBy, query, setDoc, writeBatch } from 'firebase/firestore'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { app, db } from './firebase'
import type { WithId } from './data'
import type { BillingProfile, BillingSettings, Service } from '../../shared/billingTypes'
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

/** Saved on the server, which checks it, keeps balances untouched and writes the audit log. */
export async function saveBillingProfile(customerId: string, profile: BillingProfileInput) {
  try {
    await saveProfileFn({ customerId, profile })
  } catch (e) {
    const err = e as { code?: string; message?: string; details?: { problems?: string[] } }
    if (err.details?.problems) throw new Error(err.details.problems.join(' '))
    if (err.code === 'functions/not-found' || err.code === 'functions/internal' || err.code === 'functions/unavailable')
      throw new Error('Billing isn\'t switched on yet: the server part needs the Firebase Blaze plan and a deploy.')
    throw new Error(err.message ?? 'Could not save.')
  }
}
