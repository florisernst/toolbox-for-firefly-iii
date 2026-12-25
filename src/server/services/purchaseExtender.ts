import { FireflyApiClient } from '../clients/firefly.js';
import { createLogger } from '../utils/logger.js';
import { daysBetween, getSignedCents, toCents } from '../utils/matching.js';
import { appendNotes } from '../utils/notes.js';
import { mentionsPayee } from '../utils/payee.js';
import type { BulkUpdateProgress, BulkUpdateResult } from '../../shared/types/app.js';
import type { FireflyTransaction, FireflyTransactionSplit } from '../../shared/types/firefly.js';
import type {
  Purchase,
  PurchaseConfidenceBreakdown,
  PurchaseMatchResult,
  PurchasePayment,
  PurchaseProvider,
  RelatedPayment,
} from '../../shared/types/purchases.js';
import { createPurchaseMatchResult } from '../../shared/utils/purchaseMatching.js';
import type { ParsedPurchases } from './purchaseFile.js';

const logger = createLogger('PurchaseExtender');

/** Tag for processed transactions. It is also known to searches and rules of the user. */
export const getProviderTag = (provider: string): string =>
  `Toolbox for FFIII: ${provider} Extender`;

export interface StreamEvent<T = unknown> {
  type: 'progress' | 'result' | 'error' | 'complete';
  data: T;
}

interface PurchaseMatch {
  purchase: Purchase;
  breakdown: PurchaseConfidenceBreakdown;
}

interface PaymentCandidate extends PurchaseMatch {
  transaction: FireflyTransaction;
  payment: PurchasePayment;
}

type Matches = Map<FireflyTransaction, PurchaseMatch>;

/** Days between the payment as listed by the provider and as booked by the bank */
const PAYMENT_WINDOW = {
  exact: { early: 1, late: 10 },
  approximate: { early: 14, late: 14 },
};
// About one day of date proximity
const AMBIGUOUS_PAYMENT_DELTA = 0.01;
const REFUND_MAX_DAYS = 90;
const UNLISTED_PAYMENT_MAX_DAYS = 3;

const sumBreakdown = (breakdown: PurchaseConfidenceBreakdown): number =>
  Math.min(
    Object.values(breakdown).reduce((sum, value) => sum + value, 0),
    1
  );

const getSplit = (transaction: FireflyTransaction): FireflyTransactionSplit =>
  transaction.attributes.transactions[0];

const isWithdrawal = (transaction: FireflyTransaction): boolean =>
  getSplit(transaction).type === 'withdrawal';

const proximity = (days: number, maxDays: number): number =>
  0.1 * (1 - Math.min(days, maxDays) / (maxDays + 1));

/** Matches the transactions of one provider with its purchases */
class ProviderMatcher {
  private readonly referencePattern?: RegExp;

  constructor(
    readonly provider: PurchaseProvider,
    private readonly purchases: Purchase[]
  ) {
    const { referencePattern } = provider;
    if (referencePattern) this.referencePattern = new RegExp(referencePattern, 'g');
  }

  isCandidate(split: FireflyTransactionSplit): boolean {
    // The user may have an own account at the provider, such as a savings account
    const isOutgoing = split.type === 'withdrawal';
    const accounts = this.provider.includeOwnAccount
      ? [split.source_name, split.destination_name]
      : [isOutgoing ? split.destination_name : split.source_name];
    const text = [split.description, ...accounts].join(' ').toLowerCase();
    return (
      this.provider.keywords.some((keyword) => text.includes(keyword.toLowerCase())) ||
      (isOutgoing && this.namesPurchase(split))
    );
  }

