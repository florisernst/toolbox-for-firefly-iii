import { Router, Request, Response } from 'express';
import { isAuthRequired } from '../config/index.js';
import { AppError, asyncHandler, badRequest, notFound } from '../middleware/index.js';
import { deleteExtension, listExtensions, saveExtension } from '../services/extensions.js';
import { extensionUploadSchema, validateBody, type ExtensionUploadBody } from '../utils/index.js';
import type { ExtensionList } from '../../shared/types/extensions.js';

const router = Router();

// Extensions decide what is imported, so not everyone in the network may change them
const requireLogin = (_req: Request, _res: Response, next: () => void) => {
  if (!isAuthRequired()) {
    throw new AppError(
      403,
      'Extensions can only be changed here if a login is required. Without one, put the files into the extensions directory of the server.'
    );
  }
  next();
};

/**
 * GET /api/extensions
 * List installed extensions
 */
router.get('/', (_req: Request, res: Response) => {
  const data: ExtensionList = { extensions: listExtensions(), canUpload: isAuthRequired() };
  res.json({ success: true, data });
});

/**
 * POST /api/extensions
 * Add an extension or replace the one with the same file name
 */
router.post(
  '/',
  requireLogin,
  validateBody(extensionUploadSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { file, content } = req.body as ExtensionUploadBody;
    try {
      res.json({ success: true, data: saveExtension(file, content) });
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : 'Failed to save the extension');
    }
  })
);

/**
 * DELETE /api/extensions/:file
 */
router.delete('/:file', requireLogin, (req: Request, res: Response) => {
  if (!deleteExtension(String(req.params.file))) throw notFound('Extension not found');
  res.json({ success: true });
});

export default router;
