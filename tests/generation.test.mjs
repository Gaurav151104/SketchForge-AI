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

// Recovery from local server outages.
import {recover, transient, settleLater, flushPending, pendingDecisions, RECOVERY_MS} from '../dist/generation.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function advance(t, ms, step = 250) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) { await tick(); t.mock.timers.tick(step); }
  await tick();
}
const offline = () => { throw new TypeError('Failed to fetch'); };
class DroppedStream extends EventTarget {
  static last;
  constructor() { super(); DroppedStream.last = this; this.readyState = 0; }
  close() { this.closed = true; }
}
const status = {provider:{name:'mock',ok:true,capabilities:{local:true,generate:true,edit:true}}};
function fakeCanvas(t) {
  globalThis.document = {createElement: () => ({getContext: () => ({putImageData() {},
    canvas: {toBlob: done => done(new Blob([Uint8Array.of(1)], {type:'image/png'}))}})})};
  t.after(() => { delete globalThis.document; });
}

test('only network failures, timeouts and temporary server errors are retried', () => {
  for (const status of [408, 429, 500, 502, 503, 504]) assert.equal(transient(Object.assign(Error(), {status})), true, status);
  for (const status of [400, 404, 409, 410, 413, 422, 501, 507]) assert.equal(transient(Object.assign(Error(), {status})), false, status);
  assert.equal(transient(new TypeError('Failed to fetch')), true);
  assert.equal(transient(new DOMException('slow', 'TimeoutError')), true);
  assert.equal(transient(new DOMException('stop', 'AbortError')), false);
  assert.equal(RECOVERY_MS, 120000);
});

test('a 25 s outage mid-job shows reconnecting and then finishes the same job', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  let phase = 'down';
  const calls = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'http://127.0.0.1:8787/api/jobs/j25');
    if (phase === 'down') offline();
    if (phase === 'restarting') return Response.json({error:{message:'Starting'}}, {status:503});
    return Response.json({status:'succeeded', resultUrl:'/api/assets/r1'});
  });
  const log = [];
  const job = watchJob('j25', new AbortController().signal, line => log.push(line), DroppedStream);
  DroppedStream.last.onerror();
  assert.equal(DroppedStream.last.closed, true);
  await advance(t, 12000);
  phase = 'restarting';
  await advance(t, 13000);
  phase = 'up';
  await advance(t, 3000);
  assert.equal((await job).resultUrl, '/api/assets/r1');
  assert.equal(log[0], 'Reconnecting to local server… 0 s');
  assert.ok(log.includes('Reconnecting to local server… 24 s'), log.join(' | '));
  const count = calls.mock.callCount();
  await advance(t, 5000);
  assert.equal(calls.mock.callCount(), count, 'stops polling once finished');
});

test('after 120 s without the server the watch fails clearly and stops requesting', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const calls = t.mock.method(globalThis, 'fetch', async () => offline());
  const job = watchJob('j125', new AbortController().signal, () => {}, DroppedStream);
  const outcome = job.then(() => null, error => error);
  DroppedStream.last.onerror();
  await advance(t, 119000);
  assert.equal(await Promise.race([outcome, tick().then(() => 'pending')]), 'pending');
  await advance(t, 2000);
  const error = await outcome;
  assert.equal(error.code, 'SERVER_UNREACHABLE');
  assert.match(error.message, /stopped responding for 120 seconds/);
  const count = calls.mock.callCount();
  await advance(t, 10000);
  assert.equal(calls.mock.callCount(), count);
});

test('cancel during recovery stops at once', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const calls = t.mock.method(globalThis, 'fetch', async () => offline());
  const ac = new AbortController();
  const outcome = watchJob('jc', ac.signal, () => {}, DroppedStream).then(() => null, error => error);
  DroppedStream.last.onerror();
  await advance(t, 5000);
  ac.abort();
  assert.equal((await outcome).name, 'AbortError');
  const count = calls.mock.callCount();
  await advance(t, 5000);
  assert.equal(calls.mock.callCount(), count);
});

test('a missing job is not retried', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json({error:{code:'NOT_FOUND', message:'Job not found.'}}, {status:404}));
  await assert.rejects(recover(() => request('/jobs/x')), {status:404});
  assert.equal(calls.mock.callCount(), 1);
});

