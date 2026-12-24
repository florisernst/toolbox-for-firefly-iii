import type { FireflyApiClient } from '../clients/firefly.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('Converter');

// Type for incoming transaction from client
export interface ImportTransaction {
  type: string;
  date: string;
  amount: string;
  description: string;
  source_name?: string;
  destination_name?: string;
  source_iban?: string;
  destination_iban?: string;
  category_name?: string;
  budget_name?: string;
  tags?: string;
  notes?: string;
  currency_code?: string;
  foreign_amount?: string;
  foreign_currency_code?: string;
  internal_reference?: string;
  external_id?: string;
  external_url?: string;
  sepa_cc?: string;
  sepa_ct_op?: string;
  sepa_ct_id?: string;
  sepa_db?: string;
  sepa_country?: string;
  sepa_ep?: string;
  sepa_ci?: string;
  sepa_batch_id?: string;
  interest_date?: string;
  book_date?: string;
  process_date?: string;
  due_date?: string;
  payment_date?: string;
  invoice_date?: string;
}

/**
 * Build transaction data object with only defined fields.
 * This ensures consistent hashing by not including undefined/null fields.
 */
function buildTransactionData(tx: ImportTransaction, tags?: string[]): Record<string, unknown> {
  const data: Record<string, unknown> = {
    type: tx.type,
    date: tx.date,
    amount: tx.amount,
    description: tx.description,
  };

  // Only add optional fields if they have actual values
  if (tx.source_name) data.source_name = tx.source_name;
  if (tx.destination_name) data.destination_name = tx.destination_name;
  if (tx.source_iban) data.source_iban = tx.source_iban;
  if (tx.destination_iban) data.destination_iban = tx.destination_iban;
  if (tx.category_name) data.category_name = tx.category_name;
  if (tx.budget_name) data.budget_name = tx.budget_name;
  if (tags && tags.length > 0) data.tags = tags;
  if (tx.notes) data.notes = tx.notes;
  if (tx.currency_code) data.currency_code = tx.currency_code;
  if (tx.foreign_amount) data.foreign_amount = tx.foreign_amount;
  if (tx.foreign_currency_code) data.foreign_currency_code = tx.foreign_currency_code;
  if (tx.internal_reference) data.internal_reference = tx.internal_reference;
  if (tx.external_id) data.external_id = tx.external_id;
  if (tx.external_url) data.external_url = tx.external_url;
  if (tx.sepa_cc) data.sepa_cc = tx.sepa_cc;
  if (tx.sepa_ct_op) data.sepa_ct_op = tx.sepa_ct_op;
  if (tx.sepa_ct_id) data.sepa_ct_id = tx.sepa_ct_id;
  if (tx.sepa_db) data.sepa_db = tx.sepa_db;
  if (tx.sepa_country) data.sepa_country = tx.sepa_country;
  if (tx.sepa_ep) data.sepa_ep = tx.sepa_ep;
  if (tx.sepa_ci) data.sepa_ci = tx.sepa_ci;
  if (tx.sepa_batch_id) data.sepa_batch_id = tx.sepa_batch_id;
  if (tx.interest_date) data.interest_date = tx.interest_date;
  if (tx.book_date) data.book_date = tx.book_date;
  if (tx.process_date) data.process_date = tx.process_date;
  if (tx.due_date) data.due_date = tx.due_date;
  if (tx.payment_date) data.payment_date = tx.payment_date;
  if (tx.invoice_date) data.invoice_date = tx.invoice_date;

  return data;
}

export interface ImportTransactionsOptions {
  /** Comma-separated */
  tags?: string;
  applyRules?: boolean;
  /** Do not import what is in Firefly III already */
  errorIfDuplicate?: boolean;
}

export interface ImportTransactionsResult {
  /** Row numbers, starting at 1 */
  successful: number[];
  skipped: number[];
  failed: Array<{ row: number; error: string }>;
}

type ImportApi = Pick<
  FireflyApiClient,
  'createTransaction' | 'addTagsToTransaction' | 'getAllTransactions'
>;

// Dates may have been corrected in Firefly III after an earlier import
const DATE_TOLERANCE_DAYS = 7;

const splitTags = (tags?: string) =>
  (tags ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

function shiftDate(date: string, days: number): string {
  const shifted = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

// With the amount, because simple IDs can be in use at several banks
const importKey = (externalId: string, amount: string) =>
  `${externalId}|${Math.abs(Number(amount)).toFixed(2)}`;

/**
 * Firefly III recognizes duplicates only if everything that was sent is the same. External IDs also
 * find transactions that were imported in another way.
 */
async function getImportedKeys(
  api: ImportApi,
  transactions: ImportTransaction[]
): Promise<Set<string>> {
  const dates = transactions
    .filter((tx) => tx.external_id)
    .map((tx) => tx.date)
    .sort();
  if (dates.length === 0) return new Set();
  const existing = await api.getAllTransactions(
    shiftDate(dates[0], -DATE_TOLERANCE_DAYS),
    shiftDate(dates[dates.length - 1], DATE_TOLERANCE_DAYS)
  );
  return new Set(
    existing
      .flatMap((group) => group.attributes.transactions)
      .filter((split) => split.external_id)
      .map((split) => importKey(split.external_id!, split.amount))
  );
}

/** Create transactions one by one, so that an error only affects a single one */
export async function importTransactions(
  api: ImportApi,
  transactions: ImportTransaction[],
  options: ImportTransactionsOptions = {},
  onProgress: (current: number) => void = () => {}
): Promise<ImportTransactionsResult> {
  const { applyRules = true, errorIfDuplicate = true } = options;
  const importTags = splitTags(options.tags);
  const result: ImportTransactionsResult = { successful: [], skipped: [], failed: [] };
  const importedKeys = errorIfDuplicate
    ? await getImportedKeys(api, transactions)
    : new Set<string>();

  for (const [index, tx] of transactions.entries()) {
    const row = index + 1;
    if (tx.external_id && importedKeys.has(importKey(tx.external_id, tx.amount))) {
      result.skipped.push(row);
      onProgress(row);
      continue;
    }
    try {
      const tags = splitTags(tx.tags);
      const txData = buildTransactionData(tx, tags.length > 0 ? tags : undefined);
      const createdTx = await api.createTransaction({
        error_if_duplicate_hash: errorIfDuplicate,
        apply_rules: applyRules,
        fire_webhooks: true,
        transactions: [txData as Parameters<ImportApi['createTransaction']>[0]['transactions'][0]],
      });

      // Add import tags AFTER creation so they don't affect the duplicate hash
      if (importTags.length > 0) {
        try {
          await api.addTagsToTransaction(createdTx.id, importTags);
        } catch {
          // Tag addition failed, but transaction was created - don't count as failure
          logger.warn(`Failed to add import tags to transaction ${createdTx.id}`);
        }
      }
      result.successful.push(row);
    } catch (error) {
      result.failed.push({ row, error: error instanceof Error ? error.message : 'Unknown error' });
    }
    onProgress(row);
  }
  return result;
}
