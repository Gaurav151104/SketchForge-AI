// Time a studio-sized, centred white-backed fit of each fixture. Nearest
// neighbour is used for repeatable load tests only, never accuracy scores.
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {cases} from './products.mjs';
import {prepare} from '../../dist/smart-selection-engine.mjs';
import {selectV3} from '../../dist/smart-selection-v3.mjs';
const times=[];
for(const [name,parts] of Object.entries(cases)){
  const b=readFileSync(new URL('./products/'+name+'.png',import.meta.url));
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
  const raw=inflateSync(b.subarray(41,41+b.readUInt32BE(33)),{maxOutputLength:h*(1+w*3)});
  const out=new Uint8ClampedArray(1200*800*4).fill(255);
  const scale=Math.min(1200/w,800/h);
  const left=Math.floor((1200-scale*w)/2),top=Math.floor((800-scale*h)/2);
  for(let y=0;y<Math.floor(h*scale);y++)for(let x=0;x<Math.floor(w*scale);x++){
    const j=Math.floor(y/scale)*(w*3+1)+1+3*Math.floor(x/scale);
    for(let k=0;k<3;k++)out[((y+top)*1200+x+left)*4+k]=raw[j+k];
  }
  const f=prepare(out,1200,800);
  for(const [,x,y] of parts){
    const options={points:[{x:left+Math.floor(x*scale),y:top+Math.floor(y*scale)}]};
    if(times.length%5===0)selectV3(f,options);
    const start=performance.now();
    selectV3(f,options);
    times.push(performance.now()-start);
  }
}
times.sort((a,b)=>a-b);
console.log({n:times.length,mean:times.reduce((a,b)=>a+b)/times.length,p95:times[47],
  below150:times.filter(t=>t<150).length,peakKiB:process.resourceUsage().maxRSS});
