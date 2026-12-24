/**
 * Scrubs text that may reach API clients or logs: local file paths (which reveal user
 * names and folder layout) and anything that looks like a credential.
 */

// C:\..., \\server\share\..., and POSIX paths under common roots. A path ends at whitespace or a quote.
const WINDOWS_PATH = /(?:\b[A-Za-z]:|\\\\[^\\\s'"]+)\\(?:[^\\\s'"<>|:*?]+\\)*([^\\\s'"<>|:*?]*)/g;
const POSIX_PATH = /(?<![\w.:/])\/(?:home|Users|root|tmp|var|opt|mnt|media|srv|private|etc|usr)\/(?:[^/\s'"]+\/)*([^/\s'"]*)/g;
const SECRETS: [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\b(api[_-]?key|access[_-]?token|token|secret|password|passwd|pwd)(["']?\s*[:=]\s*["']?)[^\s"'&,;]{4,}/gi, '$1$2[redacted]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g, '[redacted]'],
];

/** Replaces absolute paths with their last segment, e.g. `D:\Models\x.safetensors` → `…\x.safetensors`. */
export function redactPaths(text: string): string {
  return text
    .replace(WINDOWS_PATH, (_m, last: string) => `…\\${last}`)
    .replace(POSIX_PATH, (_m, last: string) => `…/${last}`);
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, sub] of SECRETS) out = out.replace(re, sub);
  return out;
}

/** For messages shown to API clients: no paths, no credentials, no control characters, bounded length. */
export function publicMessage(text: string, max = 500): string {
  // eslint-disable-next-line no-control-regex
  const clean = redactSecrets(redactPaths(text)).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ' ');
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/** Applies publicMessage to every string in a JSON-like value (provider health and diagnostics). */
export function redactDeep<T>(value: T, depth = 0): T {
  if (typeof value === 'string') return publicMessage(value, 1000) as T;
  if (!value || typeof value !== 'object' || depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as T;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, depth + 1)])) as T;
}
