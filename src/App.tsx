import { useAuth } from './lib/auth'
import SignIn from './pages/SignIn'
import NotApproved from './pages/NotApproved'
import AdminHome from './pages/AdminHome'
import EmployeeHome from './pages/EmployeeHome'

export default function App() {
  const a = useAuth()
  if (a.status === 'loading') return <div className="loading">Loading…</div>
  if (a.status === 'signed-out') return <SignIn />
  if (a.status === 'not-approved') return <NotApproved email={a.user.email ?? ''} />
  return a.profile.role === 'admin' ? <AdminHome /> : <EmployeeHome />
}
