import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth'
import { doc, getDoc } from 'firebase/firestore'
import { auth, db, googleProvider } from './firebase'
import type { AppUser } from './types'

type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'not-approved'; user: User }
  | { status: 'ready'; user: User; profile: AppUser }

const AuthContext = createContext<AuthState>({ status: 'loading' })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' })

  useEffect(
    () =>
      onAuthStateChanged(auth, async (user) => {
        if (!user?.email) return setState({ status: 'signed-out' })
        try {
          // The security rules only let a signed-in user read their own entry.
          const snap = await getDoc(doc(db, 'users', user.email.toLowerCase()))
          const profile = snap.data() as AppUser | undefined
          setState(
            profile?.active ? { status: 'ready', user, profile } : { status: 'not-approved', user },
          )
        } catch {
          setState({ status: 'not-approved', user })
        }
      }),
    [],
  )

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>
}

export const useAuth = () => useContext(AuthContext)
export const signIn = () => signInWithPopup(auth, googleProvider)
export const logOut = () => signOut(auth)