  findMatches(transactions: FireflyTransaction[]): Matches {
    const matches: Matches = new Map();
    const used = new Set<Purchase | PurchasePayment>();

    // One purchase can have several payments, such as partial payments
    for (const transaction of transactions) {
      const split = getSplit(transaction);
      const purchase = this.findByReference(split);
      if (!purchase) continue;
      const payment = this.findListedPayment(split, purchase, used);
      used.add(payment ?? purchase);
      const hasSameAmount = !!payment || this.hasTotal(split, purchase);
      matches.set(transaction, {
        purchase,
        breakdown: {
          referenceMatch: 0.9,
          amountMatch: hasSameAmount ? 0.1 : 0,
          dateProximity: 0,
          nameMatch: 0,
        },
      });
    }

    const ambiguous = this.matchPayments(transactions, matches, used);
    this.matchWithoutPayments(transactions, matches, used, ambiguous);
    if (!this.provider.listsRefunds) this.matchRefunds(transactions, matches);
    return matches;
  }

  /** Other payments with the same reference: partial payments or accidental double payments */
  findRelatedPayments(
    transaction: FireflyTransaction,
    all: FireflyTransaction[]
  ): RelatedPayment[] {
    if (!isWithdrawal(transaction)) return [];
    const references = this.getReferences(getSplit(transaction));
    if (references.size === 0) return [];

    return all
      .filter((other) => other !== transaction && isWithdrawal(other))
      .map((other) => ({ id: other.id, split: getSplit(other) }))
      .filter(({ split }) => [...this.getReferences(split)].some((ref) => references.has(ref)))
      .map(({ id, split }) => ({
        transactionId: id,
        date: split.date,
        amount: parseFloat(split.amount),
        currency: split.currency_code,
      }));
  }

  /** References in the texts that banks and importers use for the remittance information */
  getReferences(split: Partial<FireflyTransactionSplit>): Set<string> {
    const text = [split.description, split.notes, split.internal_reference]
      .filter(Boolean)
      .join('\n');
    const known = this.purchases
      .flatMap(({ references = [] }) => references)
      .filter((reference) => containsReference(text, reference));
    return new Set([
      ...known,
      ...(this.referencePattern ? (text.match(this.referencePattern) ?? []) : []),
    ]);
  }

  /**
   * Whether a transaction belongs to the provider although the bank does not name it. References in
   * the notes only count if they have a fixed form: otherwise they were probably added later, and
   * the transaction needs no more details.
   */
  private namesPurchase(split: FireflyTransactionSplit): boolean {
    const texts = this.referencePattern ? split : { description: split.description };
    return this.findByReference(texts) !== undefined;
  }

  private findByReference(split: Partial<FireflyTransactionSplit>): Purchase | undefined {
    const found = this.getReferences(split);
    if (found.size === 0) return undefined;
    return this.purchases.find(({ references = [] }) => references.some((ref) => found.has(ref)));
  }

  private isPayment(
    split: FireflyTransactionSplit,
    { amount, currency }: Pick<PurchasePayment, 'amount' | 'currency'>,
    purchase: Purchase
  ): boolean {
    return (
      split.currency_code === (currency ?? purchase.currency) &&
      getSignedCents(split) === toCents(amount)
    );
  }

  private hasTotal(split: FireflyTransactionSplit, purchase: Purchase): boolean {
    return this.isPayment(split, { amount: purchase.total }, purchase);
  }

  private findListedPayment(
    split: FireflyTransactionSplit,
    purchase: Purchase,
    used: Set<Purchase | PurchasePayment>
  ): PurchasePayment | undefined {
    const distance = ({ date }: PurchasePayment) => Math.abs(daysBetween(date, split.date));
    return purchase.payments
      ?.filter((payment) => !used.has(payment) && this.isPayment(split, payment, purchase))
      .sort((a, b) => distance(a) - distance(b))[0];
  }

  /**
   * Match on the payments first, as those are what the statement shows. Returns transactions that
   * fit several purchases equally well.
   */
  private matchPayments(
    transactions: FireflyTransaction[],
    matches: Matches,
    used: Set<Purchase | PurchasePayment>
  ): Set<FireflyTransaction> {
    const candidates: PaymentCandidate[] = [];
    for (const transaction of transactions) {
      const split = getSplit(transaction);
      // A reference that is not known belongs to a purchase that is missing in the file
      if (matches.has(transaction) || this.getReferences(split).size > 0) continue;
      for (const purchase of this.purchases) {
        for (const payment of purchase.payments ?? []) {
          if (payment.open || used.has(payment) || used.has(purchase)) continue;
          const breakdown = this.scorePayment(split, purchase, payment);
          if (breakdown) candidates.push({ transaction, purchase, payment, breakdown });
        }
      }
    }

    return this.provider.paymentDates === 'approximate'
      ? selectUnique(candidates, matches, used)
      : selectClosest(candidates, matches, used);
  }

