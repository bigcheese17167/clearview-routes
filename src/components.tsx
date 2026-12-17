import type { ReactNode } from 'react'
import { logOut, useAuth } from './lib/auth'

export function Header() {
  const a = useAuth()
  return (
    <header className="topbar">
      <img src="/logo.svg" alt="ClearView Lawns" className="topbar-logo" />
      <span className="topbar-title">Routes</span>
      {a.status !== 'loading' && a.status !== 'signed-out' && (
        <button className="link-btn" onClick={logOut}>
          Sign out
        </button>
      )}
    </header>
  )
}

export function Page({ children }: { children: ReactNode }) {
  return (
    <>
      <Header />
      <main className="page">{children}</main>
    </>
  )
}
