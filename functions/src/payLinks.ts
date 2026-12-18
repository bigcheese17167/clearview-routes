// Links to the customer's invoice page: /i/<token>. The token is 128 random bits, so it can't be guessed.
// invoiceLinks/{sha256(token)} points to the invoice; no browser can read that collection.
import { createHash, randomBytes } from 'node:crypto'
import { getFirestore, type Transaction } from 'firebase-admin/firestore'
import type { Invoice } from '../../shared/billingTypes'
import { PAY_TOKEN } from '../../shared/payments'

const db = () => getFirestore()
export const linkRef = (token: string) => db().doc(`invoiceLinks/${createHash('sha256').update(token).digest('hex')}`)

export const newToken = () => randomBytes(16).toString('base64url')

/** Adds a link for an invoice inside the caller's transaction (after all its reads). Returns the token. */
export function addPayLink(tx: Transaction, invoiceId: string): string {
  const token = newToken()
  tx.create(linkRef(token), { invoiceId, createdAt: new Date().toISOString() })
  return token
}

/** The invoice's token, making one first for invoices issued before links existed. */
export async function ensurePayLink(invoiceId: string): Promise<string | null> {
  const ref = db().doc(`invoices/${invoiceId}`)
  return db().runTransaction(async (tx) => {
    const inv = (await tx.get(ref)).data() as Invoice | undefined
    if (!inv || inv.status === 'draft') return null
    if (inv.payToken) return inv.payToken
    const token = addPayLink(tx, invoiceId)
    tx.update(ref, { payToken: token })
    return token
  })
}

/** The invoice a link points to, or null for a malformed or unknown token. */
export async function invoiceForToken(token: unknown): Promise<{ id: string; inv: Invoice } | null> {
  if (typeof token !== 'string' || !PAY_TOKEN.test(token)) return null
  const link = (await linkRef(token).get()).data() as { invoiceId?: string } | undefined
  if (!link?.invoiceId) return null
  const snap = await db().doc(`invoices/${link.invoiceId}`).get()
  const inv = snap.data() as Invoice | undefined
  // The invoice must still name this token: a link that was replaced stops working.
  if (!inv || inv.payToken !== token || inv.status === 'draft') return null
  return { id: snap.id, inv }
}
