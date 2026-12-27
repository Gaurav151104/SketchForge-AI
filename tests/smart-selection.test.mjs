import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { prepare, select } from '../dist/smart-selection-engine.mjs';
import { createSelector } from '../dist/smart-selection-client.mjs';
import { combine, maskPixels } from '../dist/selection.mjs';

const pos = (x,y,negative=false) => ({x,y,negative});
function scene(width,height,pixel) {
  const data = new Uint8ClampedArray(width*height*4);
  for (let i=0; i<width*height; i++) {
    const v = pixel(i%width,Math.floor(i/width));
    data.set(Array.isArray(v) ? v : [v,v,v,255],4*i);
  }
  return prepare(data,width,height);
}
const run = (f,...points) => select(f,{points});

test('flat near-white and near-black neighbours stop at a subtle edge', () => {
  for (const grey of [7,245]) {
    const f = scene(40,25,x=>x<20 ? grey : grey+9);
    assert.equal(run(f,pos(6,12)).selected,500);
    assert.equal(select(f,{points:[pos(6,12)],sensitivity:100}).selected,1000);
  }
});
test('equal luminance colours remain distinct, inputs stay immutable', () => {
  const f = scene(40,25,x=>x<20 ? [255,0,0,255] : [0,131,0,255]);
  const copy=f.data.slice();
  const result=run(f,pos(10,10));
  assert.equal(result.selected,500);
  assert.deepEqual(f.data,copy);
  assert.deepEqual(result,run(f,pos(10,10)));
});
test('separate islands require a second seed and union with Studio masks', () => {
  const f=scene(40,20,x=>x>=15&&x<25?190:30);
  const a=run(f,pos(5,5)), b=run(f,pos(35,5));
  const both=run(f,pos(5,5),pos(35,5));
  assert.equal(both.components,2);
  assert.deepEqual(combine(a.mask,b.mask,'add'),both.mask);
  assert.deepEqual(combine(both.mask,a.mask,'subtract'),b.mask);
});
test('a negative prompt splits a flat connected field and wins equal-distance ties', () => {
  const result=run(scene(21,15,()=>90),pos(3,7),pos(17,7,true));
  assert.equal(result.selected,150);
  assert.equal(result.mask[7*21+10],0);
  assert.ok(result.warnings.some(s=>s.includes('Low contrast')));
});
test('an outside exclusion cannot split an unrelated region', () => {
  const f=scene(22,12,x=>x<10?5:220);
  assert.deepEqual(run(f,pos(4,5),pos(15,5,true)),run(f,pos(4,5)));
});
test('pinholes close, transparent gaps and high-contrast holes stay protected', () => {
  const f=scene(23,13,(x,y)=>y!==6?100:x===6?120:x===11?255:x===16?[100,100,100,0]:100);
  const result=run(f,pos(2,2));
  assert.equal(result.mask[6*23+6],255);
  assert.equal(result.mask[6*23+11],0);
  assert.equal(result.mask[6*23+16],0);
  assert.throws(()=>run(f,pos(16,6)),/visible/);
});
test('one-pixel lines keep interior connectivity', () => {
  const result=run(scene(40,25,(_,y)=>y===9?20:240),pos(3,9));
  assert.equal(result.selected,40);
  assert.equal(result.components,1);
});
test('isolated single-pixel spur is pruned and explicit seed is protected', () => {
  const f=scene(20,20,(x,y)=>x<8||x===8&&y===5?22:190);
  assert.equal(run(f,pos(4,4)).selected,160);
  assert.equal(run(f,pos(8,5)).mask[108],255);
});
test('single-pixel images and binary PNG channels', () => {
  const result=run(scene(1,1,()=>22),pos(0,0));
  assert.equal(result.selected,1);
  assert.deepEqual([...maskPixels(new Uint8Array([0,255]))],[0,0,0,255,255,255,255,255]);
});
test('reject bad dimensions, invalid prompts, excessive work and non-finite sensitivity', () => {
  assert.throws(()=>prepare(new Uint8ClampedArray(4),1,2));
  const f=scene(5,5,()=>0);
  for (const pts of [[],[pos(-1,0)],[pos(5,2)],[pos(0,0,true)],Array(17).fill(pos(0,0))])
    assert.throws(()=>run(f,...pts));
  assert.throws(()=>select(f,{points:[pos(0,0)],sensitivity:NaN}));
});
test('CPU fallback cancels superseded work and disposes at Studio size', async () => {
  const image={width:1200,height:800,data:new Uint8ClampedArray(1200*800*4).fill(255)};
  const client=createSelector(image);
  const first=client.run({points:[pos(0,0)]});
  const second=client.run({points:[pos(20,20)]});
  await assert.rejects(first,{name:'AbortError'});
  const result=await second;
  assert.equal(result.selected,960000);
  assert.ok(result.fallback);
  assert.ok(result.warnings.some(w=>w.includes('65%')));
  const next=client.run({points:[pos(20,20)]});
  client.dispose();
  await assert.rejects(next,{name:'AbortError'});
  await assert.rejects(client.run({points:[pos(0,0)]}),/disposed/);
});

test('worker module transfers an independent result and retains the image for the next click', async t => {
  const url = new URL('../dist/smart-selection-worker.mjs', import.meta.url);
  // Supply only the Web Worker messaging surface missing in Node.
  const adapter = `
    import { parentPort } from 'node:worker_threads';
    globalThis.self = { postMessage: (msg,list) => parentPort.postMessage(msg,list) };
    await import(${JSON.stringify(url.href)});
    parentPort.on('message', data => self.onmessage({data}));
  `;
  const worker = new Worker(new URL('data:text/javascript,'+encodeURIComponent(adapter)));
  t.after(() => worker.terminate());
  const f = scene(40,25,x => x<20 ? 10 : 230);
  for (const x of [5,35]) {
    const image = x === 5 ? {data:f.data, width:40, height:25} : undefined;
    const point = pos(x,12);
    worker.postMessage({image, options:{points:[point]}});
    const [message] = await once(worker,'message');
    assert.deepEqual(message.result,run(f,point));
    assert.equal(f.data.byteLength,4000);
  }
});
