import { png, readImage } from './exchange.mjs';

export function hydrate(doc) {
  const { image, empty } = doc;
  return {
    original: empty ? null : image,
    mask: new Uint8Array(image.width * image.height),
    feather: 0,
    parts: [],
    versions: [],
    parent: null,
    ...doc,
    empty: stillEmpty(empty, image),
  };
}

// Older studio builds could mark a successful masked import as blank.
export function stillEmpty(flag, image) {
  return Boolean(flag) && !image.data.some((value) => value < 252);
}

// Version PNGs are immutable blobs. Only working pixels and the root need raw buffers.
export async function checkpoint(doc, name) {
  const id = crypto.randomUUID();
  const version = { id, parent: doc.parent, name, pixels: await png(doc.image), empty: doc.empty };
  return {
    ...doc,
    original: doc.original ?? doc.image,
    originalEmpty: doc.original ? Boolean(doc.originalEmpty) : doc.empty,
    parent: id,
    versions: [...doc.versions, version],
  };
}

export function entries(doc) {
  const root = doc.original
    ? [{ id: 'root', name: 'Original', image: doc.original, empty: Boolean(doc.originalEmpty) }]
    : [];
  return [...root, ...doc.versions, { id: 'current', name: 'Current canvas', image: doc.image }];
}

export async function pixels(doc, item) {
  return item.image ?? (await readImage(item.pixels, doc.image.width, doc.image.height, true));
}

export function populate(doc, restore) {
  const list = document.querySelector('#version-list');
  const left = document.querySelector('#left'),
    right = document.querySelector('#right');
  for (const el of [list, left, right]) el.replaceChildren();
  const items = entries(doc);
  for (const [i, item] of items.entries()) {
    const label = i + 1 + ' · ' + item.name;
    left.add(new Option(label, item.id));
    right.add(new Option(label, item.id));
    if (item.id === 'current') continue;
    const row = document.createElement('div');
    const title = document.createElement('span');
    const button = document.createElement('button');
    title.textContent = label;
    if (item.parent) {
      const parent = items.findIndex((v) => v.id === item.parent);
      const info = document.createElement('small');
      info.textContent = 'From version ' + (parent + 1);
      title.append(info);
    }
    button.textContent = 'Restore';
    button.setAttribute('aria-label', 'Restore ' + label);
    button.onclick = () => restore(item);
    row.append(title, button);
    list.append(row);
  }
  if (!list.children.length) {
    const empty = document.createElement('p');
    empty.textContent = 'Save a version to compare future changes with this design.';
    list.append(empty);
  }
  right.value = 'current';
  document.querySelector('#compare-pair').disabled = items.length < 2;
}
