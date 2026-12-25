import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PAYPAL, parsePayPalExport, parsePayPalRows } from './paypalExport.js';
import { parsePayPalAmount } from './paypalPayments.js';
import { getProviderTag, PurchaseExtender } from './purchaseExtender.js';
import { parsePurchaseFile } from './purchaseFile.js';
import { mentionsPayee } from '../utils/payee.js';
import type {
  Purchase,
  PurchaseMatchResult,
  PurchaseProvider,
} from '../../shared/types/purchases.js';
import { createPurchaseMatchResult } from '../../shared/utils/purchaseMatching.js';
import type { FireflyApiClient } from '../clients/firefly.js';
import type { FireflyTransaction, FireflyTransactionSplit } from '../../shared/types/firefly.js';

const HEADERS = [
  'Datum',
  'Name',
  'Typ',
  'Status',
  'Währung',
  'Brutto',
  'Transaktionscode',
  'Zugehöriger Transaktionscode',
] as const;

type Row = Partial<Record<(typeof HEADERS)[number], string>>;

const CARD = 'Allgemeine Gutschrift auf Kreditkarte';
const CARD_REFUND = 'Allgemeine Abbuchung von Kreditkarte';
// PayPal exports this type with a trailing space
const BANK = 'Bankgutschrift auf PayPal-Konto ';

function createCsv(rows: Row[]): string {
  const toLine = (values: string[]) => values.map((value) => `"${value}"`).join(',');
  return [
    toLine([...HEADERS]),
    ...rows.map((row) => {
      const full: Row = {
        Typ: 'PayPal Express-Zahlung',
        Status: 'Abgeschlossen',
        Währung: 'EUR',
        ...row,
      };
      return toLine(HEADERS.map((header) => full[header] ?? ''));
    }),
  ].join('\n');
}

/** A purchase and the row for its funding */
function createPurchase(
  code: string,
  name: string,
  date: string,
  amount: string,
  funding: Row = {}
): Row[] {
  return [
    { Datum: date, Name: name, Brutto: `-${amount}`, Transaktionscode: code },
    {
      Datum: date,
      Typ: CARD,
      Brutto: amount,
      Transaktionscode: `${code}-FUNDING`,
      'Zugehöriger Transaktionscode': code,
      ...funding,
    },
  ];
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
      created_at: date,
      updated_at: date,
      user: '1',
      group_title: null,
      transactions: [
        {
          transaction_journal_id: `journal-${id}`,
          type: 'withdrawal',
          date: `${date}T00:00:00+01:00`,
          description,
          amount,
          currency_code: 'EUR',
          source_name: 'Credit Card',
          destination_name: 'Shop',
          due_date: null,
          tags: [],
          ...overrides,
        } as FireflyTransactionSplit,
      ],
    },
  };
}

const PAYPAL_TAG = getProviderTag('PayPal');

