import { png, readImage } from './exchange.mjs';

// SF01 + little-endian JSON byte count + UTF-8 manifest + sequential binary attachments.
// No file paths, device IDs, database revisions or executable content are restored.
const magic = 'SF01';
const maxHeader = 1024 * 1024;
const maxBytes = 256 * 1024 * 1024;
const maxMasks = 128;
const maxVersions = 512;
const invalid = () => Error('Invalid or incompatible SketchForge backup.');
const check = (ok) => {
  if (!ok) throw invalid();
};

export function packMask(mask) {
  const bytes = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) if (mask[i]) bytes[i >> 3] |= 1 << (i % 8);
  return bytes;
}

export function unpackMask(bytes, length) {
  check(bytes.length === Math.ceil(length / 8));
  const mask = new Uint8Array(length);
  for (let i = 0; i < length; i++) mask[i] = bytes[i >> 3] & (1 << (i % 8)) ? 255 : 0;
  return mask;
}

function bounds(parts, versions) {
  if (parts.length > maxMasks || versions.length > maxVersions)
    throw Error('Portable files support up to 128 components and 512 versions.');
}

export async function backup(doc) {
  bounds(doc.parts, doc.versions);
  const blocks = [];
  const append = (blob) => {
    blocks.push(blob);
    return blob.size ?? blob.byteLength;
  };
  const frame = async (image) => (image ? append(await png(image)) : 0);
  const { width, height } = doc.image;
  const manifest = {
    width,
    height,
    name: doc.name,
    empty: doc.empty,
    photo: Boolean(doc.photo),
    parent: doc.parent,
    feather: doc.feather,
    originalEmpty: Boolean(doc.originalEmpty),
    image: await frame(doc.image),
    original: await frame(doc.original),
    before: await frame(doc.before),
    reference: await frame(doc.reference),
    mask: append(packMask(doc.mask)),
    parts: doc.parts.map((p) => ({ name: p.name, feather: p.feather, mask: append(packMask(p.mask)) })),
    versions: doc.versions.map((v) => ({
      id: v.id,
      name: v.name,
      empty: v.empty,
      parent: v.parent,
      size: append(v.pixels),
    })),
    upload: doc.upload ? { name: doc.upload.name, type: doc.upload.type, size: append(doc.upload) } : null,
  };
  const header = new TextEncoder().encode(JSON.stringify(manifest));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, header.length, true);
  const file = new Blob([magic, size, header, ...blocks], { type: 'application/octet-stream' });
  if (file.size > maxBytes || header.length > maxHeader)
    throw Error('Project exceeds the 256 MiB backup limit.');
  return file;
}

export async function manifestOf(file, width, height) {
  check(file.size >= 8 && file.size <= maxBytes);
  const prefix = new DataView(await file.slice(0, 8).arrayBuffer());
  const size = prefix.getUint32(4, true);
  check((await file.slice(0, 4).text()) === magic && size <= maxHeader && size + 8 <= file.size);
  let m;
  try {
    m = JSON.parse(await file.slice(8, 8 + size).text());
  } catch {
    throw invalid();
  }
  check(m?.width === width && m.height === height && Array.isArray(m.parts) && Array.isArray(m.versions));
  bounds(m.parts, m.versions);
  const named = (x) => typeof x?.name === 'string' && x.name.trim() && x.name.length <= 128;
  const selection = (x) =>
    named(x) &&
    Number.isInteger(x.feather) &&
    x.feather >= 0 &&
    x.feather <= 32 &&
    x.mask === Math.ceil((width * height) / 8);
  check(selection(m) && m.parts.every(selection));
  check([m.empty, m.photo, m.originalEmpty].every((x) => typeof x === 'boolean'));
  const ids = new Set([null, 'root']);
  for (const v of m.versions) {
    check(
      named(v) &&
        typeof v.empty === 'boolean' &&
        typeof v.id === 'string' &&
        /^[a-f0-9-]{36}$/i.test(v.id) &&
        !ids.has(v.id) &&
        ids.has(v.parent),
    );
    ids.add(v.id);
  }
  check(ids.has(m.parent));
  return { m, offset: 8 + size };
}

export async function restore(file, width, height) {
  const header = await manifestOf(file, width, height);
  const { m } = header;
  let offset = header.offset;
  function take(size, type) {
    check(Number.isSafeInteger(size) && size > 0 && offset + size <= file.size);
    const block = file.slice(offset, offset + size, type);
    offset += size;
    return block;
  }
  async function frame(size, asBlob = false) {
    check(size <= 15 * 1024 ** 2);
    const block = take(size, 'image/png');
    // Check the PNG signature and IHDR dimensions before allocating a bitmap.
    const bytes = new DataView(await block.slice(0, 24).arrayBuffer());
    check(
      bytes.byteLength === 24 &&
        bytes.getUint32(0) === 0x89504e47 &&
        bytes.getUint32(4) === 0x0d0a1a0a &&
        bytes.getUint32(12) === 0x49484452 &&
        bytes.getUint32(16) === width &&
        bytes.getUint32(20) === height,
    );
    const image = await readImage(block, width, height, true);
    return asBlob ? block : image;
  }
  const maskOf = async (size) => unpackMask(new Uint8Array(await take(size).arrayBuffer()), width * height);
  const image = await frame(m.image);
  const original = m.original === 0 ? null : await frame(m.original);
  const before = m.before === 0 ? null : await frame(m.before);
  // Earlier SF01 backups have no separate design-sheet reference.
  const reference = m.reference === undefined || m.reference === 0 ? null : await frame(m.reference);
  const mask = await maskOf(m.mask);
  const parts = [],
    versions = [];
  for (const p of m.parts) parts.push({ name: p.name, feather: p.feather, mask: await maskOf(p.mask) });
  for (const v of m.versions)
    versions.push({
      id: v.id,
      parent: v.parent,
      name: v.name,
      empty: v.empty,
      pixels: await frame(v.size, true),
    });
  let upload;
  if (m.upload) {
    const { name, type, size } = m.upload;
    const extensions = new Map([
      ['image/png', 'png'],
      ['image/jpeg', 'jpg'],
      ['image/webp', 'webp'],
    ]);
    check(extensions.has(type) && size <= 15 * 1024 ** 2 && typeof name === 'string');
    const block = take(size, type);
    const safe = /^[\w .-]+\.(png|jpe?g|webp)$/i.test(name) ? name : 'original.' + extensions.get(type);
    upload = new File([block], safe, { type });
    await readImage(upload, width, height);
  }
  check(offset === file.size);
  return {
    name: m.name,
    empty: m.empty,
    photo: m.photo,
    parent: m.parent,
    feather: m.feather,
    originalEmpty: m.originalEmpty,
    image,
    original,
    before,
    reference,
    mask,
    parts,
    versions,
    upload,
  };
}
