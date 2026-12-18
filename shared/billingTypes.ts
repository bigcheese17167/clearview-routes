// Firestore shapes for invoicing and payments. All money is whole cents (CAD).
// Everything here is admin-only; crews never see billing data.
import type { Cents } from './money'

export type TaxTreatment = 'taxable' | 'exempt'

/** services/{serviceId}: the catalogue of things ClearView sells. Admin edits. */
export interface Service {
  name: string // "Weekly mowing", "Fall cleanup"
  category: 'mowing' | 'lawn-care' | 'cleanup' | 'landscaping' | 'winter' | 'extra' | 'custom'
  defaultPrice: Cents | null // null until you set a price
  tax: TaxTreatment
  active: boolean
}

export type BillingArrangement = 'per-visit' | 'monthly' | 'seasonal' | 'prepaid' | 'one-time'
export type PaymentMethod = 'card' | 'etransfer' | 'cash' | 'cheque' | 'other' | 'credit'
/** Ways money can be entered by hand. 'credit' (account credit used on an invoice) is not money received. */
export type ManualMethod = 'etransfer' | 'cash' | 'cheque' | 'other'

/** billingProfiles/{customerId}: same ID as the customer, so nothing is duplicated. Written by the server. */
export interface BillingProfile {
  billingName?: string // defaults to the customer's name
  emails: string[]
  billingAddress?: string // defaults to the service address
  arrangement: BillingArrangement
  /** Price per service for this customer, overriding the catalogue: { [serviceId]: cents }. */
  prices: Record<string, Cents>
  monthlyFee?: Cents // fixed monthly contracts
  season?: { total: Cents; instalments: number; firstMonth: string } // seasonal contracts, firstMonth yyyy-mm
  termsDays: number // 15 = Net 15
  preferredMethod?: PaymentMethod
  creditBalance: Cents // money on account (overpayments, credits)
  prepaidBalance: Cents // prepaid services not yet used
  onHold: boolean // recurring visits paused until paid
  /** Set when the daily check put the customer on hold for an overdue invoice; it lifts the hold itself once paid. */
  holdReason?: 'overdue'
  notes?: string
}

export type ServiceRecordStatus = 'needs-price' | 'unbilled' | 'invoiced' | 'cancelled'

/** An extra charge on a visit. amount null = Liam still has to price it. */
export interface ServiceExtra {
  noteId?: string // jobNotes/{id} it came from, so a note is only added once
  description: string
  amount: Cents | null
  tax: TaxTreatment
}

/**
 * serviceRecords/{jobId}: one per completed visit, written by the server when a job is completed.
 * The job ID as key means a visit can never be charged twice.
 */
export interface ServiceRecord {
  customerId: string
  customerName: string // snapshot
  jobId: string
  date: string // yyyy-mm-dd
  address: string // snapshot
  kind: 'regular' | 'one-time' | 'side-job'
  serviceId: string | null // null for side jobs until priced
  description: string
  price: Cents | null // agreed price on the day, never changed by later price edits; null = needs a price
  extras: ServiceExtra[]
  tax: TaxTreatment
  status: ServiceRecordStatus
  /** Why it was cancelled: the job was un-completed, or an admin cancelled it. Only "job-undone" comes back by itself. */
  cancelReason?: 'job-undone' | 'admin'
  completedBy?: string
  invoiceId?: string
  corrected?: boolean // an admin changed it by hand (see auditLog)
}

/** approved = issued (numbered, PDF made, locked) but not emailed yet; sent = emailed to the customer. */
export type InvoiceStatus = 'draft' | 'approved' | 'sent' | 'partial' | 'paid' | 'overdue' | 'void'

export interface InvoiceLine {
  date?: string
  description: string
  detail?: string
  quantity: number
  unitPrice: Cents
  tax: TaxTreatment
  serviceRecordId?: string
  /** Added by hand on the review screen (kept when the draft is rebuilt). Lines without it come from visits and the arrangement. */
  manual?: boolean
}

export type EmailState = 'queued' | 'sending' | 'sent' | 'delayed' | 'delivered' | 'bounced' | 'complained' | 'failed'

/** The latest email of an invoice. Delivery reports from Resend move it forward (sent -> delivered or bounced). */
export interface InvoiceEmail {
  state: EmailState
  to: string[] // where it actually went (the business's own address in test mode)
  intended?: string[] // the customer's addresses, when test mode redirected it
  test?: boolean
  messageId?: string // Resend's email id
  attempt: number // 1 for the first send, 2 for the first Send again...
  error?: string
  queuedAt?: string // ISO times
  sentAt?: string
}

/** One line of an invoice's email history. */
export interface EmailLogEntry { at: string; event: string; to?: string[]; detail?: string; messageId?: string; by?: string }