describe('PayPal', () => {
  let api: FireflyApiClient;
  let extender: PurchaseExtender;

  beforeEach(() => {
    api = {
      getAllTransactions: vi.fn().mockResolvedValue([]),
      getTransaction: vi.fn(),
      updateTransaction: vi.fn().mockResolvedValue({}),
    } as unknown as FireflyApiClient;
    extender = new PurchaseExtender(api);
  });

  async function match(
    rows: Row[],
    transactions: FireflyTransaction[]
  ): Promise<Record<string, string | null>> {
    extender.clearPurchases();
    extender.addPurchases({ provider: PAYPAL, purchases: parsePayPalExport(createCsv(rows)) });
    vi.mocked(api.getAllTransactions).mockResolvedValue(transactions);
    const results = await extender.matchTransactions();
    return Object.fromEntries(
      results.map((r) => [r.transactionId, r.matchedPurchases[0]?.id ?? null])
    );
  }

  describe('parsePayPalRows', () => {
    it('attaches card and pending bank payments to their purchase', () => {
      const transactions = parsePayPalRows(
        createCsv([
          ...createPurchase('P1', 'Example Shop', '05.03.2024', '12,50'),
          ...createPurchase('P2', 'Other Shop', '06.03.2024', '7,00', {
            Typ: BANK,
            Status: 'Ausstehend',
          }),
        ])
      );

      expect(transactions.map((t) => t.transactionCode)).toEqual(['P1', 'P2']);
      expect(transactions[0].payments).toEqual([
        { date: '2024-03-05', amount: 12.5, currency: 'EUR' },
      ]);
      expect(transactions[1].payments).toEqual([
        { date: '2024-03-06', amount: 7, currency: 'EUR' },
      ]);
    });

    it('leaves out reversed payments and currency conversions', () => {
      const transactions = parsePayPalRows(
        createCsv([
          ...createPurchase('P1', 'Example Shop', '05.03.2024', '12,50', {
            Typ: BANK,
            Status: 'Ausstehend',
          }),
          {
            Datum: '07.03.2024',
            Typ: 'Rückbuchung von ACH-Gutschrift',
            Status: 'Abgelehnt',
            Brutto: '-12,50',
            Transaktionscode: 'R1',
            'Zugehöriger Transaktionscode': 'P1-FUNDING',
          },
          {
            Datum: '05.03.2024',
            Typ: 'Allgemeine Währungsumrechnung',
            Brutto: '-12,50',
            Transaktionscode: 'C1',
            'Zugehöriger Transaktionscode': 'P1',
          },
        ])
      );

      expect(transactions.map((t) => t.transactionCode)).toEqual(['P1']);
      expect(transactions[0].payments).toBeUndefined();
    });

    it('keeps payments whose purchase is not in the export', () => {
      const [, funding] = createPurchase('P1', 'Example Shop', '05.03.2024', '12,50');

      const [transaction] = parsePayPalRows(createCsv([funding]));

      expect(transaction.transactionCode).toBe('P1-FUNDING');
      expect(transaction.payments).toHaveLength(1);
    });
  });

  describe('matching', () => {
    it('matches by exact payment and date without the payee in the booking text', async () => {
      expect(
        await match(createPurchase('P1', 'Example Shop', '05.03.2024', '12,50'), [
          createTransaction('1', 'PAYPAL *XY123', '12.50', '2024-03-08'),
        ])
      ).toEqual({ 1: 'P1' });
    });

    it('matches the charged amount when it differs from the price', async () => {
      const [purchase, funding] = createPurchase('P1', 'Example Shop', '05.03.2024', '20,00');

      expect(
        await match(
          [
            { ...purchase, Währung: 'USD' },
            { ...funding, Brutto: '18,40' },
          ],
          [createTransaction('1', 'PAYPAL *XY123', '18.40', '2024-03-06')]
        )
      ).toEqual({ 1: 'P1' });
    });

    it('does not compare amounts in different currencies', async () => {
      expect(
        await match(
          createPurchase('P1', 'Example Shop', '05.03.2024', '12,50', { Währung: 'USD' }),
          [createTransaction('1', 'PAYPAL *XY123', '12.50', '2024-03-06')]
        )
      ).toEqual({ 1: null });
    });

    it('does not match payments that are too old', async () => {
      expect(
        await match(createPurchase('P1', 'Example Shop', '05.03.2024', '12,50'), [
          createTransaction('1', 'PAYPAL *XY123', '12.50', '2024-03-20'),
        ])
      ).toEqual({ 1: null });
    });

    it('uses each payment only once', async () => {
      expect(
        await match(createPurchase('P1', 'Example Shop', '05.03.2024', '12,50'), [
          createTransaction('1', 'PAYPAL *XY123', '12.50', '2024-03-09'),
          createTransaction('2', 'PAYPAL *XY123', '12.50', '2024-03-06'),
        ])
      ).toEqual({ 1: null, 2: 'P1' });
    });

    it('prefers the receipt date over the booking date', async () => {
      expect(
        await match(
          [
            ...createPurchase('P1', 'First Shop', '01.03.2024', '9,99'),
            ...createPurchase('P2', 'Second Shop', '05.03.2024', '9,99'),
          ],
          [
            createTransaction('1', 'PAYPAL *XY123', '9.99', '2024-03-06', {
              due_date: '2024-03-01T00:00:00+01:00',
            }),
          ]
        )
      ).toEqual({ 1: 'P1' });
    });

    it('uses the payee to tell equal payments apart', async () => {
      const rows = [
        ...createPurchase('P1', 'First Shop', '05.03.2024', '9,99'),
        ...createPurchase('P2', 'Second Shop', '05.03.2024', '9,99'),
      ];

      expect(
        await match(rows, [createTransaction('1', 'PAYPAL *SECONDSHO', '9.99', '2024-03-06')])
      ).toEqual({ 1: 'P2' });
      expect(
        await match(rows, [createTransaction('1', 'PAYPAL *XY123', '9.99', '2024-03-06')])
      ).toEqual({ 1: null });
    });

    it('matches refunds with deposits only', async () => {
      const refund: Row = {
        Datum: '12.03.2024',
        Typ: CARD_REFUND,
        Brutto: '-12,50',
        Transaktionscode: 'R1',
        'Zugehöriger Transaktionscode': 'P1',
      };

      expect(
        await match(
          [...createPurchase('P1', 'Example Shop', '01.03.2024', '12,50'), refund],
          [
            createTransaction('1', 'PAYPAL *XY123', '12.50', '2024-03-14'),
            createTransaction('2', 'PAYPAL *XY123', '12.50', '2024-03-14', { type: 'deposit' }),
          ]
        )
      ).toEqual({ 1: null, 2: 'P1' });
    });

    it('still matches PayPal transactions without a listed payment', async () => {
      const [purchase] = createPurchase('PCODE1', 'Example Shop', '05.03.2024', '12,50');

      expect(
        await match(
          [purchase],
          [createTransaction('1', 'PayPal Example Shop', '12.50', '2024-03-05')]
        )
      ).toEqual({ 1: 'PCODE1' });
      expect(
        await match([purchase], [createTransaction('1', 'PayPal PCODE1', '12.50', '2024-03-20')])
      ).toEqual({ 1: 'PCODE1' });
    });

    it('skips processed transactions and transfers', async () => {
      expect(
        await match(createPurchase('P1', 'Example Shop', '05.03.2024', '12,50'), [
          createTransaction('1', 'PayPal', '12.50', '2024-03-06', { tags: [PAYPAL_TAG] }),
          createTransaction('2', 'PayPal', '12.50', '2024-03-06', { type: 'transfer' }),
        ])
      ).toEqual({});
    });
  });

  it('leaves out transactions that only have the code in their notes', async () => {
    const notes = 'PayPal payment: PCODE1';
    const other = { destination_name: 'Example Shop', notes };
    expect(
      await match(createPurchase('PCODE1', 'Example Shop', '05.03.2024', '12,50'), [
        createTransaction('1', 'Example Shop: Lamp', '12.50', '2024-03-06', other),
        createTransaction('2', 'PCODE1', '12.50', '2024-03-06', other),
      ])
    ).toEqual({ 2: 'PCODE1' });
  });

  it('suggests details of all purchases assigned to one transaction', () => {
    const purchases = parsePayPalExport(
      createCsv([
        ...createPurchase('P1', 'First Shop', '05.03.2024', '12,50'),
        ...createPurchase('P2', 'Second Shop', '06.03.2024', '7,00'),
      ])
    );

    const result = createPurchaseMatchResult({
      transactionId: '1',
      transaction: createTransaction('1', 'PAYPAL', '19.50', '2024-03-07').attributes
        .transactions[0],
      matchedPurchases: purchases,
      matchMethod: 'manual',
    });

    expect(result.suggestedDescription).toBe('First Shop | Second Shop');
    expect(result.suggestedNotes).toContain('PayPal payment: P1');
    expect(result.suggestedNotes).toContain('PayPal payment: P2');
  });

  it('keeps existing notes when applying a match', async () => {
    vi.mocked(api.getTransaction).mockResolvedValue(
      createTransaction('1', 'PAYPAL *XY123', '12.50', '2024-03-06', { notes: 'Statement text' })
    );

    const result = await extender.applyDescriptions([
      {
        transactionId: '1',
        journalId: 'journal-1',
        newDescription: 'New',
        newNotes: 'Details',
        providers: ['PayPal'],
      },
    ]);

    expect(result.successful).toEqual(['1']);
    expect(api.updateTransaction).toHaveBeenCalledWith('1', 'journal-1', {
      description: 'New',
      notes: 'Statement text\n\nDetails',
      tags: [PAYPAL_TAG],
    });
  });
});

