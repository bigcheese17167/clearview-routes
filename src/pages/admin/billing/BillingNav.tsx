import { NavLink } from 'react-router-dom'

/** Sub-menu for the Invoicing & Payments section. More pages join it as each stage ships. */
export function BillingNav() {
  return (
    <nav className="subnav" aria-label="Invoicing and payments">
      <NavLink to="/billing/overview">Overview</NavLink>
      <NavLink to="/billing/invoices">Invoices</NavLink>
      <NavLink to="/billing/outstanding">Outstanding</NavLink>
      <NavLink to="/billing/records">Visits to bill</NavLink>
      <NavLink to="/billing/reports">Reports</NavLink>
      <NavLink to="/billing/services">Services &amp; prices</NavLink>
      <NavLink to="/billing/settings">Settings</NavLink>
    </nav>
  )
}

/** Money as typed in a form: "" or dollars. Turned into cents only when saving. */
export const centsToInput = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2))
