import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.mjs';
import {mergeCloud} from '../dist/cloud.mjs';

const origin='https://preview.example';
const key='x'.repeat(32);
function request(token=key, source=origin, width=1200) {
  const bytes=new Uint8Array(33);
  const view=new DataView(bytes.buffer);
  for (const [i,value] of [[0,0x89504e47],[4,0x0d0a1a0a],[12,0x49484452],[16,width],[20,800]])
    view.setUint32(i,value);
  return new Request(origin+'/api/render',{method:'POST',body:bytes,headers:{
    Origin:source,Authorization:'Bearer '+token,'Content-Length':'33','Content-Type':'image/png',
    'X-Brief':encodeURIComponent('Orange sole')
  }});
}
test('blocks unauthorised or invalid uploads before inference',async()=>{
  let calls=0;
  const env={PREVIEW_KEY:key,AI:{run(){calls++;}}};
  assert.equal((await worker.fetch(request(),{AI:env.AI})).status,503);
  assert.equal((await worker.fetch(request('bad'),env)).status,403);
  assert.equal((await worker.fetch(request(key,'https://other.example'),env)).status,403);
  assert.equal((await worker.fetch(request(key,origin,1024),env)).status,400);
  assert.equal(calls,0);
});
test('rejects keys that only share a prefix or differ in length',async()=>{
  const env={PREVIEW_KEY:key,AI:{run(){throw Error('no inference');}}};
  for (const token of [key.slice(0,-1), key+'x', key.slice(0,-1)+'y', ''])
    assert.equal((await worker.fetch(request(token),env)).status,403);
});
test('static files and API replies carry the demo security headers',async()=>{
  const env={PREVIEW_KEY:key,ASSETS:{fetch:()=>new Response('<!doctype html>',{headers:{'Content-Type':'text/html'}})}};
  for (const response of [await worker.fetch(new Request(origin+'/studio.html'),env), await worker.fetch(request('bad'),env)]) {
    assert.match(response.headers.get('Content-Security-Policy'),/default-src 'none'/);
    assert.equal(response.headers.get('X-Frame-Options'),'DENY');
    assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  }
  assert.equal((await worker.fetch(new Request(origin+'/api/other'),env)).status,404);
});
test('one image request with canvas and prompt',async()=>{
  const response=await worker.fetch(request(),{PREVIEW_KEY:key,AI:{async run(model,{multipart}) {
    assert.match(model,/klein-4b$/);
    const fields=await new Response(multipart.body,{headers:{'Content-Type':multipart.contentType}}).formData();
    assert.equal(fields.get('input_image_0').size,33);
    assert.match(fields.get('prompt'),/^Orange sole/);
    return {image:'/9j/'};
  }}});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
});
test('only selected RGBA pixels change, including with feathering',()=>{
  const base={width:9,height:9,data:new Uint8ClampedArray(324).fill(20)};
  const candidate={...base,data:new Uint8ClampedArray(324).fill(230)};
  const mask=Uint8Array.from({length:81},(_,i)=>i%9>1 && i%9<7 && i>=18 && i<63 ? 255 : 0);
  for(const radius of [0,2]){
    const out=mergeCloud(base,candidate,mask,radius);
    for(let i=0;i<324;i++) if(!mask[i>>2]) assert.equal(out[i],20);
    assert.ok(out[160]>20);
  }
  assert.throws(()=>mergeCloud(base,base,mask,0));
});