describe('a provider with references and approximate dates', () => {
  const REFERENCE = '1000000000001';
  const PROVIDER: PurchaseProvider = {
    name: 'PayLater',
    keywords: ['paylater'],
    referencePattern: '(?<!\\d)\\d{13}(?!\\d)',
    paymentDates: 'approximate',
  };
  const PAYLATER_TAG = getProviderTag(PROVIDER.name);
  const REFUND = {
    type: 'deposit',
    source_name: 'PayLater Bank',
    destination_name: 'Checking',
  } as const;

  const createPurchase = (overrides: Partial<Purchase> = {}): Purchase => ({
    provider: PROVIDER.name,
    id: REFERENCE,
    references: [REFERENCE],
    merchant: 'Example Shop',
    total: 50,
    currency: 'EUR',
    date: '2026-03-01',
    items: [{ name: 'Blue lamp', amount: 50 }],
    payments: [{ date: '2026-03-22', amount: 50 }],
    ...overrides,
  });

  const api = {
    getAllTransactions: vi.fn(),
    getTransaction: vi.fn(),
    updateTransaction: vi.fn(),
  };
  let extender: PurchaseExtender;

  const load = (...purchases: Purchase[]) => {
    extender.clearPurchases();
    extender.addPurchases({ provider: PROVIDER, purchases });
  };
  const pay = (
    id: string,
    description: string,
    amount: string,
    date: string,
    overrides: Partial<FireflyTransactionSplit> = {}
  ) =>
    createTransaction(id, description, amount, date, {
      destination_name: 'PAYLATER',
      ...overrides,
    });

  beforeEach(() => {
    vi.resetAllMocks();
    extender = new PurchaseExtender(api as unknown as FireflyApiClient);
    load(createPurchase());
  });

  async function match(...transactions: FireflyTransaction[]) {
    api.getAllTransactions.mockResolvedValue(transactions);
    const results = await extender.matchTransactions();
    return new Map(results.map((result) => [result.transactionId, result]));
  }
  const countMatches = (results: Map<string, PurchaseMatchResult>) =>
    [...results.values()].flatMap(({ matchedPurchases }) => matchedPurchases).length;

  it('leaves out transfers and interest of an own account there', async () => {
    api.getAllTransactions.mockResolvedValue([
      pay('payment', 'Transfer', '50', '2026-03-20', {
        destination_name: 'Unknown',
        notes: `Ref ${REFERENCE}`,
      }),
      pay('savings', 'Savings', '50', '2026-03-20', { type: 'transfer' }),
      pay('interest', 'Interest', '1', '2026-03-20', { type: 'deposit', source_name: 'Cash' }),
      pay('other', 'Groceries', '50', '2026-03-20', { destination_name: 'Market' }),
    ]);
    expect((await extender.findTransactions()).map(({ id }) => id)).toEqual(['payment']);
  });

  it('matches by reference and reports other payments with it', async () => {
    const results = await match(
      pay('first', REFERENCE, '50', '2026-03-20'),
      pay('second', 'Transfer', '50', '2026-03-25', { notes: `Ref ${REFERENCE}` }),
      pay('unknown', '1000000000002', '50', '2026-03-20'),
      pay('longer', `9${REFERENCE}`, '49', '2026-03-20')
    );
    expect(results.get('first')).toMatchObject({
      matchedPurchases: [{ id: REFERENCE }],
      matchConfidence: 1,
      suggestedDescription: 'Example Shop: Blue lamp',
      relatedPayments: [{ transactionId: 'second', amount: 50 }],
    });
    expect(results.get('second')?.matchedPurchases).toHaveLength(1);
    expect(results.get('unknown')).toMatchObject({ matchedPurchases: [], relatedPayments: [] });
    expect(results.get('longer')?.matchedPurchases).toEqual([]);
  });

  it('names unexpected amounts', async () => {
    const results = await match(pay('part', REFERENCE, '20', '2026-03-20'));
    expect(results.get('part')?.suggestedNotes).toContain('Booked amount: 20.00 EUR (differs');
  });

  it('matches by amount and date, unless the bank names another shop', async () => {
    const results = await match(pay('1', 'Purchase at Example Shop', '50', '2026-03-20'));
    expect(countMatches(results)).toBe(1);

    for (const transaction of [
      pay('shop', 'Purchase at Elsewhere', '50', '2026-03-20'),
      pay('shop', 'PayLater *Elsewhere', '50', '2026-03-20'),
      pay('early', 'PayLater', '50', '2026-03-07'),
      pay('late', 'PayLater', '50', '2026-04-06'),
      pay('amount', 'PayLater', '50.01', '2026-03-20'),
      pay('currency', 'PayLater', '50', '2026-03-20', { currency_code: 'USD' }),
    ]) {
      expect(countMatches(await match(transaction)), transaction.id).toBe(0);
    }
  });

  it('does not guess between equal transactions or purchases', async () => {
    const twoPayments = await match(
      pay('1', 'PayLater', '50', '2026-03-20'),
      pay('2', 'PayLater', '50', '2026-03-22')
    );
    expect(countMatches(twoPayments)).toBe(0);

    load(createPurchase(), createPurchase({ id: 'other', references: [] }));
    expect(countMatches(await match(pay('1', 'PayLater', '50', '2026-03-20')))).toBe(0);
  });

  it('does not use a payment twice, even if it was processed before', async () => {
    const results = await match(
      pay('paid', REFERENCE, '50', '2026-03-20', { tags: [PAYLATER_TAG] }),
      pay('other', 'PayLater', '50', '2026-03-21')
    );
    expect(results.has('paid')).toBe(false);
    expect(results.get('other')?.matchedPurchases).toEqual([]);
  });

  it('matches instalments, but neither open ones nor the total', async () => {
    load(
      createPurchase({
        references: [],
        total: 90,
        items: [
          { name: 'Blue lamp', amount: 90, quantity: 2 },
          { name: 'Red chair', amount: 10, returned: true },
        ],
        payments: [
          { date: '2026-03-04', amount: 30 },
          { date: '2026-04-04', amount: 30 },
          { date: '2026-05-04', amount: 30, open: true },
        ],
      })
    );
    const results = await match(
      pay('1', 'Purchase at Example Shop', '30', '2026-03-04'),
      pay('2', 'Purchase at Example Shop', '30', '2026-03-28'),
      pay('3', 'Purchase at Example Shop', '30', '2026-05-04'),
      pay('total', 'Purchase at Example Shop', '90', '2026-03-04')
    );
    expect(results.get('1')?.matchedPurchases).toHaveLength(1);
    expect(results.get('2')?.matchedPurchases).toHaveLength(1);
    expect(results.get('3')?.matchedPurchases).toEqual([]);
    expect(results.get('total')?.matchedPurchases).toEqual([]);
    expect(results.get('1')?.suggestedDescription).toBe('Example Shop: 2 x Blue lamp');
    expect(results.get('1')?.suggestedNotes).toContain('Red chair (10.00 EUR, returned)');
    expect(results.get('1')?.suggestedNotes).toContain('2026-05-04: 30.00 EUR (open)');
  });

  it('finds a refund through the refunded payment only if there is no doubt', async () => {
    const refund = pay('refund', 'PayLater Refund', '50', '2026-04-10', REFUND);
    const paid = pay('1', REFERENCE, '50', '2026-03-20', { tags: [PAYLATER_TAG] });

    expect((await match(refund, paid)).get('refund')).toMatchObject({
      matchedPurchases: [{ id: REFERENCE }],
      suggestedDescription: 'Refund Example Shop: Blue lamp',
    });
    const unknown = pay('2', '1000000000002', '50', '2026-03-25');
    expect((await match(refund, paid, unknown)).get('refund')?.matchedPurchases).toEqual([]);
    const later = pay('1', REFERENCE, '50', '2026-04-20');
    expect((await match(refund, later)).get('refund')?.matchedPurchases).toEqual([]);
  });

  it('keeps existing notes and the reference when applying', async () => {
    api.getTransaction.mockResolvedValue(
      pay('1', REFERENCE, '50', '2026-03-20', { notes: 'Bank', tags: ['booked'] })
    );
    const change = { transactionId: '1', newDescription: 'Shop', providers: ['PayLater'] };
    const result = await extender.applyDescriptions([
      { ...change, journalId: 'journal-1', newNotes: 'Details' },
      { ...change, journalId: 'missing' },
    ]);

    expect(result.successful).toEqual(['1']);
    expect(result.failed).toHaveLength(1);
    expect(api.updateTransaction).toHaveBeenCalledExactlyOnceWith('1', 'journal-1', {
      description: 'Shop',
      tags: ['booked', PAYLATER_TAG],
      notes: `Bank\n\nDetails\nPayment reference: ${REFERENCE}`,
    });
  });

  it('does not mix up providers with equal amounts', async () => {
    const [paypal] = parsePayPalExport(
      createCsv([
        { Datum: '21.03.2026', Name: 'Other Shop', Brutto: '-50,00', Transaktionscode: 'P1' },
        {
          Datum: '21.03.2026',
          Typ: CARD,
          Brutto: '50,00',
          Transaktionscode: 'F1',
          'Zugehöriger Transaktionscode': 'P1',
        },
      ])
    );
    extender.addPurchases({ provider: PAYPAL, purchases: [paypal] });
    const results = await match(
      pay('1', 'PayLater', '50', '2026-03-21'),
      pay('2', 'PAYPAL *XY123', '50', '2026-03-21', { destination_name: 'PayPal' })
    );
    expect(results.get('1')?.matchedPurchases).toMatchObject([{ provider: 'PayLater' }]);
    expect(results.get('2')?.matchedPurchases).toMatchObject([{ provider: 'PayPal' }]);
  });
});

