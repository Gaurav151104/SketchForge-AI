import { designs } from './catalog.mjs';
import { pickArea } from './engine.mjs';
import { saveDraft, loadDrafts } from './drafts.mjs';

const $ = (q) => document.querySelector(q);
const all = (q) => document.querySelectorAll(q);
const canvas = $('#canvas'),
  overlay = $('#mask');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const mask = overlay.getContext('2d', { willReadFrequently: true });
const w = canvas.width,
  h = canvas.height;
const selectionColor = '#1badd2';
const undo = [],
  redo = [];
let doc,
  tool = 'pen',
  material = 'satin',
  busy = false,
  selected = false,
  gesture = null;
const sizes = { pen: 5, box: 5, ellipse: 5, erase: 36, mask: 54, pick: 48 };
const labels = {
  pen: 'Pencil',
  box: 'Rounded rectangle',
  ellipse: 'Ellipse',
  erase: 'Eraser',
  mask: 'Selection brush',
  pick: 'Color selection',
};
const hint = (text) => ($('#hint').textContent = text);
const current = () => ctx.getImageData(0, 0, w, h);
const maskPixels = () => mask.getImageData(0, 0, w, h);
const selectionTool = () => tool === 'mask' || tool === 'pick';

function resetPaper() {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
}
function update() {
  $('#name').textContent = doc.name;
  $('#guide').hidden = !doc.empty;
  $('#clear').hidden = !selected;
  $('#undo').disabled = !undo.length && !selected;
  $('#redo').disabled = !redo.length;
  $('#toggle').disabled = !doc.before;
  $('#export').disabled = doc.empty;
  $('#apply').disabled = busy || doc.empty || (!selected && (selectionTool() || doc.photo));
  $('#apply').textContent = busy
    ? 'Working…'
    : selected
      ? 'Apply finish'
      : selectionTool() || doc.photo
        ? 'Select an area'
        : 'Render sketch';
  $('#info').textContent = selected
    ? 'The blue overlay marks the only area that will change.'
    : doc.photo
      ? 'Click a color on the design or use Brush select to isolate a detail.'
      : 'Local AI shading works best on simple, closed shapes.';
  $('#brush').setAttribute('aria-pressed', tool === 'mask');
  $('#wand').setAttribute('aria-pressed', tool === 'pick');
  for (const button of all('[data-tool]'))
    button.setAttribute('aria-pressed', button.dataset.tool === tool);
}
function save() {
  if (doc.empty) {
    $('#saved').textContent = '';
    return;
  }
  doc = { ...doc, id: doc.id || crypto.randomUUID(), saved: Date.now() };
  const entry = doc;
  $('#saved').textContent = 'Saving…';
  saveDraft(entry)
    .then(() => {
      if (entry === doc) $('#saved').textContent = 'Saved on this device';
    })
    .catch(() => {
      $('#saved').textContent = 'Export to keep this draft';
    });
}
function stopCompare() {
  $('#compare').hidden = true;
  $('#toggle').setAttribute('aria-pressed', 'false');
  overlay.hidden = false;
}
function clearSelection() {
  mask.clearRect(0, 0, w, h);
  selected = false;
}
function display(state) {
  doc = state;
  ctx.putImageData(doc.image, 0, 0);
  stopCompare();
  clearSelection();
  update();
}
function commit(next) {
  undo.push(doc);
  if (undo.length > 12) undo.shift();
  redo.length = 0;
  display(next);
  save();
}
function historyStep(from, to) {
  if (busy || gesture) return;
  if (selected) {
    clearSelection();
    update();
    hint('Selection cleared.');
    return;
  }
  if (!from.length) return;
  to.push(doc);
  display(from.pop());
  if (doc.photo && !selectionTool()) setTool('pick');
  else if (!doc.photo && selectionTool()) setTool('pen');
  save();
  hint(from === undo ? 'Change undone.' : 'Change restored.');
}
$('#undo').onclick = () => historyStep(undo, redo);
$('#redo').onclick = () => historyStep(redo, undo);

