import { logOut } from '../lib/auth'

export default function NotApproved({ email }: { email: string }) {
  return (
    <main className="signin">
      <img src="/logo.svg" alt="ClearView Lawns" className="signin-logo" />
      <h1>Access not approved</h1>
      <p className="muted">
        <strong>{email}</strong> isn't on the ClearView Routes access list. Ask the admin to add you, or sign in
        with a different Google account.
      </p>
      <button className="btn btn-primary btn-lg" onClick={logOut}>
        Use a different account
      </button>
    </main>
  )
}
