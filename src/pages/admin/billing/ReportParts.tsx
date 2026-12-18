import { formatCAD, type Cents } from '../../../../shared/money'

export function Tile({ label, value, note, warn }: { label: string; value: string; note?: string; warn?: boolean }) {
  return (
    <div className={`stat${warn ? ' stat-warn' : ''}`}>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {note && <span className="muted small">{note}</span>}
    </div>
  )
}

/** Paired bars: net revenue (dark green) and money received (light green) per period. */
export function BarChart({ data, title }: { data: { label: string; revenue: Cents; received: Cents }[]; title: string }) {
  const max = Math.max(1, ...data.flatMap((d) => [d.revenue, d.received]))
  const pct = (c: Cents) => `${Math.max(0, (c / max) * 100)}%`
  return (
    <figure className="chart" aria-label={title}>
      <figcaption>
        <span>{title}</span>
        <span className="chart-legend"><i className="sw sw-rev" /> Revenue invoiced <i className="sw sw-rec" /> Payments received</span>
      </figcaption>
      <div className="chart-bars" style={{ gridTemplateColumns: `repeat(${data.length}, 1fr)` }}>
        {data.map((d) => (
          <div key={d.label} className="chart-col" title={`${d.label}: revenue ${formatCAD(d.revenue)}, received ${formatCAD(d.received)}`}>
            <div className="chart-pair">
              <div className="bar bar-rev" style={{ height: pct(d.revenue) }} />
              <div className="bar bar-rec" style={{ height: pct(d.received) }} />
            </div>
            <span className="chart-x">{d.label}</span>
          </div>
        ))}
      </div>
      <p className="chart-max muted small">Tallest bar: {formatCAD(max === 1 ? 0 : max)}</p>
    </figure>
  )
}

/** A table of label/amount rows with a share bar, used for revenue by service. */
export function ShareList({ rows }: { rows: { label: string; amount: Cents; note?: string }[] }) {
  const total = rows.reduce((a, r) => a + Math.max(0, r.amount), 0) || 1
  return (
    <div className="share-list">
      {rows.map((r) => (
        <div key={r.label} className="share-row">
          <div className="share-top"><span>{r.label}{r.note && <span className="muted small"> · {r.note}</span>}</span><strong>{formatCAD(r.amount)}</strong></div>
          <div className="share-track"><div className="share-fill" style={{ width: `${(Math.max(0, r.amount) / total) * 100}%` }} /></div>
        </div>
      ))}
    </div>
  )
}
