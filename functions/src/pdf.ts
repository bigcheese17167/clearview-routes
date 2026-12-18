// Invoice and credit-note PDFs, drawn with pdf-lib (pure JavaScript, no browser needed).
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { BillingSettings, Invoice } from '../../shared/billingTypes'
import { formatLongDate, formatShortDate } from '../../shared/dates'
import { formatCAD } from '../../shared/money'
import { payUrl } from '../../shared/payments'

const GREEN = rgb(0.18, 0.42, 0.2)
const INK = rgb(0.13, 0.13, 0.13)
const MUTED = rgb(0.42, 0.42, 0.4)
const LINE = rgb(0.85, 0.85, 0.82)

/** The built-in PDF fonts only know Latin-1, so swap typographic characters and drop anything else. */
export const pdfSafe = (s: string) =>
  s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = []
  for (const para of pdfSafe(text).split(/\n/)) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (font.widthOfTextAtSize(next, size) <= width || !line) line = next
      else { out.push(line); line = word }
    }
    out.push(line)
  }
  return out
}

type Settings = Pick<BillingSettings, 'businessName' | 'address' | 'phone' | 'email' | 'etransferEmail' | 'etransferAutoDeposit'> & Partial<Pick<BillingSettings, 'appUrl' | 'cardPaymentsEnabled'>>

