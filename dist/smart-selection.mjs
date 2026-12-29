import { outline, thumbnails, downloadSheet, report } from './smart-selection-review.mjs';
import { designs } from './catalog.mjs';
import { combine, coverage, coverageLabel, maskPixels } from './selection.mjs';
import { readImage, exportPNG } from './exchange.mjs';
import { inspect } from './presentation-engine.mjs';
import { createSelector } from './smart-selection-client.mjs';

const $ = id => document.getElementById(id);
const view = $('view'), ctx = view.getContext('2d');
const { width: w, height: h } = view;
const layer = document.createElement('canvas');
layer.width = w;
layer.height = h;
const overlay = layer.getContext('2d');
const tint = new ImageData(w,h);
function paintOverlay(mask) {
  const mode=$('visual').value;
  if (mode==='edge') tint.data.set(outline(mask,w,h));
  else if(mode==='mask') tint.data.set(maskPixels(mask));
  else {
    for(let i=0;i<mask.length;i++) {
      const k=4*i;
      tint.data[k]=27;
      tint.data[k+1]=173;
      tint.data[k+2]=210;
      tint.data[k+3]=mask[i];
    }
  }
  overlay.putImageData(tint,0,0);
}
const empty = () => new Uint8Array(w*h);
report();
const tool = () => document.querySelector('input[name=tool]:checked').value;
const brush = () => ['paint','erase'].includes(tool());
const say = text => { $('status').textContent = text; };
const aim = { x: w/2, y: h/2 };
let image, client, state, drag, uploaded=false, busy = false, loading = false;
let revision = 0, loadId = 0, timer, frame, keyboard = false;
const past = [], future = [];

