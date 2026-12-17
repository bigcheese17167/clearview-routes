import { Link } from 'react-router-dom'
import { Page } from '../../components'
import { useAuth } from '../../lib/auth'
import { useCustomers } from '../../lib/data'

export default function Dashboard() {
  const a = useAuth()
  const { items } = useCustomers()
  const name = a.status === 'ready' ? a.profile.name : ''
  const active = (items ?? []).filter((c) => c.active).length
  return (
    <Page>
      <h1>Dashboard</h1>
      <p className="muted">Welcome back, {name}.</p>
      <div className="card-grid">
        <Link to="/customers" className="card card-link">
          <strong>Customers</strong>
          <span className="muted">{items ? `${active} active` : '…'}</span>
        </Link>
        <Link to="/schedule" className="card card-link">
          <strong>Weekly schedule</strong>
          <span className="muted">Drag customers onto days</span>
        </Link>
        <Link to="/team" className="card card-link">
          <strong>Team</strong>
          <span className="muted">Manage who can sign in</span>
        </Link>
        <Link to="/routes" className="card card-link">
          <strong>Today's route</strong>
          <span className="muted">Build, reorder and watch progress</span>
        </Link>
      </div>
    </Page>
  )
}
