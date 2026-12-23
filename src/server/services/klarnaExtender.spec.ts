import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KlarnaExtender, KLARNA_EXTENDER_TAG } from './klarnaExtender.js';
import { parseKlarnaEmail, parseKlarnaText } from './klarnaEmails.js';
import { mergeKlarnaOrders, parseKlarnaExport } from './klarnaExport.js';
import type { FireflyApiClient } from '../clients/firefly.js';
import type { FireflyTransaction, FireflyTransactionSplit } from '../../shared/types/firefly.js';
import type { KlarnaOrder } from '../../shared/types/app.js';

const REFERENCE = '1000000000001';

interface EmailOptions {
  sent?: string;
  due?: string;
  total?: string;
  details?: string[];
}

/** Plain text of a forwarded email, as Outlook saves it */
function createEmailText({
  sent = 'Friday, March 13, 2026 6:18 PM',
  due = '1.069,95 €',
  total = due,
  details = [
    'B\t ',
    'Blue lamp',
    '999,95 €',
    '2 x Red chair',
    '100,00 €',
    'Versand',
    '4,95 €',
    'Rabatt',
    '-5,00 €',
    'Retouren',
    '-30,90 €',
    '2 × Verzugsgebühr',
    '0,95 €',
  ],
}: EmailOptions = {}): string {
  return [
    'Von: Someone <someone@example.com>',
    'Gesendet: Samstag, 14. März 2026 10:00',
    'From: Klarna <noreply@example.com>',
    `Sent: ${sent}`,
    'verwende bitte den eindeutigen Verwendungszweck verwendest.',
    'Verwendungszweck',
    REFERENCE,
    '________________________________',
    'Zu zahlen',
    due,
    'Zusammenfassung',
    ' \t ',
    'Example Shop',
    'Bestellreferenz des Händlers',
    'shop-1',
    'Klarna Bestellreferenz',
    'KLARNA-1',
    'Bestelldatum',
    '1. März 2026',
    'Bestelldetails',
    ...details,
    'Gesamtbetrag',
    total,
    'Weitere Infos <https://example.com/Verwendungszweck>',
  ].join('\r\n\r\n');
}

function createOrder(overrides: Partial<KlarnaOrder> = {}): KlarnaOrder {
  return {
    id: REFERENCE,
    reference: REFERENCE,
    merchant: 'Example Shop',
    total: 50,
    amountsDue: [50],
    currency: 'EUR',
    orderDate: '2026-03-01',
    items: [{ title: 'Blue lamp', amount: 50 }],
    ...overrides,
  };
}

function createTransaction(
  id: string,
  description: string,
  amount: string,
  date: string,
  overrides: Partial<FireflyTransactionSplit> = {}
): FireflyTransaction {
  return {
    id,
    type: 'transactions',
    attributes: {
      transactions: [
        {
          transaction_journal_id: `journal-${id}`,
          type: 'withdrawal',
          date: `${date}T00:00:00+01:00`,
          amount,
          currency_code: 'EUR',
          description,
          source_name: 'Checking',
          destination_name: 'KLARNA',
          notes: null,
          internal_reference: null,
          tags: [],
          ...overrides,
        },
      ],
    },
  } as unknown as FireflyTransaction;
}

const REFUND = {
  type: 'deposit',
  source_name: 'Klarna Bank AB',
  destination_name: 'Checking',
} as const;

