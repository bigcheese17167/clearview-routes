import { shortAddress } from '../../lib/format'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Field, Modal, Page } from '../../components'
import { saveCustomer, useCustomers, useUsers, type WithId } from '../../lib/data'
import { addDays, nextWorkingDay, prettyDate, todayLocal, weekdayOf } from '../../lib/dates'
import { useDayNotes, addJob, buildRouteFromSchedule, rainDelay, durationMin, removeJob, saveJobOrder, timeOf, useDayJobs } from '../../lib/jobs'
import type { Customer, Job, JobKind, JobNote } from '../../lib/types'
import { NotesList } from '../../notes'
import { StatusTag } from '../../status'
import { useBillingSettings } from '../../lib/billing'
import { useOpenInvoices } from '../../lib/invoices'
import { isPastDue } from '../../../shared/reminders'
import { todayInToronto } from '../../../shared/dates'

export default function DayRoute() {
  const [params, setParams] = useSearchParams()
  const today = todayLocal()
  const date = params.get('date') ?? (weekdayOf(today) === 'sun' ? nextWorkingDay(today) : today)
  const crew = params.get('crew') ?? 'crew1'
  const go = (d: string, c = crew) => setParams({ date: d, crew: c })

  const { jobs, error } = useDayJobs(date, crew)
  const notes = useDayNotes(date, crew)
  const { items: customers } = useCustomers()
  const { items: users } = useUsers()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [adding, setAdding] = useState(false)
  const [raining, setRaining] = useState(false)
  const [localOrder, setLocalOrder] = useState<string[] | null>(null)
  const { settings: billing } = useBillingSettings()
  const { items: open } = useOpenInvoices(!!billing?.showOverdueOnRoutes)
  const overdue = useMemo(() => {
    const t = todayInToronto()
    return new Set(billing?.showOverdueOnRoutes ? (open ?? []).filter((i) => isPastDue(i, t)).map((i) => i.customerId) : [])
  }, [open, billing?.showOverdueOnRoutes])

  const ordered = useMemo(() => {
    if (!jobs) return []
    if (!localOrder) return jobs
    const m = new Map(jobs.map((j) => [j.id, j]))
    return localOrder.map((id) => m.get(id)).filter(Boolean) as WithId<Job>[]
  }, [jobs, localOrder])

  const done = ordered.filter((j) => j.status === 'completed').length
  const sunday = weekdayOf(date) === 'sun'

  async function build() {
    if (!customers || !users) return
    setBusy(true); setMsg('')
    try {
      const r = await buildRouteFromSchedule(date, crew, customers, users)
      const heldNote = r.held ? ` ${r.held} on billing hold left off.` : ''
      setMsg((r.due === 0 ? 'No scheduled customers are due on this day.' : r.added === 0 ? 'Everyone due is already on the route.' : `Added ${r.added} stop${r.added === 1 ? '' : 's'} from the schedule.`) + heldNote)
    } catch (e) { setMsg((e as Error).message) }
    setBusy(false)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  async function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const ids = ordered.map((j) => j.id)
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)))
    setLocalOrder(next)
    try { await saveJobOrder(next) } finally { setLocalOrder(null) }
  }

  return (
    <Page>
      <div className="page-head">
        <div>
          <h1>{prettyDate(date)}</h1>
          <p className="muted">{jobs ? `${ordered.length} stops · ${done} completed` : 'Loading…'}</p>
        </div>
        <div className="toolbar">
          <button className="btn btn-ghost-neutral" onClick={() => go(addDays(date, -1))} aria-label="Previous day">‹</button>
          <input className="input" type="date" value={date} onChange={(e) => e.target.value && go(e.target.value)} />
          <button className="btn btn-ghost-neutral" onClick={() => go(addDays(date, 1))} aria-label="Next day">›</button>
          <select className="input" value={crew} onChange={(e) => go(date, e.target.value)}>
            {['crew1', 'crew2', 'crew3'].map((c) => <option key={c} value={c}>{c.replace('crew', 'Crew ')}</option>)}
          </select>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {sunday && <p className="notice">Sunday isn't a working day.</p>}

      <div className="toolbar">
        <button className="btn btn-primary" onClick={build} disabled={busy || !customers || !users}>
          {busy ? 'Building…' : ordered.length ? 'Add anyone due from schedule' : 'Build route from schedule'}
        </button>
        <button className="btn btn-ghost-neutral" onClick={() => setAdding(true)}>Add side job or one-time cut</button>
        <button className="btn btn-ghost-neutral" onClick={() => setRaining(true)}>Rain delay</button>
        {msg && <span className="muted">{msg}</span>}
      </div>

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={ordered.map((j) => j.id)} strategy={verticalListSortingStrategy}>
          <div className="list">
            {ordered.map((j, i) => <JobRow key={j.id} j={j} n={i + 1} notes={notes.get(j.id)} overdue={overdue.has(j.customerId)} />)}
          </div>
        </SortableContext>
      </DndContext>
      {jobs && ordered.length === 0 && <p className="muted empty">No stops yet. Build the route from the schedule, or add a job.</p>}

      {raining && <RainDelay date={date} crew={crew} onClose={() => setRaining(false)} onDone={(m) => { setMsg(m); setRaining(false) }} />}
      {adding && customers && (
        <AddJob date={date} crew={crew} customers={customers} nextOrder={ordered.length ? Math.max(...ordered.map((j) => j.order)) + 1 : 1} onClose={() => setAdding(false)} />
      )}
    </Page>
  )
}

