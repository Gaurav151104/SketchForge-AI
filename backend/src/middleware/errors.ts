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
  if (e?.type === 'request.aborted') return new AppError(400, 'REQUEST_ABORTED', 'The request was aborted.');
  // Other client errors raised by Express or its parsers (e.g. a malformed %-escape in the URL).
  // Their messages can echo input, so a fixed message is returned instead.
  if (typeof e?.status === 'number' && e.status >= 400 && e.status < 500)
    return new AppError(e.status, 'BAD_REQUEST', 'The request is malformed.');
  return null;
}

export function errorHandler(logger: Logger, maxUploadMb: number): ErrorRequestHandler {
  return (err, req, res, _next) => {
    if (res.headersSent) {
      // The response was already answered (e.g. by the request timeout) or is streaming.
      logger.debug('Error after response started', { method: req.method, path: req.path, err: String(err?.message ?? err) });
      if (!res.writableEnded) res.end();
      return;
    }
    let appError = toAppError(err, maxUploadMb);
    if (!appError) {
      // Stacks go to the local log only; the client gets a fixed message and no internals.
      logger.error('Unhandled error', { method: req.method, path: req.path, err: String(err?.stack ?? err) });
      appError = new AppError(500, 'INTERNAL', 'Something went wrong on the server.');
    }    res.status(appError.status).json({
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details !== undefined && { details: appError.details }),
      },
    });
  };
}
