// Adds customers from a JSON array in the CUSTOMERS env var.
// Each item: { name, address, phone?, schedule, day?, routeOrder?, type?, notes? }
import { initializeApp, applicationDefault } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const list = JSON.parse(process.env.CUSTOMERS ?? '[]')
initializeApp({ credential: applicationDefault(), projectId: 'clearview-routes' })
const db = getFirestore()
const existing = new Set((await db.collection('customers').get()).docs.map((d) => d.data().address?.toLowerCase()))
let added = 0
for (const c of list) {
  if (existing.has(c.address.toLowerCase())) { console.log(`Skipped duplicate address: ${c.address}`); continue }
  const doc = Object.fromEntries(Object.entries({ type: 'residential', crew: 'crew1', active: true, ...c }).filter(([, v]) => v != null && v !== ''))
  await db.collection('customers').add(doc)
  added++
}
console.log(`Added ${added} of ${list.length} customers`)
