import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Field, Modal, Page } from '../../../components'
import {
  applyCredit, approveInvoices, createCreditNote, deleteInvoiceDraft, describeEmailRun, duplicateInvoice, openInvoicePdf, refreshInvoiceDraft, sendInvoiceEmails,
  sendPaymentReminder, STATUS_LABEL, updateInvoiceDraft, useCreditNotes, useInvoice, usePayments, voidInvoice,
} from '../../../lib/invoices'
import { useBillingProfile } from '../../../lib/billing'
import { METHOD_LABEL } from '../../../../shared/payments'
import { daysOverdue, isOpen } from '../../../../shared/reminders'

import { RecordPaymentForm, UndoPaymentForm } from './PaymentForms'
import { EMAIL_STATE_LABEL, emailProblem } from '../../../../shared/emails'
import type { WithId } from '../../../lib/data'
import type { Invoice, InvoiceLine, Payment } from '../../../../shared/billingTypes'
import { formatLongDate, formatShortDate, todayInToronto } from '../../../../shared/dates'
import { formatMonth } from '../../../../shared/invoices'
import { formatCAD, toCents } from '../../../../shared/money'
import { BillingNav, centsToInput } from './BillingNav'

export default function InvoiceDetail() {
  const { id = '' } = useParams()
  const { invoice, error } = useInvoice(id)
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const [modal, setModal] = useState<'edit' | 'void' | 'credit' | 'pay' | null>(null)
  const notes = useCreditNotes(id)
  const { data: profile } = useBillingProfile(invoice?.customerId ?? '')

  async function act(work: () => Promise<string | void>) {
    setProblem(''); setNotice(''); setBusy(true)
    try { const m = await work(); if (m) setNotice(m) } catch (e) { setProblem((e as Error).message) } finally { setBusy(false) }
  }

  if (invoice === undefined) return <Page><p className="muted">Loading…</p></Page>
  if (invoice === null) return <Page><p className="muted">This invoice no longer exists. <Link to="/billing/invoices">Back to invoices</Link></p></Page>
  const inv = invoice
  const draft = inv.status === 'draft'
  const issued = !draft && inv.status !== 'void'

  const approve = (send: boolean) => {
    if (!window.confirm(`Approve this invoice for ${formatCAD(inv.total)}${send ? ' and email it' : ''}? It gets an invoice number and can no longer be edited.`)) return
    void act(async () => {
      const res = await approveInvoices({ invoiceIds: [inv.id], send })
      const r = res.results[0]
      if (r.status === 'error') throw new Error(r.message)
      const d = res.emails ? describeEmailRun(res.emails) : null
      if (d?.problem) setProblem(d.problem)
      return `Approved as ${r.number ?? inv.number}.${d ? ` ${d.message}` : ''}`
    })
  }
  const email = (again: boolean) => {
    if (again && !window.confirm(`Email ${inv.number} again to ${inv.billTo.emails.join(', ')}?`)) return
    void act(async () => {
      const d = describeEmailRun(await sendInvoiceEmails({ invoiceIds: [inv.id], again }))
      if (d.problem) setProblem(d.problem)
      return d.message
    })
  }
  const remind = () => {
    if (!window.confirm(`Email ${inv.billTo.name} a payment reminder for ${formatCAD(inv.balance)}?`)) return
    void act(async () => { await sendPaymentReminder({ invoiceId: inv.id }); return 'Reminder sent.' })
  }
  const spendCredit = () => {
    const credit = profile?.creditBalance ?? 0
    if (!window.confirm(`Use ${formatCAD(Math.min(credit, inv.balance))} of ${inv.billTo.name}'s account credit on this invoice?`)) return
    void act(async () => { const r = await applyCredit({ invoiceId: inv.id }); return `${formatCAD(r.amount)} of credit used. ${r.balance ? `${formatCAD(r.balance)} still owing.` : 'Paid in full.'}` })
  }
  const owing = issued && isOpen(inv)
  const late = daysOverdue(inv, todayInToronto())
  const remove = () => {
    if (!window.confirm('Delete this draft? Its visits go back to Ready to bill.')) return
    void act(async () => { await deleteInvoiceDraft({ invoiceId: inv.id }); navigate('/billing/invoices') })
  }

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <p><Link to="/billing/invoices">← All invoices</Link></p>
      <section className="card">
        <div className="page-head">
          <div>
            <h2>{inv.number ?? 'Draft invoice'} · {inv.billTo.name}</h2>
            <p className="muted small">
              {STATUS_LABEL[inv.status]}
              {inv.period ? ` · ${formatMonth(inv.period.from)}` : inv.source === 'duplicate' ? ' · copy' : ' · one-time'}
              {inv.issueDate ? ` · issued ${formatLongDate(inv.issueDate)}` : ''}
              {inv.dueDate ? ` · due ${formatLongDate(inv.dueDate)}` : ''}
              {late > 0 ? ` · ${late} day${late === 1 ? '' : 's'} overdue` : ''}
              {inv.reminders?.lastAt ? ` · last reminder ${formatShortDate(inv.reminders.lastAt)}` : ''}
            </p>
          </div>
          <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => void act(() => openInvoicePdf(inv.id))}>{draft ? 'Preview PDF' : 'PDF'}</button>
        </div>
        {inv.status === 'void' && <p className="notice">Void: {inv.voidReason}</p>}
        {!inv.billTo.emails.length && inv.status !== 'void' && <p className="notice">No billing email on file for this customer. Add one on their customer page{draft ? '' : ', then copy this invoice to a new draft'} to email it.</p>}
        <dl className="facts">
          <dt>Bill to</dt><dd>{inv.billTo.name}{inv.billTo.address ? `, ${inv.billTo.address}` : ''}{inv.billTo.emails.length ? ` · ${inv.billTo.emails.join(', ')}` : ''}</dd>
          <dt>Service address</dt><dd>{inv.serviceAddress || '-'}</dd>
          {inv.prepaidUsed > 0 && <><dt>Prepaid used</dt><dd>{formatCAD(inv.prepaidUsed)}</dd></>}
          {inv.note && <><dt>Note</dt><dd>{inv.note}</dd></>}
        </dl>
        <table className="table invoice-lines">
          <thead><tr><th>Date</th><th>Description</th><th className="num">Qty</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {inv.lines.map((l, i) => (
              <tr key={i}>
                <td>{l.date ? formatShortDate(l.date) : ''}</td>
                <td>{l.description}{l.tax === 'exempt' && inv.hst.enabled ? ' (no HST)' : ''}{l.detail && <div className="muted small">{l.detail}</div>}</td>
                <td className="num">{l.quantity}</td>
                <td className="num">{formatCAD(Math.round(l.unitPrice * l.quantity))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="facts totals">
          <dt>Subtotal</dt><dd>{formatCAD(inv.subtotal)}</dd>
          {inv.discounts.map((d, i) => <Pair key={i} k={d.description} v={`-${formatCAD(d.amount)}`} />)}
          {inv.hst.enabled ? <Pair k={`HST ${inv.hst.rateBp / 100}%`} v={formatCAD(inv.hstAmount)} /> : <Pair k="HST" v="Not charged (no HST number in settings)" />}
          <dt><strong>Total</strong></dt><dd><strong>{formatCAD(inv.total)}</strong></dd>
          {inv.creditNoteTotal > 0 && <Pair k="Credit notes" v={`-${formatCAD(inv.creditNoteTotal)}`} />}
          {inv.paid !== 0 && <Pair k="Paid" v={`-${formatCAD(inv.paid)}`} />}
          {issued && <><dt><strong>Balance owing</strong></dt><dd><strong>{formatCAD(inv.balance)}</strong></dd></>}
        </dl>
        {notes.length > 0 && (
          <p className="muted small">Credit notes: {notes.map((n) => `${n.number} ${formatCAD(n.amount)} (${n.reason})`).join(' · ')}</p>
        )}
        {notice && <p className="notice">{notice}</p>}
        {(problem || error) && <p className="error">{problem || error}</p>}
        <div className="form-actions" style={{ flexWrap: 'wrap' }}>
          {draft && <>
            <button className="btn btn-ghost" disabled={busy} onClick={remove}>Delete draft</button>
            <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => void act(async () => { await refreshInvoiceDraft({ invoiceId: inv.id }); return 'Refreshed with the latest visits and prices.' })}>Refresh</button>
            <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => setModal('edit')}>Edit</button>
            <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => approve(false)}>Approve</button>
            <button className="btn btn-primary" disabled={busy} onClick={() => approve(true)}>Approve and email</button>
          </>}
          {owing && <button className="btn btn-primary" disabled={busy} onClick={() => setModal('pay')}>Record payment</button>}
          {owing && (profile?.creditBalance ?? 0) > 0 && <button className="btn btn-ghost-neutral" disabled={busy} onClick={spendCredit}>Use {formatCAD(profile!.creditBalance)} credit</button>}
          {owing && inv.email && inv.billTo.emails.length > 0 && <button className="btn btn-ghost-neutral" disabled={busy} onClick={remind}>Send reminder</button>}
          {issued && <>
            {inv.billTo.emails.length > 0 && inv.email?.state !== 'queued' && !(inv.email?.state === 'sending' && !stuck(inv.email.sentAt)) && (
              !inv.email || inv.email.state === 'failed'
                ? <button className="btn btn-primary" disabled={busy} onClick={() => email(false)}>Email to customer</button>
                : <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => email(true)}>Send again</button>
            )}
            {inv.paid === 0 && <button className="btn btn-ghost" disabled={busy} onClick={() => setModal('void')}>Void</button>}
            {inv.balance > 0 && <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => setModal('credit')}>Credit note</button>}
          </>}
          {!draft && <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => void act(async () => { const r = await duplicateInvoice({ invoiceId: inv.id }); navigate(`/billing/invoices/${r.invoiceId}`) })}>Copy to new draft</button>}
        </div>
      </section>
      {!draft && <CustomerPage invoice={inv} />}
      {(inv.email || (inv.emailLog?.length ?? 0) > 0) && <EmailStatus invoice={inv} />}
      {modal === 'edit' && <EditDraft invoice={inv} onClose={() => setModal(null)} />}
      {modal === 'void' && <VoidForm invoice={inv} onClose={() => setModal(null)} />}
      {modal === 'credit' && <CreditForm invoice={inv} onClose={() => setModal(null)} />}
      {modal === 'pay' && <RecordPaymentForm invoice={inv} onClose={() => setModal(null)} onDone={setNotice} />}
    </Page>
  )
}

