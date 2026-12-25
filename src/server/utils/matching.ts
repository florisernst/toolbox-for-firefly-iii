import type { FireflyTransactionSplit } from '../../shared/types/firefly.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Amounts are compared in cents to avoid floating point noise. */
export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

/** Signed amount of a Firefly III transaction: positive for spending, negative for refunds. */
export function getSignedCents(split: FireflyTransactionSplit): number {
  const cents = Math.abs(toCents(parseFloat(split.amount)));
  return split.type === 'deposit' ? -cents : cents;
}

/** Days from one calendar day to another, ignoring time of day and time zone. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / DAY_MS);
}
