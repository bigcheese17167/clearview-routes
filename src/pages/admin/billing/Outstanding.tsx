import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Page } from '../../../components'
import { sendPaymentReminder, STATUS_LABEL, useOpenInvoices } from '../../../lib/invoices'
import type { WithId } from '../../../lib/data'
import type { Invoice } from '../../../../shared/billingTypes'
import { formatShortDate, todayInToronto } from '../../../../shared/dates'
import { formatCAD, sum } from '../../../../shared/money'
import { daysOverdue, isPastDue } from '../../../../shared/reminders'
import { BillingNav } from './BillingNav'
import { RecordPaymentForm } from './PaymentForms'

type Sort = 'late' | 'balance' | 'name' | 'due'
type Show = 'all' | 'overdue'

/** Everyone who still owes money: how much, how late, and the last reminder. Record a payment or send a reminder from here. */
export default function Outstanding() {
  const { items, error } = useOpenInvoices()
  const today = todayInToronto()
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<Sort>('late')
  const [show, setShow] = useState<Show>('all')
  const [paying, setPaying] = useState<WithId<Invoice> | null>(null)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [problem, setProblem] = useState('')

  const list = useMemo(() => {
    const q = search.trim().toLowerCase()
    const rows = (items ?? []).filter((i) => (show === 'all' || isPastDue(i, today)) && (!q || i.billTo.name.toLowerCase().includes(q) || (i.number ?? '').toLowerCase().includes(q)))
    const by: Record<Sort, (a: Invoice, b: Invoice) => number> = {
      late: (a, b) => daysOverdue(b, today) - daysOverdue(a, today) || (a.dueDate ?? '').localeCompare(b.dueDate ?? ''),
      balance: (a, b) => b.balance - a.balance,
      name: (a, b) => a.billTo.name.localeCompare(b.billTo.name),
      due: (a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''),
    }
    return rows.sort(by[sort])
  }, [items, search, sort, show, today])

  const all = items ?? []
  const overdue = all.filter((i) => isPastDue(i, today))

  async function remind(i: WithId<Invoice>) {
    if (!window.confirm(`Email ${i.billTo.name} a reminder about ${i.number} (${formatCAD(i.balance)} owing)?`)) return
    setBusy(i.id); setMessage(''); setProblem('')
    try { await sendPaymentReminder({ invoiceId: i.id }); setMessage(`Reminder sent to ${i.billTo.name}.`) } catch (e) { setProblem((e as Error).message) }
    setBusy('')
  }

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <div className="page-head">
        <div>
          <h2>Outstanding payments</h2>
          <p className="muted small">
            {formatCAD(sum(all.map((i) => i.balance)))} owing on {all.length} invoice{all.length === 1 ? '' : 's'}
            {overdue.length ? ` · ${formatCAD(sum(overdue.map((i) => i.balance)))} overdue on ${overdue.length}` : ''}
          </p>
        </div>
      </div>
      <div className="form-row" style={{ gridTemplateColumns: '2fr 1fr 1fr', marginBottom: '0.75rem' }}>
        <input className="input" placeholder="Search name or invoice number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <select className="input" value={show} onChange={(e) => setShow(e.target.value as Show)} aria-label="Show">
          <option value="all">All owing</option>
          <option value="overdue">Overdue only</option>
        </select>
        <select className="input" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
          <option value="late">Most overdue first</option>
          <option value="balance">Largest balance first</option>
          <option value="due">Due date</option>
          <option value="name">Name</option>
        </select>
      </div>
      {message && <p className="notice">{message}</p>}
      {(problem || error) && <p className="error">{problem || error}</p>}
      {items === null && !error && <p className="muted">Loading…</p>}
      {items && list.length === 0 && <p className="muted empty">{all.length ? 'No invoices match.' : 'Nobody owes anything right now.'}</p>}
      <div className="list">
        {list.map((i) => {
          const late = daysOverdue(i, today)
          return (
            <div key={i.id} className="list-row static" style={{ flexWrap: 'wrap' }}>
              <div className="list-main">
                <Link to={`/billing/invoices/${i.id}`}><strong>{i.billTo.name}</strong></Link>
                <span className="muted small">
                  {i.number} · {formatCAD(i.total)} invoice{i.paid > 0 ? `, ${formatCAD(i.paid)} paid` : ''}
                  {i.dueDate ? ` · due ${formatShortDate(i.dueDate)}` : ''}
                  {` · last reminder: ${i.reminders?.lastAt ? formatShortDate(i.reminders.lastAt) : 'none'}`}
                </span>
              </div>
              <div className="list-tags">
                <span className="tag">{formatCAD(i.balance)}</span>
                {late > 0 ? <span className="tag tag-warn">{late} day{late === 1 ? '' : 's'} overdue</span> : <span className="muted small">{STATUS_LABEL[i.status]}</span>}
                {i.billTo.emails.length > 0 && <button className="link-btn" disabled={!!busy} onClick={() => void remind(i)}>{busy === i.id ? 'Sending…' : 'Remind'}</button>}
                <button className="link-btn" onClick={() => setPaying(i)}>Record payment</button>
              </div>
            </div>
          )
        })}
      </div>
      {paying && <RecordPaymentForm invoice={paying} onClose={() => setPaying(null)} onDone={setMessage} />}
    </Page>
  )
}
