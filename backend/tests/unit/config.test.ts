import assert from 'node:assert/strict';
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

test('rejects malformed origins and numbers', () => {
  assert.throws(() => loadConfig({ ALLOWED_ORIGINS: 'http://localhost:4173/path' }), /Invalid origin/);
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ PROVIDER: 'openai' }), /PROVIDER/);
});
