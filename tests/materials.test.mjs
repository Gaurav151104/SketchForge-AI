import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preset, finishes, surface, parameters } from '../dist/materials.mjs';
import { anchor } from '../dist/material-sheet.mjs';
import { feather } from '../dist/selection.mjs';

const width = 91, height = 53;
const canvas = {width, height, data: Uint8ClampedArray.from({length: width*height*4}, (_, j) =>
  j%4 === 3 ? (j%13 === 0 ? 0 : 183) : 75 + j%109)};
const mask = Uint8Array.from({length: width*height}, (_, i) =>
  i%width > 19 && i%width < 83 && i%11 !== 0 ? 255 : 0);

test('all ten materials preserve protected pixels, holes, transparent areas and source buffers', () => {
  const source = canvas.data.slice(), frozen = mask.slice();
  const results = new Set();
  for (const [id] of finishes) {
    const s = surface(canvas, feather(mask,width,height,4));
    const recipe = {...preset(id), color:'#677384'};
    const {pixels, changed} = s.render(recipe);
    assert.ok(changed > 1000, id);
    results.add(Buffer.from(pixels).toString('base64'));
    assert.deepEqual(pixels,s.render(recipe).pixels);
    for (let j=0; j<pixels.length; j++) {
      if (!mask[j>>2] || j%4===3 || !source[(j&~3)+3]) assert.equal(pixels[j],source[j]);
    }
  }
  assert.equal(results.size,10);
  assert.deepEqual(source,canvas.data);
  assert.deepEqual(frozen,mask);
});
test('the six controls change output independently, and reset is lossless', () => {
  const s = surface(canvas,mask), r = preset('canvas'), first = s.render(r);
  for (const [key,,,max] of parameters) {
    assert.notDeepEqual(s.render({...r,[key]:max}).pixels,first.pixels,key);
  }
  assert.deepEqual(s.render(r),first);
});
test('feather blends exactly once from the source', () => {
  const r = preset('denim'), full = surface(canvas,mask).render(r);
  const half = surface(canvas,mask.map(v=>v?128:0)).render(r);
  for (let j=0; j<canvas.data.length; j++)
    assert.ok(Math.abs(half.pixels[j] - (canvas.data[j]+(full.pixels[j]-canvas.data[j])*128/255)) <= 1);
});
test('invalid dimensions, empty mask, bad parameters and unknown finishes fail safely', () => {
  assert.throws(()=>surface(canvas,mask.slice(1)));
  assert.throws(()=>surface(canvas,new Uint8Array(mask.length)));
  const s = surface(canvas,mask);
  for (const change of [{id:'missing'},{color:'#bad'},{angle:NaN},{scale:0},{strength:-4}])
    assert.throws(()=>s.render({...preset('mesh'),...change}));
});
test('the component marker lands inside an irregular selection', () => {
  const ring = new Uint8Array(225).fill(255).map((v,i)=>i%15===0 || i%15===14 || i<15 || i>=210 ? v : 0);
  const p = anchor(ring,15,{x:0,y:0,width:15,height:15});
  assert.equal(ring[p.y*15+p.x],255);
});
