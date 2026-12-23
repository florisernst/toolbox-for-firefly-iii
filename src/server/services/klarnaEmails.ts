import MsgReaderModule from '@kenjiuno/msgreader';
import PostalMime from 'postal-mime';
import type { KlarnaOrder, KlarnaOrderItem } from '../../shared/types/app.js';

// The package is CommonJS, so its default export arrives wrapped when loaded as a native module
const MsgReader =
  (MsgReaderModule as unknown as { default?: typeof MsgReaderModule }).default ?? MsgReaderModule;

const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const MONTHS: Record<string, number> = {
  januar: 1,
  january: 1,
  februar: 2,
  february: 2,
  märz: 3,
  march: 3,
  april: 4,
  mai: 5,
  may: 5,
  juni: 6,
  june: 6,
  juli: 7,
  july: 7,
  august: 8,
  september: 9,
  oktober: 10,
  october: 10,
  november: 11,
  dezember: 12,
  december: 12,
};

// Discounted items have their original price in front
const AMOUNT =
  /^(?:[\d.]+,\d{2} (?:€|EUR|CHF) )?(-?)\s*(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})\s*(€|EUR|CHF)$/;
const REFERENCE = /^\d{13}$/;
const LATE_FEE = /^(?:\d+ [×x] )?(?:Verzugs|Mahn)gebühr$/;

interface Money {
  amount: number;
  currency: string;
}

/** Text of a saved email, with every variant the file contains */
interface EmailText {
  bodies: string[];
  date?: string;
}

/**
 * Read the order from a saved Klarna payment email (.eml or Outlook .msg).
 * Returns null if the email has no Klarna payment details.
 */
export async function parseKlarnaEmail(content: Buffer): Promise<KlarnaOrder | null> {
  const isMsg = content.subarray(0, OLE_SIGNATURE.length).equals(OLE_SIGNATURE);
  const { bodies, date } = isMsg ? readMsg(content) : await readEml(content);

  for (const body of bodies) {
    const order = parseKlarnaText(body, date);
    if (order) return order;
  }
  return null;
}

export function parseKlarnaText(text: string, messageDate?: string): KlarnaOrder | null {
  if (!/klarna/i.test(text)) return null;

  const lines = toLines(text);
  const valueAfter = (label: string): string | undefined => {
    const index = lines.indexOf(label);
    return index === -1 ? undefined : lines[index + 1];
  };

  const reference = valueAfter('Verwendungszweck')?.replace(/\s/g, '');
  const due = parseMoney(valueAfter('Zu zahlen'));
  const summary = lines.indexOf('Zusammenfassung');
  const merchant = summary === -1 ? undefined : lines[summary + 1];
  if (!reference || !REFERENCE.test(reference) || !due || !merchant) return null;

  return {
    id: reference,
    reference,
    merchant,
    total: parseMoney(valueAfter('Gesamtbetrag'))?.amount ?? due.amount,
    amountsDue: [due.amount],
    currency: due.currency,
    orderDate: parseDate(valueAfter('Bestelldatum')),
    updatedAt: findSentDate(lines) ?? messageDate,
    klarnaOrderReference:
      valueAfter('Klarna Bestellreferenz') ?? valueAfter('Klarna-Bestellreferenz'),
    merchantOrderReference: valueAfter('Bestellreferenz des Händlers'),
    ...parseDetails(lines),
  };
}

type KlarnaOrderDetails = Pick<KlarnaOrder, 'items' | 'shipping' | 'discount' | 'returns' | 'fees'>;

/** Everything that makes up the total is listed between "Bestelldetails" and "Gesamtbetrag". */
function parseDetails(lines: string[]): KlarnaOrderDetails {
  const items: KlarnaOrderItem[] = [];
  const details: KlarnaOrderDetails = { items };

  const start = lines.indexOf('Bestelldetails');
  const end = lines.indexOf('Gesamtbetrag', start);
  if (start === -1 || end === -1) return details;

  for (let i = start + 2; i < end; i++) {
    const money = parseMoney(lines[i]);
    // The line above an amount is its label. Items without a picture have an extra line with
    // their first letter before that, which is skipped this way.
    const label = lines[i - 1];
    if (!money || parseMoney(label)) continue;

    if (label === 'Versand') details.shipping = money.amount;
    else if (label === 'Rabatt') details.discount = money.amount;
    else if (label === 'Retouren') details.returns = money.amount;
    else if (LATE_FEE.test(label)) details.fees = (details.fees ?? 0) + money.amount;
    // Placeholder of shops that do not tell Klarna what was bought
    else if (label !== 'Kaufbetrag') items.push({ title: label, amount: money.amount });
  }

  return details;
}

function toLines(text: string): string[] {
  return (
    text
      .replace(/<(?:https?|mailto|cid|tel):[^>]*>/g, '')
      // Emails of 2025 have label and value in one line, separated by a tab
      .split(/\r?\n|\t/)
      .map((line) =>
        line
          .replace(/^[>\s]+/, '')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter((line) => line && !/^_+$/.test(line))
  );
}

function parseMoney(value: string | undefined): Money | null {
  const match = value?.match(AMOUNT);
  if (!match) return null;
  const amount = parseFloat(`${match[2].replace(/\./g, '')}.${match[3]}`);
  return {
    amount: match[1] ? -amount : amount,
    currency: match[4] === '€' ? 'EUR' : match[4],
  };
}

/** Understands "9. November 2026" and "November 9, 2026". */
function parseDate(value: string | undefined): string | undefined {
  const dayFirst = value?.match(/(\d{1,2})\. (\p{L}+) (\d{4})/u);
  const monthFirst = value?.match(/(\p{L}+) (\d{1,2}), (\d{4})/u);
  const [day, name, year] = dayFirst
    ? [dayFirst[1], dayFirst[2], dayFirst[3]]
    : monthFirst
      ? [monthFirst[2], monthFirst[1], monthFirst[3]]
      : [];
  const month = name && MONTHS[name.toLowerCase()];
  if (!month || !day) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** In a forwarded email, the innermost header has the date of the original. */
function findSentDate(lines: string[]): string | undefined {
  const sent = lines.filter((line) => /^\*?(Gesendet|Sent|Datum|Date):/.test(line));
  return parseDate(sent.at(-1));
}

function readMsg(content: Buffer): EmailText {
  const bytes = new Uint8Array(content);
  const data = new MsgReader(bytes.buffer).getFileData();
  const html = data.html ? new TextDecoder().decode(data.html) : data.bodyHtml;
  return {
    bodies: [data.body, html && htmlToText(html)].filter((body): body is string => !!body),
    date: toIsoDate(data.messageDeliveryTime ?? data.clientSubmitTime),
  };
}

async function readEml(content: Buffer): Promise<EmailText> {
  const email = await PostalMime.parse(content);
  return {
    bodies: [email.text, email.html && htmlToText(email.html)].filter(
      (body): body is string => !!body
    ),
    date: toIsoDate(email.date),
  };
}

function toIsoDate(value: string | undefined): string | undefined {
  const date = value ? new Date(value) : undefined;
  return date && !isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : undefined;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  euro: '€',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
};

/** The result is only searched for values and never shown as HTML. */
function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<br\b[^>]*>|<\/(?:p|div|td|th|tr|table|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (entity, decimal, hex, name) => {
      if (name) return ENTITIES[name] ?? entity;
      const code = decimal ? parseInt(decimal, 10) : parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    });
}
