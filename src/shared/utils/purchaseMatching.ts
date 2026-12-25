import type { FireflyTransactionSplit } from '../types/firefly.js';
import type {
  Purchase,
  PurchaseConfidenceBreakdown,
  PurchaseItem,
  PurchaseMatchResult,
  RelatedPayment,
} from '../types/purchases.js';

const MAX_ITEM_LENGTH = 50;
// Firefly III accepts 1000 characters
const MAX_DESCRIPTION_LENGTH = 1000;

export const getPurchaseIdentity = ({ provider, id }: Purchase): string => `${provider}:${id}`;

const truncate = (text: string, length: number): string =>
  text.length > length ? `${text.substring(0, length - 3)}...` : text;

const describeItem = ({ name, quantity = 1 }: PurchaseItem, maxLength = Infinity): string =>
  `${quantity > 1 ? `${quantity} x ` : ''}${truncate(name, maxLength)}`;

const isSameAmount = (a: number, b: number): boolean => Math.abs(Math.abs(a) - Math.abs(b)) < 0.005;

function describePurchase(purchase: Purchase): string {
  // Name what was kept, unless everything went back
  const { merchant, provider, items = [] } = purchase;
  const kept = items.filter((item) => !item.returned);
  const names = (kept.length > 0 ? kept : items).map((item) => describeItem(item, MAX_ITEM_LENGTH));
  return [merchant || provider, names.join(', ')].filter(Boolean).join(': ');
}

function buildPurchaseNotes(purchase: Purchase): string {
  const { provider, id, merchant, date, currency, items = [], payments = [] } = purchase;
  const money = (amount: number, unit = currency) => `${amount.toFixed(2)} ${unit}`;
  const lines = [`${provider} payment: ${id}`];

  if (merchant) lines.push(`Shop: ${merchant}`);
  if (date) lines.push(`Date: ${date}`);
  lines.push(...(purchase.details ?? []).map(({ label, value }) => `${label}: ${value}`));

  if (items.length > 0) {
    lines.push('', 'Items:');
    for (const item of items) {
      const facts = [
        item.amount !== undefined && money(item.amount),
        item.returned && 'returned',
      ].filter(Boolean);
      lines.push(`• ${describeItem(item)}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}`);
    }
  }

  lines.push('');
  if (purchase.shipping) lines.push(`Shipping: ${money(purchase.shipping)}`);
  if (purchase.discount) lines.push(`Discount: ${money(purchase.discount)}`);
  if (purchase.returns) lines.push(`Returns: ${money(purchase.returns)}`);
  lines.push(`Total: ${money(purchase.total)}`);

  if (payments.length > 1) {
    lines.push('', 'Payments:');
    lines.push(
      ...payments.map(
        (payment) =>
          `• ${payment.date}: ${money(payment.amount, payment.currency)}${payment.open ? ' (open)' : ''}`
      )
    );
  }
  return lines.join('\n');
}

export function buildPurchaseDetails(
  purchases: Purchase[],
  transaction: FireflyTransactionSplit
): { description: string; notes: string } {
  const booked = Math.abs(parseFloat(transaction.amount));
  const isRefund = transaction.type === 'deposit' && purchases.every(({ total }) => total > 0);
  const description = purchases.map(describePurchase).join(' | ');
  const notes = purchases.map(buildPurchaseNotes);

  const expected =
    purchases.length === 1
      ? [purchases[0].total, ...(purchases[0].payments ?? []).map(({ amount }) => amount)]
      : [purchases.reduce((sum, { total }) => sum + total, 0)];
  const inOneCurrency = purchases.every(({ currency }) => currency === transaction.currency_code);
  if (inOneCurrency && !expected.some((amount) => isSameAmount(amount, booked))) {
    notes.push(
      `Booked amount: ${booked.toFixed(2)} ${transaction.currency_code} (differs from the purchase)`
    );
  }

  return {
    description: truncate(`${isRefund ? 'Refund ' : ''}${description}`, MAX_DESCRIPTION_LENGTH),
    notes: notes.join('\n\n'),
  };
}

interface CreatePurchaseMatchResultArgs {
  transactionId: string;
  transaction: FireflyTransactionSplit;
  matchedPurchases: Purchase[];
  matchConfidence?: number;
  confidenceBreakdown?: PurchaseConfidenceBreakdown;
  relatedPayments?: RelatedPayment[];
  matchMethod?: 'automatic' | 'manual';
}

export function createPurchaseMatchResult({
  transactionId,
  transaction,
  matchedPurchases,
  matchConfidence = 0,
  confidenceBreakdown,
  relatedPayments = [],
  matchMethod = 'automatic',
}: CreatePurchaseMatchResultArgs): PurchaseMatchResult {
  const suggested = matchedPurchases.length
    ? buildPurchaseDetails(matchedPurchases, transaction)
    : { description: transaction.description, notes: '' };

  return {
    transactionId,
    transaction,
    matchedPurchases,
    matchConfidence,
    confidenceBreakdown,
    relatedPayments,
    suggestedDescription: suggested.description,
    suggestedNotes: suggested.notes,
    matchMethod,
  };
}
