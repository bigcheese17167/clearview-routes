// Adds or updates an entry on the approved users list.
// Usage: GOOGLE_APPLICATION_CREDENTIALS=sa.json node scripts/add-user.mjs <email> <name> <admin|employee> [crew]
import { initializeApp, applicationDefault } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const [email, name, role, crew = 'crew1'] = process.argv.slice(2)
if (!email || !name || !['admin', 'employee'].includes(role)) {
  console.error('Usage: node scripts/add-user.mjs <email> <name> <admin|employee> [crew]')
  process.exit(1)
}
initializeApp({ credential: applicationDefault(), projectId: 'clearview-routes' })
const id = email.trim().toLowerCase()
await getFirestore().doc(`users/${id}`).set({ email: id, name, role, crew, active: true }, { merge: true })
console.log(`Approved ${name} as ${role} on ${crew}`)
