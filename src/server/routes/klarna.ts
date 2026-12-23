import { Router, Request, Response } from 'express';
import multer from 'multer';
import { getFireflyApi } from '../clients/firefly.js';
import { KlarnaExtender, getKlarnaExtenderStore } from '../services/index.js';
import { parseKlarnaEmail } from '../services/klarnaEmails.js';
import { mergeKlarnaOrders, parseKlarnaExport } from '../services/klarnaExport.js';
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
  klarnaMatchSchema,
  klarnaApplySchema,
  countTransactionsSchema,
  type KlarnaMatchBody,
  type KlarnaApplyBody,
  type CountTransactionsBody,
} from '../utils/index.js';
import type { KlarnaOrder, KlarnaSkippedFile } from '../../shared/types/app.js';

const router = Router();
const logger = createLogger('Klarna');

const MAX_FILES = 200;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: MAX_FILES },
  fileFilter: (_req, file, cb) => {
    if (/\.(eml|msg|json)$/i.test(file.originalname)) {
      cb(null, true);
    } else {
      cb(new Error('Only .json, .eml and .msg files are allowed'));
    }
  },
});

// Use session store with TTL-based lifecycle management
const extenderStore = getKlarnaExtenderStore<KlarnaExtender>();

function getExtender(sessionId: string): KlarnaExtender {
  let extender = extenderStore.get(sessionId);
  if (!extender) {
    extender = new KlarnaExtender(getFireflyApi());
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

// Upload saved Klarna emails and exports of the Klarna website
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

    const parsed: KlarnaOrder[] = [];
    const skipped: KlarnaSkippedFile[] = [];
    for (const file of files) {
      // Multer decodes file names as Latin-1, but browsers send UTF-8
      const fileName = Buffer.from(file.originalname, 'latin1').toString('utf8');
      try {
        const orders = /\.json$/i.test(fileName)
          ? parseKlarnaExport(file.buffer.toString('utf8'))
          : await parseKlarnaEmail(file.buffer).then((order) => order && [order]);
        if (orders) parsed.push(...orders);
        else skipped.push({ fileName, reason: 'notKlarna' });
      } catch (error) {
        logger.warn('Could not read an uploaded file', error);
        skipped.push({ fileName, reason: 'unreadable' });
      }
    }

    // Uploads add up, so emails can come from several folders
    const extender = getExtender(getPersistedSessionId(req));
    const orders = mergeKlarnaOrders([...extender.getLoadedOrders(), ...parsed]);
    extender.loadOrders(orders);
    logger.info(`Read ${files.length} files, ${orders.length} Klarna orders loaded`);

    res.json({
      success: true,
      data: { orders, skipped },
      message: `Successfully loaded ${orders.length} Klarna orders`,
    });
  })
);

// Clear loaded orders
router.delete('/orders', (req: Request, res: Response) => {
  getExtender(getPersistedSessionId(req)).clearOrders();
  res.json({ success: true, message: 'Orders cleared' });
});

// Count Klarna transactions (for wizard step 2)
router.post(
  '/count-transactions',
  validateBody(countTransactionsSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const {
      startDate,
      endDate,
      excludeProcessed = true,
      limit,
      offset,
    } = req.body as CountTransactionsBody;
    const extender = getExtender(getPersistedSessionId(req));

    const transactions = await extender.findKlarnaTransactions(startDate, endDate);
    const filtered = excludeProcessed
      ? transactions.filter((t) => !extender.isProcessed(t))
      : transactions;

    const previewLimit = limit || 10;
    const previewOffset = offset || 0;
    const preview = filtered
      .slice(previewOffset, previewOffset + previewLimit)
      .map((t) => t.attributes.transactions[0]);

    res.json({
      success: true,
      data: { count: filtered.length, transactions: preview },
    });
  })
);

// Stream match transactions with Klarna orders (SSE)
router.post(
  '/stream-match',
  validateBody(klarnaMatchSchema),
  async (req: Request, res: Response) => {
    const { startDate, endDate, excludeProcessed = true } = req.body as KlarnaMatchBody;
    const extender = getExtender(getPersistedSessionId(req));

    logger.info('Starting Klarna match stream', { startDate, endDate, excludeProcessed });
    const sse = setupSSE(res, req);

    try {
      for await (const event of extender.streamMatchTransactions(
        startDate,
        endDate,
        excludeProcessed
      )) {
        // Stop processing if client disconnected
        if (!sse.isConnected()) {
          logger.debug('Client disconnected during stream');
          break;
        }
        sse.send(event.type, event.data);
      }
      sse.end();
    } catch (error) {
      logger.error('Error in Klarna match stream', error);
      sse.error(error instanceof Error ? error : 'Unknown error');
    }
  }
);

// Apply matched descriptions and notes
// Rate limited to prevent excessive API calls to Firefly III
router.post(
  '/apply',
  bulkOperationRateLimit,
  validateBody(klarnaApplySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { matches } = req.body as KlarnaApplyBody;
    const result = await getExtender(getPersistedSessionId(req)).applyDescriptions(matches);

    res.json({
      success: true,
      data: result,
      message: `Applied ${result.successful.length} descriptions, ${result.failed.length} failed`,
    });
  })
);

export default router;
