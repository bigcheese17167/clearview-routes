import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Field, Modal, Page } from '../../../components'
import { useCustomers } from '../../../lib/data'
import { approveInvoices, buildMonthlyDrafts, createInvoiceDraft, describeEmailRun, sendInvoiceEmails, STATUS_LABEL, useInvoices, type InvoiceTab } from '../../../lib/invoices'
import { EMAIL_STATE_LABEL, emailProblem } from '../../../../shared/emails'
import { previousMonth, todayInToronto } from '../../../../shared/dates'
import { formatMonth } from '../../../../shared/invoices'
import { formatCAD, sum } from '../../../../shared/money'
import { BillingNav } from './BillingNav'

const TABS: { value: InvoiceTab; label: string }[] = [
  { value: 'draft', label: 'Drafts to review' },
  { value: 'issued', label: 'Issued' },
  { value: 'void', label: 'Void' },
]

export default function Invoices() {
  const [tab, setTab] = useState<InvoiceTab>('draft')
  const { items, error } = useInvoices(tab)
  const [message, setMessage] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const lastMonth = previousMonth(todayInToronto()).label

  async function act(work: () => Promise<string>) {
    setMessage(''); setProblem(''); setBusy(true)
    try { setMessage(await work()) } catch (e) { setProblem((e as Error).message) } finally { setBusy(false) }
  }

  const build = () => act(async () => {
    const r = await buildMonthlyDrafts({})
    const parts = [`${r.created.length} new draft${r.created.length === 1 ? '' : 's'} for ${formatMonth(r.runId)}.`]
    if (r.alreadyDone) parts.push(`${r.alreadyDone} customer${r.alreadyDone === 1 ? ' was' : 's were'} already done.`)
    if (r.needsPrice) parts.push(`${r.needsPrice} visit${r.needsPrice === 1 ? '' : 's'} still need a price and were left out (see Visits to bill).`)
    return parts.join(' ')
  })

  const approveAll = (ids: string[], total: number, send: boolean) => {
    const what = `${ids.length} invoice${ids.length === 1 ? '' : 's'} totalling ${formatCAD(total)}`
    if (!window.confirm(send
      ? `Approve and email ${what}? They get invoice numbers, can no longer be edited, and are emailed with the PDF attached.`
      : `Approve ${what}? They get invoice numbers and can no longer be edited. You can email them later from the Issued tab.`)) return
    void act(async () => {
      const { results, emails } = await approveInvoices({ invoiceIds: ids, send })
      const ok = results.filter((r) => r.status === 'approved').length
      const bad = results.filter((r) => r.status === 'error')
      const problems = bad.length ? [`${bad.length} couldn't be approved: ${bad.map((b) => b.message).join(' ')}`] : []
      let text = `${ok} invoice${ok === 1 ? '' : 's'} approved.`
      if (emails) {
        const d = describeEmailRun(emails)
        text += ` ${d.message}`
        if (d.problem) problems.push(d.problem)
      }
      if (problems.length) setProblem(problems.join(' '))
      return text
    })
  }

  const emailUnsent = (ids: string[]) => {
    if (!window.confirm(`Email ${ids.length} invoice${ids.length === 1 ? '' : 's'} that haven't been sent yet?`)) return
    void act(async () => {
      const d = describeEmailRun(await sendInvoiceEmails({ invoiceIds: ids }))
      if (d.problem) setProblem(d.problem)
      return d.message
    })
  }

  const drafts = tab === 'draft' ? items ?? [] : []
  const draftTotal = sum(drafts.map((d) => d.total))
  const unsent = tab === 'issued' ? (items ?? []).filter((i) => i.status === 'approved' && (!i.email || i.email.state === 'failed')) : []

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <div className="page-head">
        <div>
          <h2>Invoices</h2>
          <p className="muted">Build last month's drafts, check them, then approve and email them all at once.</p>
        </div>
        <button className="btn btn-ghost-neutral" onClick={() => setCreating(true)}>New invoice</button>
      </div>
      <div className="segmented" role="tablist">
        {TABS.map((t) => (
          <button key={t.value} role="tab" aria-selected={tab === t.value} className={tab === t.value ? 'on' : ''} onClick={() => setTab(t.value)}>{t.label}</button>
        ))}
      </div>
      {tab === 'draft' && (
        <div className="form-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', margin: '0.75rem 0' }}>
          <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => void build()}>Build drafts for {formatMonth(lastMonth)}</button>
          {drafts.length > 0 && <>
            <button className="btn btn-ghost-neutral" disabled={busy} onClick={() => approveAll(drafts.map((d) => d.id), draftTotal, false)}>Approve all, email later</button>
            <button className="btn btn-primary" disabled={busy} onClick={() => approveAll(drafts.map((d) => d.id), draftTotal, true)}>Approve and email all {drafts.length} ({formatCAD(draftTotal)})</button>
          </>}
        </div>
      )}
      {unsent.length > 0 && (
        <div className="form-actions" style={{ justifyContent: 'flex-start', margin: '0.75rem 0' }}>
          <button className="btn btn-primary" disabled={busy} onClick={() => emailUnsent(unsent.map((i) => i.id))}>Email {unsent.length} not yet sent</button>
        </div>
      )}
      {message && <p className="notice">{message}</p>}
      {(problem || error) && <p className="error">{problem || error}</p>}
      {items === null && !error && <p className="muted">Loading…</p>}
      {items?.length === 0 && <p className="muted empty">{tab === 'draft' ? 'No drafts waiting. Build last month\'s drafts or start a new invoice.' : 'Nothing here yet.'}</p>}
      <div className="list">
        {(items ?? []).map((i) => (
          <Link key={i.id} to={`/billing/invoices/${i.id}`} className="list-row card-link">
            <div className="list-main">
              <strong>{i.billTo.name}</strong>
              <span className="muted small">
                {i.number ? `${i.number} · ` : ''}
                {i.period ? formatMonth(i.period.from) : i.source === 'duplicate' ? 'Copy' : 'One-time'}
                {` · ${i.lines.length} line${i.lines.length === 1 ? '' : 's'}`}
                {i.billTo.emails.length ? '' : ' · no email on file'}
              </span>
            </div>
            <div className="list-tags">
              <span className="tag">{formatCAD(i.total)}</span>
              {tab !== 'draft' && <span className="muted small">{STATUS_LABEL[i.status]}{i.status !== 'void' && i.balance !== i.total ? `, ${formatCAD(i.balance)} owing` : ''}</span>}
              {tab === 'issued' && emailProblem(i.email) && <span className="tag tag-warn">{EMAIL_STATE_LABEL[i.email!.state]}</span>}
              {tab === 'issued' && i.email?.state === 'queued' && <span className="muted small">Email waiting</span>}
            </div>
          </Link>
        ))}
      </div>
      {creating && <NewInvoice onClose={() => setCreating(false)} lastMonth={lastMonth} />}
    </Page>
  )
}

