// Supabase Auth behind a small state store. UI modules subscribe to it and call its actions;
// they never touch the SDK. Authentication is optional: without valid publishable
// configuration the store stays 'disabled' and the SDK is never loaded.
import { authMessage, callbackError, callbackParams, checkConfig } from './auth-rules.mjs';

// The official supabase-js browser bundle, vendored unmodified and pinned by hash (see docs/AUTH_SETUP.md).
export const SDK = {
  version: '2.121.0',
  integrity: 'sha384-8iyj9fdzaHyaEbnrpV+/XO7DfQDpyCLUCXjvf8ZUSCdo2V6Tl2aFEkgp+PKsaN+p',
};
const sdkUrl = new URL('./vendor/supabase-js-2.121.0.js', import.meta.url);
export const STORAGE_KEY = 'sketchforge-auth';
const NEXT_KEY = 'sketchforge-auth-next';

export async function loadConfig(fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl('/api/auth/config', { cache: 'no-store', credentials: 'omit' });
    if (!res.ok) return { enabled: false, reason: res.status === 404 ? 'missing' : 'unavailable' };
    return checkConfig(await res.json());
  } catch {
    return { enabled: false, reason: 'unavailable' };
  }
}

let sdkPromise;
export function loadSdk(doc = globalThis.document) {
  sdkPromise ??= new Promise((resolve, reject) => {
    if (globalThis.supabase?.createClient) return resolve(globalThis.supabase);
    const tag = doc.createElement('script');
    tag.src = sdkUrl.href;
    tag.integrity = SDK.integrity;
    tag.onload = () =>
      globalThis.supabase?.createClient ? resolve(globalThis.supabase) : reject(Error('The sign-in library is unavailable.'));
    tag.onerror = () => {
      sdkPromise = null;
      reject(Error('The sign-in library could not load. Check your connection.'));
    };
    doc.head.append(tag);
  });
  return sdkPromise;
}

export const rememberNext = (path, store = globalThis.sessionStorage) => {
  try { store.setItem(NEXT_KEY, path); } catch { /* private mode: fall back to Studio */ }
};
export const takeNext = (store = globalThis.sessionStorage) => {
  try {
    const value = store.getItem(NEXT_KEY);
    store.removeItem(NEXT_KEY);
    return value;
  } catch {
    return null;
  }
};

const user = (u) => (u ? { id: u.id, email: u.email ?? '', user_metadata: u.user_metadata ?? {}, confirmed: Boolean(u.email_confirmed_at || u.confirmed_at) } : null);

