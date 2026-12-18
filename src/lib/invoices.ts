// Invoices in the admin app: live lists from Firestore (read-only), and every change through a server function.
import { useEffect, useState } from 'react'
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { app, db } from './firebase'
import type { WithId } from './data'
import type { CreditNote, Invoice, InvoiceLine, ManualMethod, Payment } from '../../shared/billingTypes'
import { FUNCTIONS_REGION } from '../../shared/billingSettings'
import { OPEN_STATUSES } from '../../shared/reminders'

const functions = getFunctions(app, FUNCTIONS_REGION)

export type InvoiceTab = 'draft' | 'issued' | 'void'

/** Drafts, issued (newest 200) or voided invoices. */
export function useInvoices(tab: InvoiceTab) {
  const [loaded, setLoaded] = useState<{ tab: InvoiceTab; items: WithId<Invoice>[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const col = collection(db, 'invoices')
    const q = tab === 'draft' ? query(col, where('status', '==', 'draft'))
      : tab === 'void' ? query(col, where('status', '==', 'void'))
        : query(col, where('status', 'in', ['approved', 'sent', 'partial', 'paid', 'overdue']), limit(200))
    return onSnapshot(q, (s) => {
      const items = s.docs.map((d) => ({ id: d.id, ...(d.data() as Invoice) }))
      items.sort((a, b) => (b.number ?? '').localeCompare(a.number ?? '') || a.billTo.name.localeCompare(b.billTo.name))
      setLoaded({ tab, items })
    }, (e) => setError(e.message))
  }, [tab])
  return { items: loaded?.tab === tab ? loaded.items : null, error }
}

export function useInvoice(id: string) {
  const [data, setData] = useState<WithId<Invoice> | null | undefined>(undefined)
  const [error, setError] = useState('')
  useEffect(() => onSnapshot(doc(db, 'invoices', id), (s) => setData(s.exists() ? { id: s.id, ...(s.data() as Invoice) } : null), (e) => setError(e.message)), [id])
  return { invoice: data, error }
}

/** Every issued invoice that may still be owing (no limit: paid and void ones are left out, so the list stays small). */
export function useOpenInvoices(enabled = true) {
  const [items, setItems] = useState<WithId<Invoice>[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!enabled) return
    return onSnapshot(query(collection(db, 'invoices'), where('status', 'in', OPEN_STATUSES)),
      (s) => setItems(s.docs.map((d) => ({ id: d.id, ...(d.data() as Invoice) })).filter((i) => i.balance > 0)), (e) => setError(e.message))
  }, [enabled])
  return { items, error }
}

export function useCreditNotes(invoiceId: string) {
  const [items, setItems] = useState<WithId<CreditNote>[]>([])
  useEffect(() => onSnapshot(query(collection(db, 'creditNotes'), where('invoiceId', '==', invoiceId)),
    (s) => setItems(s.docs.map((d) => ({ id: d.id, ...(d.data() as CreditNote) })).sort((a, b) => a.number.localeCompare(b.number)))), [invoiceId])
  return items
}

export function usePayments(invoiceId: string) {
  const [items, setItems] = useState<WithId<Payment>[]>([])
  useEffect(() => onSnapshot(query(collection(db, 'payments'), where('invoiceId', '==', invoiceId)),
    (s) => setItems(s.docs.map((d) => ({ id: d.id, ...(d.data() as Payment) })).sort((a, b) => a.date.localeCompare(b.date)))), [invoiceId])
  return items
}

function serverError(e: unknown): Error {
  const err = e as { code?: string; message?: string }
  if (err.code === 'functions/not-found' && !err.message?.includes('no longer')) return new Error('Invoicing isn\'t switched on yet: the server part needs the Firebase Blaze plan and a deploy.')
  if (err.code === 'functions/internal' || err.code === 'functions/unavailable') return new Error('The server couldn\'t be reached. Try again in a minute.')
  return new Error(err.message ?? 'Something went wrong.')
}

function fn<I, O>(name: string) {
  const f = httpsCallable<I, O>(functions, name, { timeout: 300_000 })
  return async (data: I) => {
    try { return (await f(data)).data } catch (e) { throw serverError(e) }
  }
}

