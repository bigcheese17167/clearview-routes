import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Page } from '../../../components'
import { presetRange, useFinanceData } from '../../../lib/reports'
import { todayInToronto } from '../../../../shared/dates'
import { formatCAD } from '../../../../shared/money'
import { formatMonth } from '../../../../shared/invoices'
import { byService, monthly, outstanding, summarize, unbilled, yearly } from '../../../../shared/reports'
import { BillingNav } from './BillingNav'
import { BarChart, ShareList, Tile } from './ReportParts'

/** The financial dashboard: this month at a glance, what's owed, and revenue charts. */
export default function Overview() {
  const { data, error, loading, reload } = useFinanceData()
  const today = todayInToronto()
  const thisYear = Number(today.slice(0, 4))
  const [year, setYear] = useState(thisYear)

  const v = useMemo(() => {
    if (!data) return null
    const { invoices, payments, creditNotes, records } = data
    const month = presetRange('this-month', today, { from: today, to: today })
    const yr = { from: `${year}-01-01`, to: `${year}-12-31` }
    const years = yearly(invoices, payments, creditNotes)
    return {
      month: summarize(invoices, payments, creditNotes, month),
      year: summarize(invoices, payments, creditNotes, yr),
      owing: outstanding(invoices, today),
      unbilled: unbilled(records),
      months: monthly(invoices, payments, creditNotes, year).map((m) => ({ label: formatMonth(m.month).slice(0, 3), revenue: m.revenue, received: m.received })),
      years: years.map((y) => ({ label: String(y.year), revenue: y.revenue, received: y.received })),
      yearChoices: [...new Set([thisYear, ...years.map((y) => y.year)])].sort((a, b) => b - a),
      services: byService(invoices, yr),
    }
  }, [data, today, year, thisYear])

  return (
    <Page>
      <h1>Invoicing &amp; Payments</h1>
      <BillingNav />
      <div className="page-head">
        <div>
          <h2>Overview</h2>
          <p className="muted small">{formatMonth(today)} so far. Revenue is what you invoiced, before HST; payments are money that came in.</p>
        </div>
        <button className="btn btn-ghost-neutral btn-sm" onClick={() => void reload()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {!v && !error && <p className="muted">Loading…</p>}
      {v && (
        <>
          <div className="stat-grid">
            <Tile label="Revenue this month" value={formatCAD(v.month.netRevenue)} note={`${v.month.invoiceCount} invoice${v.month.invoiceCount === 1 ? '' : 's'} issued`} />
            <Tile label="Payments received this month" value={formatCAD(v.month.netReceived)} note={v.month.refunds ? `after ${formatCAD(v.month.refunds)} refunded` : undefined} />
            <Link to="/billing/outstanding" className="plain-link"><Tile label="Outstanding balances" value={formatCAD(v.owing.amount)} note={`${v.owing.count} invoice${v.owing.count === 1 ? '' : 's'} owing`} /></Link>
            <Link to="/billing/outstanding" className="plain-link"><Tile label="Overdue" value={formatCAD(v.owing.overdueAmount)} note={`${v.owing.overdueCount} invoice${v.owing.overdueCount === 1 ? '' : 's'} past due`} warn={v.owing.overdueCount > 0} /></Link>
            <Link to="/billing/records" className="plain-link"><Tile label="Completed, not billed yet" value={formatCAD(v.unbilled.amount)} note={`${v.unbilled.count} visit${v.unbilled.count === 1 ? '' : 's'}${v.unbilled.needsPrice ? `, ${v.unbilled.needsPrice} need a price` : ''}`} warn={v.unbilled.needsPrice > 0} /></Link>
            <Tile label={`HST collected ${year}`} value={formatCAD(v.year.hstCollected)} note={`This month ${formatCAD(v.month.hstCollected)}`} />
            <Tile label={`Stripe fees ${year}`} value={formatCAD(v.year.fees)} note={`This month ${formatCAD(v.month.fees)}`} />
          </div>
          {(v.month.testLeftOut.count > 0 || v.year.testLeftOut.count > 0) && (
            <p className="muted small">Stripe test-mode payments aren't real money, so they're left out of these numbers.</p>
          )}

          <div className="page-head section">
            <h3 style={{ margin: 0 }}>By month</h3>
            <select className="input input-sm" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
              {v.yearChoices.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
          <BarChart title={`${year}: revenue ${formatCAD(v.year.netRevenue)}, received ${formatCAD(v.year.netReceived)}`} data={v.months} />
          {v.years.length > 1 && <BarChart title="By year" data={v.years} />}

          <div className="section">
            <h3>Revenue by service, {year}</h3>
            {v.services.length === 0 ? <p className="muted">No invoices issued in {year} yet.</p> : (
              <ShareList rows={[...v.services.map((s) => ({ label: s.service, amount: s.amount, note: `${s.count}×` })),
                ...(v.year.discounts ? [{ label: 'Discounts', amount: -v.year.discounts }] : [])]} />
            )}
            <p className="muted small">Before HST. Visits included in a monthly or seasonal fee show under that fee. <Link to="/billing/reports">Full reports and CSV exports</Link></p>
          </div>
        </>
      )}
    </Page>
  )
}
