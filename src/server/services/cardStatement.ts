import { createHash } from 'crypto';
import type { FireflyAccount } from '../../shared/types/firefly.js';
import { CARD_STATEMENT_COLUMNS, isCardStatement } from '../../shared/utils/cardStatement.js';

/**
 * Card statements of the Miles & More credit card (Deutsche Bank), as CSV from its website.
 * The monthly payment is not listed there, it arrives with the account it is debited from.
 */

const ISSUER = 'Deutsche Bank AG';

// Names on the statement that say little about who was paid
const PAYEES: Array<[RegExp, string]> = [
  [/^(MONATLICHER KARTENPREIS|AUSLANDSEINSATZENTGELT|ZINSGUTSCHRIFT|KAPITALERTRAGSTEUER)/i, ISSUER],
  [/^(AMAZON(\.DE| PRIM)?\b|AMZN Mktp)/i, 'Amazon EU Sarl'],
  [/^SPOTIFY\b/i, 'Spotify'],
  [/^APPLE\.COM/i, 'Apple'],
  [/^ANTHROPIC\b/i, 'Anthropic'],
];

const MIN_COMMON_LENGTH = 8;

interface Entry {
  receipt: string;
  posted: string;
  text: string;
  foreignCurrency: string;
  foreignAmount: string;
  amount: string;
}

function toCents(value: string): number {
  const cents = Math.round(Number(value.replace(/\./g, '').replace(',', '.')) * 100);
  if (!value || Number.isNaN(cents)) throw new Error(`Invalid amount in the statement: "${value}"`);
  return cents;
}

function toIsoDate(value: string): string {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  if (!match) throw new Error(`Invalid date in the statement: "${value}"`);
  return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
}

const formatCents = (cents: number) => (Math.abs(cents) / 100).toFixed(2);

function splitLine(line: string): string[] {
  const fields: string[] = [];
  for (const [, quoted, plain] of line.matchAll(/(?:^|;)(?:"((?:[^"]|"")*)"|([^;]*))/g)) {
    fields.push((quoted !== undefined ? quoted.replace(/""/g, '"') : plain).trim());
  }
  return fields;
}

function readEntries(rows: string[][]): Entry[] {
  const entries = rows
    .filter((row) => /^\d/.test(row[0]) && row.length >= 8)
    .map(([receipt, posted, text, foreignCurrency, foreignAmount, , amount]) => ({
      receipt,
      posted,
      text,
      foreignCurrency,
      foreignAmount,
      amount,
    }));
  const total = rows.find((row) => row[0] === 'Saldo:');
  if (!total) throw new Error('The statement has no total ("Saldo"). Is the file complete?');
  const difference = entries.reduce((sum, e) => sum + toCents(e.amount), 0) - toCents(total[6]);
  if (difference !== 0) {
    throw new Error(
      `The transactions differ from the total of the statement by ${(difference / 100).toFixed(2)}`
    );
  }
  return entries;
}

/** The Firefly III account of the card: the only credit card, or the one with the same number */
export function findCardAccount(accounts: FireflyAccount[], lastDigits: string): string {
  const cards = accounts.filter((a) => a.attributes.account_role === 'ccAsset');
  const active = cards.filter((a) => a.attributes.active);
  const sameNumber = lastDigits
    ? cards.filter((a) => a.attributes.account_number?.replace(/\s/g, '').endsWith(lastDigits))
    : [];
  if (sameNumber.length === 1) return sameNumber[0].attributes.name;
  // A different number means that it is another card
  if (active.length === 1 && !active[0].attributes.account_number) return active[0].attributes.name;
  throw new Error(
    `No account for the card ending in ${lastDigits} found. In Firefly III, create an asset account ` +
      'with the role "Credit card" and enter the card number as its account number.'
  );
}

/** Who was paid, by the name of an account that exists already if there is one */
export function findPayee(text: string, accountNames: string[]): string {
  const name = text
    .split(', ')[0]
    .replace(/^PAYPAL \*/i, '')
    .trim();
  const known = PAYEES.find(([pattern]) => pattern.test(name));
  const payee = (known ? known[1] : name).toLowerCase();

  const same = accountNames.find((a) => a.toLowerCase() === payee);
  if (same || known) return same ?? known![1];

  // Statements cut names off and add the number of the shop
  const short = payee.replace(/\s+\d+$/, '');
  const withoutNumber = accountNames.find((a) => a.toLowerCase() === short);
  if (withoutNumber) return withoutNumber;
  const similar = accountNames.filter((account) => {
    const other = account.toLowerCase();
    return (
      Math.min(other.length, short.length) >= MIN_COMMON_LENGTH &&
      (other.startsWith(short) || short.startsWith(other))
    );
  });
  return similar.length === 1 ? similar[0] : name;
}

export interface CardAccounts {
  asset: FireflyAccount[];
  expense: FireflyAccount[];
  revenue: FireflyAccount[];
}

/** Convert a card statement to a CSV with the columns in CARD_STATEMENT_COLUMNS */
export function convertCardStatement(content: string, accounts: CardAccounts): string {
  if (!isCardStatement(content)) throw new Error('This is not a known card statement');
  const rows = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map(splitLine);

  const cardNumber = rows.flat().find((field) => /^\d{4}\*+\d{4}$/.test(field)) ?? '';
  const card = findCardAccount(accounts.asset, cardNumber.slice(-4));
  const names = {
    expense: accounts.expense.map((a) => a.attributes.name),
    revenue: accounts.revenue.map((a) => a.attributes.name),
  };

  const seen = new Map<string, number>();
  const transactions = readEntries(rows).map((entry) => {
    // Two equal rows are two purchases, so they are numbered. The ID has to stay as it is:
    // transactions imported earlier are recognized by it.
    const key = [entry.receipt, entry.posted, entry.text, entry.amount].join('|');
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    const id = createHash('sha256').update(`${key}|${count}`).digest('hex').slice(0, 24);

    const cents = toCents(entry.amount);
    const isDeposit = cents > 0;
    const payee = findPayee(entry.text, isDeposit ? names.revenue : names.expense);
    const isForeign = entry.foreignCurrency !== 'EUR';
    const transaction: Record<(typeof CARD_STATEMENT_COLUMNS)[number], string> = {
      type: isDeposit ? 'deposit' : 'withdrawal',
      date: toIsoDate(entry.posted),
      due_date: toIsoDate(entry.receipt),
      amount: formatCents(cents),
      currency_code: 'EUR',
      foreign_amount: isForeign ? formatCents(toCents(entry.foreignAmount)) : '',
      foreign_currency_code: isForeign ? entry.foreignCurrency : '',
      description: entry.text.split(', ')[0].trim(),
      source_name: isDeposit ? payee : card,
      destination_name: isDeposit ? card : payee,
      external_id: `mm-${id}`,
      notes: entry.text,
    };
    return transaction;
  });

  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  return [
    CARD_STATEMENT_COLUMNS.join(','),
    ...transactions
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((tx) => CARD_STATEMENT_COLUMNS.map((column) => quote(tx[column])).join(',')),
  ].join('\n');
}
