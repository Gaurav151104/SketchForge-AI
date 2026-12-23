import { finishes, parameters, preset, surface } from './materials.mjs';
import { anchor, designSheet } from './material-sheet.mjs';
import { download } from './exchange.mjs';

const labelFor = id => finishes.find(row => row[0] === id)[1];
function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
function paint(image) {
  const canvas = makeCanvas(image.width, image.height);
  canvas.getContext('2d').putImageData(image, 0, 0);
  return canvas;
}
function saveCanvas(canvas, file) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (!blob) return reject(Error('PNG export failed.'));
    download(blob, file + '.png');
    resolve();
  }, 'image/png'));
}

const template = `
  <div class="ml-head">
    <h2 class="ml-title" id="ml-heading">Material Lab</h2>
    <span class="ml-meta">SKETCHFORGE &nbsp; / &nbsp; LOCAL PREVIEW</span>
    <button class="ml-x" aria-label="Close material lab">×</button>
  </div>
  <div class="ml-grid">
    <div class="ml-left">
      <div class="ml-controls">
        <div class="ml-cluster">
          <button class="ml-small" data-view="full" aria-pressed="true">Full view</button>
          <button class="ml-small" data-view="part" aria-pressed="false">Detail</button>
        </div>
        <button class="ml-small" data-before aria-pressed="false">Original</button>
      </div>
      <div class="ml-stage"><canvas aria-label="Material preview"></canvas></div>
      <div class="ml-line ml-rowtitle"><strong>Materials</strong><span class="ml-meta" data-label></span></div>
      <div class="ml-samples" role="group" aria-label="Material samples"></div>
    </div>
    <div class="ml-right">
      <div>
        <div class="ml-line">
          <label class="ml-label" for="ml-hex">Colour</label>
          <input class="ml-code" id="ml-hex" maxlength="7" autocomplete="off" spellcheck="false">
        </div>
        <div class="ml-color" data-colours></div>
        <div class="ml-color ml-saved" aria-label="Saved colours"></div>
      </div>
      <div class="ml-line"><strong class="ml-label">Surface</strong><button class="ml-link" data-reset>Reset finish</button></div>
      <div class="ml-ranges"></div>
      <details>
        <summary>Design sheet</summary>
        <div class="ml-fields">
          <label>Project<input type="text" data-title maxlength="48"></label>
          <label>Component<input type="text" data-part maxlength="32"></label>
          <label>Designer<input type="text" data-designer maxlength="40" placeholder="Optional"></label>
          <div class="ml-palette">Other colourways
            <input type="color" aria-label="First alternative" value="#2757ad">
            <input type="color" aria-label="Second alternative" value="#b07647">
          </div>
          <button class="ml-go" data-sheet>Export sheet PNG</button>
        </div>
      </details>
      <div class="ml-buttons">
        <div class="ml-notice" role="status"></div>
        <button class="ml-go" data-export>Save preview PNG</button>
        <button class="ml-go primary" data-apply>Apply to selection</button>
      </div>
    </div>
  </div>`;

