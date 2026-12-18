import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Page } from '../../../components'
import { downloadCsv } from '../../../lib/csv'
import { PRESETS, presetRange, rangeLabel, useFinanceData, type Preset } from '../../../lib/reports'
import { STATUS_LABEL } from '../../../lib/invoices'
import type { InvoiceStatus, PaymentMethod } from '../../../../shared/billingTypes'
import { formatShortDate, todayInToronto } from '../../../../shared/dates'
import { formatCAD } from '../../../../shared/money'
import {
  byCustomer, byService, creditNotesCsv, customersCsv, inRange, invoiceRevenue, invoicesCsv, isIssued, KIND_LABEL, paymentKind,
  paymentsCsv, servicesCsv, summarize, summaryCsv, type Range,
} from '../../../../shared/reports'
import { BillingNav } from './BillingNav'
import { ShareList } from './ReportParts'

type Tab = 'summary' | 'invoices' | 'payments' | 'customers' | 'services'
type Sort = 'date' | 'number' | 'customer' | 'total' | 'balance'
const TABS: { value: Tab; label: string }[] = [
  { value: 'summary', label: 'Summary' }, { value: 'invoices', label: 'Invoices' }, { value: 'payments', label: 'Payments' },
  { value: 'customers', label: 'By customer' }, { value: 'services', label: 'By service' },
]
const METHOD: Record<PaymentMethod, string> = { card: 'Card', etransfer: 'e-Transfer', cash: 'Cash', cheque: 'Cheque', other: 'Other', credit: 'Account credit' }

