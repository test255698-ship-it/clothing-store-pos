/**
 * Money is ALWAYS stored and calculated as an integer count of minor units
 * (e.g. agorot for ILS: 100 minor = 1 shekel). Floats never touch money.
 * Conversion to major units happens only at display/input edges.
 */

export function toMinor(major: number): number {
  if (!Number.isFinite(major)) throw new Error('Invalid amount');
  return Math.round(major * 100);
}

export function toMajor(minor: number): number {
  assertMinor(minor);
  return minor / 100;
}

export function assertMinor(minor: number): void {
  if (!Number.isInteger(minor)) {
    throw new Error(`Amount must be integer minor units, got: ${minor}`);
  }
}

export function formatMoney(minor: number, currency = 'ILS', locale = 'ar-PS'): string {
  assertMinor(minor);
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(minor === 0 ? 0 : minor / 100);
}

/** Percentage of an amount, rounded half-up to the nearest minor unit. */
export function percentOf(minor: number, percent: number): number {
  assertMinor(minor);
  return Math.round((minor * percent) / 100);
}
