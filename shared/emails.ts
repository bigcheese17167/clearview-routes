// Invoice emails (Stage 5): wording, who receives them, and how delivery reports update an invoice.
// Pure functions, shared by the server (which sends) and the admin app (which shows status).
import type { BillingSettings, EmailState, Invoice, InvoiceEmail } from './billingTypes'
import { formatLongDate } from './dates'
import { formatCAD } from './money'

export const DEFAULT_INVOICE_SUBJECT = 'Invoice {number} from {business}'
export const DEFAULT_INVOICE_MESSAGE =
  'Hi {name},\n\nThank you for choosing {business}. Your invoice {number} for {total} is attached and is due {due}.\n\nIf you have any questions, just reply to this email.'

export const DEFAULT_UPCOMING_MESSAGE =
  'Hi {name},\n\nThis is a friendly reminder that invoice {number} for {balance} is due {due}. If you have already paid, thank you, and please ignore this email.'
export const DEFAULT_OVERDUE_MESSAGE =
  'Hi {name},\n\nOur records show that invoice {number} was due {due} and {balance} is still owing. Could you please send payment when you get a chance? If you have already paid, thank you, and please ignore this email.\n\nIf you have any questions, just reply to this email.'

/** The placeholders that can be used in the subject and message. */
export const PLACEHOLDERS = ['{name}', '{number}', '{total}', '{balance}', '{due}', '{business}'] as const

const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/
export const isEmail = (s: string) => EMAIL.test(s.trim())

type EmailSettings = Pick<BillingSettings, 'businessName' | 'phone' | 'email' | 'replyTo' | 'etransferEmail' | 'etransferAutoDeposit'
  | 'fromEmail' | 'emailTestMode' | 'invoiceEmailSubject' | 'invoiceEmailMessage'>
type EmailInvoice = Pick<Invoice, 'number' | 'billTo' | 'total' | 'balance' | 'dueDate' | 'issueDate' | 'period'>

export const fillTemplate = (template: string, inv: EmailInvoice, s: Pick<BillingSettings, 'businessName'>) =>
  template.replace(/\{(name|number|total|balance|due|business)\}/g, (_, k: string) => {
    switch (k) {
      case 'name': return inv.billTo.name.split(/\s+/)[0] || inv.billTo.name
      case 'number': return inv.number ?? ''
      case 'total': return formatCAD(inv.total)
      case 'balance': return formatCAD(inv.balance)
      case 'due': return inv.dueDate ? formatLongDate(inv.dueDate) : 'on receipt'
      default: return s.businessName
    }
  })

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * Who the email goes to. In test mode every email goes to the business's own address instead of the customer,
 * so nothing reaches a customer until test mode is switched off.
 */
export function recipients(inv: Pick<Invoice, 'billTo'>, s: Pick<BillingSettings, 'emailTestMode' | 'email'>): { to: string[]; intended: string[]; test: boolean } {
  const intended = [...new Set(inv.billTo.emails.map((e) => e.trim().toLowerCase()).filter(isEmail))].slice(0, 5)
  if (s.emailTestMode !== false) return { to: [s.email.trim().toLowerCase()], intended, test: true }
  return { to: intended, intended, test: false }
}

export interface RenderedEmail { from: string; replyTo: string; subject: string; html: string; text: string }

/** The new-invoice email: the admin's wording, the amount and due date, and how to pay. The PDF is attached separately. */
export interface PayLink { url: string; card: boolean }

