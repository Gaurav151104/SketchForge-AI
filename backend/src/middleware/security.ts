import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isLoopbackHostname } from '../config.ts';
import { AppError } from '../lib/errors.ts';

/**
 * Local-only access control. The server binds to loopback; these checks also stop
 * DNS-rebinding pages (foreign Host header) and other websites (foreign Origin header)
 * from driving the API through the user's browser.
 */
export function localOnly(allowedOrigins: readonly string[]): RequestHandler {
  const origins = new Set(allowedOrigins);
  return (req: Request, res: Response, next: NextFunction) => {
    const host = req.headers.host;
    let hostname = '';
    try {
      if (host) hostname = new URL('http://' + host).hostname;
    } catch {
      /* rejected below */
    }
    if (!isLoopbackHostname(hostname)) {
      next(new AppError(403, 'HOST_NOT_ALLOWED', 'Requests must address the API by a loopback host name.'));
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!origins.has(origin)) {
        next(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'This origin may not use the API.'));
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Expose-Headers', 'ETag, X-SketchForge-Provider');
    }
    res.append('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID');
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
    next();
  };
}

export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'no-store');
  next();
};

/** Fixed-window limiter per client address. Enough to stop a runaway loop on a local machine. */
export function rateLimit(opts: { windowMs: number; max: number; code?: string }): RequestHandler {
  const hits = new Map<string, { count: number; reset: number }>();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.socket.remoteAddress ?? 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      if (hits.size > 1000) hits.clear();
      entry = { count: 0, reset: now + opts.windowMs };
      hits.set(key, entry);
    }
    entry.count++;
    if (entry.count > opts.max) {
      res.setHeader('Retry-After', Math.ceil((entry.reset - now) / 1000).toString());
      next(new AppError(429, opts.code ?? 'RATE_LIMITED', 'Too many requests. Try again shortly.'));
      return;
    }
    next();
  };
}
