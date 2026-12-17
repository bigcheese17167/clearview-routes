import { useEffect, useState } from 'react'
import {
  addDoc, collection, deleteField, doc, onSnapshot, orderBy, query, setDoc, updateDoc, writeBatch,
} from 'firebase/firestore'
import { db } from './firebase'
import type { AppUser, Customer } from './types'

export type WithId<T> = T & { id: string }

/** Live list of a collection, re-rendering on every change. */
function useCollection<T>(path: string, sortField: string, enabled = true) {
  const [items, setItems] = useState<WithId<T>[] | null>(null)
  const [error, setError] = useState('')
  useEffect(
    () => {
      if (!enabled) return
      return onSnapshot(
        query(collection(db, path), orderBy(sortField)),
        (snap) => setItems(snap.docs.map((d) => ({ id: d.id, ...(d.data() as T) }))),
        (e) => setError(e.message),
      )
    },
    [path, sortField, enabled],
  )
  return { items, error }
}

export const useCustomers = (enabled = true) => useCollection<Customer>('customers', 'name', enabled)
export const useUsers = () => useCollection<AppUser>('users', 'name')

/** Firestore rejects undefined values, so drop empty optional fields. */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')) as T
}

export async function saveCustomer(id: string | null, c: Customer) {
  const data = clean({ ...c, name: c.name.trim(), address: c.address.trim() })
  if (id) {
    await setDoc(doc(db, 'customers', id), data)
    return id
  }
  return (await addDoc(collection(db, 'customers'), data)).id
}

export const setCustomerActive = (id: string, active: boolean) =>
  updateDoc(doc(db, 'customers', id), { active })

export async function saveUser(u: AppUser) {
  const email = u.email.trim().toLowerCase()
  await setDoc(doc(db, 'users', email), { ...u, email, name: u.name.trim() })
}

export const setUserActive = (email: string, active: boolean) =>
  updateDoc(doc(db, 'users', email), { active })

/** Saves a week layout: each customer's day and stop number, in one atomic write. */
export async function saveWeekLayout(columns: Record<string, string[]>) {
  const batch = writeBatch(db)
  for (const [day, ids] of Object.entries(columns)) {
    ids.forEach((id, i) =>
      batch.update(doc(db, 'customers', id), day === 'unassigned'
        ? { day: deleteField(), routeOrder: deleteField() }
        : { day, routeOrder: i + 1 }),
    )
  }
  await batch.commit()
}
