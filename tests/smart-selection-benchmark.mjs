// Offline benchmark. Supply three 1200x800 RGBA files in gallery order.
import { readFileSync } from 'node:fs';
import { pickArea } from '../dist/engine.mjs';
import { prepare, select } from '../dist/smart-selection-engine.mjs';
import { labels } from './smart-selection-labels.mjs';

const w=1200, h=800, n=w*h;
const at = v => Math.floor(v*w/768);
function polygon(rings) {
  const mask = new Uint8Array(n);
  for (const ring of rings) {
    for (let y=0; y<h; y++) {
      const py = (y+.5)*512/h;
      const cross = [];
      for (let i=0,j=ring.length-2; i<ring.length; j=i,i+=2) {
        const a = ring[i+1], b = ring[j+1];
        if ((a>py) !== (b>py)) cross.push((ring[i]+(py-a)*(ring[j]-ring[i])/(b-a))*w/768);
      }
      cross.sort((a,b) => a-b);
      for (let i=0; i<cross.length; i+=2)
        for (let x=Math.ceil(cross[i]-.5); x+.5<cross[i+1]; x++) mask[y*w+x] ^= 255;
    }
  }
  return mask;
}

function boundary(m) {
  const edge = [], near = new Uint8Array(n);
  for (let i=0; i<n; i++) {
    if (!m[i]) continue;
    const x=i%w, y=Math.floor(i/w);
    if (x && x<w-1 && m[i-1] && m[i+1] && m[i-w] && m[i+w]) continue;
    edge.push(i);
    for (let dy=-3; dy<=3; dy++) for (let dx=-3; dx<=3; dx++) {
      if (dx*dx+dy*dy<=9 && x+dx>=0 && x+dx<w && y+dy>=0 && y+dy<h) near[i+dy*w+dx]=1;
    }
  }
  return { edge, near };
}

function metrics(mask, truth) {
  let tp=0, fp=0, fn=0;
  for (let i=0; i<n; i++) {
    if (mask[i]) truth[i] ? tp++ : fp++;
    else if (truth[i]) fn++;
  }
  const a = boundary(mask), b = boundary(truth);
  const match = (x,y) => x.edge.filter(p => y.near[p]).length / (x.edge.length || 1);
  const p=match(a,b), r=match(b,a);
  return [tp/(tp+fp+fn), 2*p*r/(p+r || 1), fp/(tp+fp || 1)];
}

function synthetic(kind) {
  const data = new Uint8ClampedArray(n*4), truth = new Uint8Array(n);
  for (let i=0; i<n; i++) {
    const x=i%w, y=Math.floor(i/w);
    const inside = (x-600)**2/360**2 + (y-400)**2/240**2 < 1;
    truth[i] = inside ? 255 : 0;
    const tone = [
      inside ? 172 : 194,
      inside ? 245 : 255,
      inside ? 16 : 7,
      inside ? 80+x*.11 : 225,
      inside ? 110+120*Math.exp(-((x-750)**2)/800) : 210,
      inside ? 130+38*Math.sin(x*.9)*Math.cos(y*.65) : 190,
      inside ? 92 : (x-600)**2/362**2 + (y-400)**2/242**2 < 1 ? 35 : 92,
      inside ? 160 : 160,
    ][kind];
    data[4*i]=data[4*i+1]=data[4*i+2]=tone;
    data[4*i+3]=255;
  }
  return { data, truth };
}

const results = [];
const initial = process.memoryUsage();
function timed(fn) {
  const start=performance.now();
  const value=fn();
  return [value,performance.now()-start];
}
const round = v => Number(v.toFixed(3));
function run(group, part, features, x, y, truth) {
  if (!truth[y*w+x]) throw Error('Prompt outside annotation: '+part);
  const [wand,oldMs]=timed(() => pickArea(features.data,w,h,x,y,48));
  const [magic,ms]=timed(() => select(features,{points:[{x,y}]}));
  const values = [...metrics(wand,truth),...metrics(magic.mask,truth),oldMs,ms];
  console.log('| '+part+' | '+values.map(round).join(' | ')+' |');
  results.push({ group, values });
}
for (const [id,path] of process.argv.slice(2).entries()) {
  const data = new Uint8ClampedArray(readFileSync(path));
  const [features,ms] = timed(() => prepare(data,w,h));
  console.error('prepare',id,round(ms));
  for (const [index,part,x,y,...rings] of labels)
    if (index === id) run('gallery',part,features,at(x),at(y),polygon(rings));
}
const kinds = ['neighbours','white','black','shadow','reflection','weave','thin rim','invisible'];
for (const [k,name] of kinds.entries()) {
  const {data, truth} = synthetic(k);
  run('synthetic',name,prepare(data,w,h),600,400,truth);
}
for (const group of ['gallery','synthetic']) {
  const rows = results.filter(r => r.group === group);
  if (!rows.length) continue;
  const columns = rows[0].values.map((_,i) => rows.map(r => r.values[i]).sort((a,b)=>a-b));
  console.error(group,rows.length,'mean',columns.map(a => round(a.reduce((x,y)=>x+y)/a.length)),
    'p95 ms',columns.slice(-2).map(a=>round(a[Math.ceil(.95*a.length)-1])));
}
console.error('process RSS baseline bytes / max KiB',initial.rss,process.resourceUsage().maxRSS);
