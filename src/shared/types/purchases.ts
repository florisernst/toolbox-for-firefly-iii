import type { FireflyTransactionSplit } from './firefly.js';

/** A payment service or shop whose payments appear on the bank statement */
export interface PurchaseProvider {
  name: string;
  /** Texts that tell a transaction of this provider, in any case */
  keywords: string[];
  /** Regular expression for payment references, if they have a fixed form */
  referencePattern?: string;
  /** "approximate" if the provider lists payments days before or after they are booked */
  paymentDates?: 'exact' | 'approximate';
  /** Refunds are payments with a negative amount. Otherwise the refunded payment is looked up. */
  listsRefunds?: boolean;
  /** Transactions of an own account named like the provider count, too */
  includeOwnAccount?: boolean;
}

export interface PurchaseItem {
  name: string;
  quantity?: number;
  /** For all pieces together */
  amount?: number;
  returned?: boolean;
}

/** What the bank statement shows; refunds have a negative amount */
export interface PurchasePayment {
  date: string; // YYYY-MM-DD
  amount: number;
  /** If it differs from that of the purchase */
  currency?: string;
  /** Not paid yet, such as an instalment that is due later */
  open?: boolean;
}

export interface Purchase {
  /** Name of the provider */
  provider: string;
  /** Unique within the provider */
  id: string;
  merchant: string;
  date?: string; // YYYY-MM-DD
  /** Negative for money received */
  total: number;
  currency: string;
  /** Texts that identify the purchase on the bank statement */
  references?: string[];
  /** Everything ordered, including returned items */
  items?: PurchaseItem[];
  payments?: PurchasePayment[];
  shipping?: number;
  /** Negative */
  discount?: number;
  /** Negative total of returned items */
  returns?: number;
  /** Anything else worth noting */
  details?: Array<{ label: string; value: string }>;
}

/** File for the Purchase Extender, for example written by a user script */
export interface PurchaseFile {
  format: 'purchases';
  version: 1;
  provider: PurchaseProvider;
  purchases: Array<Omit<Purchase, 'provider'>>;
}

export interface PurchaseConfidenceBreakdown {
  referenceMatch: number;
  amountMatch: number;
  dateProximity: number;
  nameMatch: number;
}

/** Another transaction with the same payment reference */
export interface RelatedPayment {
  transactionId: string;
  date: string;
  amount: number;
  currency: string;
}

export interface PurchaseMatchResult {
  transactionId: string;
  transaction: FireflyTransactionSplit;
  /** Purchases paid or refunded with this transaction; empty if there is no match */
  matchedPurchases: Purchase[];
  matchConfidence: number;
  confidenceBreakdown?: PurchaseConfidenceBreakdown;
  relatedPayments: RelatedPayment[];
  suggestedDescription: string;
  suggestedNotes: string;
  matchMethod?: 'automatic' | 'manual';
}

export interface SkippedFile {
  fileName: string;
  error: string;
}
