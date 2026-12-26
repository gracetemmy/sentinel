/**
 * Money arithmetic in integer minor units (cents for USD, MIST for SUI).
 *
 * Amounts are displayed and stored as decimal values with at most the
 * currency's number of decimals, but every comparison and sum the policy
 * engine performs goes through these helpers, so binary floating-point
 * never decides whether a request fits a budget.
 */

const DECIMALS: Record<string, number> = { SUI: 9, JPY: 0, KRW: 0 };

export function currencyDecimals(currency: string): number {
  return DECIMALS[currency] ?? 2;
}

/** Decimal amount → integer minor units. */
export function toMinor(amount: number, currency: string): number {
  return Math.round(amount * 10 ** currencyDecimals(currency));
}

/** Integer minor units → decimal amount, rounded to the currency's precision. */
export function fromMinor(minor: number, currency: string): number {
  const d = currencyDecimals(currency);
  return Number((minor / 10 ** d).toFixed(d));
}

/** True when the amount is finite and has no more decimals than the currency allows. */
export function isExactAmount(amount: number, currency: string): boolean {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return false;
  const scaled = amount * 10 ** currencyDecimals(currency);
  return Number.isSafeInteger(Math.round(scaled)) && Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

export function addMoney(a: number, b: number, currency: string): number {
  return fromMinor(toMinor(a, currency) + toMinor(b, currency), currency);
}

export function subMoney(a: number, b: number, currency: string): number {
  return fromMinor(Math.max(0, toMinor(a, currency) - toMinor(b, currency)), currency);
}
