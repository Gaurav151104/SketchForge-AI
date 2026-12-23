import { designs } from './catalog.mjs';
import { saveDraft, loadDrafts, showRecent } from './drafts.mjs';
import { canvas, w, h, display, preview, drawing, emptyMask, blank, lamp, study } from './canvas.mjs';
import { invert, feather } from './selection.mjs';
import { viewport } from './viewport.mjs';
import { History } from './history.mjs';
import { render } from './rendering.mjs';
import { applyResult, readImage, exportPNG, download } from './exchange.mjs';
import { hydrate, checkpoint, entries, pixels, populate } from './versions.mjs';

const $ = (q) => document.querySelector(q);
const all = (q) => document.querySelectorAll(q);
const sizes = { pen: 5, box: 5, ellipse: 5, erase: 36, mask: 54, pick: 48 };
const labels = { pen: 'Pencil', box: 'Rounded rectangle', ellipse: 'Ellipse',
  erase: 'Eraser', mask: 'Selection brush', pick: 'Color selection', lasso: 'Freehand lasso', hand: 'Pan' };
const hint = text => $('#hint').textContent = text;
let doc, stack, busy = false, selected = false;
let tool = 'pen', mode = 'replace', material = 'satin';
const selecting = () => ['mask','pick','lasso'].includes(tool);

function update() {
  $('#name').textContent = doc.name;
  $('#guide').hidden = !doc.empty || !$('#compare').hidden;
  $('#clear').disabled = !selected;
  $('#undo').disabled = !stack.past.length;
  $('#redo').disabled = !stack.future.length;
  $('#toggle').disabled = !doc.before && $('#compare').hidden;
  $('#export').disabled = $('#base-png').disabled = doc.empty;
  $('#snapshot').disabled = doc.empty;
  $('#original-png').disabled = !doc.original;
  $('#upload-file').hidden = !doc.upload;
  $('#count').textContent = doc.versions.length || '';
  for (const id of ['save-part','mask-png','import-result','exchange-mask']) $('#' + id).disabled = !selected;
  $('#invert').disabled = doc.empty;
  $('#apply').disabled = busy || doc.empty || (!selected && (selecting() || doc.photo));
  $('#apply').textContent = busy ? 'Working…' : selected ? 'Apply finish'
    : selecting() || doc.photo ? 'Select an area' : 'Render sketch';
  $('#info').textContent = selected ? 'Only the blue area will change.'
    : doc.photo ? 'Use Selection to isolate a detail.' : 'Local AI shading works best on simple, closed shapes.';
  for (const button of all('[data-tool]'))
    button.setAttribute('aria-pressed', button.dataset.tool === tool);
  for (const [id, name] of [['brush','mask'], ['wand','pick'], ['loop','lasso']])
    $('#' + id).setAttribute('aria-pressed', name === tool);
  for (const b of all('[data-mode]')) b.setAttribute('aria-pressed', mode === b.dataset.mode);
  $('#feather').value = doc.feather;
  $('#radius').textContent = doc.feather + ' px';
}

function save() {
  if (doc.empty && !doc.id) return;
  doc = { ...doc, id: doc.id || crypto.randomUUID(), saved: Date.now() };
  const entry = doc;
  $('#saved').textContent = 'Saving…';
  saveDraft(entry).then(() => {
    if (entry === doc) $('#saved').textContent = 'Saved on this device';
  }).catch(() => {
    if (entry === doc) {
      $('#saved').textContent = 'Storage unavailable';
      hint('Device storage unavailable. Export your work before leaving.');
    }
  });
}

function stopCompare() {
  $('#compare').hidden = true;
  $('#toggle').setAttribute('aria-pressed', 'false');
  $('#mask').hidden = false;
  $('#guide').hidden = !doc.empty;
}

function paint() {
  stopCompare();
  display(doc.image);
  selected = doc.mask.some(Boolean);
  preview(doc.mask, doc.feather);
  update();
}

function commit(changes) {
  const next = { ...doc, ...changes };
  if (changes.image && changes.image !== doc.image) next.before = doc.empty ? null : doc.image;
  stack.record(doc, next);
  doc = next;
  paint();
  save();
  if (changes.mask) hint(selected ? 'Selection ready. Refine it or choose Finish or Exchange.' : 'Selection cleared.');
}