test('job creation is resent with one requestId, so the outage creates one job', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  fakeCanvas(t);
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/status') return Response.json(status);
    if (path === '/api/assets') return Response.json({id:'in1'}, {status:201});
    if (path === '/api/jobs') {
      bodies.push(JSON.parse(opts.body));
      if (bodies.length < 3) offline();
      return Response.json({id:'job1'}, {status: bodies.length === 3 ? 200 : 202});
    }
    return Response.json({status:'canceled'});
  });
  const log = [];
  let started;
  const outcome = generateLocal({image, prompt:'lamp', params:{}, clientRef:'doc', notify: line => log.push(line),
    started: id => { started = id; }, signal: new AbortController().signal}).then(() => null, error => error);
  await advance(t, 5000);
  assert.match((await outcome).message, /canceled/);
  assert.equal(started, 'job1');
  assert.equal(bodies.length, 3);
  assert.equal(new Set(bodies.map(body => body.requestId)).size, 1);
  assert.match(bodies[0].requestId, /^[0-9a-f-]{36}$/);
  assert.ok(log.includes('Mock · no AI · Reconnecting to local server… 0 s'), log.join(' | '));
});

// Fake POST /jobs server for the creation tests: `jobs` handles each POST, `cancels` each cancel by requestId.
function creationServer(t, {jobs, cancels = () => Response.json({job:null})}) {
  const seen = {bodies: [], cancels: []};
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/status') return Response.json(status);
    if (path === '/api/assets') return Response.json({id:'in2'}, {status:201});
    if (path === '/api/jobs') { seen.bodies.push(JSON.parse(opts.body)); return jobs(opts); }
    const requestId = /^\/api\/jobs\/requests\/([^/]+)\/cancel$/.exec(path)?.[1];
    if (requestId) { seen.cancels.push(requestId); return cancels(requestId); }
    return Response.json({status:'canceled'});
  });
  return seen;
}
const startLocal = (signal, log = [], started = () => {}) =>
  generateLocal({image, prompt:'lamp', params:{}, notify: line => log.push(line), started, signal})
    .then(() => null, error => error);

test('cancel while creation is reconnecting stops the retries and cancels by requestId', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  fakeCanvas(t);
  let up = false;
  const seen = creationServer(t, {jobs: offline, cancels: () => (up ? Response.json({job:{id:'job3', status:'canceled'}}) : offline())});
  const ac = new AbortController();
  const log = [];
  let started;
  const outcome = startLocal(ac.signal, log, id => { started = id; });
  await advance(t, 3000);
  ac.abort();
  assert.equal((await outcome).name, 'AbortError');
  const attempts = seen.bodies.length, shown = log.length;
  assert.ok(attempts >= 3, 'creation was retried before Cancel');
  const requestId = seen.bodies[0].requestId;
  assert.deepEqual(pendingDecisions(), [[requestId, 'cancel-request']]);
  up = true;
  await advance(t, 6000);
  assert.equal(seen.bodies.length, attempts, 'no creation retries after Cancel');
  assert.equal(log.length, shown, 'no status after Cancel');
  assert.equal(started, undefined);
  assert.equal(seen.cancels.at(-1), requestId);
  assert.deepEqual(pendingDecisions(), []);
});

test('cancel with the creation request in flight aborts it and cancels by requestId at once', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  fakeCanvas(t);
  let aborted = false;
  const seen = creationServer(t, {jobs: opts => new Promise((_, reject) =>
    opts.signal.addEventListener('abort', () => { aborted = true; reject(opts.signal.reason); }))});
  const ac = new AbortController();
  const outcome = startLocal(ac.signal);
  await advance(t, 500);
  assert.equal(seen.bodies.length, 1);
  ac.abort();
  assert.equal((await outcome).name, 'AbortError');
  assert.equal(aborted, true, 'the POST was aborted');
  await advance(t, 250);
  assert.deepEqual(seen.cancels, [seen.bodies[0].requestId]);
  assert.deepEqual(pendingDecisions(), []);
  assert.equal(seen.bodies.length, 1);
});

test('a creation the server answered with an error needs no cancellation', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  fakeCanvas(t);
  const seen = creationServer(t, {jobs: () => Response.json({error:{code:'QUEUE_FULL', message:'The queue is full.'}}, {status:409})});
  const outcome = startLocal(new AbortController().signal);
  await advance(t, 500);
  assert.match((await outcome).message, /queue is full/);
  await advance(t, 6000);
  assert.deepEqual(seen.cancels, []);
  assert.deepEqual(pendingDecisions(), []);
});

