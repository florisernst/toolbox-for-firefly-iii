import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PayPalExtender, PAYPAL_EXTENDER_TAG } from './paypalExtender.js';
import { mentionsPayee, parsePayPalAmount } from './paypalPayments.js';
import { createPayPalMatchResult } from '../../shared/utils/extenderMatching.js';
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

describe('PayPalExtender', () => {
  let api: FireflyApiClient;
  let extender: PayPalExtender;

  beforeEach(() => {
    api = {
      getAllTransactions: vi.fn().mockResolvedValue([]),
      getTransaction: vi.fn(),
      updateTransaction: vi.fn().mockResolvedValue({}),
    } as unknown as FireflyApiClient;
    extender = new PayPalExtender(api);
  });

  async function match(
    rows: Row[],
    transactions: FireflyTransaction[]
  ): Promise<Record<string, string | null>> {
    extender.loadTransactions(extender.parseCSVExport(createCsv(rows)));
    extender.clearCachedTransactions();
    vi.mocked(api.getAllTransactions).mockResolvedValue(transactions);
    const results = await extender.matchTransactionsWithPayPal();
    return Object.fromEntries(
      results.map((r) => [r.transactionId, r.matchedPayPalTransactions[0]?.transactionCode ?? null])
    );
  }

  describe('parseCSVExport', () => {
    it('attaches card and pending bank payments to their purchase', () => {
      const transactions = extender.parseCSVExport(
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
      const transactions = extender.parseCSVExport(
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

      const [transaction] = extender.parseCSVExport(createCsv([funding]));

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
          createTransaction('1', 'PayPal', '12.50', '2024-03-06', { tags: [PAYPAL_EXTENDER_TAG] }),
          createTransaction('2', 'PayPal', '12.50', '2024-03-06', { type: 'transfer' }),
        ])
      ).toEqual({});
    });
  });

  it('suggests details of all PayPal transactions assigned to one transaction', () => {
    const paypalTransactions = extender.parseCSVExport(
      createCsv([
        ...createPurchase('P1', 'First Shop', '05.03.2024', '12,50'),
        ...createPurchase('P2', 'Second Shop', '06.03.2024', '7,00'),
      ])
    );

    const result = createPayPalMatchResult({
      transactionId: '1',
      transaction: createTransaction('1', 'PAYPAL', '19.50', '2024-03-07').attributes
        .transactions[0],
      matchedPayPalTransactions: paypalTransactions,
      matchMethod: 'manual',
    });

    expect(result.suggestedDescription).toBe('First Shop | Second Shop');
    expect(result.suggestedNotes).toContain('PayPal Transaction: P1');
    expect(result.suggestedNotes).toContain('PayPal Transaction: P2');
  });

  it('keeps existing notes when applying a match', async () => {
    vi.mocked(api.getTransaction).mockResolvedValue(
      createTransaction('1', 'PAYPAL *XY123', '12.50', '2024-03-06', { notes: 'Statement text' })
    );

    const result = await extender.applyDescriptions([
      { transactionId: '1', journalId: 'journal-1', newDescription: 'New', newNotes: 'Details' },
    ]);

    expect(result.successful).toEqual(['1']);
    expect(api.updateTransaction).toHaveBeenCalledWith('1', 'journal-1', {
      description: 'New',
      notes: 'Statement text\n\nDetails',
      tags: [PAYPAL_EXTENDER_TAG],
    });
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
