import { FieldValue, getFirestore, type Transaction } from 'firebase-admin/firestore'

export interface AuditEntry {
  actor: string // admin email, "system" or "stripe"
  action: string // e.g. "serviceRecord.correct", "invoice.void"
  target: string // document path, e.g. "invoices/abc"
  before?: unknown
  after?: unknown
  reason?: string
}

/** Records a billing change. Written in the same transaction as the change when one is given. */
export function audit(entry: AuditEntry, tx?: Transaction) {
  const ref = getFirestore().collection('auditLog').doc()
  const data = JSON.parse(JSON.stringify({ ...entry })) as Record<string, unknown>
  data.at = FieldValue.serverTimestamp()
  if (tx) tx.create(ref, data)
  else return ref.create(data)
}