function step(redo) {
  if (busy || draw.active()) return;
  const next = stack.step(doc, redo);
  if (next === doc) return;
  if (next.image !== doc.image) next.before = doc.image;
  doc = next;
  paint();
  save();
  hint(redo ? 'Change restored.' : 'Change undone.');
}
$('#undo').onclick = () => step(false);
$('#redo').onclick = () => step(true);

async function run(action) {
  if (busy || draw.active()) return;
  busy = true;
  $('main').inert = $('.actions').inert = true;
  try { await action(); }
  catch (error) { paint(); hint(error.message || 'Unable to complete the operation.'); }
  finally {
    busy = false;
    $('main').inert = $('.actions').inert = false;
    update();
  }
}

function panel(id) {
  for (const b of all('[data-panel]')) b.setAttribute('aria-pressed', b.dataset.panel === id);
  for (const el of all('.panel')) el.hidden = el.id !== id;
  $('#tool-controls').hidden = id === 'exchange' || !sizes[tool];
  $('.studies').hidden = id !== 'finish';
}
for (const button of all('[data-panel]')) button.onclick = () => panel(button.dataset.panel);

function setTool(next) {
  if (draw.active()) return;
  stopCompare();
  tool = next;
  $('.board-frame').classList.toggle('hand', tool === 'hand');
  $('#tool').textContent = labels[tool];
  $('#size-label').textContent = tool === 'pick' ? 'Color tolerance'
    : tool === 'mask' || tool === 'erase' ? 'Brush size' : 'Stroke width';
  if (sizes[tool]) {
    const size = $('#size');
    size.max = tool === 'pick' ? 110 : tool === 'mask' || tool === 'erase' ? 200 : 48;
    size.value = sizes[tool];
    size.oninput();
  }
  if (tool === 'mask') mode = 'add';
  if (tool === 'pick' || tool === 'lasso') mode = 'replace';
  panel(selecting() ? 'selection' : 'finish');
  hint({
    pen: 'Draw a closed outline, then choose a finish.', box: 'Drag to draw a rounded rectangle.',
    ellipse: 'Drag to draw an oval.', erase: 'Brush to erase.',
    mask: 'Brush to select. Hold Alt to subtract.', pick: 'Click a color. Adjust tolerance and click again.',
    lasso: 'Trace a component. Release to close the selection.', hand: 'Drag to pan. Scroll or pinch to zoom.',
  }[tool]);
  update();
}
$('#size').oninput = () => {
  sizes[tool] = Number($('#size').value);
  $('#measure').value = sizes[tool] + (tool === 'pick' ? '' : ' px');
};
for (const b of all('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
$('#brush').onclick = () => setTool('mask');
$('#wand').onclick = () => setTool('pick');
$('#loop').onclick = () => setTool('lasso');
$('#clear').onclick = () => commit({ mask: emptyMask() });
$('#invert').onclick = () => commit({ mask: invert(doc.mask) });
for (const b of all('[data-mode]')) b.onclick = () => {
  if (!selecting()) setTool('mask');
  mode = b.dataset.mode;
  update();
};
$('#feather').oninput = e => {
  $('#radius').textContent = e.target.value + ' px';
  preview(doc.mask, +e.target.value);
};
$('#feather').onchange = e => commit({ feather: +e.target.value });

function chooseFinish(type) {
  material = type;
  for (const b of all('[data-material]')) b.setAttribute('aria-pressed', b.dataset.material === material);
}
for (const b of all('[data-material]')) b.onclick = () => chooseFinish(b.dataset.material);
const custom = $('#custom');
function chooseColor(hex) {
  custom.value = hex;
  $('.hex').textContent = hex.toUpperCase();
  let found = false;
  for (const b of all('[data-color]')) {
    const pressed = b.dataset.color === hex;
    b.setAttribute('aria-pressed', pressed);
    found ||= pressed;
  }
  custom.classList.toggle('active', !found);
}
for (const [color, label] of [
  ['#fa541f', 'Orange'],
  ['#2e3033', 'Graphite'],
  ['#bcb7ab', 'Stone'],
  ['#375dcc', 'Cobalt'],
  ['#3e887d', 'Teal'],
  ['#c59acd', 'Lilac'],
]) {
  const b = document.createElement('button');
  b.dataset.color = color;
  b.title = label;
  b.style.background = color;
  b.setAttribute('aria-label', label);
  b.onclick = () => chooseColor(color);
  custom.before(b);
}
chooseColor(custom.value);
custom.oninput = () => chooseColor(custom.value);

const draw = drawing(() => ({ doc, tool, mode, size: sizes[tool], selecting: selecting() }), commit);
const view = viewport($('.board-frame'), $('#board'), canvas, draw);

$('#apply').onclick = () => run(async () => {
  hint('Applying the finish on this device…');
  const color = custom.value.slice(1).match(/../g).map(c => parseInt(c, 16));
  const mask = selected ? feather(doc.mask, w, h, doc.feather) : null;
  const image = await render(doc.image, mask, material, color);
  commit({ original: doc.original ?? doc.image, image, mask: emptyMask() });
  if (!mask) {
    chooseFinish('tint');
    setTool('pick');
  }
  hint('Finish applied. Compare or select another detail.');
});

function compare(a, b, left = 'Before', right = 'After') {
  view.reset();
  $('#before').getContext('2d').putImageData(a, 0, 0);
  $('#after').getContext('2d').putImageData(b, 0, 0);
  $('#left-label').textContent = left;
  $('#right-label').textContent = right;
  $('#mask').hidden = $('#guide').hidden = true;
  $('#toggle').setAttribute('aria-pressed', 'true');
  $('#compare').hidden = false;
  $('#compare input').value = 50;
  $('#compare input').oninput();
  update();
}
$('#toggle').onclick = () => {
  if ($('#compare').hidden) compare(doc.before, doc.image);
  else { stopCompare(); update(); }
};
$('#compare input').oninput = () => $('#compare').style.setProperty('--x', $('#compare input').value + '%');

function nameDialog(title, value, done) {
  const dialog = $('#naming'), input = $('#part-name');
  $('#name-title').textContent = title;
  input.value = value;
  dialog.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (!input.value.trim()) return input.focus();
    dialog.close();
    done(input.value.trim());
  };
  dialog.showModal();
  input.select();
}
$('#cancel-name').onclick = () => $('#naming').close();

function parts() {
  const list = $('#parts');
  list.replaceChildren();
  for (const part of doc.parts) {
    const row = document.createElement('div');
    const load = document.createElement('button'), rename = document.createElement('button');
    load.textContent = part.name;
    load.onclick = () => commit({ mask: part.mask.slice(), feather: part.feather });
    rename.textContent = 'Rename';
    rename.onclick = () => nameDialog('Rename component', part.name, name => {
      doc.parts = doc.parts.map(p => p === part ? { ...p, name } : p);
      parts();
      save();
    });
    row.append(load, rename);
    list.append(row);
  }
}
$('#save-part').onclick = () => nameDialog('Save selection', 'Component ' + (doc.parts.length + 1), name => {
  doc.parts = [...doc.parts, { name, mask: doc.mask.slice(), feather: doc.feather }];
  parts();
  save();
});

$('#versions').onclick = () => {
  populate(doc, item => {
    $('#timeline').close();
    run(async () => {
      const image = await pixels(doc, item);
      if (!doc.empty) doc = await checkpoint(doc, 'Before restore');
      commit({ image, parent: item.id, mask: emptyMask(), empty: Boolean(item.empty) });
      setTool(doc.photo ? 'pick' : 'pen');
      hint('Restored ' + item.name + '. Other versions are still available.');
    });
  });
  $('#timeline').showModal();
};
$('#snapshot').onclick = () => {
  $('#timeline').close();
  nameDialog('Save version', 'Version ' + (doc.versions.length + 1), name => run(async () => {
    doc = await checkpoint(doc, name);
    save();
    hint('Saved ' + name + '.');
  }));
};
$('#compare-pair').onclick = () => {
  const [a, b] = ['#left','#right'].map(id => entries(doc).find(v => v.id === $(id).value));
  $('#timeline').close();
  run(async () => compare(await pixels(doc, a), await pixels(doc, b), a.name, b.name));
};

function openDoc(item) {
  doc = hydrate(item);
  stack = new History();
  $('#saved').textContent = '';
  paint();
  parts();
  view.reset();
  setTool(doc.photo ? 'pick' : 'pen');
  chooseFinish(doc.photo ? 'tint' : 'satin');
  if (doc.photo) chooseColor('#375dcc');
  save();
}
function fresh() {
  openDoc({ image: blank(), empty: true, name: 'Untitled sketch' });
}
$('#new').onclick = fresh;
$('#sample').onclick = () => openDoc({ image: lamp(), name: 'Dome lamp', empty: false });
$('#recent').onclick = () => showRecent(openDoc);
function loadExample(id) {
  return run(async () => openDoc(await study(designs[id])));
}
for (const [id, d] of designs.entries()) {
  const b = document.createElement('button');
  b.dataset.id = id;
  b.setAttribute('aria-label', 'Open ' + d.name);
  b.title = d.name;
  b.innerHTML = '<span class="photo"></span>';
  b.onclick = () => loadExample(id);
  $('#examples').append(b);
}
$('#import').onclick = () => $('#image').click();
$('#image').onchange = e => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file) run(async () => openDoc({ image: await readImage(file, w, h), upload: file,
    name: 'Imported design', empty: false }));
};
for (const [id, kind] of [['export','canvas'], ['base-png','canvas'], ['original-png','original'],
  ['mask-png','mask'], ['exchange-mask','mask']]) {
  $('#' + id).onclick = () => run(async () => {
    await exportPNG(doc, kind);
    hint('Exported ' + kind + ' at ' + w + ' × ' + h + '.');
  });
}
$('#upload-file').onclick = () => download(doc.upload, doc.upload.name);
$('#import-result').onclick = () => $('#result').click();
$('#result').onchange = e => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file) run(async () => {
    const image = await applyResult(doc, file);
    const base = await checkpoint(doc, 'Before import');
    const result = await checkpoint({ ...base, image }, 'Imported result');
    commit({ ...result, mask: emptyMask() });
    hint('Applied inside the selection. Compare or undo to inspect.');
  });
};

