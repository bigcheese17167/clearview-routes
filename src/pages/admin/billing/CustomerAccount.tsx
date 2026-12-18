import { useState } from 'react'
import { Link } from 'react-router-dom'
import { STATUS_LABEL, useCustomerAccount } from '../../../lib/invoices'
import { formatShortDate, todayInToronto } from '../../../../shared/dates'
import { formatCAD, sum } from '../../../../shared/money'
import { isPastDue } from '../../../../shared/reminders'
import { isIssued, KIND_LABEL, paymentKind } from '../../../../shared/reports'
import type { PaymentMethod } from '../../../../shared/billingTypes'

const METHOD: Record<PaymentMethod, string> = { card: 'Card', etransfer: 'e-Transfer', cash: 'Cash', cheque: 'Cheque', other: 'Other', credit: 'Account credit' }
const SHOW = 6

/** Invoice and payment history on a customer's page, with what they owe now. Admins only. */
export function CustomerAccount({ customerId }: { customerId: string }) {
  const { invoices, payments, error } = useCustomerAccount(customerId)
  const [tab, setTab] = useState<'invoices' | 'payments'>('invoices')
  const [all, setAll] = useState(false)
  if (!invoices || !payments) return error ? <p className="error">{error}</p> : null
  if (!invoices.length && !payments.length) return null
  const today = todayInToronto()
  const issued = invoices.filter(isIssued)
  const owing = sum(issued.map((i) => Math.max(0, i.balance)))
  const late = issued.filter((i) => isPastDue(i, today))
  const billed = sum(issued.map((i) => i.total - (i.creditNoteTotal ?? 0)))
  const list = tab === 'invoices' ? invoices : payments
  const shown = all ? list : list.slice(0, SHOW)

  return (
    <section className="card billing-card">
      <div className="page-head"><h2>Invoices and payments</h2></div>
      <p className="muted small" style={{ margin: 0 }}>
        Owing now <strong>{formatCAD(owing)}</strong>{late.length ? <> · <span className="tag tag-warn">{late.length} overdue</span></> : ''} · {formatCAD(billed)} billed in total on {issued.length} invoice{issued.length === 1 ? '' : 's'}
      </p>
      <div className="segmented history-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'invoices'} className={tab === 'invoices' ? 'on' : ''} onClick={() => setTab('invoices')}>Invoices ({invoices.length})</button>
        <button role="tab" aria-selected={tab === 'payments'} className={tab === 'payments' ? 'on' : ''} onClick={() => setTab('payments')}>Payments ({payments.length})</button>
      </div>
      <div className="list">
        {tab === 'invoices' && invoices.slice(0, all ? undefined : SHOW).map((i) => (
          <Link key={i.id} to={`/billing/invoices/${i.id}`} className="list-row row-link">
            <div className="list-main">
              <strong>{i.number ?? 'Draft'}</strong>
              <span className="muted small">{i.issueDate ? formatShortDate(i.issueDate) : 'not issued'}{i.dueDate && i.balance > 0 ? ` · due ${formatShortDate(i.dueDate)}` : ''}</span>
            </div>
            <div className="list-tags">
              <span className="tag">{formatCAD(i.total)}</span>
              {i.balance > 0 && i.status !== 'draft' && i.status !== 'void' && <span className="muted small">{formatCAD(i.balance)} owing</span>}
              <span className={`muted small${isPastDue(i, today) ? ' tag tag-warn' : ''}`}>{isPastDue(i, today) ? 'Overdue' : STATUS_LABEL[i.status]}</span>
            </div>
          </Link>
        ))}
        {tab === 'payments' && payments.slice(0, all ? undefined : SHOW).map((p) => {
          const k = paymentKind(p)
          const number = invoices.find((i) => i.id === p.invoiceId)?.number
          return (
            <Link key={p.id} to={`/billing/invoices/${p.invoiceId}`} className="list-row row-link">
              <div className="list-main">
                <strong>{formatShortDate(p.date)} · {METHOD[p.method]}</strong>
                <span className="muted small">{number ? `On ${number}` : 'Invoice'}{k !== 'received' ? ` · ${KIND_LABEL[k]}` : ''}{p.notes ? ` · ${p.notes}` : ''}</span>
              </div>
              <span className="tag">{formatCAD(p.amount)}</span>
            </Link>
          )
        })}
      </div>
      {list.length > SHOW && <button className="link-btn center" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
      {shown.length === 0 && <p className="muted small">None yet.</p>}
    </section>
  )
}
