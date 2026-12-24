import { Router, Request, Response } from 'express';
import { getFireflyApi } from '../clients/firefly.js';
import { isFireflyConfigured } from '../config/index.js';
import { asyncHandler, badRequest, setupSSE, importRateLimit } from '../middleware/index.js';
import {
  validateBody,
  converterImportSchema,
  cardStatementSchema,
  type ConverterImportBody,
  type CardStatementBody,
} from '../utils/index.js';
import { convertCardStatement } from '../services/cardStatement.js';
import { importTransactions } from '../services/importTransactions.js';

const router = Router();

// Middleware to check Firefly III configuration (optional for converter)
const requireFirefly = (_req: Request, _res: Response, next: () => void) => {
  if (!isFireflyConfigured()) {
    throw badRequest(
      'Firefly III is not configured. Please set FIREFLY_API_URL and FIREFLY_API_TOKEN.'
    );
  }
  next();
};

/**
 * POST /api/converter/import
 * Import converted transactions directly into Firefly III
 * Body: { transactions: FireflyTransactionSplit[], options?: ImportOptions }
 * Rate limited to prevent excessive API calls to Firefly III
 */
router.post(
  '/import',
  requireFirefly,
  importRateLimit,
  validateBody(converterImportSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { transactions, options } = req.body as ConverterImportBody;

    const result = await importTransactions(getFireflyApi(), transactions, options);
    const results = {
      successful: result.successful.map((row) => `Row ${row}`),
      skipped: result.skipped.length,
      failed: result.failed.map(({ row, error }) => ({ index: row - 1, error })),
    };

    res.json({
      success: true,
      data: results,
      message: `Imported ${results.successful.length} of ${transactions.length} transactions`,
    });
  })
);

/**
 * POST /api/converter/stream-import
 * Import converted transactions with SSE progress streaming
 * Body: { transactions: FireflyTransactionSplit[], options?: ImportOptions }
 * Rate limited to prevent excessive API calls to Firefly III
 */
router.post(
  '/stream-import',
  requireFirefly,
  importRateLimit,
  validateBody(converterImportSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const sse = setupSSE(res);

    try {
      const { transactions, options } = req.body as ConverterImportBody;

      sse.send('progress', { current: 0, total: transactions.length });
      const result = await importTransactions(getFireflyApi(), transactions, options, (current) =>
        sse.send('progress', { current, total: transactions.length })
      );

      sse.send('result', {
        successful: result.successful.length,
        skipped: result.skipped.length,
        failed: result.failed.length,
        errors: result.failed.map(({ row, error }) => `Row ${row}: ${error}`),
      });
      sse.end();
    } catch (error) {
      sse.error(error instanceof Error ? error.message : 'Failed to import transactions');
    }
  })
);

/**
 * POST /api/converter/card-statement
 * Convert a credit card statement to a CSV that needs no further mapping
 */
router.post(
  '/card-statement',
  requireFirefly,
  validateBody(cardStatementSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { content } = req.body as CardStatementBody;
    const fireflyApi = getFireflyApi();
    const [asset, expense, revenue] = await Promise.all([
      fireflyApi.getAllAccounts('asset'),
      fireflyApi.getAllAccounts('expense'),
      fireflyApi.getAllAccounts('revenue'),
    ]);

    let csv: string;
    try {
      csv = convertCardStatement(content, { asset, expense, revenue });
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : 'Failed to read the statement');
    }
    res.json({ success: true, data: { csv } });
  })
);

/**
 * GET /api/converter/accounts
 * Get list of accounts for mapping validation
 */
router.get(
  '/accounts',
  requireFirefly,
  asyncHandler(async (_req: Request, res: Response) => {
    const fireflyApi = getFireflyApi();
    const accounts = await fireflyApi.getAccounts();

    res.json({ success: true, data: accounts });
  })
);

/**
 * GET /api/converter/categories
 * Get list of categories for mapping validation
 */
router.get(
  '/categories',
  requireFirefly,
  asyncHandler(async (_req: Request, res: Response) => {
    const fireflyApi = getFireflyApi();
    const categories = await fireflyApi.getCategories();

    res.json({ success: true, data: categories });
  })
);

export default router;