export function openLab({ image, mask, source = image, name, part, onApply, standalone = false }) {
  if (document.getElementById('material-lab')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'material-lab';
  dialog.setAttribute('aria-labelledby', 'ml-heading');
  dialog.innerHTML = template;
  const el = selector => dialog.querySelector(selector);
  const all = selector => dialog.querySelectorAll(selector);
  const view = el('.ml-stage canvas'), original = paint(image);
  const {width, height} = image;
  const result = makeCanvas(width, height);
  let recipe = preset('carbon'), bounds, current, single, worker;
  let detail = false, before = false, running = false, closed = false;
  let revision = 0, timer = 0, saved = [];
  const status = (text, error = false) => {
    el('.ml-notice').textContent = text;
    el('.ml-notice').classList.toggle('error', error);
  };
  function ready(ok) {
    for (const key of ['apply','export','sheet']) el('[data-' + key + ']').disabled = !ok;
  }
  function show() {
    const from = before || !current ? original : result;
    let sx = 0, sy = 0, sw = width, sh = height;
    if (detail && bounds) {
      const pad = 24;
      sx = Math.max(0, bounds.x - pad); sy = Math.max(0, bounds.y - pad);
      sw = Math.min(width, bounds.x + bounds.width + pad) - sx;
      sh = Math.min(height, bounds.y + bounds.height + pad) - sy;
    }
    view.width = sw; view.height = sh;
    view.getContext('2d').drawImage(from, sx, sy, sw, sh, 0, 0, sw, sh);
    el('[data-before]').setAttribute('aria-pressed', before);
    el('[data-before]').textContent = before ? 'Show finish' : 'Original';
    el('[data-view=full]').setAttribute('aria-pressed', !detail);
    el('[data-view=part]').setAttribute('aria-pressed', detail);
  }
  function accept(data, version) {
    running = false;
    if (closed) return;
    if (version !== revision) return schedule(0);
    if (data.error) return status(data.error, true);
    bounds = data.bounds;
    current = new ImageData(data.pixels, width, height);
    result.getContext('2d').putImageData(current, 0, 0);
    show();
    ready(data.changed > 0);
    status(data.changed ? data.changed.toLocaleString('en-IN') + ' pixels changed' : 'No visible change. Try another colour.');
  }
  function run() {
    if (running || closed) return;
    const version = revision;
    running = true;
    if (worker) {
      worker.onmessage = e => accept(e.data, version);
      worker.postMessage({ recipe, ...(!bounds ? { image, mask } : {}) });
      return;
    }
    try {
      single ??= surface(image, mask);
      accept({ ...single.render(recipe), bounds: single.bounds }, version);
    } catch (err) { accept({ error: err.message }, version); }
  }
  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  }
  function refresh() {
    revision++;
    ready(false);
    before = false;
    status('Rendering locally…');
    el('[data-label]').textContent = labelFor(recipe.id);
    el('#ml-hex').value = recipe.color.toUpperCase();
    el('[data-custom]').value = recipe.color;
    for (const b of all('[data-key]')) b.setAttribute('aria-pressed', b.dataset.key === recipe.id);
    for (const b of all('[data-dye]')) b.setAttribute('aria-pressed', b.dataset.dye === recipe.color);
    for (const [key, , , , unit] of parameters) {
      const input = el('[data-slider=' + key + ']');
      input.value = recipe[key];
      input.parentNode.querySelector('output').textContent = recipe[key] + unit;
    }
    if (!running) schedule(32);
  }
  function close() {
    closed = true;
    clearTimeout(timer);
    worker?.terminate();
    dialog.remove();
  }
  if (standalone) {
    el('[data-apply]').hidden = el('.ml-x').hidden = true;
    dialog.oncancel = e => e.preventDefault();
  } else {
    try {
      worker = new Worker(new URL('./material-worker.mjs', import.meta.url), { type: 'module' });
      worker.onerror = () => {
        worker.terminate(); worker = null; running = false; schedule(0);
      };
    } catch { worker = null; }
  }
  dialog.onclose = close;
  if (standalone) el('.ml-head .ml-meta').textContent = 'AERO RUNNER  /  HEEL CAGE';
  el('.ml-x').onclick = () => dialog.close();
  el('[data-apply]').onclick = () => {
    if (!current || running || closed) return;
    onApply(current, labelFor(recipe.id));
    dialog.close();
  };
  el('[data-title]').value = name || 'Material study';
  el('[data-part]').value = part || 'Selected area';
  el('[data-before]').onclick = () => { before = !before; show(); };
  for (const button of all('[data-view]')) button.onclick = () => {
    detail = button.dataset.view === 'part'; show();
  };
  const sw = 148, sh = 64;
  const sample = surface({width: sw, height: sh, data: new Uint8ClampedArray(sw*sh*4).fill(255)},
    new Uint8Array(sw*sh).fill(255));
  for (const [id, label] of finishes) {
    const b = document.createElement('button');
    const patch = paint(new ImageData(sample.render(preset(id)).pixels, sw, sh));
    patch.setAttribute('aria-hidden', 'true');
    b.dataset.key = id;
    b.append(patch, label);
    b.onclick = () => { recipe = preset(id); refresh(); };
    el('.ml-samples').append(b);
  }
  for (const [key, label, min, max] of parameters) {
    const wrap = document.createElement('label');
    wrap.innerHTML = '<span class="ml-line">' + label + '<output></output></span>';
    const slider = document.createElement('input');
    slider.type = 'range'; slider.min = min; slider.max = max;
    slider.dataset.slider = key;
    slider.setAttribute('aria-label', label);
    slider.oninput = () => { recipe[key] = Number(slider.value); refresh(); };
    wrap.append(slider);
    el('.ml-ranges').append(wrap);
  }
  el('[data-reset]').onclick = () => { recipe = preset(recipe.id); refresh(); };
  function dye(value) { recipe.color = value.toLowerCase(); refresh(); }
  function colorButton(target, hex) {
    const b = document.createElement('button');
    b.dataset.dye = hex;
    b.style.background = hex;
    b.setAttribute('aria-label', 'Use ' + hex);
    b.title = hex.toUpperCase();
    b.onclick = () => dye(hex);
    target.append(b);
  }
  const colours = el('[data-colours]');
  for (const hex of ['#323338','#eee5d6','#c24425','#2d58bc','#44776a']) colorButton(colours,hex);
  colours.insertAdjacentHTML('beforeend', '<label class="ml-custom"><input data-custom type="color" aria-label="Custom colour"></label><button class="ml-add" title="Save colour" aria-label="Save colour">+</button>');
  el('[data-custom]').oninput = e => dye(e.target.value);
  el('#ml-hex').onchange = e => {
    const hex = e.target.value.trim().replace(/^#?/, '#');
    if (/^#[a-f0-9]{6}$/i.test(hex)) dye(hex);
    else { e.target.value = recipe.color.toUpperCase(); status('Enter six hex digits.', true); }
  };
  el('#ml-hex').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
  const storageKey = 'sketchforge.dyes.v1';
  try {
    const data = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(data)) saved = data.filter(v => typeof v === 'string' && /^#[a-f0-9]{6}$/.test(v)).slice(0,7);
  } catch { /* The palette still works for this session. */ }
  function palette() {
    const row = el('.ml-saved');
    row.replaceChildren();
    for (const hex of saved) colorButton(row, hex);
  }
  palette();
  el('.ml-add').onclick = () => {
    saved = [recipe.color,...saved.filter(c => c !== recipe.color)].slice(0,7);
    palette();
    try { localStorage.setItem(storageKey, JSON.stringify(saved)); status('Colour saved on this device.'); }
    catch { status('Colour saved for this session only.'); }
  };
  el('[data-export]').onclick = () => saveCanvas(result, 'SketchForge-' + recipe.id).catch(e => status(e.message,true));
  el('[data-sheet]').onclick = async () => {
    try {
      const renderer = single ??= surface(image, mask);
      const options = [...all('.ml-palette input')].map(input => {
        const color = input.value;
        const {pixels} = renderer.render({...recipe, color});
        return {color, canvas: paint(new ImageData(pixels, width, height))};
      });
      const sheet = designSheet({
        current: result, source: paint(source), options, recipe, pin: anchor(mask,width,bounds),
        title: el('[data-title]').value.trim() || 'Material study',
        part: el('[data-part]').value.trim() || 'Selected area',
        designer: el('[data-designer]').value.trim(),
      });
      await saveCanvas(sheet, 'SketchForge-design-sheet');
      status('Design sheet exported.');
    } catch (e) { status(e.message, true); }
  };
  document.body.append(dialog);
  dialog.showModal();
  show();
  refresh();
}
