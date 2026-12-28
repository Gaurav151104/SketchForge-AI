import { pixelDifference } from './pixel-difference.mjs';
import { cleanupPanel } from './cleanup.mjs';
import { generatePanel } from './generation-panel.mjs';
import { designs } from './catalog.mjs';
import { Autosave, storageMessage } from './drafts.mjs';
import { lastProject, remember, projectLibrary } from './projects.mjs';
import { canvas, w, h, display, preview, drawing, emptyMask, blank, lamp, study } from './canvas.mjs';
import { invert, feather, coverage, coverageLabel, binaryMask } from './selection.mjs';
import { viewport } from './viewport.mjs';
import { openLab } from './material-lab.mjs';
import { enclosed } from './engine.mjs';
import { History } from './history.mjs';
import { render } from './rendering.mjs';
import { applyResult, readImage, exportPNG, download } from './exchange.mjs';
import { hydrate, checkpoint, entries, pixels, populate, stillEmpty } from './versions.mjs';
import { createInspector } from './inspector.mjs';

const $ = (q) => document.querySelector(q);
const hint = (text) => ($('#hint').textContent = text);
let doc,
  writer,
  stack,
  busy = false,
  selected = false;
const inspector = createInspector({ active: () => draw.active(), stopCompare, update, hint });
const { selecting, setTool, chooseColor, chooseFinish } = inspector;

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
  for (const id of ['save-part', 'mask-png', 'import-result', 'exchange-mask'])
    $('#' + id).disabled = !selected;
  $('#invert').disabled = doc.empty;
  $('#import-mask').disabled = busy || doc.empty;
  $('#apply').disabled = busy || doc.empty || (!selected && (selecting() || doc.photo));
  $('#inspect').disabled = $('#generate').disabled = busy || doc.empty;
  $('#open-lab').disabled = $('#apply').disabled;
  $('#apply').textContent = busy
    ? 'Working…'
    : selected
      ? 'Apply finish'
      : selecting() || doc.photo
        ? 'Select an area'
        : 'Render sketch';
  $('#info').textContent = selected
    ? 'Only the blue area will change.'
    : doc.photo
      ? 'Use Selection to isolate a detail.'
      : 'Local AI shading works best on simple, closed shapes.';
  inspector.sync();
  $('#feather').value = doc.feather;
  $('#radius').textContent = doc.feather + ' px';
}

function savedStatus(text, error) {
  $('#saved').toggleAttribute('data-error', Boolean(error));
  $('#recent').toggleAttribute('data-error', Boolean(error));
  $('#saved').textContent = text;
  if (error) hint(storageMessage(error));
  else if (!writer.writing && doc.id) remember(doc.id);
}

function save() {
  if (doc.empty && !doc.id) return;
  doc = { ...doc, id: doc.id || crypto.randomUUID(), saved: Date.now() };
  writer.submit(doc);
}

window.addEventListener('beforeunload', (event) => {
  if (writer?.writing || writer?.error) {
    event.preventDefault();
    event.returnValue = true;
  }
});

async function canSwitch() {
  await writer.idle;
  return (
    !writer.error ||
    confirm('This project has unsaved changes. Discard them? Cancel to back up or retry in Projects.')
  );
}

// The diagnostic belongs to one comparison only. Never draw into doc.image
// or read back canvas pixels (which can lose RGB information at low alpha).
const diffButton = $('#show-differences');
const diffMap = $('#difference-map');
const diffStats = $('#difference-stats');

function clearDifference() {
  diffButton.hidden = diffMap.hidden = diffStats.hidden = true;
  diffButton.setAttribute('aria-pressed', 'false');
  diffButton.onclick = null;
  if (diffMap.width) diffMap.width = 0;
  diffStats.replaceChildren();
}

