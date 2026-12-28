import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {inflateSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {cases} from './products.mjs';
import {truthFor} from './photos.mjs';
import {metrics} from './metrics.mjs';
import {prepare,select} from '../../dist/smart-selection-engine.mjs';
import {selectV2} from '../../dist/smart-selection-v2.mjs';
import {selectV3} from '../../dist/smart-selection-v3.mjs';

// Only for these checked-in RGB8 fixtures with one IDAT and filter zero.
function photo(id){
  const b=readFileSync(new URL('./products/'+id+'.png',import.meta.url));
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
  assert.equal(Math.max(w,h),360);
  assert.equal(b.toString('ascii',37,41),'IDAT');
  const stride=w*3+1,raw=inflateSync(b.subarray(41,41+b.readUInt32BE(33)),{maxOutputLength:stride*h});
  assert.equal(raw.length,stride*h);
  const data=new Uint8ClampedArray(4*w*h).fill(255);
  for(let y=0;y<h;y++){
    assert.equal(raw[y*stride],0);
    for(let x=0;x<w;x++){
      const j=y*stride+1+x*3;
      data.set(raw.subarray(j,j+3),(y*w+x)*4);
    }
  }
  return prepare(data,w,h);
}

// Simulated user only. Detach scoring from the selector and keep the
// final correction even if the click made the result worse.
function correction(mask,truth,w,h,points){
  const d=new Uint16Array(mask.length);
  for(let i=0;i<d.length;i++){
    if(mask[i]!==truth[i])d[i]=1+Math.min(i%w?d[i-1]:0,i>=w?d[i-w]:0);
  }
  const used=new Set(points.map(p=>p.y*w+p.x));
  let depth=0,p=-1;
  for(let i=d.length-1;i>=0;i--){
    if(!d[i])continue;
    d[i]=Math.min(d[i],1+(i%w<w-1?d[i+1]:0),1+(i<d.length-w?d[i+w]:0));
    if(d[i]>=depth&&!used.has(i)){depth=d[i];p=i;}
  }
  if(p>=0)return {x:p%w,y:Math.floor(p/w),negative:!truth[p]};
}
const methods={V1:select,V2:selectV2,V3:selectV3};
const dir=process.argv[2],rows=[];
if(dir)mkdirSync(dir,{recursive:true});
const mean=(a,key)=>a.reduce((sum,r)=>sum+r[key],0)/a.length;
for(const [id,parts] of Object.entries(cases)){
  const f=photo(id),{width:w,height:h}=f;
  assert.equal(parts.length,5);
  for(const [part,x,y,...rings] of parts){
    const truth=truthFor(w,h,rings);
    assert.ok(truth[y*w+x],id+' '+part);
    const key=id+'-'+parts.findIndex(a=>a[0]===part);
    if(dir)writeFileSync(join(dir,key+'-truth.bin'),truth);
    for(const [method,run] of Object.entries(methods)){
      const points=[{x,y}];
      for(let step=0;step<3;step++){
        const options={points};
        if(!step)run(f,options); // warm features before measuring each first click
        const start=performance.now();
        const result=run(f,options);
        const ms=performance.now()-start;
        const {mask}=result;
        assert.equal(mask.length,w*h);
        assert.ok(mask.every(v=>v===0||v===255));
        if(step===0||step===2){
          const [iou,bf,leak]=metrics(mask,truth,w,h);
          rows.push({id,part,method,step,points:points.slice(),iou,bf,leak,ms,confidence:result.confidence});
          if(dir)writeFileSync(join(dir,key+'-'+method+step+'.bin'),mask);
        }
        if(step<2){
          const extra=correction(mask,truth,w,h,points);
          if(extra)points.push(extra);
        }
      }
    }
  }
}
assert.equal(rows.length,300);
const summary=[];
for(const method of Object.keys(methods))for(const step of [0,2]){
  const a=rows.filter(r=>r.method===method&&r.step===step);
  summary.push({method,step,...Object.fromEntries(['iou','bf','leak','ms'].map(k=>[k,mean(a,k)])),
    failures:a.filter(r=>r.iou<.5).length,p95:a.map(r=>r.ms).sort((a,b)=>a-b)[47]});
}
const peakKiB=process.resourceUsage().maxRSS;
console.table(summary);console.log({peakKiB});
if(dir)writeFileSync(join(dir,'products.json'),JSON.stringify({summary,peakKiB,rows}));
