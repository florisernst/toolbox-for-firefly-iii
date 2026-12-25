import type { AmazonOrder } from '../../shared/types/app.js';
import { toCents } from '../utils/matching.js';

/**
 * One payment as it appears on the bank or card statement. Amazon may combine
 * several orders into one charge, or split one order into several charges.
 */
export interface AmazonCharge {
  /** Calendar day of the charge (YYYY-MM-DD) */
  date: string;
  /** Positive for charges, negative for refunds */
  amountCents: number;
  orders: AmazonOrder[];
}

const sumCents = (orders: AmazonOrder[], amount: (order: AmazonOrder) => number): number =>
  orders.reduce((sum, order) => sum + toCents(amount(order)), 0);

/**
 * Build the list of statement charges from the payment transactions in the order export.
 *
 * The export attaches the full charge to every order it covers, so orders that share a date
 * and amount are one charge if their totals add up to it. Otherwise they merely happen to
 * cost the same and stay separate.
 */
export function buildAmazonCharges(orders: AmazonOrder[]): AmazonCharge[] {
  const groups = new Map<
    string,
    { date: string; amountCents: number; entries: Map<string, { order: AmazonOrder; n: number }> }
  >();

  for (const order of orders) {
    for (const transaction of order.transactions ?? []) {
      const amountCents = toCents(transaction.amount);
      if (amountCents === 0) continue;

      const key = `${transaction.date}|${amountCents}|${transaction.currency}`;
      const group = groups.get(key) ?? {
        date: transaction.date,
        amountCents,
        entries: new Map(),
      };
      const entry = group.entries.get(order.orderId) ?? { order, n: 0 };
      entry.n++;
      group.entries.set(order.orderId, entry);
      groups.set(key, group);
    }
  }

  const charges: AmazonCharge[] = [];
  for (const { date, amountCents, entries } of groups.values()) {
    const grouped = [...entries.values()];
    const groupedOrders = grouped.map(({ order }) => order);

    if (
      grouped.length > 1 &&
      (sumCents(groupedOrders, (order) => order.totalAmount) === amountCents ||
        sumCents(groupedOrders, (order) => order.chargedAmount ?? order.totalAmount) ===
          amountCents)
    ) {
      charges.push({ date, amountCents, orders: groupedOrders });
      continue;
    }

    for (const { order, n } of grouped) {
      // Paid from the gift card balance, so it never reaches the statement
      if (amountCents > 0 && toCents(order.giftCardAmount ?? 0) === amountCents) continue;

      // Equal entries on one order are separate charges, e.g. instalments
      for (let i = 0; i < n; i++) charges.push({ date, amountCents, orders: [order] });
    }
  }

  return charges;
}
