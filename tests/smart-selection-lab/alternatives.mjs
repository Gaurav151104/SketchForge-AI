// Development-only probes. Superpixels use RGB in place of Lab. The tiny
// per-image neural classifier sees V2 pseudo-labels, never reference masks.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {photos,truthFor} from './photos.mjs';
import {metrics} from './metrics.mjs';
import {prepare} from '../../dist/smart-selection-engine.mjs';
import {selectV2} from '../../dist/smart-selection-v2.mjs';
import {selectV3} from '../../dist/smart-selection-v3.mjs';

function slic({data,width:w,height:h}){
  const s=8,n=w*h,centres=[],label=new Int32Array(n),dist=new Float32Array(n);
  for(let y=4;y<h;y+=s)for(let x=4;x<w;x+=s){
    const j=4*(y*w+x);
    centres.push([x,y,data[j],data[j+1],data[j+2]]);
  }
  for(let iter=0;iter<4;iter++){
    dist.fill(Infinity);
    centres.forEach(([cx,cy,r,g,b],id)=>{
      for(let y=Math.max(0,Math.floor(cy-s));y<Math.min(h,cy+s+1);y++)
        for(let x=Math.max(0,Math.floor(cx-s));x<Math.min(w,cx+s+1);x++){
          const i=y*w+x,j=4*i;
          const d=(data[j]-r)**2+(data[j+1]-g)**2+(data[j+2]-b)**2+
            (16/s)**2*((x-cx)**2+(y-cy)**2);
          if(d<dist[i]){dist[i]=d;label[i]=id;}
        }
    });
    const sums=centres.map(()=>[0,0,0,0,0,0]);
    for(let i=0;i<n;i++){
      const a=sums[label[i]];
      a[0]+=i%w;a[1]+=Math.floor(i/w);
      for(let k=0;k<3;k++)a[k+2]+=data[4*i+k];
      a[5]++;
    }
    sums.forEach((a,i)=>{if(a[5])centres[i]=a.slice(0,5).map(v=>v/a[5]);});
  }
  return mask=>{
    const votes=new Int32Array(centres.length);
    for(let i=0;i<n;i++)votes[label[i]]+=mask[i]?1:-1;
    return mask.map((v,i)=>votes[label[i]]>0?255:0);
  };
}

const totals={};
for(const [name,w,h,parts] of photos){
  const data=new Uint8ClampedArray(readFileSync(join(process.argv[2]||'.',name+'.rgba')));
  const f=prepare(data,w,h),vote=slic(f);
  for(const [part,x,y,...rings] of parts){
    const truth=truthFor(w,h,rings),options={points:[{x,y}]};
    const base=selectV2(f,options).mask;
    const proposals={V2:base,SLIC:vote(base),contour:selectV3(f,{...options,candidate:'contour'}).mask,
      graph:selectV3(f,{...options,candidate:'graph'}).mask,auto:selectV3(f,options).mask};
    const row={};
    for(const [key,m] of Object.entries(proposals)){
      const iou=metrics(m,truth,w,h)[0];
      totals[key]=(totals[key]||0)+iou/20;row[key]=iou.toFixed(3);
    }
    console.log(name,part,Object.values(row).join(' '));
  }
}
console.log(totals);
