import { Router, Request, Response } from 'express';
import { config } from '../config/index.js';
import { notFound } from '../middleware/index.js';
import { getUserScript } from '../services/extensions.js';
import { addToolboxUrl } from '../utils/userScript.js';

const router = Router();

/**
 * GET /api/user-scripts/:file
 * User scripts look for new versions here, without a login. Only configured addresses are written
 * into them, because the Host header can be forged.
 */
router.get('/:file', (req: Request, res: Response) => {
  const script = getUserScript(String(req.params.file));
  if (script === undefined) throw notFound('User script not found');
  const origin = `${req.protocol}://${req.get('host')}`;
  const path = `${req.baseUrl}${req.path}`;
  res
    .type('text/javascript')
    .set('Cache-Control', 'no-cache')
    .send(config.corsOrigins.includes(origin) ? addToolboxUrl(script, origin, path) : script);
});

export default router;
