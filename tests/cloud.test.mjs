import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker, {Limiter} from '../worker.mjs';
import {mergeCloud} from '../dist/cloud.mjs';
import {blendEdges, composite} from '../dist/selection.mjs';

const origin='https://preview.example';
const key='x'.repeat(32);
function request(token=key, source=origin, width=1200, extra={}) {
  const bytes=new Uint8Array(33);
  const view=new DataView(bytes.buffer);
  for (const [i,value] of [[0,0x89504e47],[4,0x0d0a1a0a],[12,0x49484452],[16,width],[20,800]])
    view.setUint32(i,value);
  return new Request(origin+'/api/render',{method:'POST',body:bytes,headers:{
    Origin:source,...(token===null?{}:{Authorization:'Bearer '+token}),'Content-Length':'33','Content-Type':'image/png',
    'X-Brief':encodeURIComponent('Orange sole'),...extra
  }});
}
test('blocks unauthorised or invalid uploads before inference',async()=>{
  let calls=0;
  const env={LIMITER:limiter({now:Date.now()}).binding,PREVIEW_KEY:key,AI:{run(){calls++;}}};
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
  const response=await worker.fetch(request(),{LIMITER:limiter({now:Date.now()}).binding,PREVIEW_KEY:key,AI:{async run(model,{multipart}) {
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

// Durable Object storage backed by node:sqlite, so the real SQL runs in the tests.
function limiter(clock) {
  const db=new DatabaseSync(':memory:');
  const sql={exec(query,...args){
    const st=db.prepare(query);
    return /^\s*select/i.test(query) ? {toArray:()=>st.all(...args)} : (st.run(...args),{toArray:()=>[]});
  }};
  const instance=new Limiter({storage:{sql}},{},()=>clock.now);
  return {instance, binding:{idFromName:()=> 'global', get:()=>({fetch:(u,i)=>instance.fetch(new Request(u,i))})}};
}
const limits={perMinute:2,perDay:3,globalDay:5,ownerDay:4};
const ok={async run(){return {image:'/9j/'};}};
const env=(binding,extra={})=>({PREVIEW_KEY:key,AI:ok,LIMITER:binding,PUBLIC_AI:'on',
  LIMIT_PER_MINUTE:'2',LIMIT_PER_DAY:'3',LIMIT_GLOBAL_DAY:'5',LIMIT_OWNER_DAY:'4',
  TURNSTILE_SITE_KEY:'site-key',TURNSTILE_SECRET:'turnstile-secret',...extra});
const ip=a=>({'CF-Connecting-IP':a,'X-Turnstile':'good'});
// Turnstile's siteverify endpoint, answered locally.
const verified=[];
const answers={good:{success:true,hostname:'preview.example',action:'render'},
  elsewhere:{success:true,hostname:'evil.example',action:'render'},
  login:{success:true,hostname:'preview.example',action:'login'}};
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,init)=>{
  if (!String(url).startsWith('https://challenges.cloudflare.com/turnstile/v0/siteverify')) return realFetch(url,init);
  const token=init.body.get('response');
  verified.push({secret:init.body.get('secret'),token,remoteip:init.body.get('remoteip')});
  if (token==='down') throw Error('network');
  return Response.json(answers[token] ?? {success:false,'error-codes':['invalid-input-response']});
};

test('limiter enforces per-minute, per-day, global and owner caps and resets',()=>{
  const clock={now:Date.parse('2026-12-24T10:00:00Z')};
  const {instance}=limiter(clock);
  const take=(client,owner=false)=>{const r=instance.reserve({client,owner,limits}); if(r.ok) instance.busy.delete(client); return r;};
  assert.ok(take('a').ok); assert.equal(take('a').ok, true);
  const minute=take('a'); assert.equal(minute.ok,false); assert.match(minute.message,/minute/); assert.ok(minute.retry<=60);
  clock.now+=61000;
  assert.ok(take('a').ok);
  clock.now+=61000;
  const daily=take('a'); assert.equal(daily.ok,false); assert.match(daily.message,/Daily limit of 3/);
  assert.ok(take('b').ok); assert.ok(take('b').ok);
  const global=take('c'); assert.equal(global.ok,false); assert.match(global.message,/today's renders/);

  assert.equal(take('owner',true).ok,false);
  clock.now=Date.parse('2026-12-25T00:00:01Z');
  assert.ok(take('a').ok); assert.ok(take('c').ok); assert.ok(take('owner',true).ok);
  assert.equal(instance.count('d:a:2026-12-24'),0, 'old buckets are deleted');
});
test('limiter allows one render at a time per client',()=>{
  const clock={now:Date.parse('2026-12-24T10:00:00Z')};
  const {instance}=limiter(clock);
  const first=instance.reserve({client:'a',owner:false,limits});
  assert.ok(first.ok);
  assert.match(instance.reserve({client:'a',owner:false,limits}).message,/One render at a time/);
  assert.ok(instance.reserve({client:'b',owner:false,limits}).ok);
  instance.busy.delete('a');
  assert.ok(instance.reserve({client:'a',owner:false,limits}).ok);
});
test('public mode renders without a key within limits and returns 429 with Retry-After',async()=>{
  const clock={now:Date.now()};
  const {binding}=limiter(clock);
  const e=env(binding);
  const limitsReply=await worker.fetch(new Request(origin+'/api/limits'),e);
  assert.deepEqual(await limitsReply.json(),{access:'public',perMinute:2,perDay:3,turnstile:'site-key'});
  const first=await worker.fetch(request(null,origin,1200,ip('1.1.1.1')),e);
  assert.equal(first.status,200); assert.equal(first.headers.get('X-Usage-Remaining'),'2');
  assert.equal((await worker.fetch(request(null,origin,1200,ip('1.1.1.1')),e)).status,200);
  const third=await worker.fetch(request(null,origin,1200,ip('1.1.1.1')),e);
  assert.equal(third.status,429); assert.ok(Number(third.headers.get('Retry-After'))>0);
  assert.match(await third.text(),/minute/);
  assert.equal((await worker.fetch(request(null,origin,1200,ip('2.2.2.2')),e)).status,200, 'other clients are unaffected');
  assert.equal((await worker.fetch(request('wrong-key',origin,1200,ip('3.3.3.3')),e)).status,403);
});
test('public mode needs the limiter and same-site requests; key-only mode needs the key',async()=>{
  let calls=0;
  const ai={run(){calls++; return {image:'/9j/'};}};
  assert.equal((await worker.fetch(request(null),{AI:ai,PUBLIC_AI:'on'})).status,503);
  const {binding}=limiter({now:Date.now()});
  assert.equal((await worker.fetch(request(null,origin,1200,{'Sec-Fetch-Site':'cross-site'}),env(binding,{AI:ai}))).status,403);
  assert.equal((await worker.fetch(request(null),env(binding,{AI:ai,PUBLIC_AI:'off'}))).status,403);
  const keyOnly=await worker.fetch(new Request(origin+'/api/limits'),env(binding,{PUBLIC_AI:'off'}));
  assert.equal((await keyOnly.json()).access,'key');
  assert.equal(calls,0);
});
test('invalid uploads do not count, and the owner can dry-run the public limits',async()=>{
  let calls=0;
  const ai={run(){calls++; return {image:'/9j/'};}};
  const {binding,instance}=limiter({now:Date.now()});
  const e=env(binding,{AI:ai,PUBLIC_AI:'off'});
  for (let i=0;i<3;i++) assert.equal((await worker.fetch(request(null,origin,1024,ip('4.4.4.4')),env(binding,{AI:ai}))).status,400);
  const test={'X-Limit-Test':'public','X-Dry-Run':'1',...ip('4.4.4.4')};
  assert.equal((await worker.fetch(request(key,origin,1200,test),e)).status,204);
  assert.equal((await worker.fetch(request(key,origin,1200,test),e)).status,204);
  assert.equal((await worker.fetch(request(key,origin,1200,test),e)).status,429);
  assert.equal(calls,0);
  assert.equal((await worker.fetch(request(key,origin,1200,ip('4.4.4.4')),e)).status,200, 'the owner keeps working');
  assert.equal(calls,1);
  assert.equal(instance.busy.size,0,'every render releases its slot');
});
test('edge blending removes a tone shift near the selection edge but keeps new content inside',()=>{
  const w=120,h=80,base={width:w,height:h,data:new Uint8ClampedArray(w*h*4)};
  for (let i=0;i<w*h;i++) base.data.set([200,200,200,255],i*4);
  const candidate={width:w,height:h,data:new Uint8ClampedArray(w*h*4)};
  const mask=new Uint8Array(w*h);
  for (let i=0;i<w*h;i++) {
    const x=i%w,y=(i/w)|0;
    if (x>=20&&x<100&&y>=20&&y<60) mask[i]=255;
    const centre=x>=45&&x<75&&y>=33&&y<47;
    candidate.data.set(centre?[240,120,20,255]:[218,205,190,255],i*4);
  }
  const plain=composite(base,candidate,mask,0), blended=composite(base,blendEdges(base,candidate,mask,{reach:12}),mask,0);
  const at=(d,x,y)=>Array.from(d.slice((y*w+x)*4,(y*w+x)*4+3));
  const gap=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])));
  assert.ok(gap(at(plain,21,40),[200,200,200])>=15, 'without blending the edge shows a patch');
  assert.ok(gap(at(blended,21,40),[200,200,200])<=2, 'with blending the edge matches');
  assert.deepEqual(at(blended,60,40),[240,120,20], 'new content deep inside is kept');
  for (let i=0;i<w*h;i++) if(!mask[i]) assert.deepEqual(at(blended,i%w,(i/w)|0),[200,200,200]);
});
test('edge blending ignores real content changes outside the selection',()=>{
  const w=60,h=40,base={width:w,height:h,data:new Uint8ClampedArray(w*h*4).fill(255)};
  const candidate={width:w,height:h,data:new Uint8ClampedArray(w*h*4)};
  for (let i=0;i<w*h;i++) candidate.data.set([250,110,20,255],i*4);
  const mask=Uint8Array.from({length:w*h},(_,i)=>(i%w)>=20&&(i%w)<40&&i>=w*10&&i<w*30?255:0);
  const out=blendEdges(base,candidate,mask,{reach:8});
  assert.deepEqual(Array.from(out.data.slice((20*w+21)*4,(20*w+21)*4+3)),[250,110,20]);
});
test('edge blending corrects backdrop next to new content without tinting the new content',()=>{
  const w=80,h=60,base={width:w,height:h,data:new Uint8ClampedArray(w*h*4)};
  const candidate={width:w,height:h,data:new Uint8ClampedArray(w*h*4)};
  const mask=new Uint8Array(w*h);
  for (let i=0;i<w*h;i++) {
    const x=i%w,y=(i/w)|0;
    base.data.set([210,210,210,255],i*4);
    if (x>=10&&x<70&&y>=10&&y<50) mask[i]=255;
    candidate.data.set(x>=10&&x<30&&y>=10&&y<50?[245,110,25,255]:[225,212,198,255],i*4);
  }
  const out=composite(base,blendEdges(base,candidate,mask,{reach:10}),mask,0);
  const at=(x,y)=>Array.from(out.slice((y*w+x)*4,(y*w+x)*4+3));
  assert.deepEqual(at(10,30),[245,110,25],'orange at the edge keeps its colour');
  assert.ok(Math.max(...at(69,30).map(v=>Math.abs(v-210)))<=2,'backdrop at the edge matches');
});

test('owner reservations share the global allowance and require the limiter',async()=>{
  const {instance}=limiter({now:Date.now()});
  const owner=()=>instance.reserve({client:'owner',owner:true,limits});
  for(let i=0;i<4;i++) assert.ok(owner().ok);
  assert.equal(owner().ok,false);
  const last=instance.reserve({client:'visitor',owner:false,limits});
  assert.ok(last.ok);
  assert.equal(last.remaining,0);
  assert.equal(instance.reserve({client:'visitor2',owner:false,limits}).ok,false);
  assert.equal((await worker.fetch(request(),{PREVIEW_KEY:key,AI:ok})).status,503);
});

test('visitors need a valid Turnstile token for this host and action before a render counts',async()=>{
  let calls=0;
  const ai={run(){calls++; return {image:'/9j/'};}};
  const {binding,instance}=limiter({now:Date.now()});
  const e=env(binding,{AI:ai});
  const as=token=>request(null,origin,1200,{'CF-Connecting-IP':'5.5.5.5',...(token?{'X-Turnstile':token}:{})});
  const missing=await worker.fetch(as(null),e);
  assert.equal(missing.status,403); assert.match(await missing.text(),/Complete the bot check/);
  for (const token of ['bad','elsewhere','login','x'.repeat(3000)])
    assert.equal((await worker.fetch(as(token),e)).status,403,token.slice(0,9));
  assert.equal((await worker.fetch(as('down'),e)).status,503);
  assert.equal(calls,0); assert.equal(instance.count('g:'+new Date().toISOString().slice(0,10)),0,'failed checks do not count');
  verified.length=0;
  assert.equal((await worker.fetch(as('good'),e)).status,200);
  assert.deepEqual(verified,[{secret:'turnstile-secret',token:'good',remoteip:'5.5.5.5'}]);
  assert.equal(calls,1);
});
test('public mode is locked without Turnstile, and Studio learns the site key',async()=>{
  const {binding}=limiter({now:Date.now()});
  assert.equal((await worker.fetch(request(null,origin,1200,ip('6.6.6.6')),env(binding,{TURNSTILE_SECRET:''}))).status,503);
  assert.equal((await (await worker.fetch(new Request(origin+'/api/limits'),env(binding))).json()).turnstile,'site-key');
  assert.equal((await (await worker.fetch(new Request(origin+'/api/limits'),env(binding,{TURNSTILE_SITE_KEY:''}))).json()).turnstile,null);
  const csp=(await worker.fetch(new Request(origin+'/api/limits'),env(binding))).headers.get('Content-Security-Policy');
  assert.match(csp,/script-src 'self' https:\/\/challenges\.cloudflare\.com;/);
  assert.match(csp,/frame-src https:\/\/challenges\.cloudflare\.com;/);
});
test('the owner skips Turnstile but can test it with a public dry run',async()=>{
  const {binding}=limiter({now:Date.now()});
  const e=env(binding,{PUBLIC_AI:'off'});
  verified.length=0;
  assert.equal((await worker.fetch(request(key,origin,1200,{'X-Dry-Run':'1'}),e)).status,204);
  assert.equal(verified.length,0,'the key alone is enough');
  const test=token=>request(key,origin,1200,{'X-Dry-Run':'1','X-Limit-Test':'public','X-Turnstile':token});
  assert.equal((await worker.fetch(test('bad'),e)).status,403);
  assert.equal((await worker.fetch(test('good'),e)).status,204);
  assert.equal(verified.length,2);
});
test('the temporary owner check page exists only while OWNER_CHECK is on',async()=>{
  const assets={fetch:()=>new Response('missing',{status:404})};
  for (const p of ['/owner/turnstile-check','/owner/turnstile-check.mjs'])
    assert.equal((await worker.fetch(new Request(origin+p),{ASSETS:assets})).status,404);
  const page=await worker.fetch(new Request(origin+'/owner/turnstile-check'),{ASSETS:assets,OWNER_CHECK:'on'});
  assert.equal(page.status,200);
  const html=await page.text();
  assert.doesNotMatch(html,/<script(?![^>]*\bsrc=)[^>]*>/,'no inline script under the CSP');
  assert.match(page.headers.get('Content-Security-Policy'),/challenges\.cloudflare\.com/);
  const js=await worker.fetch(new Request(origin+'/owner/turnstile-check.mjs'),{OWNER_CHECK:'on'});
  assert.match(js.headers.get('Content-Type'),/javascript/);
  const code=await js.text();
  assert.match(code,/'X-Dry-Run': '1'/); assert.match(code,/'X-Limit-Test': 'public'/);
});
