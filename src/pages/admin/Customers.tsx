import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Field, Modal, Page } from '../../components'
import { saveCustomer, setCustomerActive, useCustomers, type WithId } from '../../lib/data'
import { dayLabel, SCHEDULES, scheduleLabel, shortAddress, WEEKDAYS } from '../../lib/format'
import type { Customer } from '../../lib/types'

const blank: Customer = { name: '', address: '', type: 'residential', schedule: 'weekly', crew: 'crew1', active: true }

export default function Customers() {
  const { items, error } = useCustomers()
  const [search, setSearch] = useState('')
  const [day, setDay] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [editing, setEditing] = useState<WithId<Customer> | 'new' | null>(null)

  const list = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (items ?? [])
      .filter((c) => showInactive || c.active)
      .filter((c) => !day || c.day === day)
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.address.toLowerCase().includes(q))
      .sort((a, b) => (day ? (a.routeOrder ?? 999) - (b.routeOrder ?? 999) : 0) || a.name.localeCompare(b.name))
  }, [items, search, day, showInactive])

  const activeCount = (items ?? []).filter((c) => c.active).length

  return (
    <Page>
      <div className="page-head">
        <div>
          <h1>Customers</h1>
          <p className="muted">{items ? `${activeCount} active` : 'Loading…'}</p>
        </div>
        <button className="btn btn-primary" onClick={() => setEditing('new')}>Add customer</button>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="toolbar">
        <input className="input" placeholder="Search name or address" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input" value={day} onChange={(e) => setDay(e.target.value)}>
          <option value="">All days</option>
          {WEEKDAYS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
        </select>
        <label className="check">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive
        </label>
      </div>

      <div className="list">
        {list.map((c) => (
          <button key={c.id} className={`list-row ${c.active ? '' : 'inactive'}`} onClick={() => setEditing(c)}>
            <div className="list-main">
              <strong>{shortAddress(c.address)}</strong>
              <span className="muted">{c.name}</span>
            </div>
            <div className="list-tags">
              {c.type === 'commercial' && <span className="tag tag-alt">Commercial</span>}
              <span className="tag">{scheduleLabel(c.schedule)}</span>
              {c.schedule !== 'one-time' && <span className="tag">{dayLabel(c.day)}{c.routeOrder ? ` #${c.routeOrder}` : ''}</span>}
              {!c.active && <span className="tag tag-muted">Inactive</span>}
            </div>
          </button>
        ))}
        {items && list.length === 0 && <p className="muted empty">No customers match.</p>}
      </div>

      {editing && (
        <CustomerForm
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Page>
  )
}

function CustomerForm({ initial, onClose }: { initial: WithId<Customer> | null; onClose: () => void }) {
  const [c, setC] = useState<Customer>(initial ? { ...blank, ...initial } : blank)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof Customer>(k: K, v: Customer[K]) => setC((p) => ({ ...p, [k]: v }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!c.name.trim() || !c.address.trim()) return setError('Name and address are required.')
    if (c.schedule !== 'one-time' && !c.day) return setError('Pick the usual day for weekly and bi-weekly customers.')
    setSaving(true)
    try {
      // An existing record arrives with its id attached; keep it out of the saved fields.
      const data = { ...c } as Customer & { id?: string }
      delete data.id
      await saveCustomer(initial?.id ?? null, {
        ...data,
        day: data.schedule === 'one-time' ? undefined : data.day,
        routeOrder: data.schedule === 'one-time' ? undefined : data.routeOrder,
      })
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setSaving(false)
    }
  }

  async function toggleActive() {
    if (!initial) return
    setSaving(true)
    await setCustomerActive(initial.id, !initial.active)
    onClose()
  }

  return (
    <Modal title={initial ? 'Edit customer' : 'Add customer'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Name">
          <input className="input" value={c.name} onChange={(e) => set('name', e.target.value)} autoFocus />
        </Field>
        <Field label="Address">
          <input className="input" value={c.address} onChange={(e) => set('address', e.target.value)} placeholder="123 Main St, Windsor, ON" />
        </Field>
        <Field label="Phone">
          <input className="input" type="tel" value={c.phone ?? ''} onChange={(e) => set('phone', e.target.value)} />
        </Field>
        <div className="form-row">
          <Field label="Type">
            <select className="input" value={c.type} onChange={(e) => set('type', e.target.value as Customer['type'])}>
              <option value="residential">Residential</option>
              <option value="commercial">Commercial</option>
            </select>
          </Field>
          <Field label="Schedule">
            <select className="input" value={c.schedule} onChange={(e) => set('schedule', e.target.value as Customer['schedule'])}>
              {SCHEDULES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </Field>
        </div>
        {c.schedule !== 'one-time' && (
          <div className="form-row">
            <Field label="Usual day">
              <select className="input" value={c.day ?? ''} onChange={(e) => set('day', (e.target.value || undefined) as Customer['day'])}>
                <option value="">Choose…</option>
                {WEEKDAYS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
              </select>
            </Field>
            <Field label="Stop # on that day">
              <input className="input" type="number" min={1} value={c.routeOrder ?? ''} onChange={(e) => set('routeOrder', e.target.value ? Number(e.target.value) : undefined)} />
            </Field>
          </div>
        )}
        {c.schedule === 'biweekly' && (
          <Field label="Last cut (bi-weekly count starts here)">
            <input className="input" type="date" value={c.lastCompleted ?? ''} onChange={(e) => set('lastCompleted', e.target.value || undefined)} />
          </Field>
        )}
        <Field label="Notes for the crew (gate code, dog, etc.)">
          <textarea className="input" rows={3} value={c.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
        </Field>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          {initial && <Link to={`/customers/${initial.id}`} className="btn btn-ghost-neutral history-link">Service history</Link>}
          {initial && (
            <button type="button" className="btn btn-ghost" onClick={toggleActive} disabled={saving}>
              {initial.active ? 'Deactivate' : 'Reactivate'}
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  )
}
