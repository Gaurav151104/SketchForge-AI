// Studio account control. Runs on its own, after Studio has loaded, so a failure here can never
// affect drawing. Without auth configuration nothing is shown and the SDK is never loaded.
import { startAuth } from './auth-service.mjs';
import { initials } from './auth-rules.mjs';

const $ = (id) => document.getElementById(id);

export async function mountAccount() {
  const link = $('sign-in'), box = $('account'), button = $('account-button'), menu = $('account-menu');
  if (!link || !box || !button || !menu) return null;
  const auth = await startAuth();
  const items = () => [...menu.querySelectorAll('[role=menuitem]')];
  const close = (focus) => {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focus) button.focus();
  };
  const open = () => {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    items()[0]?.focus();
  };
  button.addEventListener('click', () => (menu.hidden ? open() : close(true)));
  button.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      open();
    }
  });
  menu.addEventListener('keydown', (e) => {
    const list = items(), at = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(at + 1) % list.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(at - 1 + list.length) % list.length].focus(); }
    else if (e.key === 'Tab') close(false);
  });
  document.addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) close(false); });

  $('account-sign-out').addEventListener('click', async () => {
    const out = $('account-sign-out');
    out.disabled = true;
    const result = await auth.signOut();
    out.disabled = false;
    close(false);
    if (!result.ok && $('hint')) $('hint').textContent = result.message;
    link.focus();
  });

  // Studio's status line explains every move from signed in to signed out: a manual sign-out,
  // an offline sign-out or an expired session.
  let previous = auth.state.status;
  auth.subscribe((s) => {
    if (previous === 'signed-in' && s.status === 'signed-out' && s.message && $('hint')) $('hint').textContent = s.message;
    previous = s.status;
    link.hidden = !(s.status === 'signed-out' || s.status === 'error');
    box.hidden = s.status !== 'signed-in';
    if (s.status !== 'signed-in') return close(false);
    $('account-initials').textContent = initials(s.user);
    $('account-email').textContent = s.user?.email ?? '';
    button.setAttribute('aria-label', 'Account menu for ' + (s.user?.email || 'your account'));
  });
  return auth;
}

const run = () => mountAccount().catch(() => { /* guest mode continues */ });
if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 2000 });
else setTimeout(run, 0);
