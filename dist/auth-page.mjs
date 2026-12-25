// Sign-in page controller: DOM only. All authentication goes through auth-service.mjs.
import { rememberNext, startAuth, takeNext } from './auth-service.mjs';
import { passwordStrength, safeNext, validEmail } from './auth-rules.mjs';

const $ = (id) => document.getElementById(id);
const views = ['view-form', 'view-forgot', 'view-recovery', 'view-verify', 'view-signed-in', 'view-disabled'];
// Supabase sends people back here, so this exact address must be in its redirect allow list.
const here = location.origin + location.pathname;
const requested = new URLSearchParams(location.search).get('next');
const next = safeNext(requested ?? takeNext(), location.origin);
const arrivedWithCode = new URLSearchParams(location.search).has('code');
let auth;
let mode = 'sign-in';
let current = 'view-form';
let pendingEmail = '';
let justSignedIn = false;

$('continue').href = next;

function say(text, tone = 'info') {
  const box = $('auth-status');
  box.hidden = !text;
  box.textContent = text || '';
  box.dataset.tone = tone;
  box.setAttribute('role', tone === 'error' ? 'alert' : 'status');
}

function show(view, title, lead, focus = true) {
  const changed = view !== current;
  for (const id of views) $(id).hidden = id !== view;
  current = view;
  $('auth-title').textContent = title;
  $('auth-lead').textContent = lead;
  document.title = title + ' — SketchForge AI';
  $('auth-title').closest('.auth-card').querySelector('.auth-tabs').hidden = view !== 'view-form';
  if (changed && focus) $('auth-title').focus();
}

function fieldError(input, el, text) {
  input.setAttribute('aria-invalid', text ? 'true' : 'false');
  el.hidden = !text;
  el.textContent = text || '';
  if (text) input.focus();
}

function busy(button, on) {
  button.setAttribute('aria-busy', String(on));
  button.disabled = on;
}

function strength(input, box, text, email = '') {
  const result = passwordStrength(input.value, email);
  box.dataset.score = String(input.value ? result.score : 0);
  text.textContent = input.value ? result.label + (result.hints[0] ? '. ' + result.hints[0] : '.') : 'Use 8 or more characters. A short phrase works well.';
  return result;
}

function setMode(next, focusTab = false) {
  mode = next;
  const signUp = mode === 'sign-up';
  for (const [id, on] of [['tab-sign-in', !signUp], ['tab-sign-up', signUp]]) {
    $(id).setAttribute('aria-selected', String(on));
    $(id).tabIndex = on ? 0 : -1;
  }
  $('view-form').setAttribute('aria-labelledby', signUp ? 'tab-sign-up' : 'tab-sign-in');
  if (focusTab) $(signUp ? 'tab-sign-up' : 'tab-sign-in').focus();
  $('submit').textContent = signUp ? 'Create account' : 'Sign in';
  $('password').autocomplete = signUp ? 'new-password' : 'current-password';
  $('forgot').hidden = signUp;
  $('strength').hidden = !signUp;
  fieldError($('email'), $('email-error'), '');
  fieldError($('password'), $('password-error'), '');
  if (signUp) strength($('password'), $('strength'), $('strength-text'), $('email').value);
  say('');
  show('view-form', signUp ? 'Create account' : 'Sign in',
    signUp ? 'Create your SketchForge account. Projects stay in this browser.' : 'Welcome back. Your projects stay in this browser.', false);
}

// Roving focus between the two tabs, as the tab pattern expects.
for (const id of ['tab-sign-in', 'tab-sign-up']) {
  $(id).addEventListener('click', () => setMode(id === 'tab-sign-up' ? 'sign-up' : 'sign-in'));
  $(id).addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    setMode(e.key === 'Home' ? 'sign-in' : e.key === 'End' ? 'sign-up' : mode === 'sign-in' ? 'sign-up' : 'sign-in', true);
  });
}

for (const button of document.querySelectorAll('.reveal')) {
  button.addEventListener('click', () => {
    const input = $(button.getAttribute('aria-controls'));
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(visible));
    button.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    input.focus();
  });
}

$('password').addEventListener('input', () => {
  if (mode === 'sign-up') strength($('password'), $('strength'), $('strength-text'), $('email').value);
});
$('new-password').addEventListener('input', () =>
  strength($('new-password'), $('new-strength'), $('new-strength-text'), auth?.state.user?.email));