  private scorePayment(
    split: FireflyTransactionSplit,
    purchase: Purchase,
    payment: PurchasePayment
  ): PurchaseConfidenceBreakdown | null {
    if (!this.isPayment(split, payment, purchase)) return null;

    // The booking date trails the payment by some days, the receipt date (if imported) does not
    const isApproximate = this.provider.paymentDates === 'approximate';
    const { early, late } = PAYMENT_WINDOW[isApproximate ? 'approximate' : 'exact'];
    const delay = daysBetween(payment.date, split.date);
    if (delay < -early || delay > late) return null;
    const distance = Math.abs(split.due_date ? daysBetween(payment.date, split.due_date) : delay);

    const text = [split.description, split.destination_name].filter(Boolean).join(' ');
    const hasName = mentionsPayee(isApproximate ? text : split.description, purchase.merchant);
    // Without a reliable date, a shop named by the bank has to be the right one
    if (isApproximate && !hasName && this.namesShop(text)) return null;

    return {
      referenceMatch: 0,
      amountMatch: isApproximate ? 0.5 : 0.7,
      dateProximity: proximity(distance, late),
      nameMatch: hasName ? (isApproximate ? 0.4 : 0.05) : 0,
    };
  }

  /** Card statements name the shop after the provider, as in "Klarna*Example Shop" */
  private namesShop(text: string): boolean {
    const lower = text.toLowerCase();
    return (
      lower.includes('purchase at') ||
      this.provider.keywords.some((keyword) =>
        lower.replace(/\s+\*/g, '*').includes(`${keyword.toLowerCase()}*`)
      )
    );
  }

  /** Purchases whose payments are not listed need the same total, the name and almost the same day */
  private matchWithoutPayments(
    transactions: FireflyTransaction[],
    matches: Matches,
    used: Set<Purchase | PurchasePayment>,
    ambiguous: Set<FireflyTransaction>
  ): void {
    const isUsed = (purchase: Purchase) =>
      used.has(purchase) || !!purchase.payments?.some((payment) => used.has(payment));

    for (const transaction of transactions.filter(isWithdrawal)) {
      const split = getSplit(transaction);
      if (
        matches.has(transaction) ||
        ambiguous.has(transaction) ||
        this.getReferences(split).size > 0
      ) {
        continue;
      }

      const [best] = this.purchases
        .filter((purchase) => !isUsed(purchase) && purchase.date && this.hasTotal(split, purchase))
        .filter(({ merchant }) => mentionsPayee(split.description, merchant))
        .map((purchase) => ({
          purchase,
          days: Math.abs(daysBetween(purchase.date!, split.date)),
        }))
        .filter(({ days }) => days <= UNLISTED_PAYMENT_MAX_DAYS)
        .sort((a, b) => a.days - b.days);
      if (!best) continue;

      used.add(best.purchase);
      matches.set(transaction, {
        purchase: best.purchase,
        breakdown: {
          referenceMatch: 0,
          amountMatch: 0.4,
          dateProximity: proximity(best.days, UNLISTED_PAYMENT_MAX_DAYS),
          nameMatch: 0.05,
        },
      });
    }
  }