/** The customer's own page for this invoice (view, download, pay by card), and the payments recorded on it. */
function CustomerPage({ invoice }: { invoice: WithId<Invoice> }) {
  const payments = usePayments(invoice.id)
  const [copied, setCopied] = useState(false)
  const [undoing, setUndoing] = useState<WithId<Payment> | null>(null)
  const url = invoice.payToken ? `${window.location.origin}/i/${invoice.payToken}` : ''
  return (
    <section className="card">
      <h3>Customer page and payments</h3>
      {url ? (
        <p className="small">
          <a href={url} target="_blank" rel="noreferrer">Open the customer's page</a>{' · '}
          <button className="link-btn" style={{ marginLeft: 0, padding: 0 }} onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>{copied ? 'Link copied' : 'Copy link'}</button>
          <span className="muted"> · the link is in the invoice email and on the PDF. Anyone with it can see this invoice, so only share it with the customer.</span>
        </p>
      ) : <p className="muted small">The customer's page link is made when the invoice is emailed.</p>}
      {payments.length ? (
        <table className="table">
          <thead><tr><th>Date</th><th>How</th><th className="num">Amount</th><th className="num">Stripe fee</th><th></th></tr></thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.id} className={p.reversed ? 'muted' : undefined}>
                <td>{formatShortDate(p.date)}</td>
                <td>
                  {p.reverses ? `Undo ${METHOD_LABEL[p.method]}` : p.amount < 0 ? 'Refund' : METHOD_LABEL[p.method]}{p.stripe?.test ? ' (test)' : ''}{p.stripe?.disputed ? ' · disputed' : ''}{p.reversed ? ' · undone' : ''}
                  {p.notes && <div className="muted small">{p.notes}</div>}
                  {p.toCredit ? <div className="muted small">{formatCAD(Math.abs(p.toCredit))} {p.toCredit > 0 ? 'extra went to account credit' : 'came off account credit'}</div> : null}
                </td>
                <td className="num">{formatCAD(p.amount)}</td>
                <td className="num">{p.stripe?.fee != null ? formatCAD(p.stripe.fee) : '-'}</td>
                <td>{p.method !== 'card' && p.amount > 0 && !p.reversed && <button className="link-btn" onClick={() => setUndoing(p)}>Undo</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted small">No payments yet. Use Record payment for e-Transfers, cash and cheques.</p>}
      {undoing && <UndoPaymentForm payment={undoing} onClose={() => setUndoing(null)} />}
    </section>
  )
}

function EmailStatus({ invoice }: { invoice: WithId<Invoice> }) {
  const e = invoice.email
  const log = [...(invoice.emailLog ?? [])].reverse()
  return (
    <section className="card">
      <h3>Email and payment history</h3>
      {e && <p className={emailProblem(e) ? 'error' : 'muted'}>
        {EMAIL_STATE_LABEL[e.state]}{e.error && emailProblem(e) ? `: ${e.error}` : ''}
        {e.to.length > 0 && ` · to ${e.to.join(', ')}`}
        {e.test && ` (test mode, for ${(e.intended ?? []).join(', ')})`}
      </p>}
      {emailProblem(e) && <p className="muted small">Check the customer's email address on their Billing card, then press Send again.</p>}
      {log.length > 0 && (
        <ul className="muted small" style={{ paddingLeft: '1.2rem' }}>
          {log.map((l, i) => (
            <li key={i}>{new Date(l.at).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' })}: {l.event}{l.to?.length ? ` (${l.to.join(', ')})` : ''}{l.detail ? `: ${l.detail}` : ''}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** A send that still says "sending" after 10 minutes probably crashed, so Send again is offered. */
const stuck = (sentAt?: string) => !sentAt || Date.parse(sentAt) < Date.now() - 10 * 60_000

const Pair = ({ k, v }: { k: string; v: string }) => <><dt>{k}</dt><dd>{v}</dd></>

type LineInput = { description: string; detail?: string; quantity: string; price: string; taxable: boolean }

function EditDraft({ invoice, onClose }: { invoice: WithId<Invoice>; onClose: () => void }) {
  const visitIds = [...new Set(invoice.lines.filter((l) => l.serviceRecordId).map((l) => l.serviceRecordId!))]
  const [removed, setRemoved] = useState<string[]>([])
  const [lines, setLines] = useState<LineInput[]>(invoice.lines.filter((l) => l.manual).map((l) => ({
    description: l.description, detail: l.detail, quantity: String(l.quantity), price: centsToInput(l.unitPrice), taxable: l.tax === 'taxable',
  })))
  const [discounts, setDiscounts] = useState(invoice.discounts.map((d) => ({ description: d.description, amount: centsToInput(d.amount) })))
  const [note, setNote] = useState(invoice.note ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const firstLine = (id: string) => invoice.lines.find((l) => l.serviceRecordId === id)!

  async function save() {
    setError('')
    try {
      const manualLines: InvoiceLine[] = lines.map((l) => {
        if (!l.description.trim()) throw new Error('Each line needs a description.')
        const unitPrice = toCents(l.price || '0')
        if (unitPrice < 0) throw new Error('Use a discount instead of a negative price.')
        return { description: l.description.trim(), ...(l.detail ? { detail: l.detail } : {}), quantity: Number(l.quantity) || 1, unitPrice, tax: l.taxable ? 'taxable' : 'exempt' }
      })
      const ds = discounts.filter((d) => d.description.trim() || d.amount.trim()).map((d) => {
        if (!d.description.trim()) throw new Error('Each discount needs a description.')
        return { description: d.description.trim(), amount: toCents(d.amount) }
      })
      setBusy(true)
      await updateInvoiceDraft({ invoiceId: invoice.id, manualLines, discounts: ds, removeRecordIds: removed, note })
      onClose()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  const setLine = (i: number, patch: Partial<LineInput>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  return (
    <Modal title="Edit draft" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save() }}>
        {visitIds.length > 0 && <fieldset>
          <legend>Visits</legend>
          <p className="muted small">To change a visit's price, fix it on Visits to bill; this draft updates by itself. Untick a visit to leave it for a later invoice.</p>
          {visitIds.map((rid) => (
            <label key={rid} className="check">
              <input type="checkbox" checked={!removed.includes(rid)} onChange={(e) => setRemoved(e.target.checked ? removed.filter((x) => x !== rid) : [...removed, rid])} />
              {firstLine(rid).date ? formatShortDate(firstLine(rid).date!) : ''} {firstLine(rid).description}
            </label>
          ))}
        </fieldset>}
        <fieldset>
          <legend>Other lines</legend>
          {lines.map((l, i) => (
            <div key={i} className="form-row" style={{ gridTemplateColumns: '2fr 0.6fr 1fr auto' }}>
              <Field label="Description"><input className="input" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></Field>
              <Field label="Qty"><input className="input" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></Field>
              <Field label="Price ($)"><input className="input" inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} /></Field>
              <div>
                <label className="check"><input type="checkbox" checked={l.taxable} onChange={(e) => setLine(i, { taxable: e.target.checked })} /> HST</label>
                <button type="button" className="link-btn" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>
              </div>
            </div>
          ))}
          <button type="button" className="link-btn" onClick={() => setLines([...lines, { description: '', quantity: '1', price: '', taxable: true }])}>+ Add a line</button>
        </fieldset>
        <fieldset>
          <legend>Discounts (before HST)</legend>
          {discounts.map((d, i) => (
            <div key={i} className="form-row" style={{ gridTemplateColumns: '2fr 1fr auto' }}>
              <Field label="Description"><input className="input" value={d.description} placeholder="e.g. Loyalty discount" onChange={(e) => setDiscounts(discounts.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} /></Field>
              <Field label="Amount ($)"><input className="input" inputMode="decimal" value={d.amount} onChange={(e) => setDiscounts(discounts.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} /></Field>
              <button type="button" className="link-btn" onClick={() => setDiscounts(discounts.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <button type="button" className="link-btn" onClick={() => setDiscounts([...discounts, { description: '', amount: '' }])}>+ Add a discount</button>
        </fieldset>
        <Field label="Note on the invoice (optional)"><textarea className="input" rows={2} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Save draft</button>
        </div>
      </form>
    </Modal>
  )
}

function VoidForm({ invoice, onClose }: { invoice: WithId<Invoice>; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [rebill, setRebill] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit() {
    setError(''); setBusy(true)
    try { await voidInvoice({ invoiceId: invoice.id, reason, releaseVisits: rebill }); onClose() } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <Modal title={`Void ${invoice.number}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <p className="muted small">The invoice keeps its number and is marked VOID. Nothing is deleted.</p>
        <Field label="Why?"><input className="input" value={reason} placeholder="e.g. Billed the wrong customer" onChange={(e) => setReason(e.target.value)} /></Field>
        {invoice.recordIds.length > 0 && <>
          <label className="check"><input type="radio" checked={rebill} onChange={() => setRebill(true)} /> Put its visits back in Ready to bill (to invoice them again)</label>
          <label className="check"><input type="radio" checked={!rebill} onChange={() => setRebill(false)} /> Don't charge for its visits</label>
        </>}
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Void invoice</button>
        </div>
      </form>
    </Modal>
  )
}

function CreditForm({ invoice, onClose }: { invoice: WithId<Invoice>; onClose: () => void }) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit() {
    setError('')
    try {
      const cents = toCents(amount)
      setBusy(true)
      await createCreditNote({ invoiceId: invoice.id, amount: cents, reason })
      onClose()
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <Modal title={`Credit note on ${invoice.number}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <p className="muted small">Takes money off what's owing (up to {formatCAD(invoice.balance)}). Enter the amount including HST.</p>
        <div className="form-row">
          <Field label="Amount ($)"><input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Reason"><input className="input" value={reason} placeholder="e.g. Missed cut on May 17" onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Issue credit note</button>
        </div>
      </form>
    </Modal>
  )
}
