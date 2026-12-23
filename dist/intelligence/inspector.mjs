import { frame } from './engine.mjs';

const $ = id => document.getElementById(id);
const width = 1200, height = 800;
function surface() {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d');
}

const original = surface(), prepared = surface(), overlay = surface(), output = surface();
output.imageSmoothingEnabled = false;
const view = $('view').getContext('2d');
let worker, result, loading = false, accepted = false;
let placement = frame(null, width, height);

function draw() {
  const x = Math.round(width * Number($('split').value) / 100);
  view.drawImage(original.canvas, 0, 0);
  if (!result) return;
  view.save();
  view.beginPath();
  view.rect(x, 0, width-x, height);
  view.clip();
  view.drawImage(output.canvas, 0, 0);
  view.drawImage(overlay.canvas, 0, 0);
  view.restore();
  if (x && x < width) {
    view.fillStyle = '#fa541f';
    view.fillRect(x-1, 0, 2, height);
  }
}

function markers() {
  if (!result) return;
  overlay.clearRect(0,0,width,height);
  if ($('regions').checked) {
    const pixels = prepared.createImageData(width,height);
    const words = new Uint32Array(pixels.data.buffer);
    for (let i = 0; i < words.length; i++) {
      if (result.paper[i] === 2) words[i] = 0x5588b428;
    }
    prepared.putImageData(pixels,0,0);
    overlay.drawImage(prepared.canvas,...placement);
  }
  const [x,y,w] = placement, scale = w/width;
  function circles(points, radius, color) {
    overlay.strokeStyle = color;
    overlay.lineWidth = 3;
    for (const p of points) {
      overlay.beginPath();
      overlay.arc(x+(p.x+0.5)*scale,y+(p.y+0.5)*scale,radius,0,2*Math.PI);
      overlay.stroke();
    }
  }
  if ($('ends').checked) circles(result.ends, 8, '#f54b12');
  if ($('gaps').checked) circles(result.pairs.map(({a,b}) =>
    ({x:(a.x+b.x)/2, y:(a.y+b.y)/2})), 16, '#9233b5');
  draw();
}

function invalidate() {
  accepted = false;
  $('save').disabled = $('accept').disabled = true;
  $('note').textContent = 'Review the preview before accepting. The original stays unchanged.';
}

function preview() {
  invalidate();
  if (!result) return;
  placement = frame($('crop').checked ? result.bounds : null,width,height);
  const image = prepared.createImageData(width,height);
  const words = new Uint32Array(image.data.buffer);
  for (let i = 0; i < words.length; i++) words[i] = result.ink[i] ? 0xff000000 : 0xffffffff;
  prepared.putImageData(image,0,0);
  output.fillStyle = 'white';
  output.fillRect(0,0,width,height);
  output.drawImage(prepared.canvas,...placement);
  $('accept').disabled = !result.bounds || loading;
  markers();
}

function analyze() {
  worker?.terminate();
  invalidate();
  result = null;
  draw();
  $('value').value = $('offset').value;
  $('status').textContent = 'Inspecting strokes…';
  for (const key of ['tips','pairs','closed','removed']) $(key).textContent = '—';
  const fail = () => {
    $('status').textContent = 'Inspection failed. Serve this page with npm start and try again.';
  };
  try {
    const task = worker = new Worker('./intelligence/worker.mjs', { type:'module' });
    task.onerror = () => { if (worker === task) fail(); };
    task.onmessage = ({data}) => {
      if (task !== worker) return;
      task.terminate();
      if (data.error) return fail();
      result = data;
      $('tips').textContent = data.limited ? '—' : data.ends.length;
      $('pairs').textContent = data.limited ? '—' : data.pairs.length;
      $('closed').textContent = data.closed;
      $('removed').textContent = data.removed;
      const joined = $('repair').checked && data.pairs.length;
      $('status').textContent = (joined ? joined + ' proposed joins. ' : '') + data.advice;
      preview();
    };
    const pixels = original.getImageData(0,0,width,height).data;
    const options = { offset:Number($('offset').value), clean:$('clean').checked, repair:$('repair').checked };
    task.postMessage({ pixels, width, height, options }, [pixels.buffer]);
  } catch { fail(); }
}

function reset() {
  $('repair').checked = $('crop').checked = false;
  $('split').value = 35;
  $('offset').value = 12;
  $('clean').checked = true;
  analyze();
}

function sample() {
  original.fillStyle = '#faf9f5';
  original.fillRect(0,0,width,height);
  original.strokeStyle = '#53534f';
  original.lineWidth = 4;
  // Studio lamp with a deliberate break in the lower rim.
  original.stroke(new Path2D('M 700 410 H 290 Q 275 410 280 386 C 320 -6 880 -6 920 386 Q 925 410 910 410 H 705 M 575 410 V 630 H 625 V 410 M 450 630 H 750 Q 800 630 800 690 H 400 Q 400 630 450 630 Z'));
  original.fillStyle = '#222';
  for (const [x,y] of [[130,340],[740,160],[920,710]]) original.fillRect(x,y,2,2);
  reset();
}

$('open').onclick = () => $('file').click();
$('sample').onclick = sample;
$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file || loading) return;
  loading = $('open').disabled = $('sample').disabled = $('settings').disabled = true;
  invalidate();
  let bitmap;
  try {
    if (!['image/png','image/jpeg','image/webp'].includes(file.type)) throw Error();
    bitmap = await createImageBitmap(file);
    const scale = Math.min(width/bitmap.width,height/bitmap.height);
    const w = bitmap.width*scale, h = bitmap.height*scale;
    const copy = surface();
    copy.fillStyle = 'white';
    copy.fillRect(0,0,width,height);
    copy.drawImage(bitmap,(width-w)/2,(height-h)/2,w,h);
    original.drawImage(copy.canvas,0,0);
    reset();
  } catch {
    $('note').textContent = 'Cannot open this image. Choose a PNG, JPEG or WebP.';
    $('accept').disabled = !result?.bounds;
  } finally {
    bitmap?.close();
    loading = $('open').disabled = $('sample').disabled = $('settings').disabled = false;
  }
};
for (const key of ['ends','regions','gaps']) $(key).onchange = markers;
for (const key of ['offset','clean','repair']) $(key).oninput = analyze;
$('split').oninput = draw;
$('crop').onchange = preview;
$('accept').onclick = () => {
  if (!result?.bounds || loading) return;
  accepted = true;
  $('accept').disabled = true;
  $('save').disabled = false;
  $('note').textContent = 'Preview accepted. Download a separate copy.';
};
$('save').onclick = () => {
  if (!accepted) return;
  output.canvas.toBlob(blob => {
    if (!blob) {
      $('note').textContent = 'PNG export failed. Please retry.';
      return;
    }
    const link = document.createElement('a');
    link.download = 'sketch-prepared.png';
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  });
};
sample();
