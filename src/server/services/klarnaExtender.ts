import { FireflyApiClient } from '../clients/firefly.js';
import { createLogger } from '../utils/logger.js';
import { daysBetween, getSignedCents, toCents } from '../utils/matching.js';
import { appendNotes } from '../utils/notes.js';
import type { FireflyTransaction, FireflyTransactionSplit } from '../../shared/types/firefly.js';
import type {
  BulkUpdateProgress,
  BulkUpdateResult,
  KlarnaConfidenceBreakdown,
  KlarnaMatchResult,
  KlarnaOrder,
  KlarnaPayment,
  KlarnaRelatedPayment,
} from '../../shared/types/app.js';
import { createKlarnaMatchResult } from '../../shared/utils/extenderMatching.js';
import { mentionsPayee } from './paypalPayments.js';

const logger = createLogger('KlarnaExtender');

// Tag applied to transactions processed by the Klarna Extender
export const KLARNA_EXTENDER_TAG = 'Toolbox for FFIII: Klarna Extender';

export interface StreamEvent<T = unknown> {
  type: 'progress' | 'result' | 'error' | 'complete';
  data: T;
}

interface KlarnaMatch {
  order: KlarnaOrder;
  breakdown: KlarnaConfidenceBreakdown;
}

const PAYMENT_REFERENCE = /(?<!\d)\d{13}(?!\d)/g;

const sumBreakdown = (breakdown: KlarnaConfidenceBreakdown): number =>
  Math.min(
    Object.values(breakdown).reduce((sum, value) => sum + value, 0),
    1
  );

const getSplit = (transaction: FireflyTransaction): FireflyTransactionSplit =>
  transaction.attributes.transactions[0];

/** Payment references in the texts that banks and importers use for the remittance information */
function getReferences(split: FireflyTransactionSplit): string[] {
  return [split.description, split.notes, split.internal_reference].flatMap(
    (text) => text?.match(PAYMENT_REFERENCE) ?? []
  );
}

export class KlarnaExtender {
  // Klarna allows 30 days, which can be extended, and reminders follow after that
  private static readonly PAYMENT_MAX_DAYS = 90;
  private static readonly REFUND_MAX_DAYS = 90;
  // Klarna lists a bank transfer up to 11 days after the bank has booked it
  private static readonly LISTED_PAYMENT_MAX_DAYS = 14;

  private fireflyApi: FireflyApiClient;
  private orders: KlarnaOrder[] = [];

  constructor(fireflyApi: FireflyApiClient) {
    this.fireflyApi = fireflyApi;
  }

  loadOrders(orders: KlarnaOrder[]): void {
    this.orders = orders;
  }

  getLoadedOrders(): KlarnaOrder[] {
    return this.orders;
  }

  clearOrders(): void {
    this.orders = [];
  }

  /**
   * Find payments to Klarna and refunds from Klarna in Firefly
   */
  async findKlarnaTransactions(
    startDate?: string,
    endDate?: string
  ): Promise<FireflyTransaction[]> {
    const transactions = await this.fireflyApi.getAllTransactions(startDate, endDate);
    logger.info(`Fetched ${transactions.length} total transactions`);

    return transactions.filter((transaction) => {
      const split = getSplit(transaction);
      if (!split || (split.type !== 'withdrawal' && split.type !== 'deposit')) return false;

      // Only the other side counts: the user may have an own savings account at Klarna
      const counterparty = split.type === 'withdrawal' ? split.destination_name : split.source_name;
      return (
        /klarna/i.test(`${split.description} ${counterparty ?? ''}`) ||
        (split.type === 'withdrawal' && this.findByReference(split) !== undefined)
      );
    });
  }

  isProcessed(transaction: FireflyTransaction): boolean {
    return !!getSplit(transaction)?.tags?.includes(KLARNA_EXTENDER_TAG);
  }

  /**
   * Streaming version for matching Klarna orders
   */
  async *streamMatchTransactions(
    startDate?: string,
    endDate?: string,
    excludeProcessed: boolean = true
  ): AsyncGenerator<StreamEvent> {
    if (this.orders.length === 0) {
      logger.warn('Attempted to match without loaded Klarna orders');
      throw new Error('No Klarna orders loaded. Please upload Klarna emails or an export first.');
    }

    yield {
      type: 'progress',
      data: { current: 0, total: 0, message: 'Finding Klarna transactions...' },
    };

    // Processed transactions still show which orders have been paid
    const all = await this.findKlarnaTransactions(startDate, endDate);
    const matches = this.findMatches(all);
    const transactions = excludeProcessed ? all.filter((t) => !this.isProcessed(t)) : all;
    const total = transactions.length;

    yield {
      type: 'progress',
      data: {
        current: total,
        total,
        message: `Matched ${total} transactions with ${this.orders.length} Klarna orders`,
      },
    };

    for (const transaction of transactions) {
      const match = matches.get(transaction);
      const result: KlarnaMatchResult = createKlarnaMatchResult({
        transactionId: transaction.id,
        transaction: getSplit(transaction),
        matchedOrders: match ? [match.order] : [],
        matchConfidence: match && sumBreakdown(match.breakdown),
        confidenceBreakdown: match?.breakdown,
        relatedPayments: this.findRelatedPayments(transaction, all),
        matchMethod: 'automatic',
      });
      yield { type: 'result', data: result };
    }

    yield { type: 'complete', data: { total } };
  }