describe('Klarna emails', () => {
  it('reads the original order from a forwarded email', () => {
    expect(parseKlarnaText(createEmailText())).toEqual({
      id: REFERENCE,
      reference: REFERENCE,
      merchant: 'Example Shop',
      total: 1069.95,
      amountsDue: [1069.95],
      currency: 'EUR',
      orderDate: '2026-03-01',
      updatedAt: '2026-03-13',
      klarnaOrderReference: 'KLARNA-1',
      merchantOrderReference: 'shop-1',
      items: [
        { title: 'Blue lamp', amount: 999.95 },
        { title: '2 x Red chair', amount: 100 },
      ],
      shipping: 4.95,
      discount: -5,
      returns: -30.9,
      fees: 0.95,
    });
  });

  it('reads emails with label and value in one line', () => {
    const text = [
      'From: Klarna <noreply@example.com>',
      `Verwendungszweck\t ${REFERENCE}\t `,
      'Zu zahlen\t 9,49 €\t ',
      'Zusammenfassung ',
      'Example Shop\t ',
      'Klarna-Bestellreferenz\t KLARNA-1\t ',
      'Bestelldatum\t 7. September 2025\t ',
      'Bestelldetails ',
      'Leggings\t 9,99 € 8,00 €\t ',
      'Versand\t 1,49 €\t ',
      'Gesamtbetrag\t 9,49 €\t ',
    ].join('\r\n');

    expect(parseKlarnaText(text)).toMatchObject({
      reference: REFERENCE,
      merchant: 'Example Shop',
      total: 9.49,
      orderDate: '2025-09-07',
      klarnaOrderReference: 'KLARNA-1',
      items: [{ title: 'Leggings', amount: 8 }],
      shipping: 1.49,
    });
  });

  it('does not take a placeholder for an item', () => {
    const text = createEmailText({ details: ['E', 'Kaufbetrag', '40,00 €'] });
    expect(parseKlarnaText(text)?.items).toEqual([]);
  });

  it('ignores emails without Klarna payment details', async () => {
    expect(parseKlarnaText('Klarna\nYour order has shipped')).toBeNull();
    expect(parseKlarnaText(createEmailText().replace(/Klarna/gi, 'Other'))).toBeNull();
    expect(await parseKlarnaEmail(Buffer.from('Subject: Hello\r\n\r\nHello'))).toBeNull();
  });

  it('reads .eml files that only have an HTML body', async () => {
    const cells = createEmailText({ due: '69,95 &euro;' })
      .replace(/<[^>]*>/g, '')
      .split(/\r\n\r\n/)
      .map(
        (line) => `<tr><td><b>${line.replace(/ä/g, '&auml;').replace(/ü/g, '&#252;')}</b></td></tr>`
      );
    const eml = [
      'From: Klarna <noreply@example.com>',
      'Date: Fri, 13 Mar 2026 18:18:00 +0100',
      'Content-Type: text/html; charset=utf-8',
      '',
      `<html><head><style>p{}</style></head><body><table>${cells.join('')}</table></body></html>`,
    ].join('\r\n');

    expect(await parseKlarnaEmail(Buffer.from(eml))).toMatchObject({
      reference: REFERENCE,
      merchant: 'Example Shop',
      merchantOrderReference: 'shop-1',
      total: 69.95,
      fees: 0.95,
    });
  });

  it('merges the emails of an order, whatever their order', () => {
    const first = createOrder({ updatedAt: '2026-03-01' });
    const reminder = createOrder({
      updatedAt: '2026-04-01',
      total: 50.95,
      amountsDue: [0.95],
      fees: 0.95,
      items: [],
    });

    const merged = { ...reminder, items: first.items, amountsDue: [50, 0.95] };
    expect(mergeKlarnaOrders([reminder, first])).toEqual([merged]);
    expect(mergeKlarnaOrders([first, reminder])).toEqual([merged]);
  });
});

describe('Klarna export', () => {
  const purchase = {
    id: 'krn:order:1',
    merchant: 'Example Shop',
    date: '2026-03-01',
    reference: null,
    klarnaReference: 'KLARNA-1',
    merchantReference: null,
    total: 60,
    currency: 'EUR',
    items: [
      { name: 'Blue lamp', quantity: 2, amount: 60, returned: false },
      { name: 'Red chair', quantity: 1, amount: 30, returned: true },
    ],
    returns: -30,
    receipt: [],
    refunds: [],
    payments: [
      { date: '2026-03-04', amount: 30, currency: 'EUR', status: 'paid', source: '1234' },
      { date: '2026-04-04', amount: 30, currency: 'EUR', status: 'open', source: null },
    ],
  };
  const createExport = (changes: object = {}) =>
    JSON.stringify({
      format: 'klarna-purchases',
      version: 1,
      exportedAt: '2026-03-10T10:00:00.000Z',
      purchases: [purchase],
      ...changes,
    });

  it('reads purchases, with or without a payment reference', () => {
    const [order] = parseKlarnaExport(createExport()) ?? [];
    expect(order).toMatchObject({
      id: 'KLARNA-1',
      reference: undefined,
      total: 60,
      amountsDue: [60, 30],
      items: [
        { title: '2 x Blue lamp', amount: 60 },
        { title: 'Red chair', amount: 30, returned: true },
      ],
      payments: [
        { date: '2026-03-04', amount: 30, paid: true },
        { date: '2026-04-04', amount: 30, paid: false },
      ],
    });

    const withReference = { ...purchase, reference: REFERENCE };
    expect(parseKlarnaExport(createExport({ purchases: [withReference] }))?.[0].id).toBe(REFERENCE);
  });

  it('rejects other files', () => {
    expect(parseKlarnaExport('no json')).toBeNull();
    expect(parseKlarnaExport('[]')).toBeNull();
    expect(parseKlarnaExport(createExport({ version: 2 }))).toBeNull();
  });

  it('counts more than an email, even a later one', () => {
    const exported = createOrder({ updatedAt: '2026-03-10', payments: [], items: [] });
    const email = createOrder({ updatedAt: '2026-04-10', amountsDue: [1.9], fees: 1.9 });
    expect(mergeKlarnaOrders([exported, email])).toEqual([
      { ...exported, items: email.items, amountsDue: [1.9, 50], fees: 1.9 },
    ]);
  });
});

