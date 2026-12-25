import type { PayPalPayment, PayPalTransaction } from '../../shared/types/app.js';

/**
 * Rows for money moving between PayPal and the linked card or bank account. These are what
 * the statement shows. Bank transfers stay pending in the export even after they are booked.
 */
const FUNDING_TYPES = new Set([
  'Allgemeine Gutschrift auf Kreditkarte', // charged to the card
  'Allgemeine Abbuchung von Kreditkarte', // refunded to the card
  'Bankgutschrift auf PayPal-Konto', // debited from the bank account
  'Von Nutzer eingeleitete Abbuchung', // paid out to the bank account
]);

const CURRENCY_CONVERSION_TYPE = 'Allgemeine Währungsumrechnung';
const REVERSAL_PREFIX = 'Rückbuchung';

/**
 * Parse an amount from the PayPal export. Its number format follows the account language, not
 * the configured format, but it always has two decimals. So a separator followed by one or
 * two final digits is the decimal separator, and any other one groups thousands.
 */
export function parsePayPalAmount(value: string): number {
  const amount = parseFloat(
    value
      .replace(/[^\d.,-]/g, '')
      .replace(/[.,](\d{1,2})$/, '#$1')
      .replace(/[.,]/g, '')
      .replace('#', '.')
  );
  return isNaN(amount) ? 0 : amount;
}

/** Convert a PayPal date (DD.MM.YYYY) to YYYY-MM-DD. */
function toIsoDate(date: string): string {
  const [day, month, year] = date.split('.');
  return year ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : date;
}

/**
 * Attach the card and bank payments to the purchases they belong to, and return the
 * transactions that are of interest to the user.
 *
 * PayPal lists a purchase (with payee and item) and its funding (with the amount that was
 * charged) as separate rows. The amounts differ for foreign currencies or if the PayPal
 * balance covered a part.
 */
export function linkPayPalPayments(rows: PayPalTransaction[]): PayPalTransaction[] {
  const rowsByCode = new Map<string, PayPalTransaction>();
  const reversedCodes = new Set<string>();
  for (const row of rows) {
    if (row.type.startsWith(REVERSAL_PREFIX)) {
      reversedCodes.add(row.transactionCode).add(row.relatedTransactionCode);
    } else if (row.transactionCode) {
      rowsByCode.set(row.transactionCode, row);
    }
  }

  const payments = new Map<PayPalTransaction, PayPalPayment[]>();
  const linkedRows = new Set<PayPalTransaction>();
  for (const row of rows) {
    const isFunding = FUNDING_TYPES.has(row.type);
    if (!isFunding && row.type !== CURRENCY_CONVERSION_TYPE) continue;

    const purchase = rowsByCode.get(row.relatedTransactionCode);
    if (purchase) linkedRows.add(row);
    if (!isFunding || row.gross === 0 || reversedCodes.has(row.transactionCode)) continue;

    const owner = purchase ?? row;
    payments.set(owner, [
      ...(payments.get(owner) ?? []),
      { date: toIsoDate(row.date), amount: row.gross, currency: row.currency },
    ]);
  }

  return rows
    .filter(
      (row) =>
        payments.has(row) ||
        (row.status === 'Abgeschlossen' && row.gross !== 0 && !linkedRows.has(row))
    )
    .map((row) => {
      const rowPayments = payments.get(row);
      return rowPayments ? { ...row, payments: rowPayments } : row;
    });
}

const GENERIC_PAYEE_WORDS = new Set(['gmbh', 'limited', 'europe', 'paypal']);
const MIN_WORD_LENGTH = 4;
const MIN_PREFIX_LENGTH = 5;

const squeeze = (text: string): string =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Whether a statement text names the payee. Card statements shorten it and drop the spaces,
 * e.g. "PAYPAL *EXAMPLESHO" for "Example Shop Ltd".
 */
export function mentionsPayee(description: string, payee: string): boolean {
  const text = squeeze(description.replace(/^paypal[^*]*\*/i, ''));
  if (!text) return false;

  const prefix = squeeze(payee).slice(0, MIN_PREFIX_LENGTH);
  if (prefix.length === MIN_PREFIX_LENGTH && text.startsWith(prefix)) return true;

  return payee
    .split(/[\s.,&/-]+/)
    .map(squeeze)
    .some(
      (word) =>
        word.length >= MIN_WORD_LENGTH && !GENERIC_PAYEE_WORDS.has(word) && text.includes(word)
    );
}