  /**
   * Match Klarna orders with Firefly transactions
   */
  async matchTransactions(
    startDate?: string,
    endDate?: string,
    excludeProcessed: boolean = true
  ): Promise<KlarnaMatchResult[]> {
    const results: KlarnaMatchResult[] = [];
    for await (const event of this.streamMatchTransactions(startDate, endDate, excludeProcessed)) {
      if (event.type === 'result') results.push(event.data as KlarnaMatchResult);
    }
    return results.sort((a, b) => b.matchConfidence - a.matchConfidence);
  }

  private findMatches(transactions: FireflyTransaction[]): Map<FireflyTransaction, KlarnaMatch> {
    const matches = new Map<FireflyTransaction, KlarnaMatch>();
    const withdrawals = transactions.filter((t) => getSplit(t).type === 'withdrawal');

    // One order can have several payments, such as partial payments and late fees
    for (const transaction of withdrawals) {
      const split = getSplit(transaction);
      const order = this.findByReference(split);
      if (!order) continue;
      const sameAmount = this.hasAmountDue(split, order);
      matches.set(transaction, {
        order,
        breakdown: {
          referenceMatch: 0.9,
          amountMatch: sameAmount ? 0.1 : 0,
          dateProximity: 0,
          nameMatch: 0,
        },
      });
    }

    this.matchByAmount(withdrawals, matches);
    this.matchRefunds(transactions, matches);
    return matches;
  }

  private findByReference(split: FireflyTransactionSplit): KlarnaOrder | undefined {
    const references = getReferences(split);
    return this.orders.find(({ reference }) => reference && references.includes(reference));
  }

  private hasAmountDue(split: FireflyTransactionSplit, order: KlarnaOrder): boolean {
    return (
      split.currency_code === order.currency &&
      order.amountsDue.some((amount) => getSignedCents(split) === toCents(amount))
    );
  }

  /**
   * Direct debits and card payments have no reference. They are matched only if transaction and
   * payment clearly belong together, in both directions.
   */
  private matchByAmount(
    withdrawals: FireflyTransaction[],
    matches: Map<FireflyTransaction, KlarnaMatch>
  ): void {
    const paid = new Set([...matches.values()].map(({ order }) => order));
    const candidates: Array<
      KlarnaMatch & { transaction: FireflyTransaction; payment: KlarnaOrder | KlarnaPayment }
    > = [];

    for (const transaction of withdrawals) {
      const split = getSplit(transaction);
      if (matches.has(transaction) || getReferences(split).length > 0) continue;

      for (const order of this.orders) {
        if (paid.has(order)) continue;
        const payments = order.payments?.filter((payment) => payment.paid) ?? [order];
        for (const payment of payments) {
          const breakdown =
            'paid' in payment
              ? this.scorePayment(split, order, payment)
              : this.scoreAmountDue(split, order);
          if (breakdown) candidates.push({ transaction, order, payment, breakdown });
        }
      }
    }

    for (const { transaction, order, payment, breakdown } of candidates) {
      const isOnlyOption =
        candidates.filter((other) => other.transaction === transaction || other.payment === payment)
          .length === 1;
      if (isOnlyOption) matches.set(transaction, { order, breakdown });
    }
  }

  /** Compare with a payment listed on the Klarna website, whose date is known */
  private scorePayment(
    split: FireflyTransactionSplit,
    order: KlarnaOrder,
    payment: KlarnaPayment
  ): KlarnaConfidenceBreakdown | null {
    if (split.currency_code !== order.currency) return null;
    if (getSignedCents(split) !== toCents(payment.amount)) return null;
    return this.scoreDateAndShop(
      split,
      order,
      Math.abs(daysBetween(payment.date, split.date)),
      KlarnaExtender.LISTED_PAYMENT_MAX_DAYS
    );
  }

  /** Compare with an email, which only tells when the order was placed */
  private scoreAmountDue(
    split: FireflyTransactionSplit,
    order: KlarnaOrder
  ): KlarnaConfidenceBreakdown | null {
    const orderDate = order.orderDate ?? order.updatedAt;
    if (!orderDate || !this.hasAmountDue(split, order)) return null;
    return this.scoreDateAndShop(
      split,
      order,
      daysBetween(orderDate, split.date),
      KlarnaExtender.PAYMENT_MAX_DAYS
    );
  }