function prepareDifference(a, b) {
  clearDifference();
  diffButton.hidden = false;
  diffButton.onclick = () => {
    const show = diffMap.hidden;
    if (show && !diffMap.width) {
      const { data, total, changed, unchanged, percent } = pixelDifference(a, b);
      diffMap.width = a.width;
      diffMap.height = a.height;
      diffMap.getContext('2d').putImageData(new ImageData(data, a.width, a.height), 0, 0);
      for (const [name, value] of [
        ['Total', total.toLocaleString('en-US')],
        ['Changed', changed.toLocaleString('en-US')],
        ['Unchanged', unchanged.toLocaleString('en-US')],
        ['Difference', percent.toFixed(2) + '%'],
      ]) {
        const item = document.createElement('span');
        item.textContent = name + ': ' + value;
        diffStats.append(item);
      }
    }
    diffMap.hidden = diffStats.hidden = !show;
    diffButton.setAttribute('aria-pressed', String(show));
  };
}

function stopCompare() {
  clearDifference();
  $('#compare').hidden = true;
  $('#toggle').setAttribute('aria-pressed', 'false');
  $('#mask').hidden = false;
  $('#guide').hidden = !doc.empty;
}

// Counted from the binary mask only when it changes (commit, undo, redo, load), never mid-stroke.
let counted = null;
function showCoverage() {
  if (doc.mask === counted) return;
  counted = doc.mask;
  const c = coverage(doc.mask, w, h);
  const number = (n) => n.toLocaleString('en');
  $('#coverage-percent').textContent = coverageLabel(c);
  $('#coverage-selected').textContent = number(c.selected);
  $('#coverage-protected').textContent = number(c.protected);
  $('#coverage-fill').style.transform = 'scaleX(' + c.ratio + ')';
}

function paint() {
  stopCompare();
  display(doc.image);
  selected = doc.mask.some(Boolean);
  showCoverage();
  preview(doc.mask, doc.feather);
  update();
}

function commit(changes) {
  const next = { ...doc, ...changes };
  if (changes.image && changes.image !== doc.image) {
    next.before = doc.empty ? null : doc.image;
  }
  stack.record(doc, next);
  doc = next;
  paint();
  save();
  if (changes.mask)
    hint(selected ? 'Selection ready. Refine it or choose Finish or Exchange.' : 'Selection cleared.');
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
  update();
  $('main').inert = $('.actions').inert = true;
  try {
    await action();
  } catch (error) {
    paint();
    hint(error.message || 'Unable to complete the operation.');
  } finally {
    busy = false;
    $('main').inert = $('.actions').inert = false;
    update();
  }
}

$('#clear').onclick = () => commit({ mask: emptyMask() });
$('#invert').onclick = () => commit({ mask: invert(doc.mask) });
$('#feather').oninput = (e) => {
  $('#radius').textContent = e.target.value + ' px';
  preview(doc.mask, +e.target.value);
};
$('#feather').onchange = (e) => commit({ feather: +e.target.value });

const draw = drawing(() => ({ doc, ...inspector.settings() }), commit);
const view = viewport($('.board-frame'), $('#board'), canvas, draw);

$('#apply').onclick = () =>
  run(async () => {
    hint('Applying the finish on this device…');
    const { material, color } = inspector.finish();
    const mask = selected ? feather(doc.mask, w, h, doc.feather) : null;
    const image = await render(doc.image, mask, material, color);
    commit({ original: doc.original ?? doc.image, image, mask: emptyMask() });
    if (!mask) {
      chooseFinish('tint');
      setTool('pick');
    }
    hint('Finish applied. Compare or select another detail.');
  });

$('#inspect').onclick = () => run(async () => {
  if (doc.empty) return;
  stopCompare();
  const image = await cleanupPanel(doc.image);
  if (!image) return;
  const base = await checkpoint(doc, 'Before cleanup');
  const next = await checkpoint({ ...base, image, empty: false }, 'Cleaned sketch');
  commit({ ...next, mask: emptyMask() });
  setTool('pen');
  hint('Sketch cleaned. Compare or undo to review the changes.');
});

$('#generate').onclick = () => {
  if (busy || draw.active() || doc.empty) return;
  stopCompare();
  generatePanel(doc, commit, hint);
};

