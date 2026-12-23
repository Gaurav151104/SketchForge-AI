import test from 'node:test';
import assert from 'node:assert/strict';
import { protectedResult, demoPixels, request, decision, generateLocal } from '../dist/generation.mjs';

const image = {width:2,height:1,data:Uint8ClampedArray.of(12,22,66,255,87,25,88,255)};
const mask = Uint8Array.of(0,255);

test('server edit keeps exterior and uses the already feathered interior unchanged', () => {
  const candidate = {...image,data:new Uint8ClampedArray(8).fill(255)};
  const out = protectedResult(image,candidate,mask);
  assert.deepEqual([...out],[12,22,66,255,255,255,255,255]);
  assert.equal(image.data[4],87);
  assert.throws(()=>protectedResult(image,image,mask), /No pixels/);
  assert.throws(()=>protectedResult(image,{...candidate,width:1},mask), /dimensions/);
});

test('offline tint previews only the selected area', () => {
  const data = demoPixels(image,mask,[255,0,0]);
  assert.deepEqual(data.slice(0,4),image.data.slice(0,4));
  assert.notDeepEqual(data.slice(4),image.data.slice(4));
});

test('decisions use loopback only and propagate API errors', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    calls.push([url,opts.method]);
    if(url.endsWith('status')) return Response.json({error:{message:'Unavailable'}},{status:503});
    return new Response(null,{status:204});
  });
  for(const a of ['cancel','accept','discard']) await decision('a12',a);
  assert.deepEqual(calls,['cancel','accept','discard'].map(a=>['http://127.0.0.1:8787/api/jobs/a12/'+a,'POST']));
  assert.throws(()=>decision('../x','accept'));
  await assert.rejects(request('/status'),/Unavailable/);
});

test('an unknown provider cannot receive artwork',async t=>{
  const seen = [];
  t.mock.method(globalThis,'fetch',async url=>{
    seen.push(url);
    return Response.json({provider:'unsupported'});
  });
  await assert.rejects(generateLocal({signal:new AbortController().signal}),/Unsupported/);
  assert.equal(seen.length,1);
});

import {watchJob} from '../dist/generation.mjs';

test('SSE shows queue position, percentage and retry, then closes on success', async () => {
  let stream;
  class Events extends EventTarget {
    constructor(url) { super(); stream = this; this.url = url; }
    close() { this.closed = true; }
    emit(type, data) { this.dispatchEvent(new MessageEvent(type, {data:JSON.stringify(data)})); }
  }
  const log = [];
  const job = watchJob('a12', new AbortController().signal, line => log.push(line), Events);
  assert.equal(stream.url,'http://127.0.0.1:8787/api/jobs/a12/events');
  stream.emit('queued',{position:2});
  stream.emit('progress',{progress:0.54});
  stream.emit('retrying',{});
  stream.emit('succeeded',{resultUrl:'/api/assets/img'});
  assert.equal((await job).resultUrl,'/api/assets/img');
  assert.deepEqual(log,['Queue position 2','54%','Retrying…']);
  assert.equal(stream.closed,true);
});

test('cancel closes the event stream immediately', async () => {
  const ac = new AbortController();
  let closed = false;
  class Stream extends EventTarget { close(){ closed = true; } }
  const watching = watchJob('test',ac.signal,()=>{},Stream);
  ac.abort();
  await assert.rejects(watching,{name:'AbortError'});
  assert.ok(closed);
});

test('a closed event stream recovers the terminal job snapshot',async t=>{
  let stream;
  class Stream extends EventTarget {
    constructor(){ super(); stream=this; this.readyState=2; }
    close(){}
  }
  t.mock.method(globalThis,'fetch',async ()=>Response.json({status:'failed',error:{message:'Stopped'}}));
  const job = watchJob('test',new AbortController().signal,()=>{},Stream);
  stream.onerror();
  assert.equal((await job).error.message,'Stopped');
});

test('unavailable or remote providers receive no files',async t=>{
  let provider;
  const calls = t.mock.method(globalThis,'fetch',async ()=>Response.json({provider}));
  for(const ok of [false,true]){
    provider={name:'comfyui',ok,capabilities:{local:false}};
    await assert.rejects(generateLocal({signal:new AbortController().signal}),/unavailable|local provider/);
  }
  assert.equal(calls.mock.callCount(),2);
});

test('late cancellation discards only an undecided successful preview', async t => {
  const calls = [];
  let state = {status:'succeeded', decision:null};
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([opts.method, new URL(url).pathname]);
    if (url.endsWith('/cancel')) return Response.json({error:{code:'JOB_FINISHED'}},{status:409});
    if (url.endsWith('/discard')) return new Response(null,{status:204});
    return Response.json(state);
  });
  await decision('abc','cancel');
  assert.deepEqual(calls, [
    ['POST','/api/jobs/abc/cancel'], ['GET','/api/jobs/abc'], ['POST','/api/jobs/abc/discard']
  ]);
  calls.length = 0;
  state = {status:'failed'};
  await decision('abc','cancel');
  state = {status:'succeeded', decision:'accepted'};
  await assert.rejects(decision('abc','cancel'), {code:'JOB_FINISHED'});
  assert.equal(calls.some(([,path]) => path.endsWith('/discard')), false);
});

test('queue time does not consume the server execution timeout', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let stream;
  class Events extends EventTarget {
    constructor() { super(); stream = this; }
    close() {}
    emit(type) { this.dispatchEvent(new MessageEvent(type, {data:'{}'})); }
  }
  const job = watchJob('slow', new AbortController().signal, () => {}, Events);
  stream.emit('queued');
  for (let i = 0; i < 91; i++) {
    t.mock.timers.tick(10000);
    stream.emit(i < 6 ? 'position' : 'progress');
  }
  stream.emit('succeeded');
  assert.equal((await job).status, 'succeeded');
});
