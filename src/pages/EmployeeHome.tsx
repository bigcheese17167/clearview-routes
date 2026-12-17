import { shortAddress } from '../lib/format'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Page } from '../components'
import { useAuth } from '../lib/auth'
import { prettyDate, todayLocal } from '../lib/dates'
import { durationMin, finishJob, startJob, timeOf, useDayJobs, useDayNotes } from '../lib/jobs'
import { AddNote, NotesList } from '../notes'
import { AddJob } from './admin/DayRoute'
import { useCustomers } from '../lib/data'
import type { WithId } from '../lib/data'
import type { Job, JobNote } from '../lib/types'
import { StatusTag } from '../status'

const mapsUrl = (address: string) =>
  `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}&travelmode=driving`

export default function EmployeeHome() {
  const a = useAuth()
  const profile = a.status === 'ready' ? a.profile : null
  const isAdmin = profile?.role === 'admin'
  // The admin can run any crew's route from the field; employees always see their own crew.
  const [params, setParams] = useSearchParams()
  const crew = (isAdmin && params.get('crew')) || profile?.crew || 'crew1'
  const date = todayLocal()
  const { jobs, error } = useDayJobs(date, crew)
  const notes = useDayNotes(date, crew)
  const [noting, setNoting] = useState<WithId<Job> | null>(null)
  const [adding, setAdding] = useState(false)
  const { items: customers } = useCustomers(isAdmin)
  const author = { email: profile?.email ?? '', name: profile?.name ?? '' }

  const open = (jobs ?? []).filter((j) => j.status === 'scheduled' || j.status === 'in_progress')
  // A job already started comes first; otherwise the next scheduled stop.
  const current = open.find((j) => j.status === 'in_progress') ?? open[0]
  const finished = (jobs ?? []).filter((j) => !open.includes(j))
  const doneCount = finished.filter((j) => j.status === 'completed').length

  return (
    <Page>
      <div className="crew-date">
        <span className="muted">{prettyDate(date)}</span>
        {isAdmin && (
          <select className="input input-sm" value={crew} onChange={(e) => setParams({ crew: e.target.value })} aria-label="Crew">
            {['crew1', 'crew2', 'crew3'].map((c) => <option key={c} value={c}>{c.replace('crew', 'Crew ')}</option>)}
          </select>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {!jobs ? <p className="muted">Loading your route…</p>
        : jobs.length === 0 ? <div className="card big-empty"><h2>No route today</h2><p className="muted">Nothing is scheduled for your crew today.</p></div>
        : (
          <>
            <div className="progress" aria-label={`${finished.length} of ${jobs.length} stops done`}>
              <div className="progress-bar" style={{ width: `${(finished.length / jobs.length) * 100}%` }} />
              <span>{finished.length} of {jobs.length} stops done · {doneCount} cut</span>
            </div>
            {current ? <CurrentStop key={current.id} j={current} n={jobs.indexOf(current) + 1} email={profile?.email ?? ''} propertyNotes={notes.get(current.id)} onNote={() => setNoting(current)} />
              : <div className="card big-empty"><h2>Route complete</h2><p className="muted">Nice work. Every stop is done.</p></div>}
            {open.length > 1 && (
              <>
                <h3 className="section-label">Up next</h3>
                <div className="list">
                  {open.filter((j) => j !== current).map((j) => (
                    <div key={j.id} className="list-row static">
                      <span className="pcard-n">{jobs.indexOf(j) + 1}</span>
                      <div className="list-main"><strong>{shortAddress(j.address)}{j.description ? ` · ${j.description}` : ''}</strong><span className="muted">{j.customerName}</span></div>
                    </div>
                  ))}
                </div>
              </>
            )}
            {finished.length > 0 && (
              <>
                <h3 className="section-label">Done today</h3>
                <div className="list">
                  {finished.map((j) => (
                    <div key={j.id} className="list-row static">
                      <div className="list-main">
                        <strong>{shortAddress(j.address)}</strong>
                        <span className="muted small">{timeOf(j.startedAt) || timeOf(j.finishedAt)}{durationMin(j) ? ` · ${durationMin(j)} min` : ''}</span>
                        <NotesList notes={notes.get(j.id)} />
                      </div>
                      <div className="list-tags">
                        <StatusTag status={j.status} />
                        <button className="btn btn-ghost-neutral btn-sm" onClick={() => setNoting(j)}>+ Note</button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      {isAdmin && jobs && (
        <button className="btn btn-outline btn-block add-stop" onClick={() => setAdding(true)}>+ Add a lawn to today</button>
      )}
      <Link to="/customers" className="btn btn-outline btn-block add-stop">Customer list</Link>
      {adding && customers && (
        <AddJob date={date} crew={crew} customers={customers}
          nextOrder={jobs?.length ? Math.max(...jobs.map((j) => j.order % 1000)) + 1 : 1} onClose={() => setAdding(false)} />
      )}
      {noting && <AddNote job={noting} author={author} onClose={() => setNoting(null)} />}
    </Page>
  )
}

function CurrentStop({ j, n, email, propertyNotes, onNote }: { j: WithId<Job>; n: number; email: string; propertyNotes?: WithId<JobNote>[]; onNote: () => void }) {
  const [finishing, setFinishing] = useState(false)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const started = j.status === 'in_progress'

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError('')
    try { await fn() } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  const finish = (status: 'completed' | 'skipped' | 'postponed') => run(() => finishJob(j.id, status, notes, email))

  return (
    <section className="stop-card">
      <div className="stop-head">
        <span className="pcard-n">{n}</span>
        {j.kind !== 'regular' && <span className="tag tag-alt">{j.kind === 'side-job' ? 'Side job' : 'One-time'}</span>}
        {started && <span className="tag st-in_progress">Started {timeOf(j.startedAt)}</span>}
      </div>
      <h1 className="stop-name"><Link to={`/customers/${j.customerId}`} className="plain-link">{shortAddress(j.address)}</Link></h1>
      <p className="stop-address">{j.customerName}</p>
      {j.description && <p className="stop-desc">{j.description}</p>}
      {j.info && <p className="stop-notes">{j.info}</p>}
      <Link to={`/customers/${j.customerId}`} className="link-btn info-link">Customer info and past visits ›</Link>

      <NotesList notes={propertyNotes} />

      <div className="finish-row">
        <a className="btn btn-outline btn-block" href={mapsUrl(j.address)} target="_blank" rel="noreferrer">Navigate</a>
        <button className="btn btn-outline" onClick={onNote}>+ Add note</button>
      </div>

      {!finishing ? (
        started ? (
          <button className="btn btn-primary btn-block btn-xl" disabled={busy} onClick={() => setFinishing(true)}>Finish job</button>
        ) : (
          <>
            <button className="btn btn-primary btn-block btn-xl" disabled={busy} onClick={() => run(() => startJob(j.id))}>
              {busy ? 'Starting…' : 'Start job'}
            </button>
            <button className="link-btn center" disabled={busy} onClick={() => setFinishing(true)}>Can't do this one? Skip or postpone</button>
          </>
        )
      ) : (
        <div className="finish">
          <textarea className="input" rows={2} placeholder="Notes (optional): gate locked, dog out, etc." value={notes} onChange={(e) => setNotes(e.target.value)} />
          {started && <button className="btn btn-primary btn-block btn-xl" disabled={busy} onClick={() => finish('completed')}>{busy ? 'Saving…' : 'Completed'}</button>}
          <div className="finish-row">
            <button className="btn btn-outline" disabled={busy} onClick={() => finish('postponed')}>Postpone to next day</button>
            <button className="btn btn-outline danger" disabled={busy} onClick={() => finish('skipped')}>Skip</button>
          </div>
          <button className="link-btn center" disabled={busy} onClick={() => setFinishing(false)}>Back</button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  )
}