test('giving up on creation after 120 s still cancels by requestId when the server returns', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  fakeCanvas(t);
  let up = false;
  const seen = creationServer(t, {jobs: offline, cancels: () => (up ? Response.json({job:null}) : offline())});
  const outcome = startLocal(new AbortController().signal);
  await advance(t, 121000, 1000);
  assert.equal((await outcome).code, 'SERVER_UNREACHABLE');
  const attempts = seen.bodies.length;
  assert.deepEqual(pendingDecisions(), [[seen.bodies[0].requestId, 'cancel-request']]);
  up = true;
  await advance(t, 6000);
  assert.equal(seen.bodies.length, attempts);
  assert.deepEqual(pendingDecisions(), []);
});

test('queued decisions are kept through outages and dropped once settled or moot', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  let up = false;
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(url).pathname;
    if (path.startsWith('/api/jobs/gone')) return Response.json({error:{code:'NOT_FOUND'}}, {status:404});
    if (!up) offline();
    posts.push([opts.method, path]);
    return Response.json({status:'canceled'});
  });
  settleLater('k1', 'cancel');
  settleLater('gone', 'discard');
  assert.throws(() => settleLater('k1', 'accept'), /Invalid/);
  assert.throws(() => settleLater('../x', 'cancel'), /Invalid/);
  await flushPending();
  assert.deepEqual(pendingDecisions(), [['k1', 'cancel']]);
  up = true;
  await advance(t, 5500);
  assert.deepEqual(posts, [['POST', '/api/jobs/k1/cancel']]);
  assert.deepEqual(pendingDecisions(), []);
});

class FakeStorage {
  #items = new Map();
  get length() { return this.#items.size; }
  key(i) { return [...this.#items.keys()][i] ?? null; }
  getItem(k) { return this.#items.has(k) ? this.#items.get(k) : null; }
  setItem(k, v) { this.#items.set(k, String(v)); }
  removeItem(k) { this.#items.delete(k); }
  dump() { return Object.fromEntries(this.#items); }
}
const PREFIX = 'sketchforge.pendingJobDecision:';

test('decisions saved before a reload are sent when the studio opens again', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const store = new FakeStorage();
  store.setItem(PREFIX + 'old1', 'discard');
  store.setItem(PREFIX + '../bad', 'cancel');
  store.setItem(PREFIX + 'old2', 'accept');
  store.setItem('unrelated', 'kept');
  globalThis.localStorage = store;
  t.after(() => { delete globalThis.localStorage; });
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    posts.push([opts.method, new URL(url).pathname]);
    return new Response(null, {status:204});
  });
  const reloaded = await import('../dist/generation.mjs?reload');
  assert.deepEqual(reloaded.pendingDecisions(), [['old1', 'discard']]);
  await advance(t, 1500);
  assert.deepEqual(posts, [['POST', '/api/jobs/old1/discard']]);
  assert.deepEqual(store.dump(), {unrelated: 'kept'});
});

test("studio tabs queue decisions side by side and never erase each other's", async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const store = new FakeStorage();
  globalThis.localStorage = store;
  t.after(() => { delete globalThis.localStorage; });
  // Two module instances stand in for two open studio tabs sharing localStorage.
  const tabA = await import('../dist/generation.mjs?tab=a');
  const tabB = await import('../dist/generation.mjs?tab=b');
  let up = false;
  const posts = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    if (!up) offline();
    posts.push(path);
    // While tab B sends its discard for jobB, tab A records a newer decision for the same job.
    if (path === '/api/jobs/jobB/discard') tabA.settleLater('jobB', 'cancel');
    return Response.json({status:'canceled'});
  });
  tabA.settleLater('jobA', 'cancel');
  tabB.settleLater('jobB', 'discard');
  tabA.settleLater('req-a-0001', 'cancel-request');
  const all = [['jobA', 'cancel'], ['jobB', 'discard'], ['req-a-0001', 'cancel-request']];
  assert.deepEqual(tabA.pendingDecisions(), all);
  assert.deepEqual(tabB.pendingDecisions(), all);
  // Both tabs try during the outage: nothing is lost.
  await Promise.all([tabA.flushPending(), tabB.flushPending()]);
  assert.deepEqual(tabB.pendingDecisions(), all);
  up = true;
  await tabB.flushPending();
  assert.deepEqual(posts, ['/api/jobs/jobA/cancel', '/api/jobs/jobB/discard', '/api/jobs/requests/req-a-0001/cancel']);
  assert.deepEqual(tabA.pendingDecisions(), [['jobB', 'cancel']], 'the newer decision survives');
  await tabA.flushPending();
  assert.equal(posts.at(-1), '/api/jobs/jobB/cancel');
  assert.deepEqual(store.dump(), {});
});
