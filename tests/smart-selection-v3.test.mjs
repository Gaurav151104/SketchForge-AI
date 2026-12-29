import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare,select} from '../dist/smart-selection-engine.mjs';
import {selectV2} from '../dist/smart-selection-v2.mjs';
import {selectV3} from '../dist/smart-selection-v3.mjs';
import {createSelector} from '../dist/smart-selection-client.mjs';
import {cases} from './smart-selection-lab/products.mjs';
import {truthFor} from './smart-selection-lab/photos.mjs';
import {readFileSync} from 'node:fs';

const point=(x,y,negative=false)=>({x,y,negative});
function scene(){
  const width=200,height=120,data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let y=25;y<95;y++)for(let x=20;x<180;x++){
    const i=4*(y*width+x);
    data.set([50+x%3,80,110,x===100?0:255],i);
  }
  for(let y=0;y<height;y++)data[4*(y*width+100)+3]=0;
  return prepare(data,width,height);
}
for(const candidate of ['smart','contour','graph'])test('V3 '+candidate+' preserves source, alpha gaps and prompt polarity',()=>{
  const f=scene(),copy=f.data.slice();
  const points=[point(50,50),point(55,50,true),point(150,50)];
  const options={points,candidate,offset:1};
  const a=selectV3(f,options);
  assert.equal(a.mask[10050],255);
  assert.equal(a.mask[10055],0);
  assert.equal(a.mask[10150],255);
  assert.equal(a.mask[10100],0);
  assert.equal(a.selected,a.mask.filter(Boolean).length);
  assert.ok(a.mask.every(p=>p===0||p===255));
  assert.deepEqual(selectV3(f,options).mask,a.mask);
  assert.deepEqual(f.data,copy);
});
test('V3 selection and offset never cross transparent divider',()=>{
  const f=scene(),points=[point(45,47)];
  for(const offset of [-4,0,4]){
    const r=selectV3(f,{points,offset});
    assert.ok(r.mask.every((p,i)=>!p||i%200<100));
    assert.equal(r.components,1);
    if(!offset) assert.equal(r.selected,5600);
  }
});
test('V3 rejects malformed requests and obeys last click',()=>{
  const f=scene(),p=point(50,50);
  for(const bad of [{offset:5},{candidate:'bad'},{sensitivity:NaN},{points:[]},{points:[point(100,50)]}])
    assert.throws(()=>selectV3(f,{points:[p],...bad}));
  assert.throws(()=>selectV3(f,{points:[p,point(50,50,true)]}));
});
test('V1 client default and V2 remain unchanged after V3 and cancellation',async()=>{
  const f=scene(),c=createSelector(f),points=[point(40,45)];
  try{
    const stale=c.run({points,version:3});
    const current=c.run({points,version:3,compare:true});
    await assert.rejects(stale,{name:'AbortError'});
    const r=await current;
    assert.ok(r.v3Ms>=0 && r.confidence && r.fallback);
    assert.deepEqual(r.mask,selectV3(f,{points}).mask);
    assert.deepEqual(r.baseline.mask,select(f,{points}).mask);
    assert.deepEqual((await c.run({version:2,points})).mask,selectV2(f,{points}).mask);
    assert.deepEqual((await c.run({points})).mask,select(f,{points}).mask);
  }finally{c.dispose();}
});
test('all 50 product clicks belong to their hand-traced reference',()=>{
  assert.equal(Object.keys(cases).length,10);
  for(const [name,parts] of Object.entries(cases)){
    const b=readFileSync(new URL('./smart-selection-lab/products/'+name+'.png',import.meta.url));
    const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
    assert.equal(parts.length,5);
    for(const [label,x,y,...rings] of parts)
      assert.equal(truthFor(w,h,rings)[y*w+x],255,label);
  }
});
