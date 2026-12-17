import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { logOut, useAuth } from './lib/auth'

export function Header() {
  const a = useAuth()
  const isAdmin = a.status === 'ready' && a.profile.role === 'admin'
  return (
    <header className="topbar">
      <img src="/logo.svg" alt="ClearView Lawns" className="topbar-logo" />
      <span className="topbar-title">Routes</span>
      {isAdmin && (
        <nav className="topnav">
          <NavLink to="/" end>Dashboard</NavLink>
          <NavLink to="/my-route">My route</NavLink>
          <NavLink to="/routes">Routes</NavLink>
          <NavLink to="/schedule">Schedule</NavLink>
          <NavLink to="/customers">Customers</NavLink>
          <NavLink to="/team">Team</NavLink>
          <NavLink to="/billing">Invoicing &amp; Payments</NavLink>
        </nav>
      )}
      {a.status === 'ready' && !isAdmin && (
        <nav className="topnav">
          <NavLink to="/" end>Today</NavLink>
          <NavLink to="/customers">Customers</NavLink>
        </nav>
      )}
      {a.status !== 'loading' && a.status !== 'signed-out' && (
        <button className="link-btn" onClick={logOut}>Sign out</button>
      )}
    </header>
  )
}

export function Page({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <>
      <Header />
      <main className={`page ${wide ? 'page-wide' : ''}`}>{children}</main>
    </>
  )
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="link-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  )
}