$('#open-lab').onclick = () => {
  if (busy || draw.active() || doc.empty) return;
  const mask = selected ? feather(doc.mask, w, h, doc.feather) : enclosed(doc.image.data, w, h);
  if (!mask.some(Boolean)) return hint('Close the outline or select a component first.');
  const component = selected && doc.parts.find(p => p.mask.every((v, i) => v === doc.mask[i]));
  stopCompare();
  openLab({
    image: doc.image,
    mask,
    source: doc.reference ?? doc.original ?? doc.image,
    name: doc.name,
    part: component?.name ?? (selected ? 'Selected area' : 'Enclosed shapes'),
    onApply(image, label) {
      commit({ original: doc.original ?? doc.image, image, mask: emptyMask() });
      chooseFinish('tint');
      setTool('pick');
      hint(label + ' applied. Compare or undo to inspect.');
    },
  });
};

function compare(a, b, left = 'Before', right = 'After') {
  view.reset();
  prepareDifference(a, b);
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
  else {
    stopCompare();
    update();
  }
};
$('#compare input').oninput = () => $('#compare').style.setProperty('--x', $('#compare input').value + '%');

function nameDialog(title, value, done) {
  const dialog = $('#naming'),
    input = $('#part-name');
  $('#name-title').textContent = title;
  input.value = value;
  dialog.querySelector('form').onsubmit = (e) => {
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
    const load = document.createElement('button'),
      rename = document.createElement('button');
    load.textContent = part.name;
    load.onclick = () => commit({ mask: part.mask.slice(), feather: part.feather });
    rename.textContent = 'Rename';
    rename.onclick = () =>
      nameDialog('Rename component', part.name, (name) => {
        doc.parts = doc.parts.map((p) => (p === part ? { ...p, name } : p));
        parts();
        save();
      });
    const remove = document.createElement('button');
    remove.textContent = 'Delete';
    remove.onclick = () => {
      if (!confirm('Delete the saved “' + part.name + '” mask? The canvas will stay unchanged.')) return;
      doc.parts = doc.parts.filter((p) => p !== part);
      parts();
      save();
      hint('Saved mask deleted.');
    };
    row.append(load, rename, remove);
    list.append(row);
  }
}
$('#save-part').onclick = () =>
  nameDialog('Save selection', 'Component ' + (doc.parts.length + 1), (name) => {
    doc.parts = [...doc.parts, { name, mask: doc.mask.slice(), feather: doc.feather }];
    parts();
    save();
  });

$('#versions').onclick = () => {
  populate(doc, (item) => {
    $('#timeline').close();
    run(async () => {
      const image = await pixels(doc, item);
      if (!doc.empty) doc = await checkpoint(doc, 'Before restore');
      commit({ image, parent: item.id, mask: emptyMask(), empty: stillEmpty(item.empty, image) });
      setTool(doc.photo ? 'pick' : 'pen');
      hint('Restored ' + item.name + '. Other versions are still available.');
    });
  });
  $('#timeline').showModal();
};
$('#snapshot').onclick = () => {
  $('#timeline').close();
  nameDialog('Save version', 'Version ' + (doc.versions.length + 1), (name) =>
    run(async () => {
      doc = await checkpoint(doc, name);
      save();
      hint('Saved ' + name + '.');
    }),
  );
};
$('#compare-pair').onclick = () => {
  const [a, b] = ['#left', '#right'].map((id) => entries(doc).find((v) => v.id === $(id).value));
  $('#timeline').close();
  run(async () => compare(await pixels(doc, a), await pixels(doc, b), a.name, b.name));
};

function openDoc(item) {
  doc = hydrate(item);
  stack = new History();
  writer = new Autosave(item.id ? (item.revision ?? 'legacy') : null, savedStatus);
  savedStatus(item.id ? 'Saved on this device' : '');
  paint();
  parts();
  view.reset();
  setTool(doc.photo ? 'pick' : 'pen');
  chooseFinish(doc.photo ? 'tint' : 'satin');
  if (doc.photo) chooseColor('#375dcc');
  if (!item.id) save();
}
function fresh() {
  openDoc({ image: blank(), empty: true, name: 'Untitled sketch' });
}
$('#new').onclick = () =>
  run(async () => {
    if (await canSwitch()) fresh();
  });
$('#sample').onclick = () =>
  run(async () => {
    if (await canSwitch()) openDoc({ image: lamp(), name: 'Dome lamp', empty: false });
  });