describe('KlarnaExtender', () => {
  const api = {
    getAllTransactions: vi.fn(),
    getTransaction: vi.fn(),
    updateTransaction: vi.fn(),
  };
  let extender: KlarnaExtender;

  beforeEach(() => {
    vi.resetAllMocks();
    extender = new KlarnaExtender(api as unknown as FireflyApiClient);
    extender.loadOrders([createOrder()]);
  });

  async function match(transactions: FireflyTransaction[], excludeProcessed = true) {
    api.getAllTransactions.mockResolvedValue(transactions);
    const results = await extender.matchTransactions(undefined, undefined, excludeProcessed);
    return new Map(results.map((result) => [result.transactionId, result]));
  }

  it('leaves out transfers and interest of an own Klarna account', async () => {
    api.getAllTransactions.mockResolvedValue([
      createTransaction('payment', REFERENCE, '50', '2026-03-20'),
      createTransaction('savings', 'Savings', '50', '2026-03-20', {
        type: 'transfer',
        destination_name: 'Klarna Savings',
      }),
      createTransaction('interest', 'Interest', '1', '2026-03-20', {
        type: 'deposit',
        source_name: 'Cash',
        destination_name: 'Klarna Savings',
      }),
      createTransaction('other', 'Groceries', '50', '2026-03-20', { destination_name: 'Market' }),
    ]);

    const found = await extender.findKlarnaTransactions();
    expect(found.map(({ id }) => id)).toEqual(['payment']);
  });

  it('matches by reference and reports other payments with it', async () => {
    const results = await match([
      createTransaction('first', REFERENCE, '50', '2026-03-20'),
      createTransaction('second', 'Transfer', '50', '2026-03-25', { notes: `Ref ${REFERENCE}` }),
      createTransaction('unknown', '1000000000002', '50', '2026-03-20'),
    ]);

    expect(results.get('first')).toMatchObject({
      matchedOrders: [{ reference: REFERENCE }],
      matchConfidence: 1,
      suggestedDescription: 'Example Shop: Blue lamp',
      relatedPayments: [{ transactionId: 'second', amount: 50 }],
    });
    expect(results.get('second')?.matchedOrders).toHaveLength(1);
    expect(results.get('unknown')).toMatchObject({ matchedOrders: [], relatedPayments: [] });
  });

  it('does not find a reference inside a longer number', async () => {
    const results = await match([createTransaction('1', `9${REFERENCE}`, '49', '2026-03-20')]);
    expect(results.get('1')?.matchedOrders).toEqual([]);
  });

  it('names late fees and unexpected amounts', async () => {
    extender.loadOrders([createOrder({ total: 51.9, amountsDue: [50, 1.9], fees: 1.9 })]);
    const results = await match([
      createTransaction('fee', REFERENCE, '1.90', '2026-04-20'),
      createTransaction('part', REFERENCE, '20', '2026-03-20'),
    ]);

    expect(results.get('fee')?.suggestedDescription).toBe('Late fee Example Shop: Blue lamp');
    expect(results.get('fee')?.suggestedNotes).not.toContain('differs');
    expect(results.get('part')?.suggestedDescription).toBe('Example Shop: Blue lamp');
    expect(results.get('part')?.suggestedNotes).toContain('Booked amount: 20.00 EUR (differs');
  });

  describe('without a reference', () => {
    it('matches by amount and date', async () => {
      const results = await match([
        createTransaction('named', 'Purchase at Example Shop', '50', '2026-03-20'),
      ]);
      expect(results.get('named')?.matchedOrders).toHaveLength(1);
    });

    it('does not match another shop, date or amount', async () => {
      const results = await match([
        createTransaction('shop', 'Purchase at Elsewhere', '50', '2026-03-20'),
        createTransaction('early', 'Klarna', '50', '2026-02-20'),
        createTransaction('late', 'Klarna', '50', '2026-08-20'),
        createTransaction('amount', 'Klarna', '50.01', '2026-03-20'),
      ]);
      expect([...results.values()].flatMap(({ matchedOrders }) => matchedOrders)).toEqual([]);
    });

    it('does not guess between equal transactions or orders', async () => {
      const twoPayments = await match([
        createTransaction('1', 'Klarna', '50', '2026-03-20'),
        createTransaction('2', 'Klarna', '50', '2026-03-21'),
      ]);
      expect([...twoPayments.values()].flatMap((r) => r.matchedOrders)).toEqual([]);

      extender.loadOrders([
        createOrder(),
        createOrder({ id: '1000000000002', reference: '1000000000002' }),
      ]);
      const twoOrders = await match([createTransaction('1', 'Klarna', '50', '2026-03-20')]);
      expect(twoOrders.get('1')?.matchedOrders).toEqual([]);
    });

    it('does not use an order that was already paid by reference', async () => {
      const results = await match([
        createTransaction('paid', REFERENCE, '50', '2026-03-20', { tags: [KLARNA_EXTENDER_TAG] }),
        createTransaction('other', 'Klarna', '50', '2026-03-21'),
      ]);
      expect(results.has('paid')).toBe(false);
      expect(results.get('other')?.matchedOrders).toEqual([]);
    });
  });

  describe('with the payments of the export', () => {
    const instalments = createOrder({
      id: 'KLARNA-1',
      reference: undefined,
      total: 90,
      amountsDue: [90, 30],
      items: [
        { title: 'Blue lamp', amount: 90 },
        { title: 'Red chair', amount: 10, returned: true },
      ],
      payments: [
        { date: '2026-03-04', amount: 30, paid: true },
        { date: '2026-04-04', amount: 30, paid: true },
        { date: '2026-05-04', amount: 30, paid: false },
      ],
    });

    it('matches every instalment that was paid', async () => {
      extender.loadOrders([instalments]);
      const results = await match([
        createTransaction('1', 'Purchase at Example Shop', '30', '2026-03-04'),
        createTransaction('2', 'Purchase at Example Shop', '30', '2026-03-28'),
        createTransaction('3', 'Purchase at Example Shop', '30', '2026-05-04'),
      ]);

      expect(results.get('1')?.matchedOrders).toHaveLength(1);
      expect(results.get('2')?.matchedOrders).toHaveLength(1);
      expect(results.get('3')?.matchedOrders).toEqual([]);
      expect(results.get('1')?.suggestedDescription).toBe('Example Shop: Blue lamp');
      expect(results.get('1')?.suggestedNotes).toContain('Red chair (10.00 EUR, returned)');
      expect(results.get('1')?.suggestedNotes).toContain('2026-05-04: 30.00 EUR (open)');
    });

    it('does not match the total or a distant date', async () => {
      extender.loadOrders([instalments]);
      const results = await match([
        createTransaction('total', 'Purchase at Example Shop', '90', '2026-03-04'),
        createTransaction('late', 'Purchase at Example Shop', '30', '2026-03-19'),
      ]);
      expect([...results.values()].flatMap((r) => r.matchedOrders)).toEqual([]);
    });

    it('works for purchases without items', async () => {
      extender.loadOrders([{ ...instalments, items: [] }]);
      const results = await match([createTransaction('1', 'Klarna*example', '30', '2026-03-05')]);
      expect(results.get('1')?.suggestedDescription).toBe('Example Shop');
    });
  });

  describe('refunds', () => {
    it('finds the order through the refunded payment, even if that is already processed', async () => {
      const results = await match([
        createTransaction('refund', 'Klarna Refund', '50', '2026-04-10', REFUND),
        createTransaction('1', REFERENCE, '50', '2026-03-20', { tags: [KLARNA_EXTENDER_TAG] }),
        createTransaction('2', REFERENCE, '50', '2026-03-25'),
      ]);
      expect(results.get('refund')).toMatchObject({
        matchedOrders: [{ reference: REFERENCE }],
        suggestedDescription: 'Refund Example Shop: Blue lamp',
      });
    });

    it('does not guess if an unknown payment has the same amount', async () => {
      const results = await match([
        createTransaction('refund', 'Klarna Refund', '50', '2026-04-10', REFUND),
        createTransaction('1', REFERENCE, '50', '2026-03-20'),
        createTransaction('2', '1000000000002', '50', '2026-03-25'),
      ]);
      expect(results.get('refund')?.matchedOrders).toEqual([]);
    });

    it('ignores payments made after the refund', async () => {
      const results = await match([
        createTransaction('refund', 'Klarna Refund', '50', '2026-03-10', REFUND),
        createTransaction('1', REFERENCE, '50', '2026-03-20'),
      ]);
      expect(results.get('refund')?.matchedOrders).toEqual([]);
    });
  });

  it('keeps existing notes and the reference when applying', async () => {
    api.getTransaction.mockResolvedValue(
      createTransaction('1', REFERENCE, '50', '2026-03-20', { notes: 'Bank', tags: ['booked'] })
    );

    const result = await extender.applyDescriptions([
      { transactionId: '1', journalId: 'journal-1', newDescription: 'Shop', newNotes: 'Details' },
      { transactionId: '1', journalId: 'missing', newDescription: 'Shop' },
    ]);

    expect(result.successful).toEqual(['1']);
    expect(result.failed).toHaveLength(1);
    expect(api.updateTransaction).toHaveBeenCalledExactlyOnceWith('1', 'journal-1', {
      description: 'Shop',
      tags: ['booked', KLARNA_EXTENDER_TAG],
      notes: `Bank\n\nDetails\nPayment reference: ${REFERENCE}`,
    });
  });
});
