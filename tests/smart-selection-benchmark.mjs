// Offline benchmark. Supply three 1200x800 RGBA files in gallery order.
import { readFileSync } from 'node:fs';
import { pickArea } from '../dist/engine.mjs';
import { prepare, select } from '../dist/smart-selection-engine.mjs';
import { labels } from './smart-selection-labels.mjs';

import { at, metrics, polygon, synthetic } from "./smart-selection-lab/metrics.mjs";
const w=1200, h=800, n=w*h;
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