const ready = () => {
  if (auth?.state.status === 'loading') {
    say('Connecting to the sign-in service…');
    return false;
  }
  if (!auth || auth.state.status === 'disabled') {
    say('Accounts are not available here yet. Continue as guest.', 'error');
    return false;
  }
  return true;
};

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('email').value.trim();
  const password = $('password').value;
  fieldError($('password'), $('password-error'), '');
  if (!validEmail(email)) return fieldError($('email'), $('email-error'), 'Enter a valid email address.');
  fieldError($('email'), $('email-error'), '');
  if (!password) return fieldError($('password'), $('password-error'), 'Enter your password.');
  if (mode === 'sign-up') {
    const check = passwordStrength(password, email);
    if (!check.acceptable) return fieldError($('password'), $('password-error'), check.hints[0] || 'Choose a stronger password.');
  }
  if (!ready()) return;
  busy($('submit'), true);
  say('');
  justSignedIn = mode === 'sign-in';
  const result = mode === 'sign-in' ? await auth.signIn(email, password) : await auth.signUp(email, password, here);
  $('password').value = '';
  busy($('submit'), false);
  if (result.verify) return verify(email, result.ok ? '' : result.message);
  if (!result.ok) {
    justSignedIn = false;
    return say(result.message, 'error');
  }
  if (mode === 'sign-up' && auth.state.status === 'signed-in') location.replace(next);
});

function verify(email, message) {
  pendingEmail = email;
  $('verify-email').textContent = email;
  show('view-verify', 'Check your email', 'One more step before you can sign in.');
  say(message, message ? 'error' : 'info');
}

$('google').addEventListener('click', async () => {
  if (!ready()) return;
  busy($('google'), true);
  rememberNext(next);
  const result = await auth.google(here);
  // On success the browser is already leaving for Google.
  if (!result.ok) {
    busy($('google'), false);
    say(result.message, 'error');
  }
});

$('forgot').addEventListener('click', () => {
  $('forgot-email').value = $('email').value.trim();
  say('');
  show('view-forgot', 'Reset your password', 'We will email you a link to choose a new one.');
});
for (const back of document.querySelectorAll('.back'))
  back.addEventListener('click', () => {
    setMode('sign-in');
    $('auth-title').focus();
  });

$('forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('forgot-email').value.trim();
  if (!validEmail(email)) return fieldError($('forgot-email'), $('forgot-error'), 'Enter a valid email address.');
  fieldError($('forgot-email'), $('forgot-error'), '');
  if (!ready()) return;
  const button = e.submitter ?? $('forgot-form').querySelector('[type=submit]');
  busy(button, true);
  const result = await auth.resetPassword(email, here);
  busy(button, false);
  // Supabase does not reveal whether an account exists, and neither does this message.
  say(result.ok ? 'If an account exists for ' + email + ', a reset link is on its way. Open it on this device.' : result.message,
    result.ok ? 'success' : 'error');
});

$('recovery-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('new-password');
  const check = passwordStrength(input.value, auth?.state.user?.email);
  if (!check.acceptable) return fieldError(input, $('new-password-error'), check.hints[0] || 'Choose a stronger password.');
  fieldError(input, $('new-password-error'), '');
  const button = e.submitter ?? $('recovery-form').querySelector('[type=submit]');
  busy(button, true);
  const result = await auth.updatePassword(input.value);
  input.value = '';
  busy(button, false);
  say(result.ok ? 'Password updated. You are signed in.' : result.message, result.ok ? 'success' : 'error');
});

let resendTimer = 0;
$('resend').addEventListener('click', async () => {
  if (!ready() || !pendingEmail) return;
  busy($('resend'), true);
  const result = await auth.resend(pendingEmail, here);
  $('resend').setAttribute('aria-busy', 'false');
  say(result.ok ? 'Sent again. It can take a minute to arrive.' : result.message, result.ok ? 'success' : 'error');
  // Supabase rate-limits these emails; a short pause avoids hitting it.
  clearTimeout(resendTimer);
  resendTimer = setTimeout(() => { $('resend').disabled = false; }, 30000);
});

$('page-sign-out').addEventListener('click', async () => {
  busy($('page-sign-out'), true);
  const result = await auth.signOut();
  busy($('page-sign-out'), false);
  if (!result.ok) say(result.message, 'error');
});

function render(s) {
  const usable = s.status === 'signed-out' || s.status === 'error';
  for (const id of ['google', 'submit']) $(id).disabled = !usable;
  if (s.status === 'loading') return;
  if (s.status === 'disabled') {
    show('view-disabled', 'Accounts', 'SketchForge works fully without an account.');
    if (auth.sdkError) say(auth.sdkError + ' You can still continue as guest.', 'error');
    return;
  }
  if (s.status === 'recovery') {
    strength($('new-password'), $('new-strength'), $('new-strength-text'), s.user?.email);
    return show('view-recovery', 'Set a new password', 'Choose a password you have not used here before.');
  }
  if (s.status === 'signed-in') {
    if ((justSignedIn || arrivedWithCode) && !s.message) return location.replace(next);
    $('signed-in-email').textContent = s.user?.email || 'your account';
    show('view-signed-in', 'You are signed in', 'Your projects stay in this browser and are not uploaded.');
    if (s.message) say(s.message, 'success');
    return;
  }
  if (['view-signed-in', 'view-recovery', 'view-disabled'].includes(current)) setMode('sign-in');
  if (s.message) say(s.message, /signed out/i.test(s.message) ? 'success' : 'error');
}

setMode('sign-in');
$('google').disabled = $('submit').disabled = true;
startAuth().then((a) => {
  auth = a;
  auth.subscribe(render);
});