function draw() {
  if (!image) return;
  ctx.putImageData(image,0,0);
  const split = Math.round(w*Number($('split').value)/100);
  ctx.save();
  ctx.beginPath();
  ctx.rect(split,0,w-split,h);
  ctx.clip();
  if (drag) paintOverlay(drag.mask);
  ctx.globalAlpha = $('visual').value==='fill' ? .54 : 1;
  ctx.drawImage(layer,0,0);
  ctx.globalAlpha = 1;
  const scale = Math.max(1,w/view.clientWidth);
  if ($('visual').value!=='mask') for (const {x,y,negative} of state.points) {
    ctx.beginPath();
    ctx.arc(x,y,8*scale,0,2*Math.PI);
    ctx.fillStyle = negative ? '#b43000' : '#064a5a';
    ctx.fill();
    ctx.lineWidth = 1.5*scale;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = 'white';
    ctx.textAlign = 'center';
    ctx.font = 'bold '+13*scale+'px Arial';
    ctx.fillText(negative ? '−' : '+',x,y+4*scale);
  }
  ctx.restore();
  if (split > 0 && split < w) {
    ctx.fillStyle = '#fa541f';
    ctx.fillRect(split-1,0,2, h);
  }
  if (keyboard) {
    ctx.beginPath();
    ctx.arc(aim.x,aim.y,brush() ? Number($('size').value)/2 : 10,0,2*Math.PI);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = '#191917';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function buttons() {
  $('undo').disabled = !past.length || loading;
  $('redo').disabled = !future.length || loading;
  $('export').disabled = busy || loading || !!drag || !state?.selected;
  $('sensitivity').disabled = loading || !!drag;
  $('tools').disabled = loading || !!drag;
  $('candidate').disabled = loading || !!drag || busy;
  $('offset').disabled = loading || !!drag || $('candidate').value==='classic';
  for(const id of ['v1','v2','sheet']) $(id).disabled = busy || loading || !!drag || !state?.pair;
}
function display(message) {
  const count = coverage(state.mask,w,h);
  state.selected = count.selected;
  $('coverage').textContent = coverageLabel(count);
  $('pixels').textContent = count.selected.toLocaleString()+' of 960,000 pixels';
  $('warning').textContent = state.warnings.join(' ');
  $('confidence').textContent = state.pair?.confidence && state.candidate!=='classic'
    ? 'Boundary confidence · '+state.pair.confidence+' (estimate)' : '';
  $('sensitivity').value = $('level').textContent = state.sensitivity;
  $('candidate').value=state.candidate;
  $('offset').value=state.offset;
  $('inset').textContent=state.offset+' px';
  thumbnails(image,state.pair,state.candidate==='classic');
  paintOverlay(state.mask);
  say(message);
  buttons();
  draw();
}
function cancel() {
  clearTimeout(timer);
  revision++;
  client?.cancel();
  busy = false;
  drag = null;
  cancelAnimationFrame(frame);
}
function commit(next, message) {
  if (past.length === 12) past.shift();
  past.push(state);
  future.length = 0;
  state = next;
  $('split').value = 0;
  display(message);
}
function historyStep(from,to) {
  if (!from.length || loading) return;
  cancel();
  to.push(state);
  state = from.pop();
  display('Selection restored.');
}
$('undo').onclick = () => historyStep(past,future);
$('redo').onclick = () => historyStep(future,past);
function reset() {
  cancel();
  past.length = future.length = 0;
  state = { mask: empty(), points: [], sensitivity: 50, offset:0, candidate:uploaded ? "classic":"auto", warnings: [] };
  $('split').value = 0;
  $('visual').value='fill';
  $('size').value = 24;
  $('diameter').textContent = '24 px';
  document.querySelector('[value="new"]').checked = true;
  hint();
  display(uploaded ? 'V1 is active. Choose V3 to compare.' : 'Choose a region on the image.');
}
$('reset').onclick = reset;

async function load(source, id) {
  const ticket = ++loadId;
  cancel();
  loading = true;
  buttons();
  say('Opening image…');
  try {
    let next;
    if (id !== undefined) {
      const img = new Image();
      img.src = 'assets/'+source.art+'.webp';
      await img.decode();
      const surface = document.createElement('canvas');
      surface.width = w;
      surface.height = h;
      const g = surface.getContext('2d');
      const pair = Number.isInteger(source.row);
      const sw = img.width/(pair ? 2 : 1), sh = img.height/(pair ? 2 : 1);
      g.drawImage(img,pair ? sw : 0,pair ? sh*source.row : 0,sw,sh,0,0,w,h);
      next = g.getImageData(0,0,w,h);
    } else {
      if (!source.size || source.size > 15*1024**2) throw Error('Choose an image up to 15 MB.');
      inspect(await source.arrayBuffer(),source.type);
      next = await readImage(source,w,h);
    }
    if (ticket !== loadId) return;
    client?.dispose();
    uploaded=id===undefined;
    image = next;
    client = createSelector(image);
    $('name').textContent = source.name;
    document.querySelectorAll('.gallery button').forEach((b,i) => b.setAttribute('aria-pressed', String(i===id)));
    reset();
  } catch (error) {
    if (ticket === loadId) {
      if (state) display('Previous image kept.');
      $('warning').textContent = error.constructor === Error ? error.message : 'Cannot open this image. Try another PNG, WebP or JPEG.';
    }
  } finally {
    if (ticket === loadId) { loading = false; buttons(); }
  }
}
designs.forEach((item,i) => {
  const button = document.createElement('button');
  button.append(document.createElement('i'),item.name);
  button.onclick = () => load(item,i);
  document.querySelector('.gallery').append(button);
});
$('upload').onclick = () => $('file').click();
$('file').onchange = () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (file) load(file);
};
$('export').onclick = async () => {
  try {
    await exportPNG({ image, mask: state.mask, name: 'magic-select' },'mask');
  } catch { say('PNG failed. Free memory and try again.'); }
};
$('split').oninput = draw;
$('visual').onchange=()=>{
  if (!state) return;
  paintOverlay(state.mask);
  draw();
};
$('sheet').onclick=()=>downloadSheet(image,state);
function choose(classic) {
  const {pair}=state;
  const candidate=classic ? 'classic' : pair.variant;
  if(candidate===state.candidate) return;
  commit({...state,candidate,mask:classic ? pair.v1:pair.v2,
    warnings:classic ? pair.oldWarnings:pair.newWarnings},classic ? 'V1 selected.' : pair.version+' selected.');
}
$('v1').onclick=()=>choose(true);
$('v2').onclick=()=>choose(false);

function revise(delay) {
  $('inset').textContent=$('offset').value+' px';
  buttons();
  if (state?.points.length) solve(state.points,state.mode,state.base,delay);
}
$('offset').oninput=()=>revise(100);
$('candidate').onchange=()=>revise(0);
$('size').oninput = () => {
  $('diameter').textContent = $('size').value+' px';
  draw();
};

function hint() {
  const hints = {
    new: 'Click a component. A new click replaces the selection.',
    positive: 'Click a missed area to extend the current region.',
    negative: 'Click inside unwanted spill to split it from the nearest positive point.',
    add: 'Grow another region and add it to the current mask.',
    subtract: 'Grow another region and remove it from the mask.',
    paint: 'Drag to add pixels. The brush commits the current point selection.',
    erase: 'Drag to remove pixels. The brush commits the current point selection.',
  };
  $('hint').textContent = hints[tool()];
}
$('tools').onchange = hint;

function solve(points, mode, base, delay=0) {
  cancel();
  const ticket = revision;
  const candidate=$('candidate').value;
  const variant=candidate==='classic' ? state.pair?.variant || 'auto' : candidate;
  const offset=Number($('offset').value);
  const sensitivity = Number($('sensitivity').value);
  busy = true;
  buttons();
  say('Growing region…');
  timer = setTimeout(async () => {
    try {
      const result = await client.run({ points,sensitivity,version:['smart','graph','contour'].includes(variant)?3:2,compare:true,candidate:variant,offset });
      if (ticket !== revision) return;
      const compose=m=>base ? combine(base,m,mode) : m;
      const pair={
        v1:compose(result.baseline.mask),v2:compose(result.mask),variant,
        v1Ms:result.v1Ms,v2Ms:result.v3Ms??result.v2Ms,
        version:result.v3Ms===undefined?'V2':'V3',confidence:result.confidence,
        oldWarnings:result.baseline.warnings,newWarnings:result.warnings,
      };
      busy = false;
      const classic=candidate==='classic';
      const prefix = mode === 'new' ? '' : 'Latest region · ';
      const method=classic ? 'V1' : pair.version+' ('+[...new Set(result.methods)].join(', ')+')';
      commit({ mask:classic ? pair.v1:pair.v2, base, points, mode, sensitivity, offset, candidate, pair,
        warnings:classic ? pair.oldWarnings:pair.newWarnings },
        prefix+method+' · '+(result.fallback ? 'CPU fallback' : 'CPU worker')+' · '+Math.round(result.ms)+' ms total');
    } catch (error) {
      if (ticket !== revision) return;
      busy = false;
      display(error.message);
    }
  }, delay);
}
$('sensitivity').oninput = () => {
  $('level').textContent = $('sensitivity').value;
  if (state?.points.length) solve(state.points,state.mode,state.base,100);
};
function pick({x,y}) {
  const mode = tool();
  if (mode === 'positive' || mode === 'negative') {
    if (busy) return say('Wait for the current region before refining.');
    if (!state.points.length) {
      if (mode === 'negative') return say('Start with a new region or use Subtract region.');
      return solve([{x,y}], 'add', state.mask);
    }
    const points = state.points.filter(p => p.x !== x || p.y !== y);
    points.push({x,y,negative:mode==='negative'});
    solve(points,state.mode,state.base);
  } else solve([{x,y}],mode,mode === 'new' ? null : state.mask);
}

function position(event) {
  const rect = view.getBoundingClientRect();
  return {
    x: Math.max(0,Math.min(w-1,Math.floor((event.clientX-rect.left)*w/rect.width))),
    y: Math.max(0,Math.min(h-1,Math.floor((event.clientY-rect.top)*h/rect.height))),
  };
}
function stroke(point) {
  const { last, mask, radius, value } = drag;
  const dx = point.x-last.x, dy = point.y-last.y;
  const steps = Math.max(1,Math.ceil(Math.hypot(dx,dy)/Math.max(1,radius/2)));
  for (let i=1; i<=steps; i++) {
    const x = Math.round(last.x+dx*i/steps), y = Math.round(last.y+dy*i/steps);
    for (let row=Math.max(0,Math.ceil(y-radius)); row<=Math.min(h-1,y+radius); row++) {
      const half = Math.floor(Math.sqrt(radius**2-(row-y)**2));
      mask.fill(value,row*w+Math.max(0,x-half),row*w+Math.min(w,x+half+1));
    }
  }
  drag.last = point;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
}
function start(point, pointer) {
  if (!image || loading || drag) return;
  if (!brush()) return pick(point);
  cancel();
  $('split').value = 0;
  drag = { pointer, last: point, mask: state.mask.slice(), radius: Number($('size').value)/2,
    value: tool()==='paint' ? 255 : 0 };
  buttons();
  stroke(point);
}
function end() {
  const { mask } = drag;
  drag = null;
  commit({ mask, points: [], sensitivity: Number($('sensitivity').value), offset:Number($('offset').value),
    candidate:$('candidate').value, warnings: [] },'Brush correction applied.');
}
view.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary) return;
  keyboard = false;
  if (event.isTrusted) view.setPointerCapture(event.pointerId);
  start(position(event),event.pointerId);
};
view.onpointermove = event => {
  if (drag?.pointer === event.pointerId) stroke(position(event));
};
view.onpointerup = event => {
  if (drag?.pointer === event.pointerId) {
    stroke(position(event));
    end();
  }
};
view.onlostpointercapture = view.onpointercancel = event => {
  if (drag?.pointer === event.pointerId) {
    cancel();
    display('Stroke cancelled.');
  }
};
view.onkeydown = event => {
  if (!image || loading || drag) return;
  const move = { ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1] }[event.key];
  if (!move && event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  keyboard = true;
  if (move) {
    const step = event.shiftKey ? 20 : 1;
    aim.x = Math.max(0,Math.min(w-1,aim.x+move[0]*step));
    aim.y = Math.max(0,Math.min(h-1,aim.y+move[1]*step));
    draw();
  } else {
    start(aim,null);
    if (drag) end();
  }
};
view.onblur = () => { keyboard = false; draw(); };
window.addEventListener('pagehide', () => { cancel(); client?.dispose(); });
window.addEventListener('pageshow', event => {
  if (event.persisted && image) {
    client = createSelector(image);
    display('Selection restored.');
  }
});
load(designs[0],0);
