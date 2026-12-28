// node --experimental-vm-modules tests/smart-selection-lab/http-worker.mjs
// HTTP/1.1 via a local IPC socket, with no external listener or deployment.
import {createServer,get} from 'node:http';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createContext,SourceTextModule} from 'node:vm';
import assert from 'node:assert/strict';

if(isMainThread){
  const socketPath=process.platform==='win32'?String.raw`\\.\pipe\magic-http-${process.pid}`:join(tmpdir(),'magic-'+process.pid+'.sock');
  const paths=new Set();
  const server=createServer((req,res)=>{
    if(!/^\/smart-selection-[a-z0-9-]+\.mjs$/.test(req.url)) return res.writeHead(404).end();
    paths.add(req.url);
    res.writeHead(200,{'Content-Type':'text/javascript'});
    res.end(readFileSync(new URL('../../dist'+req.url,import.meta.url)));
  });
  server.listen(socketPath);
  await once(server,'listening');
  const worker=new Worker(new URL(import.meta.url),{workerData:socketPath});
  try{
    const [result]=await once(worker,'message',{signal:AbortSignal.timeout(30000)});
    assert.equal(result.mask.length,24000);
    assert.equal(result.selected,6000);
    assert.ok(result.confidence && result.baseline.mask.length===24000);
    assert.ok(paths.has('/smart-selection-fit.mjs'));
    console.log('HTTP worker OK',Array.from(paths));
  }finally{
    await worker.terminate();
    server.close();
  }
}else{
  const self={postMessage:(message,transfer)=>parentPort.postMessage(message.result,transfer)};
  const context=createContext({self,performance,Uint8ClampedArray,Uint8Array});
  const cache=new Map();
  function load(identifier){
    if(!cache.has(identifier))cache.set(identifier,new Promise((resolve,reject)=>{
      get({socketPath:workerData,path:new URL(identifier).pathname},res=>{
        let body='';
        res.setEncoding('utf8');
        res.on('data',part=>body+=part);
        res.on('end',()=>{
          try{
            assert.equal(res.statusCode,200);
            assert.equal(res.headers['content-type'],'text/javascript');
            resolve(new SourceTextModule(body,{identifier,context}));
          }catch(e){reject(e);}
        });
      }).on('error',reject);
    }));
    return cache.get(identifier);
  }
  const entry=await load('http://localhost/smart-selection-worker.mjs');
  await entry.link((spec,ref)=>load(new URL(spec,ref.identifier).href));
  await entry.evaluate();
  const data=new Uint8ClampedArray(24000*4).fill(255);
  for(let y=30;y<90;y++)data.fill(42,4*(y*200+50),4*(y*200+150));
  self.onmessage({data:{image:{data,width:200,height:120},
    options:{version:3,compare:true,points:[{x:90,y:60}]}}});
}