/** Reports for the accountant: pick dates and a customer, read the numbers, download CSVs. */
export default function Reports() {
  const { data, error, loading, reload } = useFinanceData()
  const today = todayInToronto()
  const [preset, setPreset] = useState<Preset>('this-year')
  const [custom, setCustom] = useState<Range>({ from: `${today.slice(0, 7)}-01`, to: today })
  const [customer, setCustomer] = useState('')
  const [status, setStatus] = useState<'' | InvoiceStatus>('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<Sort>('date')
  const [tab, setTab] = useState<Tab>('summary')
  const range = presetRange(preset, today, custom)
  const label = rangeLabel(preset, range)
  const fileTag = preset === 'all' ? 'all-time' : `${range.from}_to_${range.to}`

  const v = useMemo(() => {
    if (!data) return null
    const { invoices, payments, creditNotes } = data
    const cid = customer || undefined
    const names = new Map(invoices.map((i) => [i.customerId, i.billTo.name]))
    const numbers = new Map(invoices.map((i) => [i.id, i.number ?? '']))
    const q = search.trim().toLowerCase()
    const matches = (name: string, number = '') => !q || name.toLowerCase().includes(q) || number.toLowerCase().includes(q)
    const invList = invoices
      .filter((i) => isIssued(i) && inRange(i.issueDate, range) && (!cid || i.customerId === cid) && (!status || i.status === status) && matches(i.billTo.name, i.number))
      .sort(({
        date: (a, b) => b.issueDate!.localeCompare(a.issueDate!) || (b.number ?? '').localeCompare(a.number ?? ''),
        number: (a, b) => (b.number ?? '').localeCompare(a.number ?? ''),
        customer: (a, b) => a.billTo.name.localeCompare(b.billTo.name),
        total: (a, b) => b.total - a.total,
        balance: (a, b) => b.balance - a.balance,
      } satisfies Record<Sort, (a: (typeof invoices)[number], b: (typeof invoices)[number]) => number>)[sort])
    const payList = payments
      .filter((p) => inRange(p.date, range) && (!cid || p.customerId === cid) && matches(names.get(p.customerId) ?? '', numbers.get(p.invoiceId)))
      .sort((a, b) => b.date.localeCompare(a.date))
    const notes = creditNotes.filter((n) => inRange(n.date, range) && (!cid || n.customerId === cid)).sort((a, b) => a.number.localeCompare(b.number))
    const customers = byCustomer(invoices, payments, creditNotes, range).filter((c) => (!cid || c.customerId === cid) && matches(c.name))
    return {
      summary: summarize(invoices, payments, creditNotes, range, cid),
      invList, payList, notes, customers,
      services: byService(invoices, range, cid),
      customerChoices: [...names].sort((a, b) => a[1].localeCompare(b[1])),
      name: (id: string) => names.get(id) ?? '',
      number: (id: string) => numbers.get(id) ?? '',
    }
  }, [data, range.from, range.to, customer, status, search, sort]) // eslint-disable-line react-hooks/exhaustive-deps

  const s = v?.summary
  const who = customer && v ? ` · ${v.name(customer)}` : ''

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <div className="page-head">
        <div>
          <h2>Reports</h2>
          <p className="muted small">{label}{who}. For your records and your accountant; it doesn't replace accounting software.</p>
        </div>
        <button className="btn btn-ghost-neutral btn-sm" onClick={() => void reload()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>

      <div className="report-filters">
        <select className="input" value={preset} onChange={(e) => setPreset(e.target.value as Preset)} aria-label="Dates">
          {PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        {preset === 'custom' && (
          <>
            <input className="input" type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value || custom.from })} aria-label="From" />
            <input className="input" type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value || custom.to })} aria-label="To" />
          </>
        )}
        <select className="input" value={customer} onChange={(e) => setCustomer(e.target.value)} aria-label="Customer">
          <option value="">All customers</option>
          {v?.customerChoices.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
        </select>
      </div>

      <div className="segmented report-tabs" role="tablist">
        {TABS.map((t) => <button key={t.value} role="tab" aria-selected={tab === t.value} className={tab === t.value ? 'on' : ''} onClick={() => setTab(t.value)}>{t.label}</button>)}
      </div>

      {error && <p className="error">{error}</p>}
      {!v && !error && <p className="muted">Loading…</p>}

      {v && s && tab === 'summary' && (
        <section className="card report-card">
          <div className="page-head"><h3>Summary</h3>
            <button className="btn btn-ghost-neutral btn-sm" onClick={() => downloadCsv(`clearview-summary-${fileTag}.csv`, summaryCsv(s, range))}>Download CSV</button></div>
          <h4>Invoiced (by invoice date)</h4>
          <dl className="facts totals report-facts">
            <dt>Invoices issued</dt><dd>{s.invoiceCount}</dd>
            <dt>Services and extras</dt><dd>{formatCAD(s.revenue + s.discounts)}</dd>
            {s.discounts > 0 && <><dt>Discounts</dt><dd>−{formatCAD(s.discounts)}</dd></>}
            {s.creditNotes > 0 && <><dt>Credit notes (before HST)</dt><dd>−{formatCAD(s.creditNotes - s.creditNoteHst)}</dd></>}
            <dt><strong>Revenue before HST</strong></dt><dd><strong>{formatCAD(s.netRevenue)}</strong></dd>
            <dt>HST charged</dt><dd>{formatCAD(s.hstCharged)}</dd>
            {s.creditNoteHst > 0 && <><dt>HST given back on credit notes</dt><dd>−{formatCAD(s.creditNoteHst)}</dd></>}
            <dt><strong>HST collected</strong></dt><dd><strong>{formatCAD(s.hstCollected)}</strong></dd>
          </dl>
          <h4>Payments (by payment date)</h4>
          <dl className="facts totals report-facts">
            <dt>Money received</dt><dd>{formatCAD(s.received)}</dd>
            {Object.entries(s.byMethod).map(([m, c]) => <Fragment key={m}><dt className="indent">{METHOD[m as PaymentMethod]}</dt><dd>{formatCAD(c ?? 0)}</dd></Fragment>)}
            <dt>Refunds</dt><dd>{s.refunds ? `−${formatCAD(s.refunds)}` : formatCAD(0)}</dd>
            <dt><strong>Net received</strong></dt><dd><strong>{formatCAD(s.netReceived)}</strong></dd>
            <dt>Stripe processing fees</dt><dd>{formatCAD(s.fees)}</dd>
            <dt>Card payments after fees</dt><dd>{formatCAD(s.cardNet)}</dd>
            <dt>Account credit used</dt><dd>{formatCAD(s.creditUsed)}</dd>
          </dl>
          <p className="muted small">Account credit used isn't new money: it was counted when the customer first paid it. Payments entered by mistake and then undone are left out.
            {s.testLeftOut.count > 0 && ` ${s.testLeftOut.count} Stripe test payment${s.testLeftOut.count === 1 ? '' : 's'} (${formatCAD(s.testLeftOut.amount)}) left out: test mode isn't real money.`}</p>
          {v.notes.length > 0 && (
            <>
              <div className="page-head"><h4>Credit notes and refunds</h4>
                <button className="btn btn-ghost-neutral btn-sm" onClick={() => downloadCsv(`clearview-credit-notes-${fileTag}.csv`, creditNotesCsv(v.notes, v.name))}>Download CSV</button></div>
              <div className="list">
                {v.notes.map((n) => (
                  <div key={n.id} className="list-row static">
                    <div className="list-main"><Link to={`/billing/invoices/${n.invoiceId}`}><strong>{n.number}</strong></Link>
                      <span className="muted small">{formatShortDate(n.date)} · {v.name(n.customerId)} · on {n.invoiceNumber} · {n.reason}</span></div>
                    <span className="tag">{formatCAD(n.amount)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {v && (tab === 'invoices' || tab === 'payments' || tab === 'customers') && (
        <div className="report-filters">
          <input className="input" placeholder={tab === 'customers' ? 'Search name' : 'Search name or invoice number'} value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
          {tab === 'invoices' && (
            <>
              <select className="input" value={status} onChange={(e) => setStatus(e.target.value as '' | InvoiceStatus)} aria-label="Status">
                <option value="">Any status</option>
                {(['approved', 'sent', 'partial', 'overdue', 'paid'] as InvoiceStatus[]).map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}
              </select>
              <select className="input" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
                <option value="date">Newest first</option><option value="number">Invoice number</option><option value="customer">Customer</option>
                <option value="total">Largest total</option><option value="balance">Largest balance</option>
              </select>
            </>
          )}
        </div>
      )}

      {v && tab === 'invoices' && (
        <section className="section">
          <div className="page-head">
            <p className="muted small" style={{ margin: 0 }}>{v.invList.length} invoice{v.invList.length === 1 ? '' : 's'} · {formatCAD(v.invList.reduce((a, i) => a + i.total, 0))} incl. HST · {formatCAD(v.invList.reduce((a, i) => a + i.balance, 0))} still owing</p>
            <button className="btn btn-ghost-neutral btn-sm" disabled={!v.invList.length} onClick={() => downloadCsv(`clearview-invoices-${fileTag}.csv`, invoicesCsv(v.invList))}>Download CSV</button>
          </div>
          <div className="table-wrap">
            <table className="invoice-lines report-table">
              <thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Status</th><th className="num">Before HST</th><th className="num">HST</th><th className="num">Total</th><th className="num">Owing</th></tr></thead>
              <tbody>
                {v.invList.map((i) => (
                  <tr key={i.id}>
                    <td><Link to={`/billing/invoices/${i.id}`}>{i.number}</Link></td><td>{formatShortDate(i.issueDate!)}</td><td>{i.billTo.name}</td><td>{STATUS_LABEL[i.status]}</td>
                    <td className="num">{formatCAD(invoiceRevenue(i))}</td><td className="num">{formatCAD(i.hstAmount)}</td><td className="num">{formatCAD(i.total)}</td><td className="num">{formatCAD(i.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!v.invList.length && <p className="muted empty">No invoices match.</p>}
        </section>
      )}

      {v && tab === 'payments' && (
        <section className="section">
          <div className="page-head">
            <p className="muted small" style={{ margin: 0 }}>{v.payList.length} entr{v.payList.length === 1 ? 'y' : 'ies'}</p>
            <button className="btn btn-ghost-neutral btn-sm" disabled={!v.payList.length} onClick={() => downloadCsv(`clearview-payments-${fileTag}.csv`, paymentsCsv(v.payList, v.number, v.name))}>Download CSV</button>
          </div>
          <div className="table-wrap">
            <table className="invoice-lines report-table">
              <thead><tr><th>Date</th><th>Customer</th><th>Invoice</th><th>Method</th><th className="num">Amount</th><th className="num">Fee</th><th>Counts as</th></tr></thead>
              <tbody>
                {v.payList.map((p) => {
                  const k = paymentKind(p)
                  return (
                    <tr key={p.id} className={k === 'received' || k === 'refund' ? '' : 'muted'}>
                      <td>{formatShortDate(p.date)}</td><td>{v.name(p.customerId)}</td><td><Link to={`/billing/invoices/${p.invoiceId}`}>{v.number(p.invoiceId) || 'Invoice'}</Link></td>
                      <td>{METHOD[p.method]}</td><td className="num">{formatCAD(p.amount)}</td><td className="num">{p.stripe?.fee != null && p.amount > 0 ? formatCAD(p.stripe.fee) : ''}</td>
                      <td className="small">{k === 'received' ? '' : KIND_LABEL[k]}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {!v.payList.length && <p className="muted empty">No payments in these dates.</p>}
        </section>
      )}

      {v && tab === 'customers' && (
        <section className="section">
          <div className="page-head">
            <p className="muted small" style={{ margin: 0 }}>Revenue and HST by invoice date, payments by payment date, owing as of today.</p>
            <button className="btn btn-ghost-neutral btn-sm" disabled={!v.customers.length} onClick={() => downloadCsv(`clearview-by-customer-${fileTag}.csv`, customersCsv(v.customers))}>Download CSV</button>
          </div>
          <div className="table-wrap">
            <table className="invoice-lines report-table">
              <thead><tr><th>Customer</th><th className="num">Invoices</th><th className="num">Revenue</th><th className="num">HST</th><th className="num">Received</th><th className="num">Owing now</th></tr></thead>
              <tbody>
                {v.customers.map((c) => (
                  <tr key={c.customerId}>
                    <td><Link to={`/customers/${c.customerId}`}>{c.name}</Link></td><td className="num">{c.invoices}</td><td className="num">{formatCAD(c.revenue)}</td>
                    <td className="num">{formatCAD(c.hst)}</td><td className="num">{formatCAD(c.received)}</td><td className="num">{formatCAD(c.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!v.customers.length && <p className="muted empty">Nothing in these dates.</p>}
        </section>
      )}

      {v && tab === 'services' && (
        <section className="section">
          <div className="page-head">
            <p className="muted small" style={{ margin: 0 }}>Invoice lines before discounts and HST. Visits included in a monthly or seasonal fee show under that fee.</p>
            <button className="btn btn-ghost-neutral btn-sm" disabled={!v.services.length} onClick={() => downloadCsv(`clearview-by-service-${fileTag}.csv`, servicesCsv(v.services))}>Download CSV</button>
          </div>
          {v.services.length ? <ShareList rows={v.services.map((x) => ({ label: x.service, amount: x.amount, note: `${x.count}×` }))} /> : <p className="muted empty">No invoices in these dates.</p>}
        </section>
      )}
    </Page>
  )
}
