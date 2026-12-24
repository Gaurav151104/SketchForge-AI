import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { concurrencyLimit, rateLimit } from '../middleware/security.ts';
import { assetView } from '../services/assets.ts';

const uploadFields = z.object({ kind: z.enum(['sketch', 'mask']) }).strict();
export const idParam = z.object({ id: z.uuid({ message: 'Invalid id.' }) });

export function assetRoutes(ctx: AppContext): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: Math.floor(ctx.config.MAX_UPLOAD_MB * 1024 * 1024), files: 1, fields: 4, parts: 6, fieldSize: 1024, headerPairs: 20 },
  }).single('file');
  // Each upload in flight holds its file and, while decoding, about 4 MB of pixels.
  const uploadSlots = concurrencyLimit(ctx.config.MAX_CONCURRENT_UPLOADS, 'UPLOADS_BUSY', 'Too many uploads at once. Try again in a moment.');

  const findAsset = (req: Request) => {
    const { id } = idParam.parse(req.params);
    const asset = ctx.assets.repo.get(id);
    if (!asset) throw notFound('Asset');
    return asset;
  };

  router.post('/assets', rateLimit({ windowMs: 60_000, max: 120 }), uploadSlots, async (_req, _res, next) => {
    await ctx.disk.check();
    next();
  }, upload, async (req, res) => {
    const { kind } = uploadFields.parse(req.body ?? {});
    if (!req.file) throw badRequest('UPLOAD_INVALID', 'Send one image in the "file" field.');
    const { asset, created, coverage } = await ctx.assets.ingest(kind, req.file.buffer);
    res.status(created ? 201 : 200).json({ ...assetView(asset), ...(coverage !== undefined && { coverage }) });
  });

  router.get('/assets/:id', async (req, res) => {
    const asset = findAsset(req);
    const etag = `"${asset.sha256}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.type(asset.mime).send(await ctx.assets.read(asset));
  });

  router.get('/assets/:id/thumbnail', async (req, res) => {
    const asset = findAsset(req);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('image/webp').send(await ctx.assets.thumbnail(asset));
  });

  router.get('/assets/:id/meta', (req, res) => {
    res.json(assetView(findAsset(req)));
  });

  return router;
}
