import { useState } from 'react'
import { Field, Modal } from '../../../components'
import { saveBillingProfile, useBillingProfile, useBillingSettings, useServices } from '../../../lib/billing'
import { changeAccountCredit, requestId } from '../../../lib/invoices'
import type { WithId } from '../../../lib/data'
import type { Customer } from '../../../lib/types'
import type { BillingArrangement, BillingProfile, PaymentMethod, Service } from '../../../../shared/billingTypes'
import { ARRANGEMENTS, emptyProfile, PAYMENT_METHODS, type BillingProfileInput } from '../../../../shared/billingProfile'
import { formatCAD, toCents } from '../../../../shared/money'
import { centsToInput } from './BillingNav'

const label = <T extends string>(list: { value: T; label: string }[], v?: T) => list.find((x) => x.value === v)?.label ?? ''

/** The Billing section on a customer's page: summary plus an Edit form. */
export function CustomerBilling({ customer }: { customer: WithId<Customer> }) {
  const { data: profile, error } = useBillingProfile(customer.id)
  const { settings } = useBillingSettings()
  const { items: services } = useServices()
  const [editing, setEditing] = useState(false)
  const [crediting, setCrediting] = useState(false)
  if (profile === undefined || !settings) return null
  const p = profile ?? emptyProfile(settings.defaultTermsDays)
  const custom = Object.entries(p.prices)

  return (
    <section className="card billing-card">
      <div className="page-head">
        <h2>Billing</h2>
        <button className="btn btn-ghost-neutral" onClick={() => setEditing(true)}>{profile ? 'Edit billing' : 'Set up billing'}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {!profile && <p className="muted">No billing details yet.</p>}
      {profile && (
        <dl className="facts">
          <dt>Bill to</dt><dd>{p.billingName || customer.name}{p.emails.length ? ` · ${p.emails.join(', ')}` : ' · no email yet'}</dd>
          <dt>Billing address</dt><dd>{p.billingAddress || 'Same as service address'}</dd>
          <dt>Arrangement</dt><dd>{label(ARRANGEMENTS, p.arrangement)}
            {p.arrangement === 'monthly' && p.monthlyFee != null && ` · ${formatCAD(p.monthlyFee)} a month`}
            {p.arrangement === 'seasonal' && p.season && ` · ${formatCAD(p.season.total)} in ${p.season.instalments} instalments from ${p.season.firstMonth}`}
          </dd>
          <dt>Terms</dt><dd>{p.termsDays === 0 ? 'Due on receipt' : `Net ${p.termsDays}`}{p.preferredMethod ? ` · prefers ${label(PAYMENT_METHODS, p.preferredMethod)}` : ''}</dd>
          <dt>Own prices</dt><dd>{custom.length ? custom.map(([id, c]) => `${services?.find((s) => s.id === id)?.name ?? id} ${formatCAD(c)}`).join(', ') : 'Standard prices'}</dd>
          <dt>Credit on account</dt><dd>{formatCAD(p.creditBalance)}{p.prepaidBalance ? ` · prepaid ${formatCAD(p.prepaidBalance)}` : ''}
            {' '}<button className="link-btn" onClick={() => setCrediting(true)}>Add or remove credit</button>
            <div className="muted small">Used up automatically on their next invoice.</div></dd>
          {p.onHold && <><dt>Status</dt><dd><span className="tag tag-warn">Recurring visits on hold</span>{p.holdReason === 'overdue' && <span className="muted small"> · overdue invoice; lifts by itself once paid</span>}</dd></>}
          {p.notes && <><dt>Billing notes</dt><dd>{p.notes}</dd></>}
        </dl>
      )}
      {crediting && <CreditAdjustForm customerId={customer.id} balance={p.creditBalance} onClose={() => setCrediting(false)} />}
      {editing && <ProfileForm customer={customer} profile={p} services={(services ?? []).filter((s) => s.active)} onClose={() => setEditing(false)} />}
    </section>
  )
}

