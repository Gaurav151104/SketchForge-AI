import { pickArea } from './engine.mjs';
import { combine, feather, maskPixels } from './selection.mjs';

export const canvas = document.querySelector('#canvas');
export const w = canvas.width,
  h = canvas.height;
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const overlay = document.querySelector('#mask').getContext('2d');
const stroke = document.querySelector('#stroke').getContext('2d', { willReadFrequently: true });
export const current = () => ctx.getImageData(0, 0, w, h);
export const emptyMask = () => new Uint8Array(w * h);

function resetPaper() {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
}
export function blank() {
  resetPaper();
  return current();
}

export function lamp() {
  resetPaper();
  ctx.strokeStyle = '#22221f';
  ctx.lineWidth = 5;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.stroke(
    new Path2D(
      'M 570 420 L 565 650 L 637 650 L 631 420 M 306 400 C 306 0 894 0 894 400 Q 894 420 874 420 L 326 420 Q 306 420 306 400 Z M 425 730 Q 390 730 405 705 Q 434 650 510 650 L 690 650 Q 766 650 795 705 Q 810 730 775 730 Z',
    ),
  );
  return current();
}

export async function study(d) {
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
  return { image, before, reference: before, photo: true, empty: false, name: d.name };
}

export function preview(mask, radius) {
  overlay.clearRect(0, 0, w, h);
  if (mask.some(Boolean))
    overlay.putImageData(new ImageData(maskPixels(feather(mask, w, h, radius), true), w, h), 0, 0);
}

export function display(image) {
  ctx.putImageData(image, 0, 0);
}

function point(e) {
  const rect = canvas.getBoundingClientRect();
  return [
    Math.max(0, Math.min(w - 1, ((e.clientX - rect.left) * w) / rect.width)),
    Math.max(0, Math.min(h - 1, ((e.clientY - rect.top) * h) / rect.height)),
  ];
}

export function drawing(settings, commit) {
  let drag;
  function cancel() {
    if (!drag) return;
    display(drag.doc.image);
    drag = null;
    stroke.clearRect(0, 0, w, h);
    document.querySelector('#guide').hidden = !settings().doc.empty;
  }
  function move(e) {
    if (!drag || drag.tool === 'pick') return;
    const { doc, tool, size, start, last, selecting, mode } = drag;
    const g = selecting ? stroke : ctx;
    const [x, y] = point(e),
      [sx, sy] = start;
    const dx = Math.abs(x - sx),
      dy = Math.abs(y - sy);
    g.lineCap = g.lineJoin = 'round';
    g.lineWidth = tool === 'lasso' ? 3 : size;
    g.strokeStyle = selecting
      ? mode === 'subtract'
        ? '#fa541f'
        : '#1badd2'
      : tool === 'erase'
        ? '#fff'
        : '#22221f';
    g.beginPath();
    if (tool === 'ellipse' || tool === 'box') {
      display(doc.image);
      drag.drew = dx >= 2 && dy >= 2;
      if (!drag.drew) return;
      if (tool === 'ellipse') g.ellipse((sx + x) / 2, (sy + y) / 2, dx / 2, dy / 2, 0, 0, 2 * Math.PI);
      else g.roundRect(Math.min(x, sx), Math.min(y, sy), dx, dy, Math.min(dx, dy) * 0.16);
    } else {
      g.moveTo(...last);
      g.lineTo(x + 0.01, y + 0.01);
      if (tool === 'lasso') drag.path.lineTo(x, y);
    }
    g.stroke();
    drag.last = [x, y];
    drag.drew = true;
  }
  function start(e) {
    const { doc, tool, mode, size, selecting } = settings();
    if (doc.empty && (selecting || tool === 'erase')) return false;
    const start = point(e);
    drag = {
      doc,
      tool,
      start,
      last: start,
      size,
      selecting,
      mode: e.altKey ? 'subtract' : e.shiftKey ? 'add' : mode,
      path: new Path2D(),
    };
    drag.path.moveTo(...start);
    document.querySelector('#guide').hidden = true;
    move(e);
    return true;
  }
  function end(e) {
    if (!drag) return;
    move(e);
    const { doc, tool, mode, size, start, path, selecting, drew } = drag;
    if (!drew && tool !== 'pick') return cancel();
    drag = null;
    if (!selecting) {
      const image = current();
      const empty = tool === 'erase' && !image.data.some((v) => v < 252);
      commit({ image, empty, mask: emptyMask() });
      return;
    }
    let area;
    if (tool === 'pick') {
      area = pickArea(doc.image.data, w, h, ...start.map(Math.floor), size);
    } else {
      if (tool === 'lasso') {
        stroke.clearRect(0, 0, w, h);
        path.closePath();
        stroke.fill(path, 'evenodd');
      }
      const { data } = stroke.getImageData(0, 0, w, h);
      area = emptyMask();
      for (let i = 0; i < area.length; i++) area[i] = data[i * 4 + 3] >= 128 ? 255 : 0;
      stroke.clearRect(0, 0, w, h);
      if (!area.some(Boolean)) return;
    }
    commit({ mask: combine(doc.mask, area, mode) });
  }
  return { start, move, end, cancel, hand: () => settings().tool === 'hand', active: () => Boolean(drag) };
}
