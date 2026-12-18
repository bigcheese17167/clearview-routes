// ClearView Routes server functions: everything that touches money runs here.
import { setGlobalOptions } from 'firebase-functions/v2'
import { initializeApp } from 'firebase-admin/app'

initializeApp()

// Keep costs predictable: no function scales past a handful of instances.
setGlobalOptions({ maxInstances: 5 })

export { saveBillingProfile } from './billingProfiles'
export { correctServiceRecord, onJobNoteCreated, onJobWritten } from './serviceRecords'
export {
  approveInvoices, buildMonthlyDrafts, createCreditNote, createInvoiceDraft, deleteInvoiceDraft, duplicateInvoice,
  getInvoicePdf, monthlyDrafts, refreshInvoiceDraft, updateInvoiceDraft, voidInvoice,
} from './invoices'
export { resendWebhook, sendInvoiceEmails } from './emails'
export { applyCredit, changeAccountCredit, dailyEmails, recordPayment, sendPaymentReminder, undoPayment } from './accounts'
export { getPublicInvoice, getPublicInvoicePdf, startInvoicePayment, stripeWebhook } from './payments'
