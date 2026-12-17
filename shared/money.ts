// Money helpers for billing. Every amount is a whole number of cents (CAD),
// so sums and tax never pick up floating-point rounding errors.

export type Cents = number

export function assertCents(n: number, label = 'amount'): Cents {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} must be a whole number of cents, got ${n}`)
  return n
}

/** Parses what a person types ("50", "$1,234.5", "-10.00") into cents, without floating-point maths. */
export function toCents(input: string | number): Cents {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`Not an amount: ${input}`)
    return toCents(input.toFixed(2))
  }
  const s = input.trim().replace(/[$,\s]/g, '')
  const m = /^(-)?(\d*)(?:\.(\d{0,2}))?$/.exec(s)
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) throw new Error(`Not an amount: "${input}"`)
  const cents = Number(m[2] || '0') * 100 + Number((m[3] ?? '').padEnd(2, '0'))
  return assertCents(m[1] ? -cents : cents)
}

const cad = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' })

/** $1,234.56 in Canadian format. */
export const formatCAD = (cents: Cents) => cad.format(assertCents(cents) / 100)

/**
 * Rounds a / b to the nearest whole number, halves away from zero, using integers only.
 * Used for tax and pro-rata splits so 0.5 cent always rounds the same way.
 */
export function divRound(a: number, b: number): number {
  if (b === 0) throw new Error('Division by zero')
  const sign = Math.sign(a) * Math.sign(b)
  const x = Math.abs(a), y = Math.abs(b)
  return sign * Math.floor((2 * x + y) / (2 * y))
}

/** A percentage of an amount, rate in basis points (13% = 1300), rounded to the cent. */
export const percentOf = (cents: Cents, basisPoints: number) => divRound(assertCents(cents) * basisPoints, 10_000)

export const sum = (xs: Cents[]) => xs.reduce((a, b) => a + b, 0)
