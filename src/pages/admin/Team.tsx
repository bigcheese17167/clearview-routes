import { useState } from 'react'
import { Field, Modal, Page } from '../../components'
import { useAuth } from '../../lib/auth'
import { saveUser, setUserActive, useUsers } from '../../lib/data'
import type { AppUser } from '../../lib/types'

export default function Team() {
  const { items, error } = useUsers()
  const a = useAuth()
  const myEmail = a.status === 'ready' ? a.profile.email : ''
  const [editing, setEditing] = useState<AppUser | 'new' | null>(null)

  return (
    <Page>
      <div className="page-head">
        <div>
          <h1>Team</h1>
          <p className="muted">Only these Google accounts can sign in.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setEditing('new')}>Add person</button>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="list">
        {(items ?? []).map((u) => (
          <button key={u.id} className={`list-row ${u.active ? '' : 'inactive'}`} onClick={() => setEditing(u)}>
            <div className="list-main">
              <strong>{u.name}</strong>
              <span className="muted">{u.email}</span>
            </div>
            <div className="list-tags">
              <span className={`tag ${u.role === 'admin' ? 'tag-alt' : ''}`}>{u.role === 'admin' ? 'Admin' : 'Employee'}</span>
              <span className="tag">{u.crew.replace('crew', 'Crew ')}</span>
              {!u.active && <span className="tag tag-muted">No access</span>}
            </div>
          </button>
        ))}
      </div>
      {editing && (
        <UserForm initial={editing === 'new' ? null : editing} isMe={editing !== 'new' && editing.email === myEmail} onClose={() => setEditing(null)} />
      )}
    </Page>
  )
}

function UserForm({ initial, isMe, onClose }: { initial: AppUser | null; isMe: boolean; onClose: () => void }) {
  const [u, setU] = useState<AppUser>(initial ?? { email: '', name: '', role: 'employee', crew: 'crew1', active: true })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!/^\S+@\S+\.\S+$/.test(u.email.trim()) || !u.name.trim()) return setError('Enter a name and a valid Google email.')
    setSaving(true)
    try {
      await saveUser({ email: u.email, name: u.name, role: u.role, crew: u.crew, active: u.active })
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setSaving(false)
    }
  }

  return (
    <Modal title={initial ? 'Edit person' : 'Add person'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Name">
          <input className="input" value={u.name} onChange={(e) => setU({ ...u, name: e.target.value })} autoFocus />
        </Field>
        <Field label="Google account email">
          <input className="input" type="email" value={u.email} disabled={!!initial} onChange={(e) => setU({ ...u, email: e.target.value })} />
        </Field>
        <div className="form-row">
          <Field label="Role">
            <select className="input" value={u.role} disabled={isMe} onChange={(e) => setU({ ...u, role: e.target.value as AppUser['role'] })}>
              <option value="employee">Employee</option>
              <option value="admin">Admin</option>
            </select>
          </Field>
          <Field label="Crew">
            <select className="input" value={u.crew} onChange={(e) => setU({ ...u, crew: e.target.value })}>
              {['crew1', 'crew2', 'crew3'].map((c) => <option key={c} value={c}>{c.replace('crew', 'Crew ')}</option>)}
            </select>
          </Field>
        </div>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          {initial && !isMe && (
            <button type="button" className="btn btn-ghost" disabled={saving}
              onClick={async () => { setSaving(true); await setUserActive(initial.email, !initial.active); onClose() }}>
              {initial.active ? 'Remove access' : 'Restore access'}
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  )
}
