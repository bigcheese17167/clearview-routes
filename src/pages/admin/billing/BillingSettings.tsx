import { useEffect, useState } from 'react'
import { Field, Page } from '../../../components'
import { saveBillingSettings, useBillingSettings } from '../../../lib/billing'
import type { BillingSettings as Settings } from '../../../../shared/billingTypes'
import { HST_NUMBER } from '../../../../shared/billingSettings'
import { PLACEHOLDERS } from '../../../../shared/emails'
import { BillingNav } from './BillingNav'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default function BillingSettings() {
  const { settings, saved, error } = useBillingSettings()
  const [s, setS] = useState<Settings | null>(null)
  const [msg, setMsg] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (settings && !s) setS(settings) }, [settings, s])

  if (!s) return <Page><h1>Invoicing &amp; Payments</h1><BillingNav />{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</Page>

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => { setS({ ...s, [k]: v }); setMsg('') }
  const text = (k: keyof Settings) => ({ value: String(s[k] ?? ''), onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, e.target.value as never) })
  const check = (k: keyof Settings) => ({ checked: !!s[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, e.target.checked as never) })

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setProblem('')
    const hst = s!.hstNumber?.trim().toUpperCase().replace(/\s+/, ' ')
    const problems = [
      !s!.businessName.trim() && 'Business name is required.',
      !EMAIL.test(s!.email) && 'Business email isn\'t valid.',
      !EMAIL.test(s!.replyTo) && 'Reply-to email isn\'t valid.',
      !EMAIL.test(s!.etransferEmail) && 'E-Transfer email isn\'t valid.',
      hst && !HST_NUMBER.test(hst) && 'HST numbers look like 123456789 RT0001.',
      !(s!.defaultTermsDays >= 0 && s!.defaultTermsDays <= 90) && 'Payment terms must be 0 to 90 days.',
      !(s!.reminderEveryDays >= 1 && s!.reminderEveryDays <= 60) && 'Reminders must be every 1 to 60 days.',
      !EMAIL.test(s!.fromEmail) && 'Send-from address isn\'t valid.',
      !(Number.isInteger(s!.dailyEmailLimit) && s!.dailyEmailLimit >= 1 && s!.dailyEmailLimit <= 1000) && 'Daily email limit must be 1 to 1000.',
      !s!.invoiceEmailSubject.trim() && 'The email subject can\'t be empty.',
      !s!.invoiceEmailMessage.trim() && 'The email message can\'t be empty.',
    ].filter(Boolean)
    if (problems.length) { setProblem(problems.join(' ')); return }
    setBusy(true)
    try {
      await saveBillingSettings({ ...s!, hstNumber: hst || undefined })
      setMsg('Saved.')
    } catch (err) {
      setProblem((err as Error).message)
    }
    setBusy(false)
  }

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <h2>Settings</h2>
      {!saved && <p className="notice">These are starting values. Check them and press Save.</p>}
      <form className="form settings-form" onSubmit={save}>
        <fieldset>
          <legend>On every invoice</legend>
          <Field label="Business name"><input className="input" {...text('businessName')} /></Field>
          <Field label="Address"><input className="input" {...text('address')} placeholder="Street, town, postal code" /></Field>
          <div className="form-row">
            <Field label="Phone"><input className="input" type="tel" {...text('phone')} /></Field>
            <Field label="Email"><input className="input" type="email" {...text('email')} /></Field>
          </div>
          <Field label="HST registration number">
            <input className="input" {...text('hstNumber')} placeholder="123456789 RT0001" />
          </Field>
          <p className="muted small">HST (13%) is added to invoices only once a number is saved here. Leave it empty until you're registered with CRA.</p>
        </fieldset>

        <fieldset>
          <legend>Payment</legend>
          <div className="form-row">
            <Field label="Default terms (days to pay)">
              <input className="input" type="number" min={0} max={90} value={s.defaultTermsDays} onChange={(e) => set('defaultTermsDays', Number(e.target.value))} />
            </Field>
            <Field label="E-Transfer email"><input className="input" type="email" {...text('etransferEmail')} /></Field>
          </div>
          <label className="check"><input type="checkbox" {...check('etransferAutoDeposit')} /> E-Transfers are auto-deposited (no security question)</label>
          <label className="check"><input type="checkbox" {...check('cardPaymentsEnabled')} /> Offer online card payment on every invoice</label>
          <p className="muted small">Card payments run through Stripe and are in test mode for now: only Stripe's test cards work and no real money moves. The pay link appears in invoice emails and PDFs once Stripe is set up.</p>
          <Field label="App address (used in invoice links)"><input className="input" type="url" {...text('appUrl')} /></Field>
        </fieldset>

        <fieldset>
          <legend>Visits to bill</legend>
          <label className="check"><input type="checkbox" {...check('autoServiceRecords')} /> Record a charge automatically when a crew completes a job</label>
          <label className="check"><input type="checkbox" {...check('autoMonthlyDrafts')} /> Build last month's draft invoices automatically at 6 a.m. on the 1st (you still review and approve them)</label>
          <p className="muted small">Uses the customer's own price, or the service's default. Side jobs and extra work wait on the Visits to bill page for you to price.</p>
        </fieldset>

        <fieldset>
          <legend>Email and reminders</legend>
          <label className="check"><input type="checkbox" {...check('emailTestMode')} /> Test mode: send every email to {s.email || 'the business email'} instead of the customer</label>
          <p className="muted small">Leave this on until you've checked a few invoice emails yourself. Turn it off to start emailing customers.</p>
          <div className="form-row">
            <Field label="Send from"><input className="input" type="email" {...text('fromEmail')} /></Field>
            <Field label="Customer replies go to"><input className="input" type="email" {...text('replyTo')} /></Field>
          </div>
          <Field label="Most emails a day">
            <input className="input" type="number" min={1} max={1000} value={s.dailyEmailLimit} onChange={(e) => set('dailyEmailLimit', Number(e.target.value))} />
          </Field>
          <p className="muted small">Resend's free plan allows 100 a day. Anything over this waits until 8 a.m. the next day.</p>
          <Field label="Invoice email subject"><input className="input" {...text('invoiceEmailSubject')} /></Field>
          <Field label="Invoice email message">
            <textarea className="input" rows={6} value={s.invoiceEmailMessage} onChange={(e) => set('invoiceEmailMessage', e.target.value)} />
          </Field>
          <p className="muted small">You can use {PLACEHOLDERS.join(' ')}. The amount, due date, e-Transfer instructions and the PDF are added automatically.</p>
          <div className="form-row">
            <Field label="Overdue reminder every (days)">
              <input className="input" type="number" min={1} max={60} value={s.reminderEveryDays} onChange={(e) => set('reminderEveryDays', Number(e.target.value))} />
            </Field>
          </div>
          <label className="check"><input type="checkbox" {...check('autoReminders')} /> Send overdue reminders automatically</label>
          <label className="check"><input type="checkbox" {...check('autoSendMonthly')} /> Send month-end invoices without my approval</label>
          <p className="muted small">Reminders and automatic month-end sending start in a later update.</p>
        </fieldset>

        {problem && <p className="error">{problem}</p>}
        {msg && <p className="notice">{msg}</p>}
        <div className="form-actions"><button className="btn btn-primary" disabled={busy}>Save settings</button></div>
      </form>
    </Page>
  )
}
