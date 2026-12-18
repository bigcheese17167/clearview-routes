// The customer's invoice page: /i/<token>, opened from the link in the invoice email or PDF. No sign-in.
// Everything comes from public server functions that only know the one invoice the secret link points to.
import { useEffect, useState } from 'react'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { app } from '../lib/firebase'
import { FUNCTIONS_REGION } from '../../shared/billingSettings'
import { formatLongDate, formatShortDate } from '../../shared/dates'
import { formatCAD } from '../../shared/money'
import type { PublicInvoice as View } from '../../shared/payments'

const functions = getFunctions(app, FUNCTIONS_REGION)
const call = <O,>(name: string) => async (token: string) => {
  try {
    return (await httpsCallable<{ token: string }, O>(functions, name, { timeout: 60_000 })({ token })).data
  } catch (e) {
    const err = e as { code?: string; message?: string }
    if (err.code === 'functions/not-found' || err.code === 'functions/failed-precondition' || err.code === 'functions/unavailable') throw new Error(err.message)
    throw new Error('We couldn\'t load this right now. Please try again in a minute.')
  }
}
const getInvoice = call<View>('getPublicInvoice')
const getPdf = call<{ filename: string; base64: string }>('getPublicInvoicePdf')
const startPayment = call<{ url: string }>('startInvoicePayment')

