import type {
  AmazonOrder,
  AmazonMatchResult,
  ConfidenceBreakdown as AmazonConfidenceBreakdown,
  KlarnaConfidenceBreakdown,
  KlarnaMatchResult,
  KlarnaOrder,
  KlarnaRelatedPayment,
  PayPalConfidenceBreakdown,
  PayPalMatchResult,
  PayPalTransaction,
} from '../types/app';
import type { FireflyTransactionSplit } from '../types/firefly';

export type ExtenderMatchMethod = 'automatic' | 'manual';

export const MANUAL_MATCH_CONFIDENCE = 1;

const AMAZON_MAX_ITEM_LENGTH = 50;
const PAYPAL_MAX_DESC_LENGTH = 50;
const KLARNA_MAX_ITEM_LENGTH = 50;
// Firefly III accepts 1000 characters
const KLARNA_MAX_DESCRIPTION_LENGTH = 1000;

export function getAmazonOrderIdentity(order: AmazonOrder): string {
  return order.orderId;
}

export function getPayPalTransactionIdentity(transaction: PayPalTransaction): string {
  if (transaction.transactionCode) {
    return transaction.transactionCode;
  }

  return [
    transaction.date,
    transaction.time,
    transaction.name,
    transaction.type,
    transaction.gross.toFixed(2),
    transaction.currency,
    transaction.bankReference,
  ].join('::');
}

export function buildAmazonSuggestedDetails(orders: AmazonOrder[]): {
  description: string;
  notes: string;
} {
  const details = orders.map(buildAmazonOrderDetails);

  return {
    description: `Amazon ${details.map(({ description }) => description).join(' | ')}`,
    notes: details.map(({ notes }) => notes).join('\n\n'),
  };
}

function buildAmazonOrderDetails(order: AmazonOrder): { description: string; notes: string } {
  const fullItemsList = order.items.map((item) => {
    if (item.quantity > 1) {
      return `${item.quantity}x ${item.title}`;
    }
    return item.title;
  });

  const shortItemsList = order.items.map((item) => {
    let title = item.title;
    if (title.length > AMAZON_MAX_ITEM_LENGTH) {
      title = title.substring(0, AMAZON_MAX_ITEM_LENGTH - 3) + '...';
    }
    if (item.quantity > 1) {
      return `${item.quantity}x ${title}`;
    }
    return title;
  });

  return {
    description: `${order.orderId}: ${shortItemsList.join(', ')}`,
    notes: `Amazon Order ${order.orderId}\n\nItems:\n${fullItemsList.map((item) => `• ${item}`).join('\n')}`,
  };
}

export function buildPayPalSuggestedDetails(transactions: PayPalTransaction[]): {
  description: string;
  notes: string;
} {
  const details = transactions.map(buildPayPalTransactionDetails);

  return {
    description: details.map(({ description }) => description).join(' | '),
    notes: details.map(({ notes }) => notes).join('\n\n'),
  };
}

function buildPayPalTransactionDetails(transaction: PayPalTransaction): {
  description: string;
  notes: string;
} {
  const payerName = transaction.name || 'PayPal';
  let shortDescription = payerName;
  if (transaction.itemDescription) {
    const itemDescription =
      transaction.itemDescription.length > PAYPAL_MAX_DESC_LENGTH
        ? transaction.itemDescription.substring(0, PAYPAL_MAX_DESC_LENGTH - 3) + '...'
        : transaction.itemDescription;
    shortDescription = `${payerName}: ${itemDescription}`;
  }

  if (shortDescription.length > 100) {
    shortDescription = shortDescription.substring(0, 97) + '...';
  }

  const noteParts: string[] = [];
  noteParts.push(`PayPal Transaction: ${transaction.transactionCode}`);
  noteParts.push(`Date: ${transaction.date} ${transaction.time}`);
  noteParts.push(`Type: ${transaction.type}`);
  noteParts.push(`Name: ${transaction.name}`);

  if (transaction.recipientEmail) {
    noteParts.push(`Recipient: ${transaction.recipientEmail}`);
  }

  if (transaction.itemDescription) {
    noteParts.push(`\nItem: ${transaction.itemDescription}`);
  }

  if (transaction.quantity && transaction.quantity > 0) {
    noteParts.push(`Quantity: ${transaction.quantity}`);
  }

  noteParts.push(`\nGross: ${transaction.gross.toFixed(2)} ${transaction.currency}`);
  if (transaction.fee !== 0) {
    noteParts.push(`Fee: ${transaction.fee.toFixed(2)} ${transaction.currency}`);
  }
  noteParts.push(`Net: ${transaction.net.toFixed(2)} ${transaction.currency}`);

  if (transaction.subject) {
    noteParts.push(`\nSubject: ${transaction.subject}`);
  }

  if (transaction.note) {
    noteParts.push(`Note: ${transaction.note}`);
  }

  if (transaction.invoiceNumber) {
    noteParts.push(`Invoice: ${transaction.invoiceNumber}`);
  }

  if (transaction.orderNumber) {
    noteParts.push(`Order: ${transaction.orderNumber}`);
  }

  return {
    description: shortDescription,
    notes: noteParts.join('\n'),
  };
}

