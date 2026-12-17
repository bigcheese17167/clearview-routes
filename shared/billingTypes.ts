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
export type PaymentMethod = 'card' | 'etransfer' | 'cash' | 'cheque' | 'other'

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

export type InvoiceStatus = 'draft' | 'approved' | 'sent' | 'partial' | 'paid' | 'overdue' | 'void'

export interface InvoiceLine {
  date?: string
  description: string
  detail?: string
  quantity: number
  unitPrice: Cents
  tax: TaxTreatment
  serviceRecordId?: string
}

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
}

/** payments/{paymentId}. Written by the server only (manual entries go through a server function). */
export interface Payment {
  invoiceId: string
  customerId: string
  amount: Cents // negative for refunds
  method: PaymentMethod
  date: string
  notes?: string
  stripe?: { checkoutSessionId?: string; paymentIntentId?: string; chargeId?: string; fee?: Cents; net?: Cents; disputed?: boolean }
  recordedBy: string // admin email, or "stripe"
}

/** settings/billing: business details printed on invoices and the automation switches. Admin edits. */
export interface BillingSettings {
  businessName: string
  address: string
  phone: string
  email: string
  replyTo: string
  hstNumber?: string // optional; printed on invoices when set. HST itself is per service.
  defaultTermsDays: number
  etransferEmail: string
  etransferAutoDeposit: boolean
  cardPaymentsEnabled: boolean
  reminderEveryDays: number
  autoSendMonthly: boolean // off: you approve every month-end send
  autoReminders: boolean
  autoServiceRecords: boolean // master switch for creating records from completed jobs
  holdOverdueAutomatically: boolean
}
