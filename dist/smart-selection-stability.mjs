// Seeded stable regions. Estimate mean and local contrast over a small
// window so that adjacent texture cycles can belong to the same surface.
const cached = new WeakMap();
function* coarse(f) {
  if(cached.has(f)) return cached.get(f);
  const {width:w,height:h,light,data}=f, n=w*h;
  const r=Math.max(2,Math.min(7,Math.round(Math.min(w,h)/100)));
  const sum=new Int32Array(n), grain=new Int32Array(n);
  const mean=new Uint8Array(n), contrast=new Uint8Array(n);
  for(let y=0;y<h;y++){
    if(!(y%8)) yield;
    let a=0,b=0;
    for(let x=-r;x<w;x++){
      const i=y*w+x;
      if(x+r<w){a+=light[i+r];b+=light[i+r]**2;}
      if(x>r){a-=light[i-r-1];b-=light[i-r-1]**2;}
      if(x>=0){sum[i]=a;grain[i]=b;}
    }
  }
  for(let x=0;x<w;x++){
    if(!(x%16)) yield;
    let a=0,b=0;
    const cols=1+Math.min(r,x)+Math.min(r,w-1-x);
    for(let y=-r;y<h;y++){
      const i=y*w+x;
      if(y+r<h){a+=sum[i+r*w];b+=grain[i+r*w];}
      if(y>r){a-=sum[i-(r+1)*w];b-=grain[i-(r+1)*w];}
      if(y<0) continue;
      const area=cols*(1+Math.min(r,y)+Math.min(r,h-1-y));
      mean[i]=Math.round(a/area);
      contrast[i]=Math.round(Math.sqrt(Math.max(0,b/area-(a/area)**2)));
    }
  }
  const edge=new Uint8Array(n);
  const delta=(a,b)=>Math.abs(mean[a]-mean[b])+1.5*Math.abs(contrast[a]-contrast[b]);
  for(let i=0;i<n;i++){
    if(!(i&8191)) yield;
    const x=i%w;
    const dx=delta(x>=r?i-r:i,x+r<w?i+r:i);
    const dy=delta(i>=w*r?i-w*r:i,i+w*r<n?i+w*r:i);
    edge[i]=data[4*i+3]?Math.min(255,Math.round(Math.sqrt(dx*dx+dy*dy))):255;
  }
  cached.set(f,edge);
  return edge;
}

// Find the last stable contour before a saddle connects a new region.
// Queue prefixes represent complete lower level sets. Reject truncation,
// border floods, and growth through an explicit exclusion.
function* sweep(f,edge,seed,sensitivity,queue,links,seen,negative) {
  const {width:w,data}=f,n=edge.length;
  const buckets=new Int32Array(256).fill(-1);
  const max=Math.min(254,Math.round(16+sensitivity*1.6));
  const cap=Math.floor(n*.55);
  const min=Math.max(48,Math.floor(n*.0006));
  const sizes=new Int32Array(256);
  seen.fill(0);
  let count=0,borders=0,best=null,blocked=false;
  function offer(i,level){
    if(seen[i] || !data[i*4+3]) return;
    seen[i]=1;
    const b=Math.max(level,edge[i]);
    links[i]=buckets[b];
    buckets[b]=i;
  }
  buckets[0]=seed;
  seen[seed]=1;
  links[seed]=-1;
  for(let level=0;level<=max;level++){
    const before=count;
    while(buckets[level]>=0){
      if(!(count&8191)) yield;
      const i=buckets[level];
      buckets[level]=links[i];
      if(negative.has(i)){blocked=true;break;}
      queue[count++]=i;
      if(count>=cap || (before>=min && level>=2 && sizes[Math.floor(level*.65)]>before*.65 && count>=before*4)) break;
      const x=i%w;
      if(!x||x===w-1||i<w||i>=n-w) borders++;
      if(x) offer(i-1,level);
      if(x<w-1) offer(i+1,level);
      if(i>=w) offer(i-w,level);
      if(i+w<n) offer(i+w,level);
    }
    sizes[level]=count;
    if(before>=min && level>=2){
      const past=sizes[Math.floor(level*.65)];
      const stable=past/before;
      const gain=blocked?5:count/before;
      const score=stable*stable*Math.min(3,gain-1)*Math.min(1,before/(min*3));
      if(stable>.65 && gain>1.35 && score>(best?.score??.32))
        best={count:before,limit:level-1,score};
    }
    // At fourfold growth the score has saturated. Do not include a
    // partial level in any subsequent prefix.
    if(best?.score>=1.25 || (before>=min && level>=2 &&
      sizes[Math.floor(level*.65)]>before*.65 && count>=before*4)) break;
    if(count>=cap || blocked || borders>Math.min(w,f.height)*.5) break;
  }
  return best;
}

export function* stable(f,edge,seed,sensitivity,queue,links,seen,negative) {
  const fine=yield* sweep(f,edge,seed,sensitivity,queue,links,seen,negative);
  if(fine) return {...fine,method:'Stable'};
  const smooth=yield* coarse(f);
  const wide=yield* sweep(f,smooth,seed,sensitivity,queue,links,seen,negative);
  if(wide) return {...wide,method:'Smooth'};
}
