import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { getFirestore } from 'firebase-admin/firestore'
import { emptyProfile, validateProfileInput, ValidationError } from '../../shared/billingProfile'
import { DEFAULT_BILLING_SETTINGS, FUNCTIONS_REGION } from '../../shared/billingSettings'
import type { BillingProfile } from '../../shared/billingTypes'
import { requireAdmin } from './auth'
import { audit } from './audit'

/** Saves one customer's billing profile. Admin only, validated, and audit-logged with before and after. */
export const saveBillingProfile = onCall({ region: FUNCTIONS_REGION }, async (req) => {
  const admin = await requireAdmin(req)
  const { customerId, profile } = (req.data ?? {}) as { customerId?: unknown; profile?: unknown }
  if (typeof customerId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(customerId)) throw new HttpsError('invalid-argument', 'Unknown customer.')
  const db = getFirestore()
  const [customer, services, settings] = await Promise.all([
    db.doc(`customers/${customerId}`).get(),
    db.collection('services').get(),
    db.doc('settings/billing').get(),
  ])
  if (!customer.exists) throw new HttpsError('not-found', 'That customer no longer exists.')
  let input
  try {
    input = validateProfileInput(profile, new Set(services.docs.map((d) => d.id)))
  } catch (e) {
    if (e instanceof ValidationError) throw new HttpsError('invalid-argument', e.message, { problems: e.problems })
    throw e
  }
  const ref = db.doc(`billingProfiles/${customerId}`)
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const terms = (settings.data()?.defaultTermsDays as number | undefined) ?? DEFAULT_BILLING_SETTINGS.defaultTermsDays
    const before = snap.exists ? (snap.data() as BillingProfile) : undefined
    const base = before ?? emptyProfile(terms)
    // Balances only ever change through payments and credits, never from this form.
    const after: BillingProfile = { ...input, creditBalance: base.creditBalance, prepaidBalance: base.prepaidBalance }
    tx.set(ref, after)
    audit({ actor: admin, action: before ? 'billingProfile.update' : 'billingProfile.create', target: ref.path, before, after }, tx)
  })
  return { ok: true }
})
