import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BACKEND_ROOT, loadConfig } from '../../src/config.ts';

test('defaults are local, mock-backed and inside backend/', () => {
  const c = loadConfig({});
  assert.equal(c.HOST, '127.0.0.1');
  assert.equal(c.PORT, 8787);
  assert.equal(c.PROVIDER, 'mock');
  assert.equal(c.DATA_DIR, path.join(BACKEND_ROOT, 'data'));
  assert.equal(c.STORAGE_DIR, path.join(BACKEND_ROOT, 'storage'));
  assert.deepEqual(c.ALLOWED_ORIGINS, ['http://127.0.0.1:4173', 'http://localhost:4173']);
});

test('refuses to listen on a non-loopback host', () => {
  assert.throws(() => loadConfig({ HOST: '0.0.0.0' }), /HOST must be a loopback/);
});

test('refuses a remote ComfyUI unless explicitly allowed', () => {
  assert.throws(() => loadConfig({ COMFYUI_URL: 'http://192.168.1.5:8188' }), /COMFYUI_URL/);
  assert.equal(
    loadConfig({ COMFYUI_URL: 'http://192.168.1.5:8188', ALLOW_REMOTE_COMFYUI: 'true' }).ALLOW_REMOTE_COMFYUI,
    true,
  );
});

test('the RTX 2050 low-VRAM profile is valid and conservative', () => {
  const text = readFileSync(path.join(BACKEND_ROOT, 'profiles', 'rtx2050-4gb.env'), 'utf8');
  const env = Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  const c = loadConfig(env);
  assert.equal(c.PROVIDER, 'comfyui');
  assert.ok(c.COMFYUI_MAX_SIDE <= 768);
  assert.equal(c.COMFYUI_MAX_SIDE % 8, 0);
  assert.equal(c.SHARP_CONCURRENCY, 1);
  assert.ok(c.MAX_QUEUE <= 5);
  assert.ok(c.JOB_TIMEOUT_MS >= 600_000);
  assert.equal(c.HOST, '127.0.0.1');
});

test('rejects malformed origins and numbers', () => {
  assert.throws(() => loadConfig({ ALLOWED_ORIGINS: 'http://localhost:4173/path' }), /Invalid origin/);
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ PROVIDER: 'openai' }), /PROVIDER/);
});
