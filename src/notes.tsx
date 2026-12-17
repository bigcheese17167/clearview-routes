import { useState } from 'react'
import { Field, Modal } from './components'
import { addNote } from './lib/jobs'
import { timeOf } from './lib/time'
import { shortAddress } from './lib/format'
import type { WithId } from './lib/data'
import type { Job, JobNote } from './lib/types'

export function NotesList({ notes }: { notes?: WithId<JobNote>[] }) {
  if (!notes?.length) return null
  return (
    <ul className="notes">
      {notes.map((n) => (
        <li key={n.id} className={n.extra ? 'note-extra' : ''}>
          {n.extra && <span className="tag tag-alt">Extra work{n.amount ? ` · $${n.amount.toFixed(2)}` : ''}</span>}
          <span>{n.text}</span>
          <span className="muted small"> · {n.authorName}{n.createdAt ? `, ${timeOf(n.createdAt)}` : ''}</span>
        </li>
      ))}
    </ul>
  )
}

export function AddNote({ job, author, onClose }: { job: WithId<Job>; author: { email: string; name: string }; onClose: () => void }) {
  const [text, setText] = useState('')
  const [extra, setExtra] = useState(false)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!text.trim()) return setError('Write what happened or what you did.')
    setBusy(true)
    try {
      await addNote(job, author, text, extra, amount ? Number(amount) : undefined)
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={`Note for ${shortAddress(job.address)}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <Field label="What happened or what did you do?">
          <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} autoFocus
            placeholder="e.g. Customer asked for hedge trimming, done. Broken sprinkler head by driveway." />
        </Field>
        <label className="check big-check">
          <input type="checkbox" checked={extra} onChange={(e) => setExtra(e.target.checked)} /> Extra work done
        </label>
        {extra && (
          <Field label="Amount paid, if any ($)">
            <input className="input" type="number" inputMode="decimal" min={0} step="0.01" value={amount}
              onChange={(e) => setAmount(e.target.value)} placeholder="50" />
          </Field>
        )}
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : 'Save note'}</button>
        </div>
      </form>
    </Modal>
  )
}
