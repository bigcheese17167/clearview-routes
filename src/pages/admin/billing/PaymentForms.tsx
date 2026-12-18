import { useState } from 'react'
import { Field, Modal } from '../../../components'
import { recordPayment, requestId, undoPayment } from '../../../lib/invoices'
import type { WithId } from '../../../lib/data'
import type { Invoice, ManualMethod, Payment } from '../../../../shared/billingTypes'
import { todayInToronto } from '../../../../shared/dates'
import { formatCAD, toCents } from '../../../../shared/money'
import { MANUAL_METHODS, METHOD_LABEL } from '../../../../shared/payments'
import { centsToInput } from './BillingNav'

/** Enter an e-Transfer, cash, cheque or other payment. Partial payments and overpayments (to account credit) are fine. */
export function RecordPaymentForm({ invoice, onClose, onDone }: { invoice: WithId<Invoice>; onClose: () => void; onDone?: (message: string) => void }) {
  const today = todayInToronto()
  const [amount, setAmount] = useState(centsToInput(invoice.balance))
  const [method, setMethod] = useState<ManualMethod>('etransfer')
  const [date, setDate] = useState(today)
  const [notes, setNotes] = useState('')
  const [receipt, setReceipt] = useState(invoice.billTo.emails.length > 0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [rid] = useState(requestId) // one id per form: pressing Save twice records it once

  async function submit() {
    setError('')
    try {
      const cents = toCents(amount)
      if (cents > invoice.balance && !window.confirm(`That's ${formatCAD(cents - invoice.balance)} more than is owing. Keep the extra as account credit for their next invoice?`)) return
      setBusy(true)
      const r = await recordPayment({ invoiceId: invoice.id, amount: cents, method, date, notes: notes.trim() || undefined, requestId: rid, sendReceipt: receipt })
      onDone?.(`${formatCAD(cents)} recorded.${r.balance ? ` ${formatCAD(r.balance)} still owing.` : ' Paid in full.'}${r.toCredit ? ` ${formatCAD(r.toCredit)} added to account credit.` : ''}`)
      onClose()
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  return (
    <Modal title={`Record a payment on ${invoice.number}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <p className="muted small">{invoice.billTo.name} owes {formatCAD(invoice.balance)}. Only record an e-Transfer once you see it in your bank account.</p>
        <div className="form-row">
          <Field label="Amount ($)"><input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="How">
            <select className="input" value={method} onChange={(e) => setMethod(e.target.value as ManualMethod)}>
              {MANUAL_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
          <Field label="Date received"><input className="input" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <Field label="Note (optional)"><input className="input" value={notes} maxLength={300} placeholder="e.g. e-Transfer reference, cheque number" onChange={(e) => setNotes(e.target.value)} /></Field>
        {invoice.billTo.emails.length > 0 && <label className="check"><input type="checkbox" checked={receipt} onChange={(e) => setReceipt(e.target.checked)} /> Email the customer a receipt</label>}
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Record payment'}</button>
        </div>
      </form>
    </Modal>
  )
}

/** Undo a payment entered by mistake. The original stays in the history with a matching negative entry. */
export function UndoPaymentForm({ payment, onClose }: { payment: WithId<Payment>; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit() {
    setError(''); setBusy(true)
    try { await undoPayment({ paymentId: payment.id, reason }); onClose() } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <Modal title={`Undo ${METHOD_LABEL[payment.method]} ${formatCAD(payment.amount)}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <p className="muted small">The payment stays in the history, marked as undone, and the amount goes back on what's owing.{payment.method === 'credit' ? ' The credit goes back on the customer\'s account.' : ''}</p>
        <Field label="Why?"><input className="input" value={reason} maxLength={300} placeholder="e.g. Entered on the wrong invoice" onChange={(e) => setReason(e.target.value)} /></Field>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Undo payment</button>
        </div>
      </form>
    </Modal>
  )
}
