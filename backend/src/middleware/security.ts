import { createHash, timingSafeEqual } from 'node:crypto';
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
      res.setHeader('Access-Control-Expose-Headers', 'ETag, Location, Retry-After, X-SketchForge-Provider');
    } else {
      // Browsers omit Origin on no-cors requests such as <img src> or <script src>. Fetch Metadata
      // tells those apart: a page on another site must not be able to embed or probe API responses.
      // The studio uses fetch and EventSource, which always send Origin.
      const site = req.headers['sec-fetch-site'];
      if (site === 'cross-site' || site === 'same-site') {
        next(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Cross-site requests must come from an allowed origin.'));
        return;
      }
    }
    res.append('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID, Authorization');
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
  // Responses are JSON, images and event streams: nothing in them may run, load or be framed.
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox");
  // CORS (fetch, EventSource) is unaffected; this only stops other sites embedding responses with no-cors.
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cache-Control', 'no-store');
  next();
};

/**
 * Optional bearer token (API_TOKEN). Compared in constant time via fixed-length digests.
 * GET /api/health stays open so tools can check the server is up. CORS preflights carry
 * no credentials and are answered by localOnly before this runs.
 */
export function apiToken(token: string | undefined): RequestHandler {
  if (!token) return (_req, _res, next) => next();
  const expected = createHash('sha256').update(token).digest();
  return (req, res, next) => {
    if (req.method === 'GET' && req.path === '/api/health') return next();
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer ([\x21-\x7E]{1,512})$/.exec(header) : null;
    const given = match ? createHash('sha256').update(match[1]!).digest() : null;
    if (!given || !timingSafeEqual(given, expected)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="sketchforge"');
      next(new AppError(401, 'UNAUTHORIZED', 'A valid API token is required.'));
      return;
    }
    next();
  };
}

/**
 * Bodies must be JSON, except the multipart upload route. Stops "simple" cross-site form posts
 * (text/plain, urlencoded) at the door, even before the Origin check would.
 */
export function requireJsonBodies(multipartPaths: readonly string[]): RequestHandler {
  const multipart = new Set(multipartPaths);
  return (req, _res, next) => {
    const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
    if (!hasBody) return next();
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    const ok = multipart.has(req.path) && req.method === 'POST' ? type === 'multipart/form-data' : type === 'application/json';
    if (!ok) {
      next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', multipart.has(req.path) ? 'Send the upload as multipart/form-data.' : 'Send the body as application/json.'));
      return;
    }
    next();
  };
}

/** Fixed-window limiter per client address. Enough to stop a runaway loop on a local machine. */
export function rateLimit(opts: { windowMs: number; max: number; code?: string }): RequestHandler {
  const hits = new Map<string, { count: number; reset: number }>();
  let nextSweep = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= nextSweep) {
      // Drop finished windows only, so a flood of addresses cannot reset everyone's count.
      for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
      nextSweep = now + opts.windowMs;
    }
    const key = req.socket.remoteAddress ?? 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      if (!entry && hits.size >= 10_000) {
        res.setHeader('Retry-After', Math.ceil(opts.windowMs / 1000).toString());
        next(new AppError(429, opts.code ?? 'RATE_LIMITED', 'Too many requests. Try again shortly.'));
        return;
      }
      entry = { count: 0, reset: now + opts.windowMs };
      hits.set(key, entry);
    }
    entry.count++;
    res.setHeader('RateLimit-Limit', opts.max.toString());
    res.setHeader('RateLimit-Remaining', Math.max(0, opts.max - entry.count).toString());
    if (entry.count > opts.max) {
      res.setHeader('Retry-After', Math.ceil((entry.reset - now) / 1000).toString());
      next(new AppError(429, opts.code ?? 'RATE_LIMITED', 'Too many requests. Try again shortly.'));
      return;
    }
    next();
  };
}

/** Caps how many requests run a stage at once (e.g. upload decoding). Excess requests get a 503 at once. */
export function concurrencyLimit(max: number, code: string, message: string): RequestHandler {
  let active = 0;
  return (_req, res, next) => {
    if (active >= max) {
      res.setHeader('Retry-After', '2');
      next(new AppError(503, code, message));
      return;
    }
    active++;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        active--;
      }
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  };
}

/**
 * Answers 503 if a handler has not responded within `ms`, so a stalled disk or provider call
 * cannot hold a connection open indefinitely. Progress streams are long-lived by design and exempt.
 */
export function handlerTimeout(ms: number, exempt: (req: Request) => boolean): RequestHandler {
  return (req, res, next) => {
    if (exempt(req)) return next();
    const timer = setTimeout(() => {
      if (res.headersSent) return;
      res.setHeader('Retry-After', '5');
      res.setHeader('Connection', 'close');
      res.status(503).json({ error: { code: 'REQUEST_TIMEOUT', message: 'The server took too long to answer. Try again.' } });
    }, ms);
    timer.unref();
    const clear = () => clearTimeout(timer);
    res.on('finish', clear);
    res.on('close', clear);
    next();
  };
}
