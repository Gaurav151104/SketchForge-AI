import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare, render, transform, tileIndex, sampler } from '../dist/material-mapping-engine.mjs';
import { defaults, library, validatePreset } from '../dist/material-mapping-library.mjs';
import { renderer } from '../dist/material-mapping-worker.mjs';

const width=84,height=58,n=width*height;
const data=Uint8ClampedArray.from({length:4*n},(_,j)=>j%4===3?(j%17===0?0:135):j%237);
const cache=prepare({width,height,data});
const mask=Uint8Array.from({length:n},(_,i)=>i%5&&i%width>15?255:0);
for(const material of library) test(material.name+' preserves RGBA and protected pixels',()=>{
  const input=data.slice(), selection=mask.slice(), p=defaults(material.id);
  const out=render(cache,mask,p);
  assert.deepEqual(out,render(cache,mask,p));
  assert.notDeepEqual(out,data);
  assert.deepEqual(data,input);
  assert.deepEqual(mask,selection);
  for(const result of [out,render(cache,mask,p,null,3)]) {
    for(let i=0;i<n;i++) {
      const j=i*4;
      assert.equal(result[j+3],data[j+3]);
      if(!mask[i]||!data[j+3]) for(let k=0;k<3;k++) assert.equal(result[j+k],data[j+k]);
    }
  }
});
const p=defaults('wood');
test('rotation and scale about centre',()=>{
  const [u,v]=transform({...p,angle:90,scale:200},100,100)(70,50,[]);
  assert.ok(Math.abs(u)<1e-9);
  assert.equal(v,-10);
});
test('negative coordinates fold correctly',()=>{
  assert.equal(tileIndex(-1,3,false),2);
  assert.equal(tileIndex(-1,3,true),0);
  assert.equal(tileIndex(3,3,true),2);
});
test('transparent texels never tint the interpolated colour',()=>{
  const tex={width:2,height:1,data:new Uint8ClampedArray([255,0,0,0,0,0,255,255])};
  const s=sampler(tex,{...p,seam:0});
  assert.deepEqual([...s(.5,0,new Float64Array(4))],[0,0,255,.5]);
  tex.data.fill(0);
  assert.deepEqual(render(cache,mask,p,tex),data);
});
test('reject malformed settings and nonbinary masks',()=>{
  for(const bad of [{angle:NaN},{color:'red'},{version:0},{scale:0},{tiling:'strange'}])
    assert.throws(()=>validatePreset({...p,...bad}));
  assert.throws(()=>render(cache,new Uint8Array(n).fill(1),p));
  assert.deepEqual(validatePreset(JSON.parse(JSON.stringify(p))),p);
});
test('zero opacity, empty mask and seed variation',()=>{
  assert.deepEqual(render(cache,mask,{...p,opacity:0}),data);
  assert.deepEqual(render(cache,new Uint8Array(n),p),data);
  assert.notDeepEqual(render(cache,mask,p),render(cache,mask,{...p,seed:92}));
});
test('newest job wins with fallback scheduling',async()=>{
  const ids=[],run=renderer(r=>ids.push(r.id),true);
  const image={width:1200,height:800,data:new Uint8ClampedArray(3840000).fill(255)};
  const job={mask:new Uint8Array(960000).fill(255),recipe:p};
  await Promise.all([run({...job,image,id:1}),run({...job,id:2,step:3})]);
  assert.equal(ids.at(-1),2);
});

const shapes = {
  tote: (x,y) => (y>=300 && y<700 && Math.abs(x)<300) ||
    (y<300 && Math.abs(Math.hypot(x,y-300)-160)<24),
  car: (x,y) => Math.abs(x)<470 && y>345 && y<570 &&
    Math.hypot(Math.abs(x)-300,y-565)>95,
  phone: (x,y) => Math.abs(x)<180 && y>70 && y<730 &&
    (Math.abs(x)>155 || y<110 || y>690)
};
for (const [name,inside] of Object.entries(shapes)) test(name+' synthetic cutouts at studio size',()=>{
  const width=1200,height=800,n=width*height;
  const mask=Uint8Array.from({length:n},(_,i)=>inside(i%width-600,Math.floor(i/width))?255:0);
  const data=new Uint8ClampedArray(4*n);
  for(let i=0;i<n;i++) data.set([80+i%width/10,115,120,255],4*i);
  const original=data.slice(), cache=prepare({width,height,data});
  const texture={width:2,height:1,data:new Uint8ClampedArray([230,70,20,255,50,25,10,180])};
  const recipe={...defaults('leather'),feather:5};
  const out=render(cache,mask,recipe,texture);
  let changed=0;
  for(let i=0;i<n;i++){
    const j=4*i;
    assert.equal(out[j+3],255);
    if(out[j]!==data[j] || out[j+1]!==data[j+1] || out[j+2]!==data[j+2]){
      assert.equal(mask[i],255);
      changed++;
    }
  }
  assert.ok(changed>1000);
  mask.fill(0,0,n/2);
  assert.deepEqual(render(cache,mask,recipe,texture),render(prepare({width,height,data}),mask,recipe,texture));
  assert.deepEqual(data,original);
});