/** Draws the invoice. Drafts and voided invoices get a large stamp across the page. */
export async function invoicePdf(inv: Invoice & { id?: string }, s: Settings): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle(`Invoice ${inv.number ?? 'draft'}`)
  doc.setAuthor(pdfSafe(s.businessName))
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const W = 612, H = 792, M = 48
  let page: PDFPage = doc.addPage([W, H])
  let y = H - M

  const draw = (t: string, x: number, yy: number, o: { size?: number; f?: PDFFont; color?: ReturnType<typeof rgb>; right?: boolean } = {}) => {
    const size = o.size ?? 10, f = o.f ?? font, str = pdfSafe(t)
    page.drawText(str, { x: o.right ? x - f.widthOfTextAtSize(str, size) : x, y: yy, size, font: f, color: o.color ?? INK })
  }
  const stamp = () => {
    const label = inv.status === 'void' ? 'VOID' : inv.status === 'draft' ? 'DRAFT' : ''
    if (label) page.drawText(label, { x: 150, y: 300, size: 110, font: bold, color: rgb(0.85, 0.3, 0.25), opacity: 0.15, rotate: degrees(35) })
  }

  // Header: business on the left, invoice details on the right.
  draw(s.businessName, M, y - 6, { size: 20, f: bold, color: GREEN })
  draw('INVOICE', W - M, y - 6, { size: 20, f: bold, color: GREEN, right: true })
  y -= 26
  for (const t of [s.address, s.phone, s.email]) { draw(t, M, y, { color: MUTED }); y -= 13 }
  if (inv.hst.enabled && inv.hst.number) { draw(`HST # ${inv.hst.number}`, M, y, { color: MUTED }); y -= 13 }
  let ry = H - M - 32
  const meta: [string, string][] = [
    ['Invoice #', inv.number ?? 'Draft'],
    ['Issued', inv.issueDate ? formatLongDate(inv.issueDate) : '-'],
    ['Due', inv.dueDate ? formatLongDate(inv.dueDate) : '-'],
  ]
  if (inv.period) meta.push(['Service period', `${formatShortDate(inv.period.from)} - ${formatShortDate(inv.period.to)}, ${inv.period.to.slice(0, 4)}`])
  for (const [k, v] of meta) { draw(k, W - M - 150, ry, { color: MUTED }); draw(v, W - M, ry, { f: bold, right: true }); ry -= 14 }
  y = Math.min(y, ry) - 16

  // Bill to and service address.
  draw('BILL TO', M, y, { size: 8, f: bold, color: MUTED })
  draw('SERVICE ADDRESS', W / 2, y, { size: 8, f: bold, color: MUTED })
  y -= 14
  const left = [inv.billTo.name, ...(inv.billTo.address ? wrap(inv.billTo.address, font, 10, W / 2 - M - 10) : []), ...inv.billTo.emails]
  const right = wrap(inv.serviceAddress, font, 10, W / 2 - M)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i]) draw(left[i], M, y, { f: i === 0 ? bold : font })
    if (right[i]) draw(right[i], W / 2, y)
    y -= 13
  }
  y -= 12

  // Lines table.
  const col = { date: M, desc: M + 62, qty: W - M - 150, price: W - M - 80, amt: W - M }
  const header = () => {
    page.drawRectangle({ x: M - 6, y: y - 5, width: W - 2 * M + 12, height: 18, color: rgb(0.93, 0.96, 0.91) })
    draw('Date', col.date, y, { size: 9, f: bold, color: GREEN })
    draw('Description', col.desc, y, { size: 9, f: bold, color: GREEN })
    draw('Qty', col.qty, y, { size: 9, f: bold, color: GREEN, right: true })
    draw('Price', col.price, y, { size: 9, f: bold, color: GREEN, right: true })
    draw('Amount', col.amt, y, { size: 9, f: bold, color: GREEN, right: true })
    y -= 20
  }
  const ensure = (need: number) => {
    if (y - need > M + 20) return
    stamp()
    page = doc.addPage([W, H])
    y = H - M
    header()
  }
  header()
  for (const l of inv.lines) {
    const desc = wrap(l.description + (l.tax === 'exempt' && inv.hst.enabled ? ' (no HST)' : ''), font, 10, col.qty - col.desc - 40)
    const detail = l.detail ? wrap(l.detail, font, 8.5, col.qty - col.desc - 40) : []
    ensure(desc.length * 13 + detail.length * 11 + 6)
    if (l.date) draw(formatShortDate(l.date), col.date, y)
    draw(String(l.quantity), col.qty, y, { right: true })
    draw(formatCAD(l.unitPrice), col.price, y, { right: true })
    draw(formatCAD(Math.round(l.unitPrice * l.quantity)), col.amt, y, { right: true })
    desc.forEach((t, i) => draw(t, col.desc, y - i * 13))
    y -= desc.length * 13
    detail.forEach((t, i) => draw(t, col.desc, y - i * 11 + 2, { size: 8.5, color: MUTED }))
    y -= detail.length * 11 + 4
    page.drawLine({ start: { x: M, y: y + 6 }, end: { x: W - M, y: y + 6 }, thickness: 0.5, color: LINE })
  }

  // Totals.
  const rows: [string, string, boolean?][] = [['Subtotal', formatCAD(inv.subtotal)]]
  for (const d of inv.discounts) rows.push([d.description, `-${formatCAD(d.amount)}`])
  if (inv.hst.enabled) rows.push([`HST (${inv.hst.rateBp / 100}%)`, formatCAD(inv.hstAmount)])
  rows.push(['Total', formatCAD(inv.total), true])
  if (inv.creditNoteTotal) rows.push(['Credit notes', `-${formatCAD(inv.creditNoteTotal)}`])
  if (inv.paid) rows.push(['Paid', `-${formatCAD(inv.paid)}`])
  rows.push(['Balance due', formatCAD(inv.balance), true])
  ensure(rows.length * 16 + 90)
  y -= 8
  for (const [k, v, strong] of rows) {
    draw(k, W - M - 200, y, { f: strong ? bold : font, size: strong ? 11 : 10 })
    draw(v, W - M, y, { f: strong ? bold : font, size: strong ? 11 : 10, right: true, color: strong ? GREEN : INK })
    y -= 16
  }

  // How to pay, and any note.
  y -= 10
  draw('HOW TO PAY', M, y, { size: 8, f: bold, color: MUTED })
  y -= 14
  const pay: string[] = []
  if (inv.payToken && inv.status !== 'void' && inv.status !== 'draft')
    pay.push(`${s.cardPaymentsEnabled !== false ? 'Pay by credit or debit card, or view this invoice, online' : 'View this invoice online'}: ${payUrl(s.appUrl, inv.payToken)}`)
  pay.push(`Interac e-Transfer to ${s.etransferEmail}${s.etransferAutoDeposit ? ' (auto-deposit, no password needed)' : ''}. Please include the invoice number.`)
  if (inv.note) pay.push('', inv.note)
  for (const t of pay.flatMap((p) => (p ? wrap(p, font, 10, W - 2 * M) : ['']))) { ensure(14); draw(t, M, y); y -= 13 }
  draw(`Thank you for choosing ${s.businessName}.`, M, M, { size: 9, color: MUTED })
  stamp()
  return doc.save()
}
