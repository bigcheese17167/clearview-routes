import type { BillingSettings } from './billingTypes'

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
  holdOverdueAutomatically: false,
}

/** HST is charged only once a registration number is saved. */
export const hstEnabled = (s: Pick<BillingSettings, 'hstNumber'>) => !!s.hstNumber?.trim()

/** Canadian GST/HST numbers look like 123456789 RT0001. */
export const HST_NUMBER = /^\d{9}\s?RT\d{4}$/i

export const FUNCTIONS_REGION = 'us-central1'
