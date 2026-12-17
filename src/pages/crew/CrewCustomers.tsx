import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Page } from '../../components'
import { useAuth } from '../../lib/auth'
import { dayLabel, scheduleLabel, shortAddress } from '../../lib/format'
import { useCrewCustomers } from '../../lib/jobs'

export default function CrewCustomers() {
  const a = useAuth()
  const crew = a.status === 'ready' ? a.profile.crew : 'crew1'
  const { items, error } = useCrewCustomers(crew)
  const [search, setSearch] = useState('')
  const list = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (items ?? [])
      .filter((c) => c.active && (!q || (c.address + ' ' + c.name).toLowerCase().includes(q)))
      .sort((x, y) => shortAddress(x.address).localeCompare(shortAddress(y.address), undefined, { numeric: true }))
  }, [items, search])

  return (
    <Page>
      <h1>Customers</h1>
      {error && <p className="error">{error}</p>}
      <input className="input crew-search" placeholder="Search address or name" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="list">
        {list.map((c) => (
          <Link key={c.id} to={`/customers/${c.id}`} className="list-row row-link">
            <div className="list-main">
              <strong>{shortAddress(c.address)}</strong>
              <span className="muted">{c.name}</span>
            </div>
            <div className="list-tags">
              <span className="tag">{scheduleLabel(c.schedule)}{c.schedule !== 'one-time' && c.day ? ` · ${dayLabel(c.day).slice(0, 3)}` : ''}</span>
            </div>
          </Link>
        ))}
        {items && list.length === 0 && <p className="muted empty">No customers match.</p>}
        {!items && !error && <p className="muted">Loading…</p>}
      </div>
    </Page>
  )
}
