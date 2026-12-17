import { useState } from 'react'
import { Field, Modal, Page } from '../../../components'
import { correctServiceRecord, useServiceRecords } from '../../../lib/billing'
import type { WithId } from '../../../lib/data'
import type { ServiceRecord, ServiceRecordStatus } from '../../../../shared/billingTypes'
import { formatShortDate } from '../../../../shared/dates'
import { formatCAD, sum, toCents } from '../../../../shared/money'
import { BillingNav, centsToInput } from './BillingNav'

const TABS: { value: ServiceRecordStatus | 'all'; label: string }[] = [
  { value: 'needs-price', label: 'Needs a price' },
  { value: 'unbilled', label: 'Ready to bill' },
  { value: 'all', label: 'All recent' },
]
const STATUS_LABEL: Record<ServiceRecordStatus, string> = { 'needs-price': 'Needs price', unbilled: 'Ready', invoiced: 'Invoiced', cancelled: 'Cancelled' }

const total = (r: ServiceRecord) => (r.price ?? 0) + sum(r.extras.map((e) => e.amount ?? 0))

export default function ServiceRecords() {
  const [tab, setTab] = useState<ServiceRecordStatus | 'all'>('needs-price')
  const { items, error } = useServiceRecords(tab)
  const [editing, setEditing] = useState<WithId<ServiceRecord> | null>(null)

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <div className="page-head">
        <div>
          <h2>Visits to bill</h2>
          <p className="muted">One line per completed job, priced on the day. These go on the month-end invoices.</p>
        </div>
      </div>
      <div className="segmented" role="tablist">
        {TABS.map((t) => (
          <button key={t.value} role="tab" aria-selected={tab === t.value} className={tab === t.value ? 'on' : ''} onClick={() => setTab(t.value)}>{t.label}</button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {items === null && !error && <p className="muted">Loading…</p>}
      {items?.length === 0 && <p className="muted empty">{tab === 'needs-price' ? 'Nothing waiting for a price.' : 'No visits here.'}</p>}
      <div className="list">
        {(items ?? []).map((r) => (
          <button key={r.id} className={`list-row ${r.status === 'cancelled' ? 'inactive' : ''}`} onClick={() => setEditing(r)}>
            <div className="list-main">
              <strong>{r.customerName}</strong>
              <span className="muted small">{formatShortDate(r.date)} · {r.description}{r.extras.length ? ` + ${r.extras.length} extra` : ''}</span>
            </div>
            <div className="list-tags">
              {r.status === 'needs-price' ? <span className="tag tag-warn">Set price</span> : <span className="tag">{formatCAD(total(r))}</span>}
              {tab === 'all' && r.status !== 'needs-price' && <span className="muted small">{STATUS_LABEL[r.status]}</span>}
            </div>
          </button>
        ))}
      </div>
      {editing && <RecordForm record={editing} onClose={() => setEditing(null)} />}
    </Page>
  )
}

function RecordForm({ record, onClose }: { record: WithId<ServiceRecord>; onClose: () => void }) {
  const [description, setDescription] = useState(record.description)
  const [price, setPrice] = useState(centsToInput(record.price))
  const [taxable, setTaxable] = useState(record.tax === 'taxable')
  const [extras, setExtras] = useState(record.extras.map((e) => ({ ...e, input: centsToInput(e.amount) })))
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const locked = record.status === 'invoiced'
  const cancelled = record.status === 'cancelled'

  const money = (s: string, label: string) => {
    if (!s.trim()) return null
    const c = toCents(s)
    if (c < 0) throw new Error(`${label} can't be negative.`)
    return c
  }

  async function submit(cancel?: boolean) {
    setError('')
    try {
      if (!reason.trim()) throw new Error('Say briefly why (for the change log).')
      const change = cancel === undefined
        ? {
            description, price: money(price, 'Price'), tax: taxable ? 'taxable' as const : 'exempt' as const,
            extras: extras.map((e) => ({ noteId: e.noteId, description: e.description, amount: money(e.input, 'Extra'), tax: taxable ? 'taxable' as const : 'exempt' as const })),
          }
        : { cancel }
      setBusy(true)
      await correctServiceRecord(record.id, { ...change, reason })
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={`${record.customerName}, ${formatShortDate(record.date)}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <p className="muted small">{record.address}{record.completedBy ? ` · completed by ${record.completedBy}` : ''}</p>
        {locked && <p className="notice">Already on an invoice. Fix it with a credit note or by voiding that invoice.</p>}
        {cancelled && <p className="notice">Cancelled{record.cancelReason === 'job-undone' ? ' because the job is no longer marked completed' : ''}. It won't be billed.</p>}
        <div className="form-row">
          <Field label="Description"><input className="input" value={description} disabled={locked} onChange={(e) => setDescription(e.target.value)} /></Field>
          <Field label="Price ($)"><input className="input" inputMode="decimal" placeholder="Not set" value={price} disabled={locked} onChange={(e) => setPrice(e.target.value)} /></Field>
        </div>
        {extras.map((x, i) => (
          <div className="form-row" key={x.noteId ?? i}>
            <Field label="Extra work"><input className="input" value={x.description} disabled={locked} onChange={(e) => setExtras(extras.map((y, j) => j === i ? { ...y, description: e.target.value } : y))} /></Field>
            <Field label="Amount ($)"><input className="input" inputMode="decimal" placeholder="Not set" value={x.input} disabled={locked} onChange={(e) => setExtras(extras.map((y, j) => j === i ? { ...y, input: e.target.value } : y))} /></Field>
          </div>
        ))}
        <label className="check"><input type="checkbox" checked={taxable} disabled={locked} onChange={(e) => setTaxable(e.target.checked)} /> Charge HST (13%) on this visit</label>
        {!locked && <button type="button" className="link-btn" onClick={() => setExtras([...extras, { description: '', amount: null, tax: record.tax, input: '' }])}>+ Add extra charge</button>}
        {!locked && <Field label="Why the change?"><input className="input" value={reason} placeholder="e.g. Quoted $250 for mulch" onChange={(e) => setReason(e.target.value)} /></Field>}
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          {!locked && (cancelled
            ? <button type="button" className="btn btn-ghost-neutral" disabled={busy} onClick={() => void submit(false)}>Bill this visit again</button>
            : <button type="button" className="btn btn-ghost-neutral" disabled={busy} onClick={() => void submit(true)}>Don't charge</button>)}
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Close</button>
          {!locked && <button className="btn btn-primary" disabled={busy}>Save</button>}
        </div>
      </form>
    </Modal>
  )
}