export const buildMonthlyDrafts = fn<{ month?: string }, { runId: string; created: string[]; alreadyDone: number; nothingToBill: number; needsPrice: number }>('buildMonthlyDrafts')
export const createInvoiceDraft = fn<{ customerId: string; type: 'month' | 'one-time'; includeVisits: boolean }, { invoiceId: string }>('createInvoiceDraft')
export const updateInvoiceDraft = fn<{ invoiceId: string; manualLines: InvoiceLine[]; discounts: Invoice['discounts']; removeRecordIds: string[]; note?: string }, { ok: boolean }>('updateInvoiceDraft')
export const refreshInvoiceDraft = fn<{ invoiceId: string }, { ok: boolean }>('refreshInvoiceDraft')
export const deleteInvoiceDraft = fn<{ invoiceId: string }, { ok: boolean }>('deleteInvoiceDraft')
export type EmailRun = { results: { invoiceId: string; status: 'queued' | 'already-queued' | 'already-sent' | 'error'; message?: string }[]; sent: number; failed: number; waiting: number; notSetUp: boolean }
export const approveInvoices = fn<{ invoiceIds: string[]; send?: boolean }, { results: { invoiceId: string; status: 'approved' | 'already-issued' | 'error'; number?: string; message?: string }[]; emails?: EmailRun }>('approveInvoices')
export const sendInvoiceEmails = fn<{ invoiceIds: string[]; again?: boolean }, EmailRun>('sendInvoiceEmails')

/** One plain sentence about what happened to the emails, plus any problems. */
export function describeEmailRun(r: EmailRun): { message: string; problem: string } {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const parts: string[] = []
  if (r.sent) parts.push(`${plural(r.sent, 'email')} sent.`)
  if (r.notSetUp && r.waiting) parts.push(`${plural(r.waiting, 'email')} waiting: email sending isn't set up yet (the Resend key is missing). They go out once it is.`)
  else if (r.waiting) parts.push(`${plural(r.waiting, 'email')} over today's limit will go out at 8 a.m. tomorrow.`)
  const already = r.results.filter((x) => x.status === 'already-sent').length
  if (already) parts.push(`${plural(already, 'invoice')} had already been emailed (use Send again on the invoice to resend).`)
  const errors = r.results.filter((x) => x.status === 'error').map((x) => x.message)
  if (r.failed) errors.push(`${plural(r.failed, 'email')} couldn't be sent; open the invoice to see why and press Send again.`)
  return { message: parts.join(' ') || 'Nothing new to send.', problem: errors.join(' ') }
}
export const voidInvoice = fn<{ invoiceId: string; reason: string; releaseVisits: boolean }, { ok: boolean }>('voidInvoice')
export const createCreditNote = fn<{ invoiceId: string; amount: number; reason: string }, { number: string }>('createCreditNote')
export const duplicateInvoice = fn<{ invoiceId: string }, { invoiceId: string }>('duplicateInvoice')
export const recordPayment = fn<{ invoiceId: string; amount: number; method: ManualMethod; date: string; notes?: string; requestId: string; sendReceipt: boolean }, { status: 'recorded' | 'duplicate'; balance: number; toCredit: number }>('recordPayment')
export const undoPayment = fn<{ paymentId: string; reason: string }, { balance: number }>('undoPayment')
export const applyCredit = fn<{ invoiceId: string }, { amount: number; balance: number }>('applyCredit')
export const changeAccountCredit = fn<{ customerId: string; amount: number; reason: string; requestId: string }, { creditBalance: number }>('changeAccountCredit')
export const sendPaymentReminder = fn<{ invoiceId: string }, { ok: boolean }>('sendPaymentReminder')
/** A fresh id for one press of a Save button, so a retry never records it twice. */
export const requestId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '')
const getPdf = fn<{ invoiceId: string }, { filename: string; base64: string }>('getInvoicePdf')

/** Opens the PDF in a new tab (falls back to a download if pop-ups are blocked). */
export async function openInvoicePdf(invoiceId: string) {
  const tab = window.open('', '_blank')
  try {
    const { filename, base64 } = await getPdf({ invoiceId })
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
    if (tab) tab.location.href = url
    else Object.assign(document.createElement('a'), { href: url, download: filename }).click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) {
    tab?.close()
    throw e
  }
}

export const STATUS_LABEL: Record<Invoice['status'], string> = {
  draft: 'Draft', approved: 'Issued, not emailed', sent: 'Sent', partial: 'Partly paid', paid: 'Paid', overdue: 'Overdue', void: 'Void',
}

/** Invoices and payments of one customer, for their page. Equality queries only, so no extra index is needed. */
export function useCustomerAccount(customerId: string) {
  const [invoices, setInvoices] = useState<WithId<Invoice>[] | null>(null)
  const [payments, setPayments] = useState<WithId<Payment>[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const byCustomer = (c: string) => query(collection(db, c), where('customerId', '==', customerId))
    const a = onSnapshot(byCustomer('invoices'), (s) => setInvoices(s.docs.map((d) => ({ id: d.id, ...(d.data() as Invoice) }))
      .sort((x, y) => (y.issueDate ?? '9999').localeCompare(x.issueDate ?? '9999') || (y.number ?? '').localeCompare(x.number ?? ''))), (e) => setError(e.message))
    const b = onSnapshot(byCustomer('payments'), (s) => setPayments(s.docs.map((d) => ({ id: d.id, ...(d.data() as Payment) }))
      .sort((x, y) => y.date.localeCompare(x.date))), (e) => setError(e.message))
    return () => { a(); b() }
  }, [customerId])
  return { invoices, payments, error }
}
