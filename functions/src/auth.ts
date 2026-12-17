import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { getFirestore } from 'firebase-admin/firestore'

/**
 * Server-side check for every billing action: the caller must be signed in with a verified
 * email that is on the approved list as an active admin. Returns the admin's email.
 */
export async function requireAdmin(req: CallableRequest<unknown>): Promise<string> {
  const token = req.auth?.token
  const email = typeof token?.email === 'string' ? token.email.toLowerCase() : ''
  if (!email || token?.email_verified !== true) throw new HttpsError('unauthenticated', 'Sign in first.')
  const user = (await getFirestore().doc(`users/${email}`).get()).data()
  if (user?.active !== true || user?.role !== 'admin') throw new HttpsError('permission-denied', 'Only an admin can do this.')
  return email
}