describe('parsePurchaseFile', () => {
  const file = (changes: object = {}) =>
    JSON.stringify({
      format: 'purchases',
      version: 1,
      provider: { name: 'PayLater', keywords: ['paylater'] },
      purchases: [{ id: '1', merchant: 'Example Shop', total: 5, currency: 'EUR' }],
      ...changes,
    });

  it('reads purchase files and PayPal exports', () => {
    expect(parsePurchaseFile(file())).toEqual({
      provider: { name: 'PayLater', keywords: ['paylater'] },
      purchases: [
        { provider: 'PayLater', id: '1', merchant: 'Example Shop', total: 5, currency: 'EUR' },
      ],
    });
    const csv = `\uFEFF${createCsv(createPurchase('P1', 'Example Shop', '05.03.2024', '12,50'))}`;
    expect(parsePurchaseFile(csv)).toMatchObject({
      provider: { name: 'PayPal' },
      purchases: [{ id: 'P1', date: '2024-03-05', total: 12.5, references: ['P1'] }],
    });
  });

  it('tells what is wrong', () => {
    expect(() => parsePurchaseFile('a,b')).toThrow('Unknown file format');
    expect(() => parsePurchaseFile(file({ version: 2 }))).toThrow('version');
    const purchases = [{ id: '1', merchant: '', total: '5', currency: 'EUR' }];
    expect(() => parsePurchaseFile(file({ purchases }))).toThrow('purchases.0.total');
    const provider = { name: 'X', keywords: ['x'], referencePattern: '(' };
    expect(() => parsePurchaseFile(file({ provider }))).toThrow('regular expression');
  });
});

describe('parsePayPalAmount', () => {
  it.each([
    ['-7,99', -7.99],
    ['-7.99', -7.99],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['1.234', 1234],
    ['3', 3],
    ['', 0],
  ])('parses %s', (text, expected) => {
    expect(parsePayPalAmount(text)).toBe(expected);
  });
});

describe('mentionsPayee', () => {
  it.each([
    ['PAYPAL *EXAMPLESHO', 'Example Shop Ltd', true],
    ['PAYPAL *MY BAKERY', 'Bakery GmbH', true],
    ['Your purchase at Example Shop', 'Example Shop Ltd', true],
    ['PAYPAL *XY123', 'Example Shop Ltd', false],
    ['PayPal Europe, Other GmbH', 'Example Europe GmbH', false],
    ['PAYPAL *XY123', '', false],
  ])('%s / %s', (description, payee, expected) => {
    expect(mentionsPayee(description, payee)).toBe(expected);
  });
});
