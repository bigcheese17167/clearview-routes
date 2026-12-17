// Invoices in the admin app: live lists from Firestore (read-only), and every change through a server function.
import { useEffect, useState } from 'react'
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { app, db } from './firebase'
import type { WithId } from './data'
import type { CreditNote, Invoice, InvoiceLine } from '../../shared/billingTypes'
import { FUNCTIONS_REGION } from '../../shared/billingSettings'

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

export function useCreditNotes(invoiceId: string) {
  const [items, setItems] = useState<WithId<CreditNote>[]>([])
  useEffect(() => onSnapshot(query(collection(db, 'creditNotes'), where('invoiceId', '==', invoiceId)),
    (s) => setItems(s.docs.map((d) => ({ id: d.id, ...(d.data() as CreditNote) })).sort((a, b) => a.number.localeCompare(b.number)))), [invoiceId])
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
export const approveInvoices = fn<{ invoiceIds: string[] }, { results: { invoiceId: string; status: 'approved' | 'already-issued' | 'error'; number?: string; message?: string }[] }>('approveInvoices')
export const voidInvoice = fn<{ invoiceId: string; reason: string; releaseVisits: boolean }, { ok: boolean }>('voidInvoice')
export const createCreditNote = fn<{ invoiceId: string; amount: number; reason: string }, { number: string }>('createCreditNote')
export const duplicateInvoice = fn<{ invoiceId: string }, { invoiceId: string }>('duplicateInvoice')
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
