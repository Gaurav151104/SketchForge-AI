import test from 'node:test';
import assert from 'node:assert/strict';
import { packMask, unpackMask, manifestOf } from '../dist/backup.mjs';
import { hydrate, stillEmpty } from '../dist/versions.mjs';
import { Autosave, storageMessage } from '../dist/drafts.mjs';
import { matching, copyOf } from '../dist/projects.mjs';

test('project filtering ignores case and surrounding spaces without mutating the library', () => {
  const rows = [{ name: 'Sole v1' }, { name: 'Heel' }, { name: 'Gum SOLE' }];
  assert.deepEqual(matching(rows, ' sole '), [rows[0], rows[2]]);
  assert.deepEqual(matching(rows, '   '), rows);
  assert.equal(rows.length, 3);
});

test('copies get fresh project identity and do not inherit write revisions', () => {
  const doc = { name: 'x'.repeat(42), id: 'original', revision: 'rev', saved: 10 };
  const a = copyOf(doc, ' copy'),
    b = copyOf(doc, ' copy');
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.id, doc.id);
  assert.equal(a.revision, undefined);
  assert.equal(a.name.length, 42);
  assert.ok(a.name.endsWith(' copy'));
  assert.equal(doc.revision, 'rev');
});

test('packed component masks round trip at every bit boundary', () => {
  for (const size of [1, 7, 8, 9, 63, 64, 65, 960000]) {
    const mask = Uint8Array.from({ length: size }, (_, i) => (i % 5 === 0 ? 255 : 0));
    const bytes = packMask(mask);
    assert.equal(bytes.length, Math.ceil(size / 8));
    assert.deepEqual(unpackMask(bytes, size), mask);
    assert.throws(() => unpackMask(bytes.slice(1), size));
  }
});

function header(fields) {
  const m = {
    name: 'Sneaker',
    width: 1200,
    height: 800,
    empty: false,
    photo: false,
    originalEmpty: false,
    parts: [],
    versions: [],
    mask: 120000,
    feather: 0,
    parent: null,
    ...fields,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(m));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, bytes.length, true);
  return new Blob(['SF01', size, bytes]);
}
test('portable manifest rejects unknown formats, malformed masks and dangling version references', async () => {
  const valid = header({ name: 'Study – 作品' });
  assert.equal((await manifestOf(valid, 1200, 800)).m.name, 'Study – 作品');
  for (const bad of [
    new Blob(['SF02', valid.slice(4)]),
    valid.slice(0, 6),
    header({ width: 1 }),
    header({ mask: -1 }),
    header({ feather: 33 }),
    header({ name: '' }),
    header({ parent: 'missing' }),
    header({ parts: [{ name: 'sole', feather: 0, mask: 0 }] }),
    header({ versions: [{ id: crypto.randomUUID(), parent: 'missing', name: 'A', empty: false }] }),
  ])
    await assert.rejects(manifestOf(bad, 1200, 800), /Invalid/);
});

test('autosave serializes writes, coalesces intermediate edits and advances revisions', async () => {
  let finish;
  const gate = new Promise((resolve) => {
    finish = resolve;
  });
  const calls = [];
  const writer = new Autosave(
    null,
    () => {},
    async (doc, revision) => {
      calls.push([doc.name, revision]);
      await gate;
      return { revision: doc.name };
    },
  );
  writer.submit({ name: 'first' });
  writer.submit({ name: 'second' });
  writer.submit({ name: 'third' });
  assert.equal(writer.writing, true);
  assert.deepEqual(calls, [['first', null]]);
  finish();
  await writer.idle;
  assert.deepEqual(calls, [
    ['first', null],
    ['third', 'first'],
  ]);
  assert.equal(writer.revision, 'third');
  assert.equal(writer.writing, false);
});

test('failed saves do not advance revisions or report success, and retry clears the error', async () => {
  const events = [];
  let full = true;
  const writer = new Autosave(
    'previous',
    (text, error) => events.push([text, error]),
    async (_, revision) => {
      assert.equal(revision, 'previous');
      if (full) throw new DOMException('No space', 'QuotaExceededError');
      return { revision: 'next' };
    },
  );
  writer.submit({});
  await writer.idle;
  assert.match(storageMessage(writer.error), /storage is full/);
  assert.equal(writer.revision, 'previous');
  assert.equal(events.at(-1)[1], writer.error);
  full = false;
  writer.submit({});
  await writer.idle;
  assert.equal(writer.revision, 'next');
  assert.equal(writer.error, null);
});

test('legacy mislabelled imports recover without turning real blank checkpoints into artwork', () => {
  const image = { width: 1, height: 1, data: Uint8ClampedArray.of(20, 90, 255, 255) };
  assert.equal(hydrate({ image, empty: true }).empty, false);
  assert.equal(stillEmpty(true, image), false);
  image.data.fill(255);
  assert.equal(stillEmpty(true, image), true);
  assert.equal(stillEmpty(false, image), false);
});
