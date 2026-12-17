import { Page } from '../components'
import { useAuth } from '../lib/auth'
import { todayLocal } from '../lib/dates'

export default function EmployeeHome() {
  const a = useAuth()
  const name = a.status === 'ready' ? a.profile.name : ''
  return (
    <Page>
      <h1>Hi {name}</h1>
      <p className="muted">Today's route ({todayLocal()}) will appear here in phase 4.</p>
    </Page>
  )
}
