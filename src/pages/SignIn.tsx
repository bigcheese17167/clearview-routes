import { useState } from 'react'
import { signIn } from '../lib/auth'

export default function SignIn() {
  const [error, setError] = useState('')
  return (
    <main className="signin">
      <img src="/logo.svg" alt="ClearView Lawns" className="signin-logo" />
      <h1>ClearView Routes</h1>
      <p className="muted">Sign in with the Google account ClearView Lawns approved for you.</p>
      <button
        className="btn btn-primary btn-lg"
        onClick={() => signIn().catch(() => setError('Sign-in was cancelled or failed. Please try again.'))}
      >
        Sign in with Google
      </button>
      {error && <p className="error">{error}</p>}
    </main>
  )
}