projectLibrary({
  current: () => doc,
  writer: () => writer,
  open: openDoc,
  fresh,
  retry: save,
  nameDialog,
  renamed: (saved) => {
    doc = { ...doc, name: saved.name, saved: saved.saved, revision: saved.revision };
    writer.revision = saved.revision;
    update();
  },
});
function loadExample(id) {
  return run(async () => {
    if (await canSwitch()) openDoc(await study(designs[id]));
  });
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
$('#image').onchange = (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file)
    run(async () => {
      if (await canSwitch())
        openDoc({ image: await readImage(file, w, h), upload: file, name: 'Imported design', empty: false });
    });
};
for (const [id, kind] of [
  ['export', 'canvas'],
  ['base-png', 'canvas'],
  ['original-png', 'original'],
  ['mask-png', 'mask'],
  ['exchange-mask', 'mask'],
]) {
  $('#' + id).onclick = () =>
    run(async () => {
      await exportPNG(doc, kind);
      hint('Exported ' + kind + ' at ' + w + ' × ' + h + '.');
    });
}
$('#upload-file').onclick = () => download(doc.upload, doc.upload.name);
$('#import-mask').onclick = () => $('#mask-file').click();
$('#mask-file').onchange = (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file || doc.empty) return;
  run(async () => {
    // Check the PNG signature, IHDR and exact canvas size before decoding.
    const header = new DataView(await file.slice(0, 24).arrayBuffer());
    if (file.type !== 'image/png' || header.byteLength < 24 ||
        header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
        header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
        header.getUint32(16) !== w || header.getUint32(20) !== h)
      throw Error('Choose a ' + w + ' × ' + h + ' PNG mask.');
    const mask = binaryMask(await readImage(file, w, h, true), w, h);
    commit({ mask });
    setTool('mask');
    hint('Mask imported. Check the blue area before applying an edit.');
  });
};
$('#import-result').onclick = () => $('#result').click();
$('#result').onchange = (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file)
    run(async () => {
      const image = await applyResult(doc, file);
      const base = await checkpoint(doc, 'Before import');
      const result = await checkpoint({ ...base, image, empty: false }, 'Imported result');
      commit({ ...result, mask: emptyMask() });
      hint('Applied inside the selection. Compare or undo to inspect.');
    });
};

$('#keys').onclick = () => $('#shortcuts').showModal();
document.addEventListener('keydown', (e) => {
  if (
    busy ||
    e.defaultPrevented ||
    e.target.closest('#account') ||
    draw.active() ||
    $('dialog[open]') ||
    e.target.matches('select,textarea,input:not([type=range])')
  )
    return;
  const key = e.key.toLowerCase();
  if (e.metaKey || e.ctrlKey) {
    if (key === 'z') {
      e.preventDefault();
      step(e.shiftKey);
    }
    return;
  }
  if (e.code === 'Space' && e.target.matches('button:focus-visible') && !$('.board-frame').matches(':hover'))
    return;
  if (e.code === 'Space') {
    e.preventDefault();
    view.setSpace(true);
  } else if (key === 'escape') {
    if (!$('#compare').hidden) {
      stopCompare();
      update();
    } else if (selected) $('#clear').click();
  } else if (key === '0') view.reset();
  else if (key === '1') view.actual();
  else if (key === '+' || key === '=') view.zoom(1.25);
  else if (key === '-') view.zoom(0.8);
  else if (key === 'i') $('#invert').click();
  else if (key === 'v') $('#versions').click();
  else if (key === '?') $('#keys').click();
  else if (key === '[' || key === ']') inspector.adjustSize(key === '[' ? -2 : 2);
  else {
    const next = {
      p: 'pen',
      b: 'mask',
      e: 'erase',
      o: 'ellipse',
      r: 'box',
      w: 'pick',
      l: 'lasso',
      h: 'hand',
    }[key];
    if (next) setTool(next);
  }
});

fresh();
const params = new URLSearchParams(location.search);
if (/^[012]$/.test(params.get('study'))) await loadExample(Number(params.get('study')));
else if (!params.has('new')) {
  await run(async () => {
    const draft = await lastProject().catch((error) => {
      hint(storageMessage(error));
    });
    if (draft) openDoc(draft);
  });
}
if (params.size) history.replaceState(null, '', location.pathname);