  private scoreDateAndShop(
    split: FireflyTransactionSplit,
    order: KlarnaOrder,
    days: number,
    maxDays: number
  ): KlarnaConfidenceBreakdown | null {
    if (days < 0 || days > maxDays) return null;

    // If the bank text names a shop, it has to be the shop of the order
    const text = [split.description, split.destination_name].filter(Boolean).join(' ');
    const namesShop = /purchase at|klarna\s*\*/i.test(text);
    const hasName = mentionsPayee(text, order.merchant);
    if (namesShop && !hasName) return null;

    return {
      referenceMatch: 0,
      amountMatch: 0.5,
      dateProximity: 0.1 * (1 - days / (maxDays + 1)),
      nameMatch: hasName ? 0.4 : 0,
    };
  }

  /**
   * Refunds name neither shop nor reference, so look for an earlier payment of the same amount.
   */
  private matchRefunds(
    transactions: FireflyTransaction[],
    matches: Map<FireflyTransaction, KlarnaMatch>
  ): void {
    const withdrawals = transactions.filter((t) => getSplit(t).type === 'withdrawal');

    for (const refund of transactions) {
      const split = getSplit(refund);
      if (split.type !== 'deposit') continue;

      const payments = withdrawals.filter((payment) => {
        const paymentSplit = getSplit(payment);
        const days = daysBetween(paymentSplit.date, split.date);
        return (
          days >= 0 &&
          days <= KlarnaExtender.REFUND_MAX_DAYS &&
          paymentSplit.currency_code === split.currency_code &&
          getSignedCents(paymentSplit) === -getSignedCents(split)
        );
      });

      // An unknown payment of the same amount could just as well be the refunded one
      const orders = new Set(payments.map((payment) => matches.get(payment)?.order));
      const [order] = orders;
      if (orders.size !== 1 || !order) continue;

      const days = Math.min(...payments.map((p) => daysBetween(getSplit(p).date, split.date)));
      matches.set(refund, {
        order,
        breakdown: {
          referenceMatch: 0,
          amountMatch: 0.5,
          dateProximity: 0.1 * (1 - days / (KlarnaExtender.REFUND_MAX_DAYS + 1)),
          nameMatch: 0,
        },
      });
    }
  }

  /** Other payments with the same reference: fees, partial payments or accidental double payments */
  private findRelatedPayments(
    transaction: FireflyTransaction,
    all: FireflyTransaction[]
  ): KlarnaRelatedPayment[] {
    const split = getSplit(transaction);
    if (split.type !== 'withdrawal') return [];
    const references = getReferences(split);

    return all
      .filter(
        (other) =>
          other !== transaction &&
          getSplit(other).type === 'withdrawal' &&
          getReferences(getSplit(other)).some((reference) => references.includes(reference))
      )
      .map((other) => ({
        transactionId: other.id,
        date: getSplit(other).date,
        amount: parseFloat(getSplit(other).amount),
        currency: getSplit(other).currency_code,
      }));
  }

  /**
   * Apply matched descriptions and notes to transactions
   */
  async applyDescriptions(
    matches: Array<{
      transactionId: string;
      journalId: string;
      newDescription: string;
      newNotes?: string;
    }>,
    onProgress?: BulkUpdateProgress
  ): Promise<BulkUpdateResult> {
    const result: BulkUpdateResult = { successful: [], failed: [] };

    for (const match of matches) {
      try {
        const current = await this.fireflyApi.getTransaction(match.transactionId);
        const split = current.attributes.transactions.find(
          (t) => t.transaction_journal_id === match.journalId
        );
        if (!split) throw new Error('Transaction split not found');

        // The new description replaces the reference, which later runs still need
        const lostReferences = getReferences({
          ...split,
          notes: null,
          internal_reference: null,
        }).filter((reference) => !match.newNotes?.includes(reference));
        const newNotes = [
          match.newNotes,
          ...lostReferences.map((reference) => `Payment reference: ${reference}`),
        ]
          .filter(Boolean)
          .join('\n');

        await this.fireflyApi.updateTransaction(match.transactionId, match.journalId, {
          description: match.newDescription,
          tags: [...new Set([...(split.tags ?? []), KLARNA_EXTENDER_TAG])],
          ...(newNotes && { notes: appendNotes(split.notes, newNotes) }),
        });
        result.successful.push(match.transactionId);
      } catch (error) {
        result.failed.push({
          transactionId: match.transactionId,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
      onProgress?.(result.successful.length + result.failed.length);
    }

    return result;
  }
}