export function renderInvoiceEmail(inv: EmailInvoice, s: EmailSettings, intended: string[] = [], link?: PayLink): RenderedEmail {
  let subject = fillTemplate(s.invoiceEmailSubject?.trim() || DEFAULT_INVOICE_SUBJECT, inv, s).replace(/[\r\n]+/g, ' ').slice(0, 200)
  if (s.emailTestMode !== false) subject = `[TEST for ${intended.join(', ') || 'no email on file'}] ${subject}`
  const message = fillTemplate(s.invoiceEmailMessage?.trim() || DEFAULT_INVOICE_MESSAGE, inv, s)
  const online = link ? `${link.card ? 'Pay by credit or debit card, or view your invoice, online' : 'View your invoice online'}: ${link.url}` : ''
  const pay = [
    ...(online ? [online] : []),
    `Pay by Interac e-Transfer to ${s.etransferEmail}${s.etransferAutoDeposit ? ' (auto-deposit, no security question needed)' : ''}.`,
    `Please put invoice ${inv.number ?? ''} in the message.`,
  ]
  const summary: [string, string][] = [
    ['Invoice', inv.number ?? ''],
    ...(inv.issueDate ? [['Date', formatLongDate(inv.issueDate)] as [string, string]] : []),
    ['Amount due', formatCAD(inv.balance)],
    ['Due', inv.dueDate ? formatLongDate(inv.dueDate) : 'On receipt'],
  ]
  const contact = [s.businessName, s.phone, s.replyTo || s.email].filter(Boolean).join(' · ')

  const text = [message, '', ...summary.map(([k, v]) => `${k}: ${v}`), '', 'How to pay', ...pay, '', 'Your invoice is attached as a PDF.', '', contact].join('\n')
  const paras = message.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('')
  const rows = summary.map(([k, v]) => `<tr><td style="padding:6px 0;color:#6b6b66">${esc(k)}</td><td style="padding:6px 0;text-align:right;font-weight:600">${esc(v)}</td></tr>`).join('')
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f2;font-family:Helvetica,Arial,sans-serif;color:#222">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#2e6b33;color:#ffffff;padding:18px 24px;font-size:20px;font-weight:700">${esc(s.businessName)}</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.5">${paras}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e2e4dc;border-bottom:1px solid #e2e4dc;margin:8px 0 18px;font-size:15px">${rows}</table>
<p style="margin:0 0 6px;font-weight:700">How to pay</p>
${link ? button(link) : ''}
${pay.slice(online ? 1 : 0).map((p) => `<p style="margin:0 0 6px">${esc(p)}</p>`).join('')}
<p style="margin:18px 0 0;color:#6b6b66;font-size:13px">Your invoice is attached as a PDF.</p>
</td></tr>
<tr><td style="padding:14px 24px;background:#f9faf7;color:#6b6b66;font-size:12px">${esc(contact)}</td></tr>
</table></td></tr></table></body></html>`
  return { from: `${s.businessName.replace(/[<>"\r\n]/g, '')} <${s.fromEmail}>`, replyTo: s.replyTo || s.email, subject, html, text }
}

const button = (link: PayLink) =>
  `<p style="margin:6px 0 14px"><a href="${esc(link.url)}" style="display:inline-block;background:#2e6b33;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:6px">${link.card ? 'View and pay online' : 'View invoice online'}</a></p>`

function wrapHtml(s: Pick<BillingSettings, 'businessName'>, body: string, contact: string) {
  return `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f2;font-family:Helvetica,Arial,sans-serif;color:#222">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#2e6b33;color:#ffffff;padding:18px 24px;font-size:20px;font-weight:700">${esc(s.businessName)}</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.5">${body}</td></tr>
<tr><td style="padding:14px 24px;background:#f9faf7;color:#6b6b66;font-size:12px">${esc(contact)}</td></tr>
</table></td></tr></table></body></html>`
}

const PAID_BY: Record<string, string> = {
  card: 'by card', etransfer: 'by Interac e-Transfer', cash: 'in cash', cheque: 'by cheque', other: '', credit: 'from your account credit',
}

/** The thank-you email after a payment (card, e-Transfer, cash...). */
export function renderReceiptEmail(
  inv: Pick<Invoice, 'number' | 'billTo' | 'balance'>, amount: number, date: string,
  s: Pick<BillingSettings, 'businessName' | 'phone' | 'email' | 'replyTo' | 'fromEmail' | 'emailTestMode'>, intended: string[] = [], link?: string,
  method = 'card',
): RenderedEmail {
  let subject = `Payment received for invoice ${inv.number ?? ''}, thank you`
  if (s.emailTestMode !== false) subject = `[TEST for ${intended.join(', ') || 'no email on file'}] ${subject}`
  const first = inv.billTo.name.split(/\s+/)[0] || inv.billTo.name
  const how = PAID_BY[method] ?? ''
  const message = `Hi ${first},\n\nThank you for your payment of ${formatCAD(amount)}${how ? ` ${how}` : ''} on ${formatLongDate(date)} for invoice ${inv.number ?? ''}.`
  const summary: [string, string][] = [['Invoice', inv.number ?? ''], ['Paid', formatCAD(amount)], ['Still owing', formatCAD(Math.max(0, inv.balance))]]
  const contact = [s.businessName, s.phone, s.replyTo || s.email].filter(Boolean).join(' · ')
  const text = [message, '', ...summary.map(([k, v]) => `${k}: ${v}`), ...(link ? ['', `Your invoice: ${link}`] : []), '', contact].join('\n')
  const body = message.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p)}</p>`).join('')
    + table(summary)
    + (link ? `<p style="margin:0"><a href="${esc(link)}" style="color:#2e6b33">View your invoice</a></p>` : '')
  return { from: `${s.businessName.replace(/[<>"\r\n]/g, '')} <${s.fromEmail}>`, replyTo: s.replyTo || s.email, subject, html: wrapHtml(s, body, contact), text }
}

const table = (rows: [string, string][]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e2e4dc;border-bottom:1px solid #e2e4dc;margin:8px 0 18px;font-size:15px">${
    rows.map(([k, v]) => `<tr><td style="padding:6px 0;color:#6b6b66">${esc(k)}</td><td style="padding:6px 0;text-align:right;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>`

/**
 * A payment reminder: "due soon" before the due date, "overdue" after it. Uses the admin's wording, shows what's
 * still owing, and repeats how to pay. No PDF attached (the link opens the invoice), which keeps emails small.
 */
export function renderReminderEmail(
  inv: EmailInvoice, kind: 'upcoming' | 'overdue', daysLate: number,
  s: EmailSettings & Pick<BillingSettings, 'upcomingEmailMessage' | 'overdueEmailMessage'>, intended: string[] = [], link?: PayLink,
): RenderedEmail {
  const due = inv.dueDate ? formatLongDate(inv.dueDate) : 'on receipt'
  let subject = kind === 'upcoming'
    ? `Reminder: invoice ${inv.number ?? ''} is due ${due}`
    : `Overdue: invoice ${inv.number ?? ''} from ${s.businessName}`
  subject = subject.replace(/[\r\n]+/g, ' ').slice(0, 200)
  if (s.emailTestMode !== false) subject = `[TEST for ${intended.join(', ') || 'no email on file'}] ${subject}`
  const template = kind === 'upcoming' ? s.upcomingEmailMessage?.trim() || DEFAULT_UPCOMING_MESSAGE : s.overdueEmailMessage?.trim() || DEFAULT_OVERDUE_MESSAGE
  const message = fillTemplate(template, inv, s)
  const summary: [string, string][] = [
    ['Invoice', inv.number ?? ''],
    ['Amount owing', formatCAD(inv.balance)],
    ['Due', kind === 'overdue' && daysLate > 0 ? `${due} (${daysLate} day${daysLate === 1 ? '' : 's'} ago)` : due],
  ]
  const pay = [
    `Pay by Interac e-Transfer to ${s.etransferEmail}${s.etransferAutoDeposit ? ' (auto-deposit, no security question needed)' : ''}.`,
    `Please put invoice ${inv.number ?? ''} in the message.`,
  ]
  const contact = [s.businessName, s.phone, s.replyTo || s.email].filter(Boolean).join(' · ')
  const online = link ? `${link.card ? 'Pay by credit or debit card, or view your invoice, online' : 'View your invoice online'}: ${link.url}` : ''
  const text = [message, '', ...summary.map(([k, v]) => `${k}: ${v}`), '', 'How to pay', ...(online ? [online] : []), ...pay, '', contact].join('\n')
  const body = message.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('')
    + table(summary)
    + '<p style="margin:0 0 6px;font-weight:700">How to pay</p>'
    + (link ? button(link) : '')
    + pay.map((p) => `<p style="margin:0 0 6px">${esc(p)}</p>`).join('')
  return { from: `${s.businessName.replace(/[<>"\r\n]/g, '')} <${s.fromEmail}>`, replyTo: s.replyTo || s.email, subject, html: wrapHtml(s, body, contact), text }
}

/** How far along an email is. A later report never moves it backwards (webhooks can arrive out of order). */
const RANK: Record<EmailState, number> = { queued: 0, sending: 0, failed: 0, sent: 1, delayed: 1, delivered: 2, bounced: 3, complained: 3 }

export const RESEND_EVENTS: Record<string, EmailState> = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delayed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
}

/** The invoice's email status after a delivery report, or null if the report is about an older send or would move it backwards. */
export function applyEmailEvent(current: InvoiceEmail | undefined, messageId: string, state: EmailState, detail?: string): InvoiceEmail | null {
  if (!current || current.messageId !== messageId) return null
  if (state === 'failed' ? RANK[current.state] > 1 : RANK[state] < RANK[current.state]) return null
  if (state === current.state && !detail) return null
  return { ...current, state, ...(detail ? { error: detail.slice(0, 300) } : {}) }
}

/** Plain words for the admin app. */
export const EMAIL_STATE_LABEL: Record<EmailState, string> = {
  queued: 'Waiting to send (daily email limit)',
  sending: 'Sending…',
  sent: 'Sent, waiting for delivery report',
  delayed: 'Delivery delayed, still trying',
  delivered: 'Delivered',
  bounced: 'Bounced: the address didn’t accept it',
  complained: 'Marked as spam by the customer',
  failed: 'Not sent',
}

/** Statuses where the admin should look at it and probably press Send again. */
export const emailProblem = (e?: InvoiceEmail) => !!e && (e.state === 'bounced' || e.state === 'complained' || e.state === 'failed')
