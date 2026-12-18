import { Link, useParams } from 'react-router-dom'
import { Page } from '../../components'
import { useCustomers } from '../../lib/data'
import { downloadCsv, jobsToCsv } from '../../lib/csv'
import { prettyDate } from '../../lib/dates'
import { durationMin, timeOf, useCustomerHistory, useCustomerNotes } from '../../lib/jobs'
import { NotesList } from '../../notes'
import { dayLabel, scheduleLabel, shortAddress } from '../../lib/format'
import { StatusTag } from '../../status'
import { CustomerBilling } from './billing/CustomerBilling'
import { CustomerAccount } from './billing/CustomerAccount'

export default function CustomerHistory() {
  const { id = '' } = useParams()
  const { items } = useCustomers()
  const c = items?.find((x) => x.id === id)
  const { jobs, error } = useCustomerHistory(id)
  const notes = useCustomerNotes(id)
  const done = (jobs ?? []).filter((j) => j.status === 'completed')
  const mins = done.map(durationMin).filter((m): m is number => m != null)
  const avg = mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : null

  return (
    <Page>
      <Link to="/customers" className="back">‹ Customers</Link>
      <div className="page-head">
        <div>
          <h1>{c ? shortAddress(c.address) : jobs?.[0] ? shortAddress(jobs[0].address) : '…'}</h1>
          <p className="muted">
            {c?.name}{c ? ` · ${scheduleLabel(c.schedule)}${c.schedule !== 'one-time' ? `, ${dayLabel(c.day)}` : ''}` : ''}{c?.phone ? ` · ${c.phone}` : ''}
          </p>
        </div>
        <button className="btn btn-ghost-neutral" disabled={!jobs?.length}
          onClick={() => jobs && downloadCsv(`${(c?.name ?? 'customer').replace(/\W+/g, '-')}-history.csv`, jobsToCsv(jobs, notes))}>
          Export CSV
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {c && <CustomerBilling customer={c} />}
      {c && <CustomerAccount customerId={c.id} />}
      <h2>Service history</h2>
      {jobs && (
        <p className="muted">{done.length} completed visit{done.length === 1 ? '' : 's'}{avg ? ` · average ${avg} min` : ''}</p>
      )}
      <div className="list">
        {(jobs ?? []).map((j) => (
          <div key={j.id} className="list-row static">
            <div className="list-main">
              <strong>{prettyDate(j.date)}{j.description ? ` · ${j.description}` : ''}</strong>
              <span className="muted small">
                {j.startedAt ? `${timeOf(j.startedAt)}${j.finishedAt ? `–${timeOf(j.finishedAt)}` : ''}` : ''}
                {durationMin(j) ? ` (${durationMin(j)} min)` : ''}
                {j.completedBy ? ` · ${j.completedBy}` : ''}
                {j.movedFrom ? ` · moved from ${j.movedFrom}` : ''}
              </span>
              {j.notes && <span className="small">“{j.notes}”</span>}
              <NotesList notes={notes.get(j.id)} />
            </div>
            <div className="list-tags">
              {j.kind !== 'regular' && <span className="tag tag-alt">{j.kind === 'side-job' ? 'Side job' : 'One-time'}</span>}
              <StatusTag status={j.status} />
            </div>
          </div>
        ))}
        {jobs && jobs.length === 0 && <p className="muted empty">No visits yet.</p>}
      </div>
    </Page>
  )
}
