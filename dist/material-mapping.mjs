import { controls, defaults, library, validatePreset } from './material-mapping-library.mjs';
import { prepare, render } from './material-mapping-engine.mjs';
import { renderer } from './material-mapping-worker.mjs';
import { designs } from './catalog.mjs';
import { inspect } from './presentation-engine.mjs';
import { readImage, png, download } from './exchange.mjs';
import { pickArea } from './engine.mjs';
import { maskPixels } from './selection.mjs';

const $=id=>document.getElementById(id);
const w=1200,h=800,view=$('view'),g=view.getContext('2d');
const status=text=>$('status').textContent=text;
function canvas(width,height) {
  const c=document.createElement('canvas');
  c.width=width; c.height=height;
  return c;
}
const layer=canvas(w,h).getContext('2d');
const history=[], future=[];
let image, mask, texture=null, recipe=defaults('carbon'), output, worker, fallback;
let ticket=0, loading=0, timer, stroke, erase=false, baseline, ready=false;

function send(job) {
  if(fallback) return fallback(job);
  try {
    if(!worker) {
      worker=new Worker(new URL('./material-mapping-worker.mjs',import.meta.url),{type:'module'});
      worker.onmessage=e=>receive(e.data);
      worker.onerror=worker.onmessageerror=useCPU;
    }
    worker.postMessage(job);
  } catch { useCPU(); }
}
function useCPU() {
  if(fallback) return;
  worker?.terminate();
  worker=null;
  fallback=renderer(receive,true);
  fallback({image,texture});
  request();
}
function draw() {
  if(!image) return;
  g.putImageData(image,0,0);
  const x=Math.round(w*Number($('split').value)/100);
  if(output && x<w) g.putImageData(output,0,0,x,0,w-x,h);
  if($('overlay').checked || stroke) {
    layer.putImageData(new ImageData(maskPixels(stroke?.mask || mask,true),w,h),0,0);
    g.globalAlpha=.46;
    g.drawImage(layer.canvas,0,0);
    g.globalAlpha=1;
  }
  if(x>0&&x<w) {
    g.fillStyle='#fa541f'; g.fillRect(x-1,0,3,h);
    g.fillStyle='#191917';g.beginPath();g.arc(x,h/2,18,0,Math.PI*2);g.fill();
    g.fillStyle='white';g.font='22px Arial';g.fillText('↔',x-11,h/2+7);
  }
}
function receive({id,pixels,ms,error}) {
  if(id!==ticket) return;
  if(error) return status(error);
  output=new ImageData(pixels,w,h);
  draw();
  ready=!preview;
  $('export').disabled=!ready || !!stroke;
  status(mask.some(Boolean) ? (preview?'Preview':'1200 × 800')+' · '+Math.round(ms)+' ms · '+(fallback?'CPU fallback':'Worker') : 'Brush over the product or import a binary mask.');
}
let preview=false;
function request(low=false) {
  if(!image) return;
  clearTimeout(timer);
  ready=false;
  $('export').disabled=true;
  preview=low;
  const id=++ticket;
  status(low?'Previewing…':'Rendering…');
  send({id,mask,recipe,step:low?3:1});
  if(low) timer=setTimeout(()=>request(),220);
}
function snapshot() { return {mask,recipe,texture}; }
function remember(previous=snapshot()) {
  if(history.length>=10) history.shift();
  history.push(previous);
  future.length=0;
  sync();
}
function restore(from,to) {
  if(!from.length || stroke) return;
  to.push(snapshot());
  const old=texture;
  ({mask,recipe,texture}=from.pop());
  if(old!==texture) send({texture});
  baseline=null;
  sync();request();
}
function sync() {
  $('undo').disabled=!history.length;
  $('redo').disabled=!future.length;
  $('remove').disabled=!texture;
  $('textureName').textContent=texture?texture.width+' × '+texture.height+' · local texture':'PNG, JPEG or WebP · local only';
  $('title').textContent=library.find(m=>m.id===recipe.id).name;
  for(const button of $('swatches').children)
    button.setAttribute('aria-pressed',String(button.dataset.id===recipe.id));
  for(const key of ['color','tiling',...controls.map(c=>c[0])]) {
    $(key).value=recipe[key];
    if($('v-'+key)) $('v-'+key).value=recipe[key];
  }
}
function edit(change) {
  if(stroke) return;
  remember();
  change();
  sync();request();
}
$('undo').onclick=()=>restore(history,future);
$('redo').onclick=()=>restore(future,history);
$('clear').onclick=()=>edit(()=>{mask=new Uint8Array(w*h);});
$('remove').onclick=()=>edit(()=>{texture=null;send({texture});});
$('split').oninput=$('overlay').onchange=draw;
for(const [key,label,min,max] of controls) {
  const row=document.createElement('label'), input=document.createElement('input'), value=document.createElement('output');
  input.type='range'; input.id=key; input.min=min; input.max=max;
  value.id='v-'+key;
  row.append(label,value,input);
  $('settings').append(row);
}
for(const key of ['color','tiling',...controls.map(c=>c[0])]) {
  const input=$(key);
  input.oninput=()=>{
    baseline??=snapshot();
    recipe={...recipe,[key]:input.type==='range'?Number(input.value):input.value};
    if($('v-'+key)) $('v-'+key).value=input.value;
    request(true);
  };
  input.onchange=()=>{
    if(baseline) remember(baseline);
    baseline=null;
    request();
  };
}
async function samples() {
  const data=new Uint8ClampedArray(96*60*4).fill(255);
  for(let j=0;j<data.length;j+=4) data[j]=data[j+1]=data[j+2]=90+80*Math.sin((j/4%96)/34);
  const cache=prepare({data,width:96,height:60});
  for(const {id,name} of library) {
    const chip=canvas(96,60), button=document.createElement('button');
    button.dataset.id=id;
    button.append(chip,name);
    button.onclick=()=>edit(()=>{recipe=defaults(id);texture=null;send({texture});});
    button.setAttribute('aria-pressed',String(id===recipe.id));
    $('swatches').append(button);
    const pixels=render(cache,new Uint8Array(96*60).fill(255),defaults(id));
    chip.getContext('2d').putImageData(new ImageData(pixels,96,60),0,0);
    await new Promise(resolve=>requestAnimationFrame(resolve));
  }
}
function replace(next,selection) {
  image=next;mask=selection;output=null;
  history.length=future.length=0;
  baseline=stroke=null;
  send({image,texture});
  draw();sync();request();
}
async function example(id) {
  const token=++loading;
  const d=designs[id],img=new Image();
  img.src='assets/'+d.art+'.webp';
  await img.decode();
  if(token!==loading) return;
  const ctx=canvas(w,h).getContext('2d');
  const pair=Number.isInteger(d.row), sw=img.width/(pair?2:1),sh=img.height/(pair?2:1);
  ctx.drawImage(img,pair?sw:0,pair?sh*d.row:0,sw,sh,0,0,w,h);
  const next=ctx.getImageData(0,0,w,h);
  const [x,y]=[[958,347],[719,611],[624,514]][id];
  replace(next,pickArea(next.data,w,h,x,y,48));
}
designs.forEach((d,i)=>$('gallery').add(new Option(d.name,i)));
$('gallery').onchange=()=>example(Number($('gallery').value)).catch(()=>status('Gallery image unavailable.'));

