import { z } from 'zod';
import type { KlarnaOrder } from '../../shared/types/app.js';

const text = z.string().nullish();
const amount = z.number().finite();

/** File written by the user script "Klarna Purchase Exporter" */
const klarnaExportSchema = z.object({
  format: z.literal('klarna-purchases'),
  version: z.literal(1),
  exportedAt: z.string(),
  purchases: z.array(
    z.object({
      id: z.string().min(1),
      merchant: z.string(),
      date: text,
      reference: text,
      klarnaReference: text,
      merchantReference: text,
      total: amount.nullish(),
      currency: text,
      items: z.array(
        z.object({
          name: z.string(),
          quantity: z.number(),
          amount,
          returned: z.boolean().optional(),
        })
      ),
      shipping: amount.optional(),
      discount: amount.optional(),
      returns: amount.optional(),
      payments: z.array(
        z.object({ date: text, amount, currency: z.string(), status: z.enum(['paid', 'open']) })
      ),
    })
  ),
});

/**
 * Read the purchases exported from the Klarna website. Returns null if it is another file.
 */
export function parseKlarnaExport(content: string): KlarnaOrder[] | null {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    return null;
  }

  const result = klarnaExportSchema.safeParse(json);
  if (!result.success) return null;

  const { exportedAt, purchases } = result.data;
  return purchases.map((purchase) => {
    const payments = purchase.payments.flatMap(({ date, amount, status }) =>
      date ? [{ date, amount, paid: status === 'paid' }] : []
    );
    const total = purchase.total ?? payments.reduce((sum, payment) => sum + payment.amount, 0);

    return {
      id: purchase.reference || purchase.klarnaReference || purchase.id,
      reference: purchase.reference || undefined,
      merchant: purchase.merchant,
      total,
      amountsDue: [...new Set([total, ...payments.map((payment) => payment.amount)])],
      currency: purchase.currency || 'EUR',
      orderDate: purchase.date || undefined,
      updatedAt: exportedAt.slice(0, 10),
      payments,
      klarnaOrderReference: purchase.klarnaReference || undefined,
      merchantOrderReference: purchase.merchantReference || undefined,
      items: purchase.items.map(({ name, quantity, amount, returned }) => ({
        title: quantity > 1 ? `${quantity} x ${name}` : name,
        amount,
        ...(returned && { returned }),
      })),
      shipping: purchase.shipping,
      discount: purchase.discount,
      returns: purchase.returns,
    };
  });
}

/**
 * Keep one entry per purchase. Klarna sends several emails per purchase, of which the latest one
 * counts, but the export of the website knows more than any email. The amounts due are collected
 * from all of them.
 */
export function mergeKlarnaOrders(orders: KlarnaOrder[]): KlarnaOrder[] {
  const byId = new Map<string, KlarnaOrder>();
  const bestLast = [...orders].sort(
    (a, b) =>
      Number(!!a.payments) - Number(!!b.payments) ||
      (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '')
  );

  for (const order of bestLast) {
    const previous = byId.get(order.id);
    byId.set(order.id, {
      ...order,
      items: order.items.length > 0 ? order.items : (previous?.items ?? []),
      amountsDue: [...new Set([...(previous?.amountsDue ?? []), ...order.amountsDue])],
      fees: order.fees ?? previous?.fees,
    });
  }

  return [...byId.values()].sort((a, b) =>
    (b.orderDate ?? b.updatedAt ?? '').localeCompare(a.orderDate ?? a.updatedAt ?? '')
  );
}
