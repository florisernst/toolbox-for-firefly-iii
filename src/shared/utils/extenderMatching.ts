import type {
  AmazonOrder,
  AmazonMatchResult,
  ConfidenceBreakdown as AmazonConfidenceBreakdown,
} from '../types/app';
import type { FireflyTransactionSplit } from '../types/firefly';

export type ExtenderMatchMethod = 'automatic' | 'manual';

export const MANUAL_MATCH_CONFIDENCE = 1;

const AMAZON_MAX_ITEM_LENGTH = 50;

export function getAmazonOrderIdentity(order: AmazonOrder): string {
  return order.orderId;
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
