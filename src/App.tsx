import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from './lib/auth'
import SignIn from './pages/SignIn'
import NotApproved from './pages/NotApproved'
import Dashboard from './pages/admin/Dashboard'
import Customers from './pages/admin/Customers'
import Team from './pages/admin/Team'
import Planner from './pages/admin/Planner'
import DayRoute from './pages/admin/DayRoute'
import CustomerHistory from './pages/admin/CustomerHistory'
import EmployeeHome from './pages/EmployeeHome'
import Services from './pages/admin/billing/Services'
import BillingSettings from './pages/admin/billing/BillingSettings'
import ServiceRecords from './pages/admin/billing/ServiceRecords'
import Invoices from './pages/admin/billing/Invoices'
import InvoiceDetail from './pages/admin/billing/InvoiceDetail'
import Outstanding from './pages/admin/billing/Outstanding'
import Overview from './pages/admin/billing/Overview'
import Reports from './pages/admin/billing/Reports'
import CrewCustomers from './pages/crew/CrewCustomers'
import CrewCustomer from './pages/crew/CrewCustomer'

export default function App() {
  const a = useAuth()
  if (a.status === 'loading') return <div className="loading">Loading…</div>
  if (a.status === 'signed-out') return <SignIn />
  if (a.status === 'not-approved') return <NotApproved email={a.user.email ?? ''} />
  return (
    <BrowserRouter>
      {a.profile.role === 'admin' ? (
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/team" element={<Team />} />
          <Route path="/schedule" element={<Planner />} />
          <Route path="/routes" element={<DayRoute />} />
          <Route path="/customers/:id" element={<CustomerHistory />} />
          <Route path="/my-route" element={<EmployeeHome />} />
          <Route path="/billing" element={<Navigate to="/billing/overview" replace />} />
          <Route path="/billing/services" element={<Services />} />
          <Route path="/billing/settings" element={<BillingSettings />} />
          <Route path="/billing/records" element={<ServiceRecords />} />
          <Route path="/billing/invoices" element={<Invoices />} />
          <Route path="/billing/invoices/:id" element={<InvoiceDetail />} />
          <Route path="/billing/outstanding" element={<Outstanding />} />
          <Route path="/billing/overview" element={<Overview />} />
          <Route path="/billing/reports" element={<Reports />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      ) : (
        <Routes>
          <Route path="/" element={<EmployeeHome />} />
          <Route path="/customers" element={<CrewCustomers />} />
          <Route path="/customers/:id" element={<CrewCustomer />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      )}
    </BrowserRouter>
  )
}
