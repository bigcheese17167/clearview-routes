/** Today's date as yyyy-mm-dd in Windsor's time zone. */
export function todayLocal(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(now)
}
