import type { BillingSettings } from './billingTypes'
import { DEFAULT_INVOICE_MESSAGE, DEFAULT_INVOICE_SUBJECT, DEFAULT_OVERDUE_MESSAGE, DEFAULT_UPCOMING_MESSAGE } from './emails'
import { DEFAULT_APP_URL } from './payments'

/** Starting values for settings/billing, from what Liam gave us. Editable on the Billing settings page. */
export const DEFAULT_BILLING_SETTINGS: BillingSettings = {
  businessName: 'ClearView Lawns',
  address: '1229 County Road 22, ON N0R 1C0',
  phone: '519-567-0478',
  email: 'clearviewlawns519@gmail.com',
  replyTo: 'clearviewlawns519@gmail.com',
  defaultTermsDays: 15,
  etransferEmail: 'clearviewlawns519@gmail.com',
  etransferAutoDeposit: true,
  cardPaymentsEnabled: true,
  reminderEveryDays: 7,
  autoSendMonthly: false,
  autoReminders: true,
  autoServiceRecords: false,
  autoMonthlyDrafts: false,
  holdOverdueAutomatically: false,
  fromEmail: 'billing@clearviewlawns.ca',
  emailTestMode: true,
  dailyEmailLimit: 90,
  invoiceEmailSubject: DEFAULT_INVOICE_SUBJECT,
  invoiceEmailMessage: DEFAULT_INVOICE_MESSAGE,
  appUrl: DEFAULT_APP_URL,
  upcomingReminderDays: 3,
  upcomingEmailMessage: DEFAULT_UPCOMING_MESSAGE,
  overdueEmailMessage: DEFAULT_OVERDUE_MESSAGE,
  showOverdueOnRoutes: true,
}

/** HST is charged only once a registration number is saved. */
export const hstEnabled = (s: Pick<BillingSettings, 'hstNumber'>) => !!s.hstNumber?.trim()

/** Canadian GST/HST numbers look like 123456789 RT0001. */
export const HST_NUMBER = /^\d{9}\s?RT\d{4}$/i

export const FUNCTIONS_REGION = 'us-central1'

/**
 * Region for the Firestore triggers. It must match the Firestore database location: us-central1 works for
 * the default "nam5" (US multi-region). If the database is elsewhere (e.g. northamerica-northeast1),
 * change this to that location before deploying; the deploy fails with a clear error if it's wrong.
 */
export const TRIGGER_REGION = 'us-central1'