  /** Refunds name neither shop nor reference, so look for an earlier payment of the same amount */
  private matchRefunds(transactions: FireflyTransaction[], matches: Matches): void {
    const withdrawals = transactions.filter(isWithdrawal);

    for (const refund of transactions) {
      const split = getSplit(refund);
      if (split.type !== 'deposit' || matches.has(refund)) continue;

      const payments = withdrawals.filter((payment) => {
        const paymentSplit = getSplit(payment);
        const days = daysBetween(paymentSplit.date, split.date);
        return (
          days >= 0 &&
          days <= REFUND_MAX_DAYS &&
          paymentSplit.currency_code === split.currency_code &&
          getSignedCents(paymentSplit) === -getSignedCents(split)
        );
      });

      // An unknown payment of the same amount could just as well be the refunded one
      const purchases = new Set(payments.map((payment) => matches.get(payment)?.purchase));
      const [purchase] = purchases;
      if (purchases.size !== 1 || !purchase) continue;

      const days = Math.min(...payments.map((p) => daysBetween(getSplit(p).date, split.date)));
      matches.set(refund, {
        purchase,
        breakdown: {
          referenceMatch: 0,
          amountMatch: 0.5,
          dateProximity: proximity(days, REFUND_MAX_DAYS),
          nameMatch: 0,
        },
      });
    }
  }
}

function containsReference(text: string, reference: string): boolean {
  if (!text.toLowerCase().includes(reference.toLowerCase())) return false;
  // A number could be a part of a longer one
  return !/^\d+$/.test(reference) || new RegExp(`(?<!\\d)${reference}(?!\\d)`).test(text);
}

/** With exact dates: assign each payment to at most one transaction, most likely pairs first */
function selectClosest(
  candidates: PaymentCandidate[],
  matches: Matches,
  used: Set<Purchase | PurchasePayment>
): Set<FireflyTransaction> {
  const ambiguous = new Set<FireflyTransaction>();
  const scored = candidates
    .map((candidate) => ({ ...candidate, confidence: sumBreakdown(candidate.breakdown) }))
    .sort((a, b) => b.confidence - a.confidence);

  for (const { transaction, purchase, payment, confidence, breakdown } of scored) {
    if (matches.has(transaction) || ambiguous.has(transaction) || used.has(payment)) continue;

    // Equal payments to the same payee are interchangeable, so the closest date is good enough
    const hasRival = scored.some(
      (other) =>
        other.transaction === transaction &&
        !used.has(other.payment) &&
        other.purchase.merchant !== purchase.merchant &&
        confidence - other.confidence <= AMBIGUOUS_PAYMENT_DELTA
    );
    if (hasRival) {
      ambiguous.add(transaction);
      continue;
    }
    matches.set(transaction, { purchase, breakdown });
    used.add(payment);
  }
  return ambiguous;
}

/** With approximate dates: transaction and payment have to be each other's only option */
function selectUnique(
  candidates: PaymentCandidate[],
  matches: Matches,
  used: Set<Purchase | PurchasePayment>
): Set<FireflyTransaction> {
  const ambiguous = new Set<FireflyTransaction>();
  for (const { transaction, purchase, payment, breakdown } of candidates) {
    const options = candidates.filter(
      (other) => other.transaction === transaction || other.payment === payment
    );
    if (options.length > 1) {
      ambiguous.add(transaction);
      continue;
    }
    matches.set(transaction, { purchase, breakdown });
    used.add(payment);
  }
  return ambiguous;
}

export class PurchaseExtender {
  private loaded = new Map<string, ParsedPurchases>();

  constructor(private readonly fireflyApi: FireflyApiClient) {}

  /** Uploads add up. A purchase that is loaded already is replaced. */
  addPurchases({ provider, purchases }: ParsedPurchases): void {
    const byId = new Map(
      [...(this.loaded.get(provider.name)?.purchases ?? []), ...purchases].map((p) => [p.id, p])
    );
    this.loaded.set(provider.name, { provider, purchases: [...byId.values()] });
  }

  /** Newest first */
  getPurchases(): Purchase[] {
    return [...this.loaded.values()]
      .flatMap(({ purchases }) => purchases)
      .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  }

  clearPurchases(): void {
    this.loaded.clear();
  }

  private getMatchers(): ProviderMatcher[] {
    return [...this.loaded.values()].map(
      ({ provider, purchases }) => new ProviderMatcher(provider, purchases)
    );
  }

  isProcessed(transaction: FireflyTransaction): boolean {
    const tags = getSplit(transaction).tags ?? [];
    return [...this.loaded.keys()].some((name) => tags.includes(getProviderTag(name)));
  }