function setTool(mode) {
  if (gesture || busy) return;
  stopCompare();
  tool = mode;
  if (!selectionTool()) clearSelection();
  $('#tool').textContent = labels[mode];
  $('#size-label').textContent =
    mode === 'pick'
      ? 'Color tolerance'
      : mode === 'mask' || mode === 'erase'
        ? 'Brush size'
        : 'Stroke width';
  const size = $('#size');
  size.max = mode === 'pick' ? 110 : mode === 'mask' || mode === 'erase' ? 200 : 48;
  size.value = sizes[mode];
  size.oninput();
  hint(
    {
      pen: 'Draw a closed outline, then choose a finish.',
      box: 'Drag to draw a rounded rectangle.',
      ellipse: 'Drag to draw an oval.',
      erase: 'Drag to erase part of your drawing.',
      mask: 'Brush over the part you want to change.',
      pick: 'Click a color to select it. Adjust tolerance and click again to refine.',
    }[tool],
  );
  update();
}
$('#size').oninput = () => {
  sizes[tool] = Number($('#size').value);
  $('#measure').value = sizes[tool] + (tool === 'pick' ? '' : ' px');
};
for (const b of all('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
$('#brush').onclick = () => setTool('mask');
$('#wand').onclick = () => setTool('pick');
$('#clear').onclick = () => {
  clearSelection();
  setTool(tool);
};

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

function point(e) {
  const rect = canvas.getBoundingClientRect();
  return [
    Math.max(0, Math.min(w - 1, ((e.clientX - rect.left) * w) / rect.width)),
    Math.max(0, Math.min(h - 1, ((e.clientY - rect.top) * h) / rect.height)),
  ];
}
function brush(e) {
  const g = tool === 'mask' ? mask : ctx;
  const [x, y] = point(e),
    [sx, sy] = gesture.start;
  const dx = Math.abs(x - sx),
    dy = Math.abs(y - sy);
  g.lineCap = g.lineJoin = 'round';
  g.lineWidth = sizes[tool];
  g.strokeStyle = tool === 'erase' ? '#fff' : tool === 'mask' ? selectionColor : '#22221f';
  g.beginPath();
  if (tool === 'ellipse' || tool === 'box') {
    g.putImageData(doc.image, 0, 0);
    if (dx < 2 || dy < 2) return;
    if (tool === 'ellipse') g.ellipse((sx + x) / 2, (sy + y) / 2, dx / 2, dy / 2, 0, 0, Math.PI * 2);
    else g.roundRect(Math.min(x, sx), Math.min(y, sy), dx, dy, Math.min(dx, dy) * 0.16);
  } else {
    g.moveTo(...gesture.last);
    g.lineTo(x + 0.01, y + 0.01);
  }
  g.stroke();
  gesture.last = [x, y];
  gesture.drew = true;
}
function selectPoint([x, y]) {
  const region = pickArea(doc.image.data, w, h, Math.floor(x), Math.floor(y), sizes.pick);
  const layer = mask.createImageData(w, h);
  for (let i = 0; i < region.length; i++) {
    if (!region[i]) continue;
    const offset = i * 4;
    layer.data[offset] = 27;
    layer.data[offset + 1] = 173;
    layer.data[offset + 2] = 210;
    layer.data[offset + 3] = 255;
  }
  mask.putImageData(layer, 0, 0);
  selected = true;
  update();
  hint('Color selected. Click again to replace, or brush to add.');
}
canvas.onpointerdown = (e) => {
  if (gesture || busy || e.button !== 0) return;
  const start = point(e);
  if (tool === 'pick') {
    if (!doc.empty) selectPoint(start);
    else hint('Draw or import something first.');
    return;
  }
  if ((tool === 'mask' || tool === 'erase') && doc.empty) {
    hint('Draw or import something first.');
    return;
  }
  $('#guide').hidden = true;
  canvas.setPointerCapture(e.pointerId);
  gesture = { id: e.pointerId, start, last: start, drew: false };
  brush(e);
};
canvas.onpointermove = (e) => {
  if (gesture?.id === e.pointerId) brush(e);
};
function end(e) {
  if (gesture?.id !== e.pointerId) return;
  if (e.type === 'pointerup') brush(e);
  const drew = gesture.drew;
  gesture = null;
  if (!drew) {
    update();
    return;
  }
  if (tool === 'mask') {
    selected = true;
    update();
    hint('Area selected. Brush to add more or apply the finish.');
  } else {
    const image = current();
    const empty = tool === 'erase' && !image.data.some((v) => v < 252);
    commit({ ...doc, image, empty, before: doc.empty ? null : doc.image });
  }
}
canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = end;

function lock(value) {
  busy = value;
  $('main').inert = busy;
  $('.actions').inert = busy;
  update();
}
$('#apply').onclick = () => {
  if (busy || gesture || doc.empty) return;
  stopCompare();
  lock(true);
  hint('Applying the finish on this device…');
  const color = custom.value
    .slice(1)
    .match(/../g)
    .map((c) => parseInt(c, 16));
  let region = null;
  if (selected) {
    const data = maskPixels().data;
    region = new Uint8Array(w * h);
    for (let i = 0; i < region.length; i++) region[i] = data[i * 4 + 3];
  }
  const worker = new Worker(new URL('render-worker.mjs', import.meta.url), { type: 'module' });
  const done = () => {
    worker.terminate();
    lock(false);
  };
  worker.onerror = () => {
    done();
    hint('The renderer could not start. Reload and try again.');
  };
  worker.onmessage = ({ data: { error, pixels } }) => {
    done();
    if (error) {
      hint(error);
      return;
    }
    commit({ ...doc, image: new ImageData(pixels, w, h), before: doc.image });
    if (!region) {
      chooseFinish('tint');
      setTool('pick');
    }
    hint('Finish applied. Compare the result or select another detail.');
  };
  worker.postMessage({ data: doc.image.data, w, h, mask: region, material, color });
};
$('#toggle').onclick = () => {
  if (!$('#compare').hidden) {
    stopCompare();
    return;
  }
  $('#before').getContext('2d').putImageData(doc.before, 0, 0);
  overlay.hidden = true;
  $('#toggle').setAttribute('aria-pressed', 'true');
  $('#compare').hidden = false;
  const range = $('#compare input');
  range.value = 50;
  range.oninput();
};
$('#compare input').oninput = (e) => {
  $('#compare').style.setProperty('--x', $('#compare input').value + '%');
};
$('#export').onclick = () => {
  canvas.toBlob((blob) => {
    if (!blob) {
      hint('Could not export this canvas.');
      return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    hint('Exported the current artwork at 1200 × 800.');
  }, 'image/png');
};
function blank() {
  resetPaper();
  commit({ image: current(), empty: true, photo: false, name: 'Untitled sketch', before: null });
  setTool('pen');
  chooseFinish('satin');
}
$('#new').onclick = blank;
$('#sample').onclick = () => {
  resetPaper();
  ctx.strokeStyle = '#22221f';
  ctx.lineWidth = 5;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.stroke(
    new Path2D(
      'M 570 420 L 565 650 L 637 650 L 631 420 M 306 400 C 306 0 894 0 894 400 Q 894 420 874 420 L 326 420 Q 306 420 306 400 Z M 425 730 Q 390 730 405 705 Q 434 650 510 650 L 690 650 Q 766 650 795 705 Q 810 730 775 730 Z',
    ),
  );
  commit({ image: current(), empty: false, photo: false, name: 'Dome lamp', before: null });
  setTool('pen');
  chooseFinish('satin');
  hint('Try Render sketch, then select a single part to recolor.');
};

async function loadExample(id) {
  const d = designs[id];
  lock(true);
  try {
    const [drawing, photo] = await Promise.all(
      [d.line, d.art].map(async (asset) => {
        const img = new Image();
        img.src = 'assets/' + asset + '.webp';
        await img.decode();
        return img;
      }),
    );
    function paint(img, right) {
      resetPaper();
      const pair = Number.isInteger(d.row),
        sw = img.naturalWidth / (pair ? 2 : 1),
        sh = img.naturalHeight / (pair ? 2 : 1);
      const size = pair ? 0.96 : 0.8;
      ctx.drawImage(
        img,
        pair && right ? sw : 0,
        pair ? d.row * sh : 0,
        sw,
        sh,
        (w * (1 - size)) / 2,
        (h * (1 - size)) / 2,
        w * size,
        h * size,
      );
      return current();
    }
    const before = paint(drawing, false),
      image = paint(photo, true);
    commit({ image, before, photo: true, empty: false, name: d.name });
    lock(false);
    chooseFinish('tint');
    setTool('pick');
    chooseColor('#375dcc');
    hint('Select a color on the example, then apply a new tint.');
  } catch {
    display(doc);
    lock(false);
    hint('Unable to open that design. Try again.');
  }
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
$('#image').onchange = async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 15 * 1024 ** 2) {
    hint('Choose a PNG, JPEG, or WebP smaller than 15 MB.');
    return;
  }
  lock(true);
  try {
    const img = await createImageBitmap(file);
    const scale = Math.min(w / img.width, h / img.height) * 0.94;
    resetPaper();
    ctx.drawImage(
      img,
      (w - img.width * scale) / 2,
      (h - img.height * scale) / 2,
      img.width * scale,
      img.height * scale,
    );
    img.close();
    commit({ image: current(), before: null, name: 'Imported design', empty: false, photo: false });
    lock(false);
    setTool('pen');
    chooseFinish('satin');
    hint('Render closed outlines or select part of the image to edit.');
  } catch {
    display(doc);
    lock(false);
    hint('This image could not be opened. Try a different file.');
  }
};
document.addEventListener('keydown', (e) => {
  if (busy || gesture || e.target.tagName === 'INPUT') return;
  if (e.key === 'Escape') {
    if (!$('#compare').hidden) stopCompare();
    else {
      clearSelection();
      update();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey) {
    if (e.key.toLowerCase() === 'z') {
      e.preventDefault();
      (e.shiftKey ? $('#redo') : $('#undo')).click();
    }
    return;
  }
  const mode = { p: 'pen', b: 'mask', e: 'erase', o: 'ellipse', r: 'box', w: 'pick' }[
    e.key.toLowerCase()
  ];
  if (mode) setTool(mode);
});
$('#recent').onclick = async () => {
  const list = $('#list');
  list.replaceChildren();
  const recent = await loadDrafts().catch(() => null);
  if (!recent) list.textContent = 'Device storage unavailable. Export your work before leaving.';
  else if (!recent.length) list.textContent = 'Your first drawing will appear here.';
  else
    for (const item of recent) {
      const button = document.createElement('button');
      const thumb = document.createElement('canvas');
      thumb.width = w;
      thumb.height = h;
      thumb.getContext('2d').putImageData(item.image, 0, 0);
      const title = document.createElement('strong'),
        date = document.createElement('small');
      title.textContent = item.name;
      date.textContent = new Date(item.saved).toLocaleString();
      button.append(thumb, title, date);
      button.onclick = () => {
        $('#drafts').close();
        commit(item);
        setTool(item.photo ? 'pick' : 'pen');
        chooseFinish(item.photo ? 'tint' : 'satin');
        if (item.photo) chooseColor('#375dcc');
      };
      list.append(button);
    }
  $('#drafts').showModal();
};
async function init() {
  resetPaper();
  doc = { image: current(), before: null, name: 'Untitled sketch', empty: true, photo: false };
  lock(true);
  const [draft] = await loadDrafts().catch(() => []);
  display(draft || doc);
  lock(false);
  setTool(doc.photo ? 'pick' : 'pen');
  if (doc.photo) {
    chooseFinish('tint');
    chooseColor('#375dcc');
  }
  const params = new URLSearchParams(location.search);
  if (params.has('study') && /^[012]$/.test(params.get('study')))
    await loadExample(Number(params.get('study')));
  else if (params.has('new') && !doc.empty) blank();
  if (params.size) history.replaceState(null, '', location.pathname);
}
init();