/** invoices/{invoiceId}. Locked once issued: corrections are voids or credit notes. Written by the server. */
export interface Invoice {
  number?: string // assigned when issued, e.g. CV-2027-0001
  customerId: string
  billTo: { name: string; emails: string[]; address?: string }
  serviceAddress: string
  period?: { from: string; to: string }
  issueDate?: string
  dueDate?: string
  lines: InvoiceLine[]
  discounts: { description: string; amount: Cents }[]
  credits: { description: string; amount: Cents }[]
  hst: { enabled: boolean; rateBp: number; number?: string }
  // Totals, stored when issued so the record never changes after the fact.
  subtotal: Cents
  hstAmount: Cents
  total: Cents
  paid: Cents
  balance: Cents
  status: InvoiceStatus
  runId?: string // billingRuns/{yyyy-mm} that drafted it
  pdfPath?: string
  replacesInvoiceId?: string
  /** How it was made: by the month-end run, by hand (one-time / side jobs), or as a copy of another invoice. */
  source: 'monthly' | 'one-time' | 'duplicate'
  /** serviceRecords/{jobId} on this invoice. While it's a draft they're reserved (invoiceId set, still unbilled). */
  recordIds: string[]
  discountTotal: Cents
  prepaidUsed: Cents // taken off the customer's prepaid balance when issued
  creditNoteTotal: Cents // credit notes issued against it
  note?: string // printed on the invoice
  issuedBy?: string
  voidReason?: string
  duplicateOf?: string
  email?: InvoiceEmail
  emailLog?: EmailLogEntry[] // newest last, at most 50
  /**
   * Secret part of the customer's page link (/i/<token>), made when the invoice is issued. invoiceLinks/{sha256 of it}
   * points back here. Only admins and the server can read it.
   */
  payToken?: string
  /** The latest Stripe checkout page opened from the customer's page, reused while it's still valid. */
  checkout?: { sessionId: string; url: string; amount: Cents; expiresAt: number }
  /** Payment reminders sent for this invoice (Stage 7). Dates are yyyy-mm-dd in Windsor. */
  reminders?: ReminderState
}

export interface ReminderState {
  upcomingAt?: string // the one "due soon" reminder
  overdueCount: number // overdue reminders sent (automatic and by hand)
  lastAt?: string // the latest reminder of any kind
}

/** creditNotes/{id}: money taken off an issued invoice. The invoice itself never changes otherwise. */
export interface CreditNote {
  number: string // CN-2027-0001
  invoiceId: string
  invoiceNumber: string
  customerId: string
  date: string
  amount: Cents // including HST
  hstAmount: Cents // the HST part of amount
  reason: string
  createdBy: string
}

/** billingRuns/{yyyy-mm}: one month-end run. done maps customerId -> draft invoice id, so a rerun skips them. */
export interface BillingRun {
  period: { from: string; to: string }
  done: Record<string, string>
  lastRunAt?: unknown
  lastRunBy?: string
}

/** payments/{paymentId}. Written by the server only (manual entries go through a server function). */
export interface Payment {
  invoiceId: string
  customerId: string
  amount: Cents // negative for refunds
  method: PaymentMethod
  date: string
  notes?: string
  stripe?: { checkoutSessionId?: string; paymentIntentId?: string; chargeId?: string; fee?: Cents; net?: Cents; disputed?: boolean; test?: boolean }
  /** Part of the amount that went on (or, for a refund, came off) the customer's account credit instead of the invoice. */
  toCredit?: Cents
  recordedBy: string // admin email, or "stripe"
  /** A payment entered by mistake is never deleted: it is reversed by a second, negative payment (Stage 7). */
  reversed?: { by: string; at: string; reason: string; paymentId: string }
  reverses?: string // on the negative payment: the payment it cancels
}

/** settings/billing: business details printed on invoices and the automation switches. Admin edits. */
export interface BillingSettings {
  businessName: string
  address: string
  phone: string
  email: string
  replyTo: string
  hstNumber?: string // HST is only charged when this is set
  defaultTermsDays: number
  etransferEmail: string
  etransferAutoDeposit: boolean
  cardPaymentsEnabled: boolean
  reminderEveryDays: number
  autoSendMonthly: boolean // off: you approve every month-end send
  autoReminders: boolean
  autoServiceRecords: boolean // master switch for creating records from completed jobs
  autoMonthlyDrafts: boolean // build draft invoices automatically at 6 a.m. on the 1st
  holdOverdueAutomatically: boolean // put recurring visits on hold when an invoice is 30+ days overdue
  // Email (Stage 5)
  fromEmail: string // must be on the domain verified in Resend
  emailTestMode: boolean // on: every email goes to the business's own address instead of the customer
  dailyEmailLimit: number // Resend's free plan allows 100 a day; the rest wait for the next morning
  invoiceEmailSubject: string
  invoiceEmailMessage: string
  // Customer page and card payments (Stage 6)
  appUrl: string // where the app is hosted; invoice links point here
  // Reminders and overdue balances (Stage 7)
  upcomingReminderDays: number // a "due soon" reminder this many days before the due date; 0 = none
  upcomingEmailMessage: string
  overdueEmailMessage: string
  showOverdueOnRoutes: boolean // "Overdue balance" tag on the day route (admins only)
}