$('#keys').onclick = () => $('#shortcuts').showModal();
document.addEventListener('keydown', e => {
  if (busy || draw.active() || $('dialog[open]') || e.target.matches('select,textarea,input:not([type=range])')) return;
  const key = e.key.toLowerCase();
  if (e.metaKey || e.ctrlKey) {
    if (key === 'z') { e.preventDefault(); step(e.shiftKey); }
    return;
  }
  if (e.code === 'Space') {
    e.preventDefault();
    view.setSpace(true);
  } else if (key === 'escape') {
    if (!$('#compare').hidden) { stopCompare(); update(); }
    else if (selected) $('#clear').click();
  } else if (key === '0') view.reset();
  else if (key === '1') view.actual();
  else if (key === '+' || key === '=') view.zoom(1.25);
  else if (key === '-') view.zoom(0.8);
  else if (key === 'i') $('#invert').click();
  else if (key === 'v') $('#versions').click();
  else if (key === '?') $('#keys').click();
  else if ((key === '[' || key === ']') && sizes[tool]) {
    $('#size').value = sizes[tool] + (key === '[' ? -2 : 2);
    $('#size').oninput();
  } else {
    const next = { p: 'pen', b: 'mask', e: 'erase', o: 'ellipse', r: 'box',
      w: 'pick', l: 'lasso', h: 'hand' }[key];
    if (next) setTool(next);
  }
});

fresh();
const params = new URLSearchParams(location.search);
if (/^[012]$/.test(params.get('study'))) await loadExample(Number(params.get('study')));
else if (!params.has('new')) {
  await run(async () => {
    const [draft] = await loadDrafts().catch(() => []);
    if (draft) openDoc(draft);
  });
}
if (params.size) history.replaceState(null, '', location.pathname);