export default function PublicInvoice({ token }: { token: string }) {
  const [inv, setInv] = useState<View | null>(null)
  const [error, setError] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState<'' | 'pay' | 'pdf'>('')
  const returned = new URLSearchParams(window.location.search).get('paid') === '1'

  useEffect(() => {
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => getInvoice(token).then((v) => {
      setInv(v)
      // Back from Stripe: the payment is recorded a few seconds later, so check again for a short while.
      if (returned && v.state === 'open' && tries++ < 6) timer = setTimeout(load, 3000)
    }, (e: Error) => setError(e.message))
    void load()
    return () => clearTimeout(timer)
  }, [token, returned])

  useEffect(() => { if (inv) document.title = `Invoice ${inv.number} · ${inv.business.name}` }, [inv])

  async function pay() {
    setProblem(''); setBusy('pay')
    try { window.location.href = (await startPayment(token)).url } catch (e) { setProblem((e as Error).message); setBusy('') }
  }
  async function pdf() {
    setProblem(''); setBusy('pdf')
    try {
      const { filename, base64 } = await getPdf(token)
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'application/pdf' }))
      Object.assign(document.createElement('a'), { href: url, download: filename }).click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) { setProblem((e as Error).message) } finally { setBusy('') }
  }

  if (error) return <Shell><section className="card"><h1>Invoice not found</h1><p>{error}</p></section></Shell>
  if (!inv) return <Shell><p className="muted">Loading your invoice…</p></Shell>

  return (
    <Shell name={inv.business.name}>
      <section className="card pub-summary">
        <p className="muted small">Invoice {inv.number} for {inv.billToName}</p>
        {inv.state === 'void' ? <>
          <h1>Cancelled</h1>
          <p>This invoice was cancelled, so there's nothing to pay. If you have questions, contact us below.</p>
        </> : inv.state === 'paid' ? <>
          <h1>Paid. Thank you!</h1>
          <p className="muted">{returned ? 'Your payment went through. A receipt is on its way by email.' : `This invoice is fully paid (${formatCAD(inv.paid)}).`}</p>
        </> : <>
          <h1 className="pub-amount">{formatCAD(inv.balance)}</h1>
          <p className="muted">{inv.dueDate ? `Due ${formatLongDate(inv.dueDate)}` : 'Due on receipt'}</p>
          {returned && <p className="notice">Thanks! We're confirming your payment with the card processor. This page updates in a few seconds.</p>}
          {inv.card && <button className="btn btn-primary btn-lg" disabled={!!busy} onClick={() => void pay()}>{busy === 'pay' ? 'Opening secure payment…' : `Pay ${formatCAD(inv.balance)} by card`}</button>}
          {inv.card && inv.cardTest && <p className="muted small">Test mode: use Stripe test card 4242 4242 4242 4242. No real money is charged.</p>}
          <div className="pub-etransfer">
            <strong>{inv.card ? 'Or pay' : 'Pay'} by Interac e-Transfer</strong>
            <p>Send {formatCAD(inv.balance)} to <strong>{inv.etransfer.email}</strong>{inv.etransfer.autoDeposit ? ' (auto-deposit, no security question needed)' : ''}. Please put invoice {inv.number} in the message.</p>
          </div>
        </>}
        {problem && <p className="error">{problem}</p>}
      </section>

      <section className="card">
        <div className="page-head">
          <h2 style={{ margin: 0 }}>Invoice {inv.number}</h2>
          <button className="btn btn-ghost-neutral" disabled={!!busy} onClick={() => void pdf()}>{busy === 'pdf' ? 'Preparing…' : 'Download PDF'}</button>
        </div>
        <dl className="facts">
          {inv.issueDate && <><dt>Issued</dt><dd>{formatLongDate(inv.issueDate)}</dd></>}
          {inv.period && <><dt>Service period</dt><dd>{formatShortDate(inv.period.from)} to {formatShortDate(inv.period.to)}, {inv.period.to.slice(0, 4)}</dd></>}
          <dt>Service address</dt><dd>{inv.serviceAddress || '-'}</dd>
        </dl>
        <ul className="pub-lines">
          {inv.lines.map((l, i) => (
            <li key={i}>
              <div>
                {l.description}{l.exempt && inv.hst.enabled ? ' (no HST)' : ''}
                <div className="muted small">{[l.date && formatShortDate(l.date), l.quantity !== 1 && `${l.quantity} × ${formatCAD(l.unitPrice)}`, l.detail].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="num">{formatCAD(Math.round(l.unitPrice * l.quantity))}</div>
            </li>
          ))}
        </ul>
        <dl className="facts totals">
          <dt>Subtotal</dt><dd>{formatCAD(inv.subtotal)}</dd>
          {inv.discounts.map((d, i) => <Pair key={i} k={d.description} v={`-${formatCAD(d.amount)}`} />)}
          {inv.hst.enabled && <Pair k={`HST (${inv.hst.rateBp / 100}%)`} v={formatCAD(inv.hstAmount)} />}
          <dt><strong>Total</strong></dt><dd><strong>{formatCAD(inv.total)}</strong></dd>
          {inv.creditNoteTotal > 0 && <Pair k="Credits" v={`-${formatCAD(inv.creditNoteTotal)}`} />}
          {inv.paid > 0 && <Pair k="Paid" v={`-${formatCAD(inv.paid)}`} />}
          {inv.state !== 'void' && <><dt><strong>Balance due</strong></dt><dd><strong>{formatCAD(inv.balance)}</strong></dd></>}
        </dl>
        {inv.hst.enabled && inv.hst.number && <p className="muted small">HST # {inv.hst.number}</p>}
        {inv.note && <p>{inv.note}</p>}
      </section>

      <footer className="muted small pub-footer">
        {inv.business.name} · {inv.business.address}<br />
        <a href={`tel:${inv.business.phone.replace(/[^\d+]/g, '')}`}>{inv.business.phone}</a> · <a href={`mailto:${inv.business.email}`}>{inv.business.email}</a>
      </footer>
    </Shell>
  )
}

const Pair = ({ k, v }: { k: string; v: string }) => <><dt>{k}</dt><dd>{v}</dd></>

function Shell({ children, name = 'ClearView Lawns' }: { children: React.ReactNode; name?: string }) {
  return (
    <>
      <header className="topbar"><img src="/logo.svg" alt={name} className="topbar-logo" /></header>
      <main className="page pub-page">{children}</main>
    </>
  )
}