  /** Find payments to the loaded providers and refunds from them */
  async findTransactions(startDate?: string, endDate?: string): Promise<FireflyTransaction[]> {
    const transactions = await this.fireflyApi.getAllTransactions(startDate, endDate);
    logger.info(`Fetched ${transactions.length} total transactions`);
    const matchers = this.getMatchers();

    return transactions.filter((transaction) => {
      const split = getSplit(transaction);
      if (split?.type !== 'withdrawal' && split?.type !== 'deposit') return false;
      return matchers.some((matcher) => matcher.isCandidate(split));
    });
  }

  async *streamMatches(
    startDate?: string,
    endDate?: string,
    excludeProcessed: boolean = true
  ): AsyncGenerator<StreamEvent> {
    if (this.loaded.size === 0) {
      throw new Error('No purchases loaded. Please upload a file first.');
    }
    yield {
      type: 'progress',
      data: { current: 0, total: 0, message: 'Finding transactions...' },
    };

    // Processed transactions still show which purchases have been paid
    const all = await this.findTransactions(startDate, endDate);
    const results = this.matchAll(all);
    const shown = all.filter((t) => !excludeProcessed || !this.isProcessed(t));
    const total = shown.length;
    yield {
      type: 'progress',
      data: { current: total, total, message: `Matched ${total} transactions` },
    };

    for (const transaction of shown) {
      yield { type: 'result', data: results.get(transaction) };
    }
    yield { type: 'complete', data: { total } };
  }

  async matchTransactions(
    startDate?: string,
    endDate?: string,
    excludeProcessed: boolean = true
  ): Promise<PurchaseMatchResult[]> {
    const results: PurchaseMatchResult[] = [];
    for await (const event of this.streamMatches(startDate, endDate, excludeProcessed)) {
      if (event.type === 'result') results.push(event.data as PurchaseMatchResult);
    }
    return results.sort((a, b) => b.matchConfidence - a.matchConfidence);
  }

  private matchAll(
    transactions: FireflyTransaction[]
  ): Map<FireflyTransaction, PurchaseMatchResult> {
    // Providers are matched on their own, because equal amounts say nothing across them
    const byProvider = this.getMatchers().map((matcher) => {
      const own = transactions.filter((transaction) => matcher.isCandidate(getSplit(transaction)));
      return { matcher, own, matches: matcher.findMatches(own) };
    });

    return new Map(
      transactions.map((transaction) => {
        const [best] = byProvider
          .flatMap(({ matches }) => matches.get(transaction) ?? [])
          .map((match) => ({ ...match, confidence: sumBreakdown(match.breakdown) }))
          .sort((a, b) => b.confidence - a.confidence);
        const relatedPayments = byProvider
          .filter(({ own }) => own.includes(transaction))
          .flatMap(({ matcher, own }) => matcher.findRelatedPayments(transaction, own));
        const result = createPurchaseMatchResult({
          transactionId: transaction.id,
          transaction: getSplit(transaction),
          matchedPurchases: best ? [best.purchase] : [],
          matchConfidence: best?.confidence,
          confidenceBreakdown: best?.breakdown,
          relatedPayments,
        });
        return [transaction, result];
      })
    );
  }

  /** Apply matched descriptions and notes to transactions */
  async applyDescriptions(
    matches: Array<{
      transactionId: string;
      journalId: string;
      newDescription: string;
      newNotes?: string;
      providers: string[];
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

        // The new description replaces the references, which later runs still need
        const lost = this.getMatchers()
          .flatMap((matcher) => [...matcher.getReferences({ description: split.description })])
          .filter((reference) => !match.newNotes?.includes(reference));
        const newNotes = [
          match.newNotes,
          ...[...new Set(lost)].map((reference) => `Payment reference: ${reference}`),
        ]
          .filter(Boolean)
          .join('\n');

        await this.fireflyApi.updateTransaction(match.transactionId, match.journalId, {
          description: match.newDescription,
          tags: [...new Set([...(split.tags ?? []), ...match.providers.map(getProviderTag)])],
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
