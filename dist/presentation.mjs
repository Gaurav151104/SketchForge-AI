import { contain, drawBoard, inspect, palette, stages, validateSize } from './presentation-engine.mjs';

const byId = id => document.getElementById(id);
const board = byId('board');
const inputs = [...document.querySelectorAll('#fields input, #fields textarea')];
const images = [null, null, null];
const slots = [];
let colours = [], pending = 0, generation = 0, frame;
let queue = Promise.resolve();

function status(message, error = false) {
  byId('status').textContent = message;
  byId('status').toggleAttribute('data-error', error);
}

function render() {
  const fields = Object.fromEntries(inputs.map(input => [input.id, input.value.trim()]));
  const layout = document.querySelector('input[name="layout"]:checked').value;
  drawBoard(board, { fields, layout, images, colours, format: byId('format').value });
  board.setAttribute('aria-label', [fields.title || 'Untitled project', layout,
    ...stages.filter((_, i) => images[i]), ...colours].join(', '));
}

function refresh() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(render);
  byId('export').disabled = byId('print').disabled = !!pending || !images.every(Boolean);
  byId('example').disabled = !!pending || images.some(Boolean) || inputs.some(input => input.value);
}

function sample(image) {
  const canvas = document.createElement('canvas');
  const scale = 192 / Math.max(image.width, image.height);
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return palette(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
}

function replace(i, image) {
  if (i === 2) {
    colours = image ? sample(image) : [];
    byId('palette').replaceChildren(...colours.map(hex => {
      const item = document.createElement('span');
      const chip = document.createElement('canvas');
      chip.width = chip.height = 1;
      const ctx = chip.getContext('2d');
      ctx.fillStyle = hex;
      ctx.fillRect(0, 0, 1, 1);
      item.append(chip, hex);
      return item;
    }));
  }
  images[i]?.close?.();
  images[i] = image;
  const { button, ctx } = slots[i];
  button.classList.toggle('filled', !!image);
  button.setAttribute('aria-label', (image ? 'Replace ' : 'Choose ') + stages[i]);
  ctx.clearRect(0, 0, 104, 80);
  if (image) ctx.drawImage(image, ...contain(image.width, image.height, 0, 0, 104, 80));
  else {
    ctx.fillStyle = '#565654';
    ctx.font = '26px monospace';
    ctx.fillText('0' + (i+1), 36, 49);
  }
}

// Decode one file at a time. Reset invalidates both queued and in-flight work.
function enqueue(task) {
  const ticket = generation;
  const current = () => ticket === generation;
  pending++;
  refresh();
  status('Preparing images…');
  queue = queue.then(async () => {
    if (!current()) return;
    try {
      await task(current);
      if (current()) status(images.every(Boolean) ? 'Ready to export.' : 'Add all three images to export.');
    } catch (error) {
      if (current()) status(error.constructor === Error ? error.message : 'Cannot read this image. Try another file.', true);
    } finally {
      if (current()) {
        pending--;
        refresh();
      }
    }
  });
}

function upload(i, file) {
  if (!file) return;
  enqueue(async current => {
    if (!file.size || file.size > 15 * 1024 * 1024) throw new Error('Choose a non-empty image up to 15 MB.');
    inspect(await file.arrayBuffer(), file.type);
    if (!current()) return;
    const bitmap = await createImageBitmap(file);
    try {
      if (!current()) return;
      validateSize(bitmap.width, bitmap.height);
      replace(i, bitmap);
    } finally {
      if (images[i] !== bitmap) bitmap.close();
    }
  });
}

stages.forEach((name, i) => {
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/png,image/jpeg,image/webp';
  file.hidden = true;
  const button = document.createElement('button');
  button.className = 'slot';
  const thumb = document.createElement('canvas');
  thumb.width = 104;
  thumb.height = 80;
  button.append(thumb, name);
  byId('slots').append(button, file);
  slots.push({ button, ctx: thumb.getContext('2d') });
  button.onclick = () => file.click();
  file.onchange = () => {
    upload(i, file.files[0]);
    file.value = '';
  };
  button.ondragover = event => {
    event.preventDefault();
    button.classList.add('over');
  };
  button.ondragleave = () => button.classList.remove('over');
  button.ondrop = event => {
    event.preventDefault();
    button.classList.remove('over');
    const files = event.dataTransfer.files;
    if (files.length === 1) upload(i, files[0]);
    else status('Drop one image per stage.', true);
  };
  replace(i, null);
});

document.oninput = refresh;
Promise.all(['700 76px Display', '21px Inter', '17px Mono'].map(font => document.fonts.load(font)))
  .then(refresh, refresh);
byId('example').onclick = () => enqueue(async current => {
  const [sketch, shoe] = await Promise.all(['sketch', 'shoe'].map(async name => {
    const image = new Image();
    image.src = 'assets/' + name + '.webp';
    await image.decode();
    return image;
  }));
  if (!current()) return;
  const neutral = document.createElement('canvas');
  neutral.width = shoe.width;
  neutral.height = shoe.height;
  const ctx = neutral.getContext('2d');
  ctx.filter = 'grayscale(1)';
  ctx.drawImage(shoe, 0, 0);
  [sketch, neutral, shoe].forEach((image,i) => replace(i, image));
  byId('title').value = 'Aero Runner';
  byId('category').value = 'Performance footwear';
  byId('designer').value = 'SketchForge Studio';
  byId('description').value = 'A lightweight runner with an open mesh upper. A single orange line traces the heel support and continues underfoot.';
  byId('materials').value = 'Woven mesh, moulded rubber, graphite and signal orange.';
});

byId('reset').onclick = () => {
  if ((pending || images.some(Boolean) || inputs.some(input => input.value)) &&
      !confirm('Clear all images and project details?')) return;
  generation++;
  pending = 0;
  inputs.forEach(input => { input.value = ''; });
  images.forEach((_,i) => replace(i, null));
  byId('format').value = 'wide';
  document.querySelector('[value="editorial"]').checked = true;
  status('Add all three images to export.');
  refresh();
};

byId('print').onclick = () => {
  render();
  window.print();
};
byId('export').onclick = () => {
  render();
  const name = byId('title').value.trim().replace(/[^\p{L}\p{N}_-]+/gu, '-');
  const size = board.width + 'x' + board.height;
  board.toBlob(blob => {
    if (!blob) return status('Export failed. Try a smaller size.', true);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = (name || 'SketchForge') + '-' + size + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }, 'image/png');
};
refresh();
