// Prints a day's jobs, routes and recent customers for troubleshooting.
// Usage: GOOGLE_APPLICATION_CREDENTIALS=sa.json node scripts/inspect-day.mjs 2026-12-16
import { initializeApp, applicationDefault } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const date = process.argv[2]
initializeApp({ credential: applicationDefault(), projectId: 'clearview-routes' })
const db = getFirestore()
const jobs = await db.collection('jobs').where('date', '==', date).get()
console.log(`Jobs on ${date}: ${jobs.size}`)
for (const d of jobs.docs) {
  const j = d.data()
  console.log(JSON.stringify({ id: d.id, crew: j.crew, order: j.order, status: j.status, kind: j.kind, address: j.address, keys: Object.keys(j).sort() }))
}
const routes = await db.collection('routes').where('date', '==', date).get()
routes.docs.forEach((d) => console.log('route', d.id, JSON.stringify(d.data())))
const customers = await db.collection('customers').get()
customers.docs.forEach((d) => { const c = d.data(); console.log('customer', d.id, c.address, c.schedule, c.day ?? '-', c.crew ?? '-', c.active) })
const users = await db.collection('users').get()
users.docs.forEach((d) => { const u = d.data(); console.log('user', u.role, u.crew, u.active) })
