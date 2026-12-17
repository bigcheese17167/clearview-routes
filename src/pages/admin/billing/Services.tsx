import { useState } from 'react'
import { Field, Modal, Page } from '../../../components'
import { addStandardServices, saveService, useServices } from '../../../lib/billing'
import type { WithId } from '../../../lib/data'
import type { Service } from '../../../../shared/billingTypes'
import { formatCAD, toCents } from '../../../../shared/money'
import { BillingNav, centsToInput } from './BillingNav'

const CATEGORIES: { value: Service['category']; label: string }[] = [
  { value: 'mowing', label: 'Mowing' }, { value: 'lawn-care', label: 'Lawn care' }, { value: 'cleanup', label: 'Cleanups' },
  { value: 'landscaping', label: 'Landscaping' }, { value: 'winter', label: 'Winter' }, { value: 'extra', label: 'Extra charges' },
  { value: 'custom', label: 'Custom' },
]

export default function Services() {
  const { items, error } = useServices()
  const [editing, setEditing] = useState<WithId<Service> | 'new' | null>(null)
  const [msg, setMsg] = useState('')
  const unpriced = (items ?? []).filter((s) => s.active && s.defaultPrice == null).length

  async function loadStandard() {
    const n = await addStandardServices(new Set((items ?? []).map((s) => s.id)))
    setMsg(n ? `Added ${n} standard service${n === 1 ? '' : 's'}. Set a price on each.` : 'All standard services are already here.')
  }

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <div className="page-head">
        <div>
          <h2>Services &amp; prices</h2>
          <p className="muted">Default prices. Any customer can have their own price on their Billing tab.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setEditing('new')}>Add service</button>
      </div>
      {error && <p className="error">{error}</p>}
      {msg && <p className="notice">{msg}</p>}
      {unpriced > 0 && <p className="notice">{unpriced} service{unpriced === 1 ? ' has' : 's have'} no price yet.</p>}
      {items && !items.some((s) => s.id === 'weekly-mowing') && (
        <button className="btn btn-ghost-neutral" onClick={loadStandard}>Add the standard ClearView services</button>
      )}
      {CATEGORIES.map((cat) => {
        const rows = (items ?? []).filter((s) => s.category === cat.value)
        if (!rows.length) return null
        return (
          <section key={cat.value} className="section">
            <h3>{cat.label}</h3>
            <div className="list">
              {rows.map((s) => (
                <button key={s.id} className={`list-row ${s.active ? '' : 'inactive'}`} onClick={() => setEditing(s)}>
                  <div className="list-main">
                    <strong>{s.name}</strong>
                    <span className="muted small">{s.tax === 'taxable' ? 'HST applies' : 'No HST'}{s.active ? '' : ' · not offered'}</span>
                  </div>
                  <div className="list-tags">
                    {s.defaultPrice == null ? <span className="tag tag-warn">Set price</span> : <span className="tag">{formatCAD(s.defaultPrice)}</span>}
                  </div>
                </button>
              ))}
            </div>
          </section>
        )
      })}
      {items && items.length === 0 && <p className="muted empty">No services yet.</p>}
      {editing && <ServiceForm service={editing === 'new' ? null : editing} taken={new Set((items ?? []).map((s) => s.id))} onClose={() => setEditing(null)} />}
    </Page>
  )
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)

function ServiceForm({ service, taken, onClose }: { service: WithId<Service> | null; taken: Set<string>; onClose: () => void }) {
  const [name, setName] = useState(service?.name ?? '')
  const [category, setCategory] = useState<Service['category']>(service?.category ?? 'custom')
  const [price, setPrice] = useState(centsToInput(service?.defaultPrice))
  const [taxable, setTaxable] = useState((service?.tax ?? 'taxable') === 'taxable')
  const [active, setActive] = useState(service?.active ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    try {
      if (!name.trim()) throw new Error('Give the service a name.')
      const defaultPrice = price.trim() ? toCents(price) : null
      if (defaultPrice != null && defaultPrice < 0) throw new Error('Price can\'t be negative.')
      let id = service?.id ?? slug(name)
      if (!id) throw new Error('Use letters or numbers in the name.')
      if (!service) { let n = 2; const base = id; while (taken.has(id)) id = `${base}-${n++}` }
      setBusy(true)
      await saveService(id, { name: name.trim(), category, defaultPrice, tax: taxable ? 'taxable' : 'exempt', active })
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={service ? 'Edit service' : 'Add service'} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        <div className="form-row">
          <Field label="Type">
            <select className="input" value={category} onChange={(e) => setCategory(e.target.value as Service['category'])}>
              {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </Field>
          <Field label="Default price ($)"><input className="input" inputMode="decimal" placeholder="Not set" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={taxable} onChange={(e) => setTaxable(e.target.checked)} /> HST applies (once you're registered)</label>
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Offered</label>
        <p className="muted small">Changing a price only affects work done after the change. Past visits and invoices keep their price.</p>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Save</button>
        </div>
      </form>
    </Modal>
  )
}
