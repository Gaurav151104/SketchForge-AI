import type { ErrorRequestHandler, RequestHandler } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'ROUTE_NOT_FOUND', 'No such endpoint.'));
};

function toAppError(err: unknown, maxUploadMb: number): AppError | null {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError)
    return new AppError(
      400,
      'VALIDATION_FAILED',
      'The request is invalid.',
      err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE')
      return new AppError(413, 'FILE_TOO_LARGE', `Files must be ${maxUploadMb} MB or smaller.`);
    return new AppError(400, 'UPLOAD_INVALID', 'Send one image in the "file" field.');
  }
  const e = err as { type?: string; status?: number };
  if (e?.type === 'entity.parse.failed') return new AppError(400, 'INVALID_JSON', 'The body is not valid JSON.');
  if (e?.type === 'entity.too.large') return new AppError(413, 'BODY_TOO_LARGE', 'The request body is too large.');
  if (e?.type === 'encoding.unsupported' || e?.status === 415)
    return new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type.');
  return null;
}

export function errorHandler(logger: Logger, maxUploadMb: number): ErrorRequestHandler {
  return (err, req, res, _next) => {
    let appError = toAppError(err, maxUploadMb);
    if (!appError) {
      logger.error('Unhandled error', { method: req.method, path: req.path, err: String(err?.stack ?? err) });
      appError = new AppError(500, 'INTERNAL', 'Something went wrong on the server.');
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(appError.status).json({
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details !== undefined && { details: appError.details }),
      },
    });
  };
}