async function load(file,kind) {
  const token=++loading;
  if(kind==='load') {
    if(file.size>8192) throw Error('Preset too large');
    const next=validatePreset(JSON.parse(await file.text()));
    if(token===loading) edit(()=>{recipe=next;});
    return;
  }
  if(!file.size||file.size>15*1024**2) throw Error('Choose a file up to 15 MB');
  inspect(await file.arrayBuffer(),file.type);
  if(token!==loading) return;
  if(kind==='texture') {
    const bitmap=await createImageBitmap(file);
    try {
      if(token!==loading) return;
      const ratio=Math.min(1,1024/Math.max(bitmap.width,bitmap.height));
      const c=canvas(Math.max(1,Math.round(bitmap.width*ratio)),Math.max(1,Math.round(bitmap.height*ratio)));
      const ctx=c.getContext('2d');
      ctx.drawImage(bitmap,0,0,c.width,c.height);
      const next=ctx.getImageData(0,0,c.width,c.height);
      edit(()=>{
        texture=next;
        recipe={...recipe,color:'#ffffff',strength:0};
        send({texture});
      });
    } finally { bitmap.close(); }
    return;
  }
  const next=await readImage(file,w,h,kind==='mask');
  if(token!==loading) return;
  if(kind==='open') {
    $('gallery').selectedIndex=-1;
    replace(next,new Uint8Array(w*h));
    return;
  }
  const selection=new Uint8Array(w*h), a=next.data;
  for(let i=0,j=0;i<selection.length;i++,j+=4) {
    if(a[j+3]!==255 || (a[j]!==0&&a[j]!==255) || a[j]!==a[j+1] || a[j]!==a[j+2])
      throw Error('Use an opaque black and white 1200 × 800 mask.');
    selection[i]=a[j];
  }
  edit(()=>{mask=selection;});
}
for(const kind of ['open','mask','texture','load']) $(kind).onclick=()=>{
  const input=$('file');
  input.accept=kind==='load'?'.json':'image/png,image/jpeg,image/webp';
  input.value='';
  input.onchange=()=>{
    if(input.files[0]) load(input.files[0],kind).catch(error=>status(error.constructor===Error?error.message:'Invalid file.'));
  };
  input.click();
};
$('save').onclick=()=>download(new Blob([JSON.stringify(recipe,null,2)],{type:'application/json'}),'mapping.json');
$('export').onclick=async()=>{
  if(!ready||stroke) return;
  try { download(await png(output),'mapped-product.png'); }
  catch { status('Export failed. Try again.'); }
};
for(const key of ['paint','erase']) $(key).onclick=()=>{
  erase=key==='erase';
  $('paint').setAttribute('aria-pressed',String(!erase));
  $('erase').setAttribute('aria-pressed',String(erase));
};
const ink=canvas(w,h).getContext('2d',{willReadFrequently:true});
function move(e) {
  if(!stroke||stroke.id!==e.pointerId) return;
  const r=view.getBoundingClientRect();
  const x=(e.clientX-r.left)*w/r.width,y=(e.clientY-r.top)*h/r.height;
  ink.beginPath();
  ink.moveTo(stroke.x??x,stroke.y??y);
  ink.lineTo(x+.001,y);
  ink.stroke();
  stroke.x=x; stroke.y=y;
  if(!stroke.frame) stroke.frame=requestAnimationFrame(()=>{
    if(stroke) { stroke.frame=0; updateStroke(); draw(); }
  });
}
function updateStroke() {
  const a=ink.getImageData(0,0,w,h).data;
  for(let i=0;i<mask.length;i++) stroke.mask[i]=a[4*i]>=128?255:0;
}
view.onpointerdown=e=>{
  if(!image||stroke||!e.isPrimary||e.button!==0) return;
  view.setPointerCapture(e.pointerId);
  stroke={mask:mask.slice(),id:e.pointerId};
  ink.putImageData(new ImageData(maskPixels(mask),w,h),0,0);
  ink.lineCap='round';
  ink.lineWidth=Number($('size').value);
  ink.strokeStyle=erase?'black':'white';
  $('export').disabled=true;
  $('split').value=0;
  move(e);
};
view.onpointermove=move;
view.onpointerup=e=>{
  if(!stroke||stroke.id!==e.pointerId) return;
  move(e);cancelAnimationFrame(stroke.frame);updateStroke();
  remember();mask=stroke.mask;stroke=null;
  request();
};
view.onpointercancel=view.onlostpointercapture=()=>{
  if(stroke) {cancelAnimationFrame(stroke.frame);stroke=null;draw();request();}
};
window.addEventListener('pagehide',()=>{
  clearTimeout(timer);ticket++;
  worker?.terminate();worker=null;
  fallback?.({});fallback=null;
});
window.addEventListener('pageshow',e=>{
  if(e.persisted&&image) {send({image,texture});request();}
});
mask=new Uint8Array(w*h);
sync();samples();
example(0).catch(()=>status('Open a product image to start.'));
