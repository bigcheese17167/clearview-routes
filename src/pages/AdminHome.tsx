import { Page } from '../components'
import { useAuth } from '../lib/auth'

export default function AdminHome() {
  const a = useAuth()
  const name = a.status === 'ready' ? a.profile.name : ''
  return (
    <Page>
      <h1>Dashboard</h1>
      <p className="muted">Signed in as {name} (admin).</p>
      <div className="card-grid">
        <div className="card">Customers: coming in phase 2</div>
        <div className="card">Routes: coming in phase 3</div>
        <div className="card">Live progress and rain delays: coming in phase 5</div>
      </div>
    </Page>
  )
}
