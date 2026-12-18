// Keys kept in Google Secret Manager. The deploy workflow copies them from the GitHub repository secrets
// of the same name (or stores "not-set" until they are added), so they never appear in the code.
import { defineSecret } from 'firebase-functions/params'

export const RESEND_API_KEY = defineSecret('RESEND_API_KEY')
export const RESEND_WEBHOOK_SECRET = defineSecret('RESEND_WEBHOOK_SECRET')

/** A secret's value, or '' while it is still the "not-set" placeholder. */
export function secretValue(s: { value: () => string }): string {
  let v = ''
  try { v = s.value().trim() } catch { v = '' }
  return v && v !== 'not-set' ? v : ''
}
