import { redactSecrets } from './redact.ts';

const levels = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 } as const;
export type LogLevel = keyof typeof levels;

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

const SENSITIVE_KEY = /authorization|cookie|token|password|passwd|secret|api[-_]?key|prompt|image|mask/i;
const MAX_STRING = 4000;

/**
 * Makes a log field safe to write: sensitive keys (credentials, prompts, image data) are
 * replaced, credential-looking text is redacted and long strings are cut.
 */
export function sanitizeField(key: string, value: unknown, depth = 0): unknown {
  if (SENSITIVE_KEY.test(key) && value !== undefined && value !== null && typeof value !== 'boolean' && typeof value !== 'number')
    return '[redacted]';
  if (typeof value === 'string') {
    const clean = redactSecrets(value);
    return clean.length > MAX_STRING ? clean.slice(0, MAX_STRING) + '…' : clean;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return `[${value.length} bytes]`;
  if (value && typeof value === 'object') {
    if (depth >= 3) return '[object]';
    if (Array.isArray(value)) return value.slice(0, 50).map((v, i) => sanitizeField(String(i), v, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeField(k, v, depth + 1)]));
  }
  return value;
}

/**
 * One JSON line per entry (JSON escaping keeps a client-supplied newline from forging a log line).
 * Fields pass through sanitizeField, so prompts, image data and credentials never reach the log.
 */
export function createLogger(level: LogLevel, sink?: (line: string, lvl: Exclude<LogLevel, 'silent'>) => void): Logger {
  const min = levels[level];
  const out = sink ?? ((line, lvl) => (lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout).write(line + '\n'));
  const write = (lvl: Exclude<LogLevel, 'silent'>) => (msg: string, fields?: Record<string, unknown>) => {
    if (levels[lvl] < min) return;
    const safe = fields ? (sanitizeField('', fields) as Record<string, unknown>) : {};
    out(JSON.stringify({ t: new Date().toISOString(), level: lvl, msg: redactSecrets(msg), ...safe }), lvl);
  };
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
}
