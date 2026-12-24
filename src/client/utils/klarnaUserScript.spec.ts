import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';

// The user script is served as it is, so it is no module that could be imported
const script = readFileSync('public/klarna-purchase-exporter.user.js', 'utf8');
const scriptModule: { exports: any } = { exports: {} };
new Function('module', script)(scriptModule);
const { groupPayments, filterByYear, buildPurchase, parseAmountText, buildSavingsRows, toCsv } =
  scriptModule.exports;

describe('Klarna Purchase Exporter user script', () => {
  const payment = (order: number, date: string, amount: number, title = 'Example Shop') => ({
    title: { value: title },
    details: { value: [{ masked_id: '••••\u00a01234' }] },
    actions: [
      {
        type: 'navigate-to-transaction-detail-page',
        value: { transaction_krn: `krn:order:${order}`, capture_krn: `krn:capture:${order}` },
      },
    ],
    metadata: { calendar_date: date, amount: { amount, currency: 'EUR' } },
  });

  const copy = (value: string) => ({
    actions: [{ value: { value, toast_success_message: 'Copied' } }],
  });

  it('groups instalments by purchase, paid and open', () => {
    const groups = groupPayments(
      {
        data: {
          payment_items: [
            payment(1, '2026-04-01', 1000),
            payment(2, '2026-03-15', 500),
            payment(1, '2026-03-01', 999),
          ],
        },
      },
      {
        data: {
          payment_items: [payment(1, '2026-05-01', 1000), { title: { value: 'No purchase' } }],
        },
      }
    );

    assert.equal(groups.length, 2);
    assert.deepEqual(
      groups[0].payments.map(({ amount, status, source }: any) => [amount, status, source]),
      [
        [10, 'paid', '1234'],
        [9.99, 'paid', '1234'],
        [10, 'open', '1234'],
      ]
    );
  });

  it('filters by the year of the payments', () => {
    const groups = groupPayments({
      data: {
        payment_items: [
          payment(1, '2025-12-05', 1000),
          payment(1, '2026-01-06', 1000),
          payment(2, '2026-03-15', 500),
        ],
      },
    });
    const orders = (year: string) =>
      filterByYear(groups, year).map((group: any) => group.payments.length);

    assert.deepEqual(orders('2025'), [2]);
    assert.deepEqual(orders('2026'), [2, 1]);
    assert.deepEqual(orders('2024'), []);
    assert.deepEqual(orders(''), [2, 1]);
  });

  it('builds a purchase', () => {
    const [group] = groupPayments({ data: { payment_items: [payment(1, '2026-03-04', 3095)] } });
    const purchase = buildPurchase(
      group,
      {
        createdAt: '2026-03-01T10:00:00.000Z',
        sectionsList: [
          {
            sectionName: 'TransactionHeaderSection',
            sectionData: {
              data: { brand: { displayName: 'Shop' }, mainAmount: { text: '30,95\u00a0€' } },
            },
          },
          { sectionName: 'PaymentDetailsSection', sectionData: { rows: [copy('1000000000001')] } },
          {
            sectionName: 'SupportSection',
            sectionData: { rows: [copy('ABCD1234'), copy('order-1')] },
          },
          {
            sectionName: 'OrderSummarySection',
            sectionData: {
              lineItems: {
                items: [
                  { name: 'Lamp', quantity: 2, totalAmount: { amount: 2600 } },
                  {
                    name: 'Chair',
                    quantity: 1,
                    totalAmount: { amount: 1000 },
                    returnedStatus: 'closed',
                  },
                ],
              },
              oneReceipt: [
                {
                  sections: [
                    {
                      rows: [
                        { id: 'SHIPPING_FEE', title: { content: 'Shipping' }, _rawAmount: 495 },
                        { id: 'RETURNS', title: { content: 'Returns' }, _rawAmount: -1000 },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
      (timestamp: string) => timestamp.slice(0, 10)
    );

    assert.deepEqual(
      { ...purchase, receipt: purchase.receipt.length, payments: purchase.payments.length },
      {
        id: 'krn:order:1',
        captureId: 'krn:capture:1',
        merchant: 'Shop',
        date: '2026-03-01',
        reference: '1000000000001',
        klarnaReference: 'ABCD1234',
        merchantReference: 'order-1',
        total: 30.95,
        currency: 'EUR',
        items: [
          { name: 'Lamp', quantity: 2, amount: 26, returned: false },
          { name: 'Chair', quantity: 1, amount: 10, returned: true },
        ],
        shipping: 4.95,
        returns: -10,
        receipt: 2,
        payments: 1,
        refunds: [],
      }
    );
  });

  it('keeps purchases without items or reference', () => {
    const [group] = groupPayments({ data: { payment_items: [payment(1, '2026-03-04', 3000)] } });
    const purchase = buildPurchase(group, { sectionsList: [] }, String);
    assert.equal(purchase.merchant, 'Example Shop');
    assert.equal(purchase.reference, null);
    assert.deepEqual(purchase.items, []);
  });

  it('reads amounts in different notations', () => {
    assert.equal(parseAmountText('2.511,99\u00a0€'), 2511.99);
    assert.equal(parseAmountText('€2,511.99'), 2511.99);
    assert.equal(parseAmountText('170 €'), 170);
    assert.equal(parseAmountText(undefined), null);
  });

  describe('savings accounts', () => {
    const IBAN = 'DE00 1000 0000 0000 0000 01';
    const node = (krn: string, date: string, value: number, otherParty: object, extra = {}) => ({
      __typename: 'IncomingSEPATransfer',
      krn,
      createdAt: `${date}T10:00:00Z`,
      amount: { value, currency: 'EUR' },
      otherParty,
      ...extra,
    });
    const klarna = { id: 'klarna-other-party', name: 'Klarna' };
    const pool = { __typename: 'PoolTransaction' };
    const accounts = [
      {
        id: 'pot',
        name: 'Holiday',
        iban: 'DE01',
        nodes: [
          node('4', '2026-01-05', -5000, { id: 'main', name: 'Hauptkonto' }, pool),
          node('3', '2026-01-01', -27, klarna, { depositTaxCategory: 'SURCHARGE_TAX' }),
          node('2', '2026-01-01', 512, klarna, {
            __typename: 'DepositFlexibleCapitalizationTransaction',
          }),
          node(
            '1',
            '2025-12-01',
            10000,
            { id: IBAN, name: 'Me' },
            { referenceMessage: 'Rate\n"1"' }
          ),
        ],
      },
      {
        id: 'main',
        isMain: true,
        name: 'Hauptkonto',
        iban: 'DE02',
        nodes: [node('5', '2026-01-05', 5000, { id: 'pot', name: 'Holiday' }, pool)],
      },
    ];
    const toLocalDate = (timestamp: string) => timestamp.slice(0, 10);
    const ids = (options: object) =>
      buildSavingsRows(accounts, { toLocalDate, ...options }).map((row: any) => row.id);

    it('lists transfers between the accounts once', () => {
      expect(ids({})).toEqual(['1', '3', '2', '4']);
      const last = buildSavingsRows(accounts, { toLocalDate }).at(-1);
      expect(last).toMatchObject({ otherName: 'Klarna Girokonto', otherIban: 'DE02', amount: -50 });
    });

    it('filters by year and leaves out accounts that are imported themselves', () => {
      expect(ids({ year: '2025' })).toEqual(['1']);
      expect(ids({ from: '2026-01-02' })).toEqual(['4']);
      expect(ids({ excludedIbans: [IBAN.toLowerCase()] })).toEqual(['3', '2', '4']);
    });

    it('writes CSV', () => {
      const lines = toCsv(buildSavingsRows(accounts, { toLocalDate })).split('\n');
      expect(lines).toHaveLength(6);
      expect(lines[0]).toBe(
        'type,date,amount,currency_code,description,source_name,source_iban,destination_name,' +
          'destination_iban,external_id,notes,signed_amount,account_name,account_iban,opposing_name,' +
          'opposing_iban'
      );
      expect(lines[1]).toBe(
        '"deposit","2025-12-01","100.00","EUR","Rate ""1""","Me","DE00100000000000000001",' +
          '"Holiday","DE01","1","","100.00","Holiday","DE01","Me","DE00100000000000000001"'
      );
      expect(lines[2]).toContain('"withdrawal","2026-01-01","0.27","EUR","Solidaritätszuschlag"');
      expect(lines[2]).toContain('"Holiday","DE01","Klarna","","3","","-0.27"');
      expect(lines[3]).toContain('"deposit","2026-01-01","5.12","EUR","Zinsen"');
      expect(lines[4]).toContain('"transfer","2026-01-05","50.00"');
      expect(lines[4]).toContain('"Holiday","DE01","Klarna Girokonto","DE02","4"');
    });
  });
});
