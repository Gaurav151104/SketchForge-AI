// Pure authentication rules shared by the browser, the Worker and the local server.
// No DOM, storage or network access here, so every rule is unit-tested in Node.

const decodePart = (part) => {
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    return JSON.parse(atob(base64));
  } catch {
    return null;
  }
};

// Only publishable client configuration may reach a browser. Secret and service-role keys
// bypass row level security, so they are refused outright, never served or used.
export function checkConfig(input) {
  const url = typeof input?.url === 'string' ? input.url.trim() : '';
  const key = typeof input?.publishableKey === 'string' ? input.publishableKey.trim() : '';
  if (!url && !key) return { enabled: false, reason: 'missing' };
  if (!url || !key) return { enabled: false, reason: 'incomplete' };
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { enabled: false, reason: 'invalid-url' };
  }
  const local = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !local) || parsed.username || parsed.password || parsed.search || parsed.hash ||
      (parsed.pathname !== '/' && parsed.pathname !== ''))
    return { enabled: false, reason: 'invalid-url' };
  if (/^sb_secret_/i.test(key)) return { enabled: false, reason: 'secret-key' };
  if (/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key)) return { enabled: true, url: parsed.origin, publishableKey: key };
  const parts = key.split('.');
  if (parts.length === 3) {
    const claims = decodePart(parts[1]);
    if (claims?.role === 'service_role') return { enabled: false, reason: 'secret-key' };
    if (claims?.role === 'anon') return { enabled: true, url: parsed.origin, publishableKey: key };
  }
  return { enabled: false, reason: 'invalid-key' };
}

export function validEmail(value) {
  const email = String(value ?? '').trim();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

const common = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123',
  'qwertyuiop', 'iloveyou', 'letmein123', 'welcome123', 'admin123', 'sketchforge', 'abc12345', '11111111', '00000000']);

// Feedback only. The Supabase project's password policy is the real rule and is enforced there.
export function passwordStrength(password, email = '') {
  const value = String(password ?? '');
  const hints = [];
  if (!value) return { score: 0, label: 'Enter a password', acceptable: false, hints };
  const lower = value.toLowerCase();
  const name = String(email).split('@')[0].toLowerCase();
  if (value.length < 8) hints.push('Use at least 8 characters.');
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(value)).length;
  let score = value.length >= 16 ? 3 : value.length >= 12 ? 2 : value.length >= 8 ? 1 : 0;
  score += kinds >= 3 ? 1 : 0;
  if (kinds < 3 && value.length < 16) hints.push('Mix upper and lower case, numbers or symbols, or use a longer passphrase.');
  if (common.has(lower) || /^(.)\1+$/.test(value) || /^(0123|1234|abcd|qwer)/i.test(value)) {
    score = 0;
    hints.unshift('Avoid common or repeated passwords.');
  }
  if (name.length >= 3 && lower.includes(name)) {
    score = Math.min(score, 1);
    hints.push('Avoid using your email name.');
  }
  score = Math.max(0, Math.min(4, score));
  const label = ['Too weak', 'Weak', 'Fair', 'Strong', 'Very strong'][score];
  return { score, label, acceptable: value.length >= 8 && score >= 2, hints };
}

// Supabase errors mapped to messages that say what to do next, without leaking internals.
export function authMessage(error) {
  if (!error) return '';
  const code = String(error.code ?? '');
  const status = Number(error.status ?? 0);
  const text = String(error.message ?? '').toLowerCase();
  const name = String(error.name ?? '');
  if (name === 'AuthRetryableFetchError' || name === 'TypeError' || status === 0 && /fetch|network|load failed/.test(text) ||
      /failed to fetch|networkerror|network request failed/.test(text))
    return 'Unable to reach the sign-in service. Check your connection and try again.';
  if (code === 'invalid_credentials' || /invalid login credentials/.test(text)) return 'The email or password is incorrect.';
  if (code === 'email_not_confirmed' || /email not confirmed/.test(text)) return 'Confirm your email address first. Check your inbox for the link.';
  if (code === 'user_already_exists' || code === 'email_exists' || /already registered/.test(text))
    return 'An account with this email already exists. Sign in instead.';
  if (code === 'weak_password' || /password should|weak password/.test(text))
    return 'Choose a stronger password: longer, with a mix of characters.';
  if (code === 'same_password') return 'Choose a password different from your current one.';
  if (code.startsWith('over_') || status === 429) return 'Too many attempts. Wait a minute and try again.';
  if (code === 'otp_expired' || /expired|invalid.*link|flow state/.test(text)) return 'This link has expired or was already used. Request a new one.';
  if (code === 'session_not_found' || code === 'refresh_token_not_found' || code === 'session_expired')
    return 'Your session has ended. Sign in again.';
  if (code === 'signup_disabled') return 'New accounts are not open at the moment.';
  if (code === 'email_provider_disabled' || /provider is not enabled|unsupported provider/.test(text))
    return 'This sign-in method is not enabled yet.';
  if (code === 'access_denied') return 'Sign-in was cancelled. You can try again or continue as guest.';
  if (code === 'validation_failed' || status === 400 || status === 422) return 'Check the details you entered and try again.';
  return 'Something went wrong. Please try again.';
}

// After sign-in, return only to SketchForge pages on this origin (no open redirects).
const pages = new Set(['/', '/index.html', '/studio.html', '/studio']);
export function safeNext(value, origin) {
  if (typeof value !== 'string' || !value || value.length > 200) return 'studio.html';
  try {
    const target = new URL(value, origin + '/');
    if (target.origin !== origin || !pages.has(target.pathname)) return 'studio.html';
    return target.pathname.replace(/^\//, '') + target.search;
  } catch {
    return 'studio.html';
  }
}

export function initials(user) {
  const meta = user?.user_metadata ?? {};
  const name = String(meta.full_name || meta.name || '').trim();
  if (name) {
    const words = name.split(/\s+/).filter(Boolean);
    return (words[0][0] + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase();
  }
  const email = String(user?.email ?? '').trim();
  return email ? email[0].toUpperCase() : '?';
}

// Supabase reports callback failures in the query or the fragment.
export function callbackError(href) {
  try {
    const url = new URL(href);
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    const get = (k) => url.searchParams.get(k) ?? hash.get(k);
    const error = get('error');
    if (!error && !get('error_code')) return null;
    // access_denied without a more specific code means the person cancelled at Google.
    return { code: get('error_code') || (error === 'access_denied' ? error : ''), message: get('error_description') || error || '' };
  } catch {
    return null;
  }
}

// Parameters Supabase appends on return. They are removed from the address bar once read.
export const callbackParams = ['code', 'error', 'error_code', 'error_description', 'type', 'access_token',
  'refresh_token', 'expires_in', 'expires_at', 'token_type', 'provider_token', 'provider_refresh_token'];