function ProfileForm({ customer, profile, services, onClose }: { customer: WithId<Customer>; profile: BillingProfile; services: WithId<Service>[]; onClose: () => void }) {
  const [billingName, setBillingName] = useState(profile.billingName ?? '')
  const [emails, setEmails] = useState(profile.emails.join(', '))
  const [billingAddress, setBillingAddress] = useState(profile.billingAddress ?? '')
  const [arrangement, setArrangement] = useState<BillingArrangement>(profile.arrangement)
  const [prices, setPrices] = useState<Record<string, string>>(Object.fromEntries(Object.entries(profile.prices).map(([k, v]) => [k, centsToInput(v)])))
  const [monthlyFee, setMonthlyFee] = useState(centsToInput(profile.monthlyFee))
  const [seasonTotal, setSeasonTotal] = useState(centsToInput(profile.season?.total))
  const [instalments, setInstalments] = useState(String(profile.season?.instalments ?? 7))
  const [firstMonth, setFirstMonth] = useState(profile.season?.firstMonth ?? `${new Date().getFullYear() + 1}-04`)
  const [termsDays, setTermsDays] = useState(String(profile.termsDays))
  const [preferredMethod, setPreferredMethod] = useState<PaymentMethod | ''>(profile.preferredMethod ?? '')
  const [onHold, setOnHold] = useState(profile.onHold)
  const [notes, setNotes] = useState(profile.notes ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    try {
      const input: BillingProfileInput = {
        billingName, billingAddress, notes, arrangement, onHold,
        emails: emails.split(/[,;\s]+/).filter(Boolean),
        prices: Object.fromEntries(Object.entries(prices).filter(([, v]) => v.trim()).map(([k, v]) => [k, toCents(v)])),
        termsDays: Number(termsDays),
        preferredMethod: preferredMethod || undefined,
        monthlyFee: arrangement === 'monthly' && monthlyFee.trim() ? toCents(monthlyFee) : undefined,
        season: arrangement === 'seasonal'
          ? { total: seasonTotal.trim() ? toCents(seasonTotal) : (undefined as unknown as number), instalments: Number(instalments), firstMonth }
          : undefined,
      }
      setBusy(true)
      await saveBillingProfile(customer.id, input)
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={`Billing: ${customer.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <div className="form-row">
          <Field label="Bill to (name)"><input className="input" placeholder={customer.name} value={billingName} onChange={(e) => setBillingName(e.target.value)} /></Field>
          <Field label="Invoice email(s)"><input className="input" type="text" inputMode="email" placeholder="name@example.com" value={emails} onChange={(e) => setEmails(e.target.value)} /></Field>
        </div>
        <Field label="Billing address (if not the property)"><input className="input" placeholder={customer.address} value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} /></Field>
        <Field label="Arrangement">
          <select className="input" value={arrangement} onChange={(e) => setArrangement(e.target.value as BillingArrangement)}>
            {ARRANGEMENTS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </select>
        </Field>
        <p className="muted small">{ARRANGEMENTS.find((a) => a.value === arrangement)?.hint}</p>
        {arrangement === 'monthly' && (
          <Field label="Monthly fee ($)"><input className="input" inputMode="decimal" value={monthlyFee} onChange={(e) => setMonthlyFee(e.target.value)} /></Field>
        )}
        {arrangement === 'seasonal' && (
          <div className="form-row">
            <Field label="Season price ($)"><input className="input" inputMode="decimal" value={seasonTotal} onChange={(e) => setSeasonTotal(e.target.value)} /></Field>
            <Field label="Monthly instalments"><input className="input" type="number" min={1} max={12} value={instalments} onChange={(e) => setInstalments(e.target.value)} /></Field>
            <Field label="First month billed"><input className="input" type="month" value={firstMonth} onChange={(e) => setFirstMonth(e.target.value)} /></Field>
          </div>
        )}
        <fieldset>
          <legend>This customer's prices</legend>
          <p className="muted small">Leave blank to use the standard price.</p>
          {services.length === 0 && <p className="muted small">Add services under Invoicing &amp; Payments first.</p>}
          <div className="price-grid">
            {services.map((s) => (
              <Field key={s.id} label={`${s.name}${s.defaultPrice != null ? ` (${formatCAD(s.defaultPrice)})` : ''}`}>
                <input className="input" inputMode="decimal" placeholder={s.defaultPrice != null ? centsToInput(s.defaultPrice) : 'Not set'}
                  value={prices[s.id] ?? ''} onChange={(e) => setPrices({ ...prices, [s.id]: e.target.value })} />
              </Field>
            ))}
          </div>
        </fieldset>
        <div className="form-row">
          <Field label="Days to pay"><input className="input" type="number" min={0} max={90} value={termsDays} onChange={(e) => setTermsDays(e.target.value)} /></Field>
          <Field label="Usually pays by">
            <select className="input" value={preferredMethod} onChange={(e) => setPreferredMethod(e.target.value as PaymentMethod | '')}>
              <option value="">Not set</option>
              {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
        </div>
        <label className="check"><input type="checkbox" checked={onHold} onChange={(e) => setOnHold(e.target.checked)} /> Put recurring visits on hold until paid</label>
        <Field label="Billing notes"><textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  )
}

/** Add account credit (goodwill, money paid with no invoice) or take it off (credit paid back). Kept with a reason. */
function CreditAdjustForm({ customerId, balance, onClose }: { customerId: string; balance: number; onClose: () => void }) {
  const [direction, setDirection] = useState<'add' | 'remove'>('add')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [rid] = useState(requestId)
  async function submit() {
    setError('')
    try {
      const cents = toCents(amount)
      if (cents <= 0) throw new Error('Enter an amount above $0.')
      setBusy(true)
      await changeAccountCredit({ customerId, amount: direction === 'add' ? cents : -cents, reason, requestId: rid })
      onClose()
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <Modal title="Account credit" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <p className="muted small">They have {formatCAD(balance)} of credit now. Overpayments are added by themselves; use this for anything else.</p>
        <label className="check"><input type="radio" checked={direction === 'add'} onChange={() => setDirection('add')} /> Add credit (goodwill, money received with no invoice)</label>
        <label className="check"><input type="radio" checked={direction === 'remove'} onChange={() => setDirection('remove')} /> Remove credit (paid back to the customer)</label>
        <div className="form-row">
          <Field label="Amount ($)"><input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Reason"><input className="input" value={reason} maxLength={300} placeholder="e.g. Sorry for the missed cut" onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
        {error && <p className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost-neutral" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Save</button>
        </div>
      </form>
    </Modal>
  )
}
