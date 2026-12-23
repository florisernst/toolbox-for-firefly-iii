import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

// The user script is served as it is, so it is no module that could be imported
const script = readFileSync('public/klarna-purchase-exporter.user.js', 'utf8');
const scriptModule: { exports: any } = { exports: {} };
new Function('module', script)(scriptModule);
const { groupPayments, filterByYear, buildPurchase, parseAmountText } = scriptModule.exports;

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
});