function JobRow({ j, n, notes, overdue }: { j: WithId<Job>; n: number; notes?: WithId<JobNote>[]; overdue?: boolean }) {
  const locked = j.status !== 'scheduled'
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: j.id })
  const mins = durationMin(j)
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
      className={`list-row job-row status-${j.status}`}>
      <span className="drag-handle" {...attributes} {...listeners} aria-label="Drag to reorder">⋮⋮</span>
      <span className="pcard-n">{n}</span>
      <div className="list-main">
        <strong>{shortAddress(j.address)}{j.description ? ` · ${j.description}` : ''}</strong>
        <span className="muted">{j.customerName}</span>
        {(j.startedAt || j.notes || j.movedFrom) && (
          <span className="muted small">
            {j.startedAt && `${timeOf(j.startedAt)}${j.finishedAt ? `–${timeOf(j.finishedAt)}` : ''}${mins ? ` (${mins} min)` : ''}`}
            {j.movedFrom && ` Moved from ${j.movedFrom}.`}
            {j.notes && ` “${j.notes}”`}
          </span>
        )}
        <NotesList notes={notes} />
      </div>
      <div className="list-tags">
        {j.kind !== 'regular' && <span className="tag tag-alt">{j.kind === 'side-job' ? 'Side job' : 'One-time'}</span>}
        {overdue && <span className="tag tag-warn">Overdue balance</span>}
        <StatusTag status={j.status} />
        {!locked && (
          <button className="link-btn danger" onClick={() => removeJob(j.id)} aria-label={`Remove ${j.customerName}`}>Remove</button>
        )}
      </div>
    </div>
  )
}