export function createAuth({ config, sdk, storage = globalThis.localStorage, location = globalThis.location,
  history = globalThis.history } = {}) {
  let state = { status: config?.enabled ? 'loading' : 'disabled', user: null, message: '', tone: 'info', reason: config?.enabled ? '' : config?.reason ?? 'missing' };
  const listeners = new Set();
  const set = (next) => {
    state = { ...state, ...next };
    for (const fn of listeners) fn(state);
    return state;
  };
  let client = null;
  let signingOut = false;

  // Callback codes and tokens must not stay in the address bar or the history.
  const cleanUrl = () => {
    const url = new URL(location.href);
    let changed = false;
    for (const p of callbackParams) if (url.searchParams.has(p)) { url.searchParams.delete(p); changed = true; }
    if (/(^|[#&])(access_token|error|error_code|code)=/.test(url.hash)) { url.hash = ''; changed = true; }
    if (changed) history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  };
  const clearLocalSession = () => {
    const keys = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k === STORAGE_KEY || k?.startsWith(STORAGE_KEY + '-')) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  };
  const attempt = async (fn) => {
    if (!client) return { ok: false, message: 'Sign-in is not available here yet.' };
    try {
      return await fn();
    } catch (error) {
      return { ok: false, message: authMessage(error), error };
    }
  };
  const outcome = (error, extra = {}) => (error ? { ok: false, message: authMessage(error), error } : { ok: true, ...extra });

  async function start() {
    if (!config?.enabled || !sdk) return state;
    const failure = callbackError(location.href);
    const returning = new URL(location.href).searchParams.has('code');
    try {
      client = sdk.createClient(config.url, config.publishableKey, {
        auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: STORAGE_KEY, storage },
      });
      // Keep this callback synchronous: Supabase warns against awaiting its own calls inside it.
      client.auth.onAuthStateChange((event, session) => {
        if (event === 'PASSWORD_RECOVERY') return set({ status: 'recovery', user: user(session?.user), message: '' });
        if (event === 'SIGNED_OUT') {
          // supabase-js removes the local session before calling the server, so this event arrives
          // mid sign-out; signOut() then sets one final state with an honest message.
          if (signingOut) return;
          const expired = state.status === 'signed-in';
          return set({ status: 'signed-out', user: null, ...(expired && { message: 'Your session has ended. Sign in again.', tone: 'error' }) });
        }
        // A new sign-in clears whatever the page said before; a token refresh keeps the current message.
        if (session?.user && state.status !== 'recovery' && state.status !== 'loading')
          set({ status: 'signed-in', user: user(session.user), ...(state.status !== 'signed-in' && { message: '' }) });
      });
      const { data, error } = await client.auth.getSession();
      cleanUrl();
      if (state.status === 'recovery') return state;
      const problem = authMessage(failure ?? error);
      // An expired link or a cancelled Google sign-in does not end a session that is already here.
      if (data?.session?.user) return set({ status: 'signed-in', user: user(data.session.user), message: problem, tone: 'error' });
      return set({
        status: 'signed-out',
        user: null,
        tone: 'error',
        message: problem || (returning
          ? 'This link could not sign you in on this browser. If you confirmed your email, sign in now. For a password reset, open the link in the browser you used to request it.'
          : ''),
      });
    } catch (error) {
      cleanUrl();
      return set({ status: 'error', user: null, message: authMessage(error), tone: 'error' });
    }
  }

  return {
    get state() { return state; },
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => listeners.delete(fn);
    },
    start,
    signIn: (email, password) => attempt(async () => {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error && (error.code === 'email_not_confirmed' || /email not confirmed/i.test(error.message ?? '')))
        return { ok: false, verify: true, message: authMessage(error) };
      return outcome(error);
    }),
    // With email confirmation on, Supabase returns no session until the link is opened. It also
    // answers the same way for an address that is already registered, so nothing is revealed.
    signUp: (email, password, redirectTo) => attempt(async () => {
      const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
      return outcome(error, { verify: !error && !data?.session });
    }),
    google: (redirectTo) => attempt(async () => {
      const { error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
      return outcome(error);
    }),
    resetPassword: (email, redirectTo) => attempt(async () => {
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
      return outcome(error);
    }),
    resend: (email, redirectTo) => attempt(async () => {
      const { error } = await client.auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectTo } });
      return outcome(error);
    }),
    updatePassword: (password) => attempt(async () => {
      const { data, error } = await client.auth.updateUser({ password });
      if (!error) set({ status: 'signed-in', user: user(data?.user) ?? state.user, message: 'Password updated.', tone: 'success' });
      return outcome(error);
    }),
    // Signs out this device. If Supabase cannot be reached (or the SDK fails), the local session is
    // still removed here, and the message says the server-side session will expire on its own.
    signOut: () => attempt(async () => {
      signingOut = true;
      let failed;
      try {
        failed = Boolean((await client.auth.signOut({ scope: 'local' }))?.error);
      } catch {
        failed = true;
      } finally {
        signingOut = false;
      }
      if (!failed) {
        set({ status: 'signed-out', user: null, message: 'You are signed out.', tone: 'success' });
        return { ok: true };
      }
      try { client.auth.stopAutoRefresh?.(); } catch { /* the local session is cleared below regardless */ }
      clearLocalSession();
      set({ status: 'signed-out', user: null, tone: 'success',
        message: 'Signed out on this device. The sign-in service could not be reached, so the server session will expire on its own.' });
      return { ok: true, partial: true };
    }),
  };
}

// Loads configuration and, only when it is valid, the SDK. Never throws: failures leave guest mode.
export async function startAuth({ fetchImpl, doc } = {}) {
  const config = await loadConfig(fetchImpl);
  if (!config.enabled) return createAuth({ config });
  try {
    const sdk = await loadSdk(doc);
    const auth = createAuth({ config, sdk });
    auth.start();
    return auth;
  } catch (error) {
    const auth = createAuth({ config: { enabled: false, reason: 'sdk' } });
    auth.sdkError = error.message;
    return auth;
  }
}