function NewInvoice({ onClose, lastMonth }: { onClose: () => void; lastMonth: string }) {
  const { items: customers } = useCustomers()
  const navigate = useNavigate()
  const [customerId, setCustomerId] = useState('')
  const [type, setType] = useState<'one-time' | 'month'>('one-time')
  const [includeVisits, setIncludeVisits] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit() {
    setError('')
    if (!customerId) { setError('Pick a customer.'); return }
    setBusy(true)
    try {
      const { invoiceId } = await createInvoiceDraft({ customerId, type, includeVisits })
      navigate(`/billing/invoices/${invoiceId}`)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title="New invoice" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <Field label="Customer">
          <select className="input" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">Choose…</option>
            {(customers ?? []).filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <label className="check"><input type="radio" checked={type === 'one-time'} onChange={() => setType('one-time')} /> One-time invoice (side job, project, anything extra)</label>
        {type === 'one-time' && <label className="check" style={{ marginLeft: '1.5rem' }}><input type="checkbox" checked={includeVisits} onChange={(e) => setIncludeVisits(e.target.checked)} /> Include their visits that are ready to bill</label>}
        <label className="check"><input type="radio" checked={type === 'month'} onChange={() => setType('month')} /> Their {formatMonth(lastMonth)} invoice now, without waiting for the month-end run</label>
        <p className="muted small">You can add lines, change amounts and add a discount on the next screen before approving.</p>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Create draft</button>
        </div>
      </form>
    </Modal>
  )
}
