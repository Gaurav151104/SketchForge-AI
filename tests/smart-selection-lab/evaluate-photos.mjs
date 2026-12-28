import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { prepare, select } from '../../dist/smart-selection-engine.mjs';
import { selectV2, prepareV2 } from '../../dist/smart-selection-v2.mjs';
import { photos, truthFor } from './photos.mjs';
import { metrics } from './metrics.mjs';

const hashes={
  astronaut:'0df3c62c654dd5432e753a8d273e73ad3fb7d5826848b395afaead620b89bdd0',
  camera:'5abe2c520704849955def341705002da5a744cd40ab52e1ee12f9ed303f5b341',
  coffee:'2c9022e5a85bd6baa1679a11f91fa94fd1d69ba879414f5da7c55066ea3b28fc',
  coins:'cec8fb6c7223132d7408ae1f9a2e8d15f199929b5d77eb0bf034468ba9c3f377'
};
const engines={v1:select,v2:selectV2};
if(process.argv[3]) engines.previous=(await import(process.argv[3])).selectV2;
const rows=[];
for(const [name,w,h,cases] of photos){
  const data=new Uint8ClampedArray(readFileSync(join(process.argv[2]??'.',name+'.rgba')));
  assert.equal(createHash('sha256').update(data).digest('hex'),hashes[name],name);
  const features=prepareV2(prepare(data,w,h));
  for(const [part,x,y,...rings] of cases){
    const truth=truthFor(w,h,rings);
    assert.ok(truth[x+y*w],part);
    for(const [method,run] of Object.entries(engines)){
      const start=performance.now();
      const {mask,methods}=run(features,{points:[{x,y}]});
      const ms=performance.now()-start;
      assert.ok(mask[x+y*w] && mask.every(v=>v===0 || v===255));
      const [iou,bf,leak]=metrics(mask,truth,w,h);
      rows.push({name,part,method,iou,bf,leak,ms,route:methods?.join()});
    }
  }
}
const summary={};
for(const key of Object.keys(engines)){
  const list=rows.filter(r=>r.method===key);
  assert.equal(list.length,20);
  summary[key]={failed:list.filter(r=>r.iou<.5).length};
  for(const k of ['iou','bf','leak','ms']) summary[key][k]=list.reduce((s,r)=>s+r[k],0)/list.length;
}
console.log(JSON.stringify({summary,rows}));
