// One engine per process for comparable peak RSS. Keep data generation and
// scoring outside the timed section. See SMART_SELECTION_V2.md for commands.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickArea } from '../../dist/engine.mjs';
import { prepare, select } from '../../dist/smart-selection-engine.mjs';
import { prepareV2, selectV2 } from '../../dist/smart-selection-v2.mjs';
import { labels } from '../smart-selection-labels.mjs';
import { polygon, at, metrics, synthetic } from './metrics.mjs';
import { heldout } from './heldout.mjs';

const [engine,group,folder]=process.argv.slice(2);
if (!['wand','v1','v2','edge','lab'].includes(engine) ||
    !['gallery','synthetic','heldout'].includes(group) || !folder)
  throw Error('Expected engine, split and a local data directory');
if (group==='heldout' && ['lab','edge'].includes(engine)) throw Error('Development experiments only.');
const w=1200,h=800,n=w*h;
const rows=[],preparation=[];
const time=()=>performance.now();
const initial=process.memoryUsage().rss;
const names=['neighbours','white','black','shadow','reflection','weave','thin rim','invisible'];
function* cases() {
  if (group==='heldout') yield* heldout();
  if (group==='synthetic') {
    for (const [index,part] of names.entries())
      yield {part,x:600,y:400,...synthetic(index)};
  }
  if (group==='gallery') {
    for(let id=0;id<3;id++) {
      const data=new Uint8ClampedArray(readFileSync(join(folder,id+'.rgba')));
      for(const [index,part,x,y,...rings] of labels)
        if(index===id) yield {data,part,x:at(x),y:at(y),truth:polygon(rings)};
    }
  }
}

// Development control: four-connected CIE76 flood, D65 sRGB.
function labFeatures(data) {
  const rgb=Float64Array.from({length:256},(_,i)=>{
    const v=i/255;
    return v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
  });
  const t=x=>x>216/24389 ? Math.cbrt(x) : (24389/27*x+16)/116;
  const lab=new Float32Array(3*n);
  for(let i=0;i<n;i++) {
    const r=rgb[data[4*i]],g=rgb[data[4*i+1]],b=rgb[data[4*i+2]];
    const x=t((.4124564*r+.3575761*g+.1804375*b)/.95047);
    const y=t(.2126729*r+.7151522*g+.072175*b);
    const z=t((.0193339*r+.119192*g+.9503041*b)/1.08883);
    lab[3*i]=116*y-16;
    lab[3*i+1]=500*(x-y);
    lab[3*i+2]=200*(y-z);
  }
  return {data,lab};
}
function labFlood({lab,data},seed) {
  const queue=new Int32Array(n),seen=new Uint8Array(n),mask=new Uint8Array(n);
  let tail=0;
  function visit(i) {
    if(seen[i]||!data[i*4+3]) return;
    seen[i]=1;
    let d=0;
    for(let k=0;k<3;k++) d+=(lab[3*i+k]-lab[3*seed+k])**2;
    if(d<=18**2) { mask[i]=255; queue[tail++]=i; }
  }
  visit(seed);
  for(let j=0;j<tail;j++) {
    const i=queue[j];
    if(i%w) visit(i-1);
    if(i%w<w-1) visit(i+1);
    if(i>=w) visit(i-w);
    if(i+w<n) visit(i+w);
  }
  return mask;
}
let f;
for (const {data,part,x,y,truth,style} of cases()) {
  if (data.length!==4*n||!truth[y*w+x]) throw Error('Invalid input or prompt for '+part);
  if (f?.data!==data) {
    const start=time();
    f=engine==='wand' ? {data} : engine==='lab' ? labFeatures(data) : prepare(data,w,h);
    if (['v2','edge'].includes(engine)) prepareV2(f);
    preparation.push(time()-start);
  }
  const options={points:[{x,y}],candidate:engine==='edge'?'edge':'auto'};
  const run=()=>engine==='wand' ? {mask:pickArea(data,w,h,x,y,48)} :
    engine==='lab' ? {mask:labFlood(f,y*w+x)} :
    engine==='v1' ? select(f,options) : selectV2(f,options);
  let result,error;
  const start=time();
  try { result=run(); }
  catch(e) { error=String(e); }
  const ms=time()-start;
  if(!result?.mask?.[y*w+x] || result.mask.length!==n) error??='Invalid or empty mask';
  const mask=error ? new Uint8Array(n) : result.mask;
  const [iou,bf,leak]=metrics(mask,truth);
  const dice=2*iou/(1+iou);
  const failed=!!error||iou<.5;
  const id=rows.length;
  rows.push({part,x,y,style,ms,iou,bf,leak,dice,failed,error,method:result?.methods?.join(',')});
  if(process.env.SAVE_MASKS) {
    const base=join(folder,group+'-'+id);
    writeFileSync(base+'-'+engine+'.bin',mask);
    if(engine==='wand') {
      writeFileSync(base+'.rgba',data);
      writeFileSync(base+'-truth.bin',truth);
    }
  }
}
if(rows.length!==({gallery:22,synthetic:8,heldout:32})[group]) throw Error('Incomplete split');
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const report={engine,group,node:process.version,initial,peak:process.resourceUsage().maxRSS*1024,
  prepareMs:mean(preparation),rows,
  p95:rows.map(r=>r.ms).sort((a,b)=>a-b)[Math.ceil(rows.length*.95)-1],
  ...Object.fromEntries(['iou','dice','bf','leak','ms','failed'].map(k=>[k,mean(rows.map(r=>r[k]))]))};
writeFileSync(join(folder,group+'-'+engine+'.json'),JSON.stringify(report,null,2));
const {rows:_,...summary}=report;
console.log(summary);