interface CreateAmazonMatchResultArgs {
  transactionId: string;
  transaction: FireflyTransactionSplit;
  matchedOrders: AmazonOrder[];
  matchConfidence?: number;
  confidenceBreakdown?: AmazonConfidenceBreakdown;
  matchMethod?: ExtenderMatchMethod;
}

export function createAmazonMatchResult({
  transactionId,
  transaction,
  matchedOrders,
  matchConfidence = 0,
  confidenceBreakdown,
  matchMethod = 'automatic',
}: CreateAmazonMatchResultArgs): AmazonMatchResult {
  const suggested = matchedOrders.length
    ? buildAmazonSuggestedDetails(matchedOrders)
    : { description: transaction.description, notes: '' };

  return {
    transactionId,
    transaction,
    matchedOrders,
    matchConfidence,
    confidenceBreakdown,
    suggestedDescription: suggested.description,
    suggestedNotes: suggested.notes,
    matchMethod,
  };
}

export function createAmazonUnmatchedResult(args: {
  transactionId: string;
  transaction: FireflyTransactionSplit;
}): AmazonMatchResult {
  return createAmazonMatchResult({
    ...args,
    matchedOrders: [],
    matchConfidence: 0,
    confidenceBreakdown: undefined,
    matchMethod: 'automatic',
  });
}

interface CreatePayPalMatchResultArgs {
  transactionId: string;
  transaction: FireflyTransactionSplit;
  matchedPayPalTransactions: PayPalTransaction[];
  matchConfidence?: number;
  confidenceBreakdown?: PayPalConfidenceBreakdown;
  matchMethod?: ExtenderMatchMethod;
}

export function createPayPalMatchResult({
  transactionId,
  transaction,
  matchedPayPalTransactions,
  matchConfidence = 0,
  confidenceBreakdown,
  matchMethod = 'automatic',
}: CreatePayPalMatchResultArgs): PayPalMatchResult {
  const suggested = matchedPayPalTransactions.length
    ? buildPayPalSuggestedDetails(matchedPayPalTransactions)
    : { description: transaction.description, notes: '' };

  return {
    transactionId,
    transaction,
    matchedPayPalTransactions,
    matchConfidence,
    confidenceBreakdown,
    suggestedDescription: suggested.description,
    suggestedNotes: suggested.notes,
    matchMethod,
  };
}

export function createPayPalUnmatchedResult(args: {
  transactionId: string;
  transaction: FireflyTransactionSplit;
}): PayPalMatchResult {
  return createPayPalMatchResult({
    ...args,
    matchedPayPalTransactions: [],
    matchConfidence: 0,
    confidenceBreakdown: undefined,
    matchMethod: 'automatic',
  });
}

export function getKlarnaOrderIdentity(order: KlarnaOrder): string {
  return order.id;
}

const truncate = (text: string, length: number): string =>
  text.length > length ? `${text.substring(0, length - 3)}...` : text;

