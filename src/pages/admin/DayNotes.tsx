import { useState } from 'react'
import { Link } from 'react-router-dom'
import { addDays, prettyDate, todayLocal } from '../../lib/dates'
import { shortAddress } from '../../lib/format'
import { timeOf, useAllJobsOn, useAllNotesOn } from '../../lib/jobs'

/** Everything employees wrote on a day: property notes plus notes left when finishing a job. */
export default function DayNotes() {
  const [date, setDate] = useState(todayLocal())
  const notes = useAllNotesOn(date)
  const jobs = useAllJobsOn(date)
  const jobById = new Map((jobs ?? []).map((j) => [j.id, j]))
  const finishNotes = (jobs ?? []).filter((j) => j.notes && j.completedBy)
  const extraTotal = (notes ?? []).reduce((s, n) => s + (n.extra ? n.amount ?? 0 : 0), 0)
  const count = (notes?.length ?? 0) + finishNotes.length

  return (
    <div className="card day-notes">
      <div className="day-notes-head">
        <strong>Employee notes</strong>
        <div className="toolbar">
          <button className="btn btn-ghost-neutral btn-sm" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">‹</button>
          <span>{date === todayLocal() ? 'Today' : prettyDate(date)}</span>
          <button className="btn btn-ghost-neutral btn-sm" onClick={() => setDate(addDays(date, 1))} aria-label="Next day">›</button>
        </div>
      </div>
      {!notes || !jobs ? <p className="muted">Loading…</p> : count === 0 ? (
        <p className="muted">No notes for this day.</p>
      ) : (
        <>
          {extraTotal > 0 && <p className="extra-total">Extra work collected: ${extraTotal.toFixed(2)}</p>}
          <ul className="notes notes-feed">
            {notes.map((n) => {
              const j = jobById.get(n.jobId)
              return (
                <li key={n.id} className={n.extra ? 'note-extra' : ''}>
                  <Link to={`/customers/${n.customerId}`} className="note-where">{j ? shortAddress(j.address) : 'Property'}</Link>
                  {n.extra && <span className="tag tag-alt">Extra work{n.amount ? ` · $${n.amount.toFixed(2)}` : ''}</span>}
                  <span>{n.text}</span>
                  <span className="muted small">{n.authorName}{n.createdAt ? `, ${timeOf(n.createdAt)}` : ''}</span>
                </li>
              )
            })}
            {finishNotes.map((j) => (
              <li key={j.id}>
                <Link to={`/customers/${j.customerId}`} className="note-where">{shortAddress(j.address)}</Link>
                <span className="tag">On {j.status}</span>
                <span>{j.notes}</span>
                <span className="muted small">{j.completedBy}{j.finishedAt ? `, ${timeOf(j.finishedAt)}` : ''}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
