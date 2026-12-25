import { z } from 'zod';
import type { Purchase, PurchaseFile, PurchaseProvider } from '../../shared/types/purchases.js';
import { isPayPalExport, parsePayPalExport, PAYPAL } from './paypalExport.js';

const text = z.string().min(1);
const amount = z.number().finite();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date like 2030-01-31');
const pattern = text.refine((value) => {
  try {
    return Boolean(new RegExp(value));
  } catch {
    return false;
  }
}, 'Invalid regular expression');

const purchaseFileSchema: z.ZodType<PurchaseFile> = z.object({
  format: z.literal('purchases'),
  version: z.literal(1),
  provider: z.object({
    name: text.max(50),
    keywords: z.array(text).min(1),
    referencePattern: pattern.optional(),
    paymentDates: z.enum(['exact', 'approximate']).optional(),
    listsRefunds: z.boolean().optional(),
    includeOwnAccount: z.boolean().optional(),
  }),
  purchases: z.array(
    z.object({
      id: text,
      merchant: z.string(),
      date: day.optional(),
      total: amount,
      currency: text,
      // Short texts would be found everywhere
      references: z.array(z.string().min(6)).optional(),
      items: z
        .array(
          z.object({
            name: z.string(),
            quantity: z.number().optional(),
            amount: amount.optional(),
            returned: z.boolean().optional(),
          })
        )
        .optional(),
      payments: z
        .array(
          z.object({
            date: day,
            amount,
            currency: text.optional(),
            open: z.boolean().optional(),
          })
        )
        .optional(),
      shipping: amount.optional(),
      discount: amount.optional(),
      returns: amount.optional(),
      details: z.array(z.object({ label: text, value: z.string() })).optional(),
    })
  ),
});

export interface ParsedPurchases {
  provider: PurchaseProvider;
  purchases: Purchase[];
}

/** Read a file in the format "purchases" or a PayPal export, with an error that tells what is wrong */
export function parsePurchaseFile(content: string): ParsedPurchases {
  if (isPayPalExport(content)) return { provider: PAYPAL, purchases: parsePayPalExport(content) };

  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new Error('Unknown file format');
  }
  const result = purchaseFileSchema.safeParse(json);
  if (!result.success) {
    const [issue] = result.error.issues;
    throw new Error(`${issue.path.join('.') || 'file'}: ${issue.message}`);
  }
  const { provider, purchases } = result.data;
  return {
    provider,
    purchases: purchases.map((purchase) => ({ ...purchase, provider: provider.name })),
  };
}
