import { Router, Request, Response } from 'express';
import multer from 'multer';
import { getFireflyApi } from '../clients/firefly.js';
import { PurchaseExtender, getPurchaseExtenderStore } from '../services/index.js';
import { parsePurchaseFile } from '../services/purchaseFile.js';
import { isFireflyConfigured } from '../config/index.js';
import {
  getPersistedSessionId,
  asyncHandler,
  badRequest,
  setupSSE,
  bulkOperationRateLimit,
} from '../middleware/index.js';
import { createLogger } from '../utils/logger.js';
import {
  validateBody,
  purchaseMatchSchema,
  purchaseApplySchema,
  countTransactionsSchema,
  type PurchaseMatchBody,
  type PurchaseApplyBody,
  type CountTransactionsBody,
} from '../utils/index.js';
import type { SkippedFile } from '../../shared/types/purchases.js';

const router = Router();
const logger = createLogger('Purchases');

const MAX_FILES = 50;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: MAX_FILES },
  fileFilter: (_req, file, cb) => {
    if (/\.(csv|json)$/i.test(file.originalname)) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV and JSON files are allowed'));
    }
  },
});

// Use session store with TTL-based lifecycle management
const extenderStore = getPurchaseExtenderStore<PurchaseExtender>();

function getExtender(sessionId: string): PurchaseExtender {
  let extender = extenderStore.get(sessionId);
  if (!extender) {
    extender = new PurchaseExtender(getFireflyApi());
    extenderStore.set(sessionId, extender);
  }
  return extender;
}

// Middleware to check Firefly III configuration
router.use((_req: Request, _res: Response, next) => {
  if (!isFireflyConfigured()) {
    throw badRequest(
      'Firefly III is not configured. Please set FIREFLY_API_URL and FIREFLY_API_TOKEN.'
    );
  }
  next();
});

// Upload PayPal activity reports and purchase files. They are added to those loaded already.
router.post(
  '/upload',
  (req: Request, res: Response, next) => {
    upload.array('files', MAX_FILES)(req, res, (err) => {
      if (err) {
        logger.warn('Multer error', err);
        res.status(400).json({
          success: false,
          error: err instanceof Error ? err.message : 'File upload failed',
        });
        return;
      }
      next();
    });
  },
  asyncHandler(async (req: Request, res: Response) => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) {
      throw badRequest('No files uploaded. Make sure to send them with field name "files".');
    }

    const extender = getExtender(getPersistedSessionId(req));
    const skipped: SkippedFile[] = [];
    for (const file of files) {
      try {
        extender.addPurchases(parsePurchaseFile(file.buffer.toString('utf8')));
      } catch (error) {
        skipped.push({
          // Multer decodes file names as Latin-1, but browsers send UTF-8
          fileName: Buffer.from(file.originalname, 'latin1').toString('utf8'),
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    const purchases = extender.getPurchases();
    logger.info(`Read ${files.length} files, ${purchases.length} purchases loaded`);
    res.json({ success: true, data: { purchases, skipped } });
  })
);

// Clear loaded purchases
router.delete('/', (req: Request, res: Response) => {
  getExtender(getPersistedSessionId(req)).clearPurchases();
  res.json({ success: true, message: 'Purchases cleared' });
});

// Count transactions of the loaded providers (for wizard step 2)
router.post(
  '/count-transactions',
  validateBody(countTransactionsSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const {
      startDate,
      endDate,
      excludeProcessed = true,
      limit = 10,
      offset = 0,
    } = req.body as CountTransactionsBody;
    const extender = getExtender(getPersistedSessionId(req));

    const transactions = (await extender.findTransactions(startDate, endDate)).filter(
      (t) => !excludeProcessed || !extender.isProcessed(t)
    );
    const preview = transactions
      .slice(offset, offset + limit)
      .map((t) => t.attributes.transactions[0]);

    res.json({ success: true, data: { count: transactions.length, transactions: preview } });
  })
);

// Stream match transactions with purchases (SSE)
router.post(
  '/stream-match',
  validateBody(purchaseMatchSchema),
  async (req: Request, res: Response) => {
    const { startDate, endDate, excludeProcessed = true } = req.body as PurchaseMatchBody;
    const extender = getExtender(getPersistedSessionId(req));
    const sse = setupSSE(res, req);

    try {
      for await (const event of extender.streamMatches(startDate, endDate, excludeProcessed)) {
        // Stop processing if client disconnected
        if (!sse.isConnected()) {
          logger.debug('Client disconnected during stream');
          break;
        }
        sse.send(event.type, event.data);
      }
      sse.end();
    } catch (error) {
      logger.error('Error in purchase match stream', error);
      sse.error(error instanceof Error ? error : 'Unknown error');
    }
  }
);

// Apply matched descriptions and notes
// Rate limited to prevent excessive API calls to Firefly III
router.post(
  '/apply',
  bulkOperationRateLimit,
  validateBody(purchaseApplySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { matches } = req.body as PurchaseApplyBody;
    const result = await getExtender(getPersistedSessionId(req)).applyDescriptions(matches);
    res.json({
      success: true,
      data: result,
      message: `Applied ${result.successful.length} descriptions, ${result.failed.length} failed`,
    });
  })
);

export default router;