export function buildKlarnaSuggestedDetails(
  orders: KlarnaOrder[],
  transaction: FireflyTransactionSplit
): { description: string; notes: string } {
  const booked = Math.abs(parseFloat(transaction.amount));
  const isSame = (a: number, b: number) => Math.abs(a - b) < 0.005;
  const isLateFee = orders.length === 1 && isSame(booked, orders[0].fees ?? 0);
  const prefix = transaction.type === 'deposit' ? 'Refund ' : isLateFee ? 'Late fee ' : '';

  const description = orders
    .map((order) => {
      // Name what was kept, unless everything went back
      const kept = order.items.filter((item) => !item.returned);
      const items = (kept.length > 0 ? kept : order.items).map(({ title }) =>
        truncate(title, KLARNA_MAX_ITEM_LENGTH)
      );
      return items.length ? `${order.merchant}: ${items.join(', ')}` : order.merchant;
    })
    .join(' | ');
  const notes = orders.map(buildKlarnaOrderNotes);

  const isExpected =
    orders.length === 1
      ? orders[0].amountsDue.some((amount) => isSame(booked, amount))
      : isSame(
          booked,
          orders.reduce((sum, order) => sum + order.total, 0)
        );
  if (!isExpected) {
    notes.push(
      `Booked amount: ${booked.toFixed(2)} ${transaction.currency_code} (differs from the amount due)`
    );
  }

  return {
    description: truncate(`${prefix}${description}`, KLARNA_MAX_DESCRIPTION_LENGTH),
    notes: notes.join('\n\n'),
  };
}

function buildKlarnaOrderNotes(order: KlarnaOrder): string {
  const money = (amount: number) => `${amount.toFixed(2)} ${order.currency}`;
  const lines = [`Klarna Payment: ${order.id}`, `Shop: ${order.merchant}`];

  if (order.orderDate) lines.push(`Order date: ${order.orderDate}`);
  if (order.merchantOrderReference) lines.push(`Shop order: ${order.merchantOrderReference}`);
  if (order.klarnaOrderReference && order.klarnaOrderReference !== order.id) {
    lines.push(`Klarna order: ${order.klarnaOrderReference}`);
  }
  if (order.items.length > 0) {
    lines.push('', 'Items:');
    lines.push(
      ...order.items.map(
        ({ title, amount, returned }) =>
          `• ${title} (${money(amount)}${returned ? ', returned' : ''})`
      )
    );
  }
  lines.push('');
  if (order.shipping) lines.push(`Shipping: ${money(order.shipping)}`);
  if (order.discount) lines.push(`Discount: ${money(order.discount)}`);
  if (order.returns) lines.push(`Returns: ${money(order.returns)}`);
  if (order.fees) lines.push(`Late fees: ${money(order.fees)}`);
  lines.push(`Total: ${money(order.total)}`);
  if (order.payments && order.payments.length > 1) {
    lines.push('', 'Instalments:');
    lines.push(
      ...order.payments.map(
        ({ date, amount, paid }) => `• ${date}: ${money(amount)}${paid ? '' : ' (open)'}`
      )
    );
  }

  return lines.join('\n');
}

interface CreateKlarnaMatchResultArgs {
  transactionId: string;
  transaction: FireflyTransactionSplit;
  matchedOrders: KlarnaOrder[];
  matchConfidence?: number;
  confidenceBreakdown?: KlarnaConfidenceBreakdown;
  relatedPayments?: KlarnaRelatedPayment[];
  matchMethod?: ExtenderMatchMethod;
}

export function createKlarnaMatchResult({
  transactionId,
  transaction,
  matchedOrders,
  matchConfidence = 0,
  confidenceBreakdown,
  relatedPayments = [],
  matchMethod = 'automatic',
}: CreateKlarnaMatchResultArgs): KlarnaMatchResult {
  const suggested = matchedOrders.length
    ? buildKlarnaSuggestedDetails(matchedOrders, transaction)
    : { description: transaction.description, notes: '' };

  return {
    transactionId,
    transaction,
    matchedOrders,
    matchConfidence,
    confidenceBreakdown,
    relatedPayments,
    suggestedDescription: suggested.description,
    suggestedNotes: suggested.notes,
    matchMethod,
  };
}
