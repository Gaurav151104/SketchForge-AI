import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare, select } from '../dist/smart-selection-engine.mjs';
import { createSelector } from '../dist/smart-selection-client.mjs';
import { selectV2, prepareV2 } from '../dist/smart-selection-v2.mjs';
import { metrics } from './smart-selection-lab/metrics.mjs';

function scene(pixel, width=100, height=80) {
  const data=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<data.length/4;i++) {
    const v=pixel(i%width,Math.floor(i/width));
    data.set(typeof v==='number' ? [v,v,v,255] : v,4*i);
  }
  return prepare(data,width,height);
}
const point=(x,y,negative=false)=>({x,y,negative});
const options={points:[point(27,24)]};
test('flat light and dark surrounds, thin bridges and a real aperture',()=>{
  for(const v of [9,239]) {
    const inside=(x,y)=>x>=20&&x<65&&y>=17&&y<55&&!(x>32&&x<43&&y>25&&y<39);
    const f=scene((x,y)=>inside(x,y) ? v : v+10);
    const r=selectV2(f,options);
    assert.equal(r.selected,45*38-10*13);
    assert.equal(r.mask[3036],0);
    assert.equal(r.components,1);
  }
  const wire=scene((x,y)=>y===24 ? 185:50);
  assert.equal(selectV2(wire,options).selected,100);
});
test('multi-point union, last click wins, negative ties and outside exclusions',()=>{
  const f=scene(x=>x<40||x>60 ? 0:240);
  const result=selectV2(f,{points:[point(20,30),point(70,30),point(50,30,true)]});
  assert.equal(result.components,2);
  assert.equal(result.mask[3050],0);
  const flat=scene(()=>90);
  const split=selectV2(flat,{points:[point(20,30,true),point(20,30),point(80,30,true)]});
  assert.equal(split.selected,4000);
  assert.equal(split.mask[3050],0);
  assert.ok(split.warnings.length);
});
test('offset is bounded, stays binary, respects alpha and preserves the click',()=>{
  const f=scene((x,y)=>x===45 ? [0,0,0,0] : (x>20&&x<44&&y>16&&y<44 ? 65:205));
  const sizes=[-3,0,3].map(offset=>{
    const r=selectV2(f,{...options,offset});
    assert.equal(r.mask[2445],0);
    assert.equal(r.mask[2427],255);
    assert.ok(r.mask.every(v=>v===0||v===255));
    return r.selected;
  });
  assert.ok(sizes[0]<sizes[1] && sizes[1]<sizes[2]);
  assert.throws(()=>selectV2(f,{points:[point(45,10)]}),/visible/);
});
test('cached edge channel is repeatable and does not alias returned masks or source',()=>{
  const f=scene((x,y)=>x>48 ? [255,0,0,255]:[0,131,0,255]);
  const before=f.data.slice();
  const a=selectV2(prepareV2(f),{...options,candidate:'edge'});
  assert.equal(a.mask[2480],0);
  a.mask.fill(0);
  assert.ok(selectV2(f,{...options,candidate:'edge'}).mask[2427]);
  assert.deepEqual(before,f.data);
  assert.deepEqual(selectV2(f,{...options,candidate:'classic'}),select(f,options));
});
test('bad requests cannot allocate unbounded work',()=>{
  const f=scene(()=>55);
  for (const bad of [{points:[]},{points:[point(1,2,true)]},{points:Array(17).fill(point(1,1))},
      {sensitivity:NaN},{offset:5},{offset:.3},{candidate:'unknown'},{points:[point(100,0)]}])
    assert.throws(()=>selectV2(f,{...options,...bad}));
  for (const [w,h] of [[1,1],[1,55],[32,1]]) {
    assert.equal(selectV2(scene(()=>44,w,h),{points:[point(0,0)]}).selected,w*h);
  }
});
test('fallback cancels stale V2, returns both independent masks and keeps V1 default',async()=>{
  const f=scene((x,y)=>x<220 ? 80:180,640,480);
  const c=createSelector(f);
  const args={...options,version:2,compare:true};
  const first=c.run(args);
  const next=c.run(args);
  await assert.rejects(first,{name:'AbortError'});
  const r=await next;
  assert.ok(r.fallback && r.v1Ms>=0 && r.v2Ms>=0);
  assert.deepEqual(r.baseline,select(f,options));
  assert.notEqual(r.baseline.mask.buffer,r.mask.buffer);
  assert.deepEqual(r.mask,selectV2(f,options).mask);
  assert.deepEqual((await c.run(options)).mask,r.baseline.mask);
  c.dispose();
});
test('benchmark checks both sides of the contour and leakage denominator',()=>{
  const truth=new Uint8Array(1200*800), guess=truth.slice();
  truth[1203]=guess[1203]=guess[1210]=255;
  assert.deepEqual(metrics(guess,truth),[.5,2/3,.5]);
});

import { outline, thumbnailPixels } from '../dist/smart-selection-review.mjs';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';

test('preview keeps both sides of a hole, with no border row wrap or source mutation',()=>{
  const f=scene(()=>105,7,7);
  const mask=new Uint8Array(49).fill(255);
  mask[24]=0;
  const pixels=outline(mask,7,7);
  assert.deepEqual([...pixels.slice(96,100)],[255,255,255,255]);
  assert.deepEqual([...pixels.slice(92,96)],[250,84,31,255]);
  assert.equal(pixels[4*8+3],0);
  const thumb=thumbnailPixels(f,mask,7,7);
  assert.equal(thumb[96],105);
  assert.ok(thumb[94]>105);
  assert.equal(mask[24],0);
  assert.equal(f.data[94],105);
});

test('real worker transfers two proposals and reuses features across versions',async t=>{
  const url=new URL('../dist/smart-selection-worker.mjs',import.meta.url);
  const code=`
    import { parentPort } from 'node:worker_threads';
    globalThis.self={postMessage:(msg,list)=>parentPort.postMessage(msg,list)};
    await import(${JSON.stringify(url.href)});
    parentPort.on('message',data=>self.onmessage({data}));
  `;
  const worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(code)));
  t.after(()=>worker.terminate());
  const f=scene((x,y)=>x>20 && x<45 && y>15 && y<60 ? 80:170);
  const {data,width,height}=f;
  worker.postMessage({image:{data,width,height},options:{...options,version:2,compare:true}});
  const [{result}]=await once(worker,'message');
  assert.deepEqual(result.mask,selectV2(f,options).mask);
  assert.deepEqual(result.baseline,select(f,options));
  assert.notEqual(result.mask.buffer,result.baseline.mask.buffer);
  worker.postMessage({options});
  const [second]=await once(worker,'message');
  assert.deepEqual(second.result,result.baseline);
});
