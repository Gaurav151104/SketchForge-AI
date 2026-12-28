import { prepare, renderSteps } from './material-mapping-engine.mjs';

export function renderer(send, local=false) {
  let cache, texture, latest;
  return async job=>{
    latest=job;
    try {
      if(job.image) cache=prepare(job.image);
      if('texture' in job) texture=job.texture;
      if(!job.mask) return;
      const start=performance.now();
      let tick=start;
      const steps=renderSteps(cache,job.mask,job.recipe,texture,job.step);
      while(latest===job) {
        const result=steps.next();
        if(result.done) {
          send({id:job.id,pixels:result.value,ms:performance.now()-start});
          return;
        }
        if(performance.now()-tick>(local?6:24)) {
          await new Promise(resolve=>setTimeout(resolve,0));
          tick=performance.now();
        }
      }
    } catch(error) { send({id:job.id,error:error.message}); }
  };
}
if(typeof WorkerGlobalScope!=='undefined' && self instanceof WorkerGlobalScope) {
  const run=renderer(message=>self.postMessage(message,message.pixels?[message.pixels.buffer]:[]));
  self.onmessage=e=>run(e.data);
}
