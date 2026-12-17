import { Link, useNavigate, useParams } from 'react-router-dom'
import { Page } from '../../components'
import { useAuth } from '../../lib/auth'
import { prettyDate } from '../../lib/dates'
import { dayLabel, scheduleLabel, shortAddress } from '../../lib/format'
import { durationMin, timeOf, useCrewCustomer, useCrewCustomerHistory, useCrewCustomerNotes } from '../../lib/jobs'
import { NotesList } from '../../notes'
import { StatusTag } from '../../status'

const mapsUrl = (address: string) =>
  `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}&travelmode=driving`

export default function CrewCustomer() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const a = useAuth()
  const crew = a.status === 'ready' ? a.profile.crew : 'crew1'
  const { customer: c, error } = useCrewCustomer(id)
  const { jobs } = useCrewCustomerHistory(id, crew)
  const notes = useCrewCustomerNotes(id, crew)
  const done = (jobs ?? []).filter((j) => j.status === 'completed')
  const mins = done.map(durationMin).filter((m): m is number => m != null)
  const avg = mins.length ? Math.round(mins.reduce((s, m) => s + m, 0) / mins.length) : null

  return (
    <Page>
      <button className="back link-btn" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/customers'))}>‹ Back</button>
      {error && <p className="error">This customer isn't on your crew's list.</p>}
      {c === undefined && !error && <p className="muted">Loading…</p>}
      {c && (
        <>
          <section className="stop-card">
            <h1 className="stop-name">{shortAddress(c.address)}</h1>
            <p className="stop-address">{c.name}</p>
            <div className="list-tags">
              <span className="tag">{scheduleLabel(c.schedule)}{c.schedule !== 'one-time' && c.day ? ` · ${dayLabel(c.day)}` : ''}</span>
              {c.type === 'commercial' && <span className="tag tag-alt">Commercial</span>}
              {avg && <span className="tag">Usually {avg} min</span>}
            </div>
            {c.notes && <p className="stop-notes">{c.notes}</p>}
            <div className="finish-row">
              <a className="btn btn-outline btn-block" href={mapsUrl(c.address)} target="_blank" rel="noreferrer">Navigate</a>
              {c.phone
                ? <a className="btn btn-outline btn-block" href={`tel:${c.phone.replace(/[^\d+]/g, '')}`}>Call</a>
                : <span />}
            </div>
          </section>

          <h3 className="section-label">Service history</h3>
          <div className="list">
            {(jobs ?? []).map((j) => (
              <div key={j.id} className={`list-row static status-${j.status}`}>
                <div className="list-main">
                  <strong>{prettyDate(j.date)}{j.description ? ` · ${j.description}` : ''}</strong>
                  {(j.startedAt || j.finishedAt) && (
                    <span className="muted small">
                      {timeOf(j.startedAt) || timeOf(j.finishedAt)}{durationMin(j) ? ` · ${durationMin(j)} min` : ''}
                    </span>
                  )}
                  {j.notes && <span className="small">“{j.notes}”</span>}
                  <NotesList notes={notes.get(j.id)} />
                </div>
                <StatusTag status={j.status} />
              </div>
            ))}
            {jobs && jobs.length === 0 && <p className="muted empty">No visits yet.</p>}
          </div>
        </>
      )}
      {c === null && <p className="muted">Customer not found. <Link to="/customers">All customers</Link></p>}
    </Page>
  )
}
