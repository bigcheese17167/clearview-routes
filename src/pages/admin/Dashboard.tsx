import { shortAddress } from '../../lib/format'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Page } from '../../components'
import { useAuth } from '../../lib/auth'
import { useCustomers } from '../../lib/data'
import { downloadCsv, groupNotes, jobsToCsv } from '../../lib/csv'
import { addDays, prettyDate, todayLocal } from '../../lib/dates'
import DayNotes from './DayNotes'
import { jobsBetween, notesBetween, timeOf, useAllJobsOn } from '../../lib/jobs'

export default function Dashboard() {
  const a = useAuth()
  const { items } = useCustomers()
  const name = a.status === 'ready' ? a.profile.name : ''
  const today = todayLocal()
  const jobs = useAllJobsOn(today)
  const crews = [...new Set((jobs ?? []).map((j) => j.crew))].sort()

  return (
    <Page>
      <h1>Dashboard</h1>
      <p className="muted">Welcome back, {name}. {prettyDate(today)}.</p>

      <h3 className="section-label">Today</h3>
      {!jobs ? <p className="muted">Loading…</p> : crews.length === 0 ? (
        <div className="card"><span className="muted">No routes today. <Link to="/routes">Build one</Link>.</span></div>
      ) : (
        <div className="card-grid">
          {crews.map((crew) => {
            const cj = jobs.filter((j) => j.crew === crew)
            const finished = cj.filter((j) => !['scheduled', 'in_progress'].includes(j.status))
            const now = cj.find((j) => j.status === 'in_progress')
            const next = cj.find((j) => j.status === 'scheduled')
            const count = (s: string) => cj.filter((j) => j.status === s).length
            return (
              <Link key={crew} to={`/routes?date=${today}&crew=${crew}`} className="card card-link">
                <strong>{crew.replace('crew', 'Crew ')}: {finished.length} of {cj.length} done</strong>
                <div className="progress small-progress"><div className="progress-bar" style={{ width: `${(finished.length / cj.length) * 100}%` }} /></div>
                <span className="muted small">
                  {now ? `At ${shortAddress(now.address)} since ${timeOf(now.startedAt)}` : next ? `Next: ${shortAddress(next.address)}` : 'Route finished'}
                </span>
                <span className="muted small">{count('completed')} completed · {count('skipped')} skipped · {count('postponed')} postponed</span>
              </Link>
            )
          })}
        </div>
      )}

      <h3 className="section-label">Notes</h3>
      <DayNotes />

      <h3 className="section-label">Manage</h3>
      <div className="card-grid">
        <Link to="/routes" className="card card-link"><strong>Routes</strong><span className="muted">Build days, reorder, rain delays</span></Link>
        <Link to="/schedule" className="card card-link"><strong>Weekly schedule</strong><span className="muted">Drag customers onto days</span></Link>
        <Link to="/customers" className="card card-link"><strong>Customers</strong><span className="muted">{items ? `${items.filter((c) => c.active).length} active` : '…'}</span></Link>
        <Link to="/team" className="card card-link"><strong>Team</strong><span className="muted">Manage who can sign in</span></Link>
      </div>

      <h3 className="section-label">Export service history</h3>
      <Export />
    </Page>
  )
}

function Export() {
  const today = todayLocal()
  const [from, setFrom] = useState(addDays(today, -30))
  const [to, setTo] = useState(today)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  async function go() {
    setBusy(true); setMsg('')
    try {
      const [jobs, notes] = await Promise.all([jobsBetween(from, to), notesBetween(from, to)])
      if (!jobs.length) setMsg('No jobs in that range.')
      else downloadCsv(`clearview-history-${from}-to-${to}.csv`, jobsToCsv(jobs, groupNotes(notes)))
    } catch (e) { setMsg((e as Error).message) }
    setBusy(false)
  }
  return (
    <div className="toolbar">
      <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
      <span className="muted">to</span>
      <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
      <button className="btn btn-ghost-neutral" onClick={go} disabled={busy || !from || !to}>{busy ? 'Exporting…' : 'Download CSV'}</button>
      {msg && <span className="muted">{msg}</span>}
    </div>
  )
}