export function AddJob({ date, crew, customers, nextOrder, onClose }: {
  date: string; crew: string; customers: WithId<Customer>[]; nextOrder: number; onClose: () => void
}) {
  const [mode, setMode] = useState<'existing' | 'new'>('existing')
  const [picked, setPicked] = useState<WithId<Customer> | null>(null)
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [phone, setPhone] = useState('')
  const [kind, setKind] = useState<JobKind>('side-job')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // Every active customer, sorted by street name then house number, so a street's houses sit together.
  const street = (a: string) => shortAddress(a).replace(/^\d+\s*/, '')
  const sorted = customers.filter((c) => c.active).sort((a, b) =>
    street(a.address).localeCompare(street(b.address)) || shortAddress(a.address).localeCompare(shortAddress(b.address), undefined, { numeric: true }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    let c = picked
    if (mode === 'new') {
      if (!name.trim() || !address.trim()) return setError('Enter a name and address.')
    } else if (!c) return setError('Pick a customer.')
    setSaving(true)
    try {
      if (mode === 'new') {
        // New one-off customers get a customer record so their history is kept.
        const data: Customer = { name, address, phone, type: 'residential', schedule: 'one-time', crew, active: true }
        const id = await saveCustomer(null, data)
        c = { ...data, id: id! }
      }
      await addJob(date, crew, c!, kind, description, nextOrder)
      onClose()
    } catch (err) { setError((err as Error).message); setSaving(false) }
  }

  return (
    <Modal title="Add a job to this day" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="segmented">
          <button type="button" className={mode === 'existing' ? 'on' : ''} onClick={() => setMode('existing')}>Existing customer</button>
          <button type="button" className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>New customer</button>
        </div>
        {mode === 'existing' ? (
          <Field label="Customer">
            <select className="input" value={picked?.id ?? ''} autoFocus
              onChange={(e) => setPicked(sorted.find((c) => c.id === e.target.value) ?? null)}>
              <option value="">Choose a customer…</option>
              {sorted.map((c) => (
                <option key={c.id} value={c.id}>{shortAddress(c.address)} · {c.name}</option>
              ))}
            </select>
          </Field>
        ) : (
          <>
            <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
            <Field label="Address"><input className="input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="123 Main St, Windsor, ON" /></Field>
            <Field label="Phone"><input className="input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          </>
        )}
        <Field label="Type of job">
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as JobKind)}>
            <option value="side-job">Side job</option>
            <option value="one-time">One-time cut</option>
            <option value="regular">Regular cut</option>
          </select>
        </Field>
        <Field label="What to do (optional)">
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. hedge trim, leaf cleanup" />
        </Field>
        {error && <p className="error">{error}</p>}
        <div className="form-actions"><button className="btn btn-primary" disabled={saving}>{saving ? 'Adding…' : 'Add to route'}</button></div>
      </form>
    </Modal>
  )
}

function RainDelay({ date, crew, onClose, onDone }: { date: string; crew: string; onClose: () => void; onDone: (msg: string) => void }) {
  const [scope, setScope] = useState<'crew' | 'all'>('all')
  const [target, setTarget] = useState(nextWorkingDay(date))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function go() {
    if (target <= date) return setError('Pick a later day.')
    setBusy(true)
    try {
      const r = await rainDelay(date, scope === 'crew' ? crew : null, target)
      onDone(r.moved + r.alreadyThere === 0
        ? 'Nothing left to move: every job on this day is already finished.'
        : `Moved ${r.moved} unfinished job${r.moved === 1 ? '' : 's'} to ${prettyDate(target)}.${r.alreadyThere ? ` ${r.alreadyThere} were already booked that day.` : ''}`)
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  return (
    <Modal title="Rain delay" onClose={onClose}>
      <div className="form">
        <p>Every job on <strong>{prettyDate(date)}</strong> that isn't completed, skipped or postponed moves to the end of the new day's route. Completed jobs stay exactly as they are.</p>
        <div className="segmented">
          <button type="button" className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>All crews</button>
          <button type="button" className={scope === 'crew' ? 'on' : ''} onClick={() => setScope('crew')}>Only {crew.replace('crew', 'Crew ')}</button>
        </div>
        <Field label="Move to">
          <input className="input" type="date" value={target} min={addDays(date, 1)} onChange={(e) => setTarget(e.target.value)} />
        </Field>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button className="btn btn-ghost-neutral" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" onClick={go} disabled={busy}>{busy ? 'Moving…' : `Move to ${prettyDate(target)}`}</button>
        </div>
      </div>
    </Modal>
  )
}
