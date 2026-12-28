import { stable } from './smart-selection-stability.mjs';
// Seeded immersion on a four-connected pixel graph. No gallery coordinates,
// class priors, or reference masks are available to this module.
import { selectSteps as classic } from './smart-selection-engine.mjs';

function chromaAt(data,p) {
  const k=p*4;
  return Math.max(data[k],data[k+1],data[k+2])-Math.min(data[k],data[k+1],data[k+2]);
}

function sameAsCorner(data,i) {
  return data[4*i]===data[0] && data[4*i+1]===data[1] && data[4*i+2]===data[2];
}

const maxLevel = sensitivity => Math.round(5+.54*sensitivity);
const cache = new WeakMap();
function* workspace(f) {
  if (cache.has(f)) return cache.get(f);
  const { width:w, height:h, data, light } = f, n=w*h;
  const edge = new Uint8Array(n);
  for (let i=0;i<n;i++) {
    if (!(i & 16383)) yield;
    const x=i%w, left=x ? i-1:i, right=x<w-1 ? i+1:i;
    const up=i>=w ? i-w:i, down=i+w<n ? i+w:i;
    const dx=light[right]-light[left], dy=light[down]-light[up];
    // Opponent channels protect isoluminant seams.
    const u=data[4*right]-data[4*left]-dx, v=data[4*right+2]-data[4*left+2]-dx;
    const a=data[4*down]-data[4*up]-dy, b=data[4*down+2]-data[4*up+2]-dy;
    edge[i]=Math.min(255,Math.round(Math.sqrt(dx*dx+dy*dy+.24*(u*u+v*v+a*a+b*b))));
  }
  const result={edge};
  cache.set(f,result);
  return result;
}

function* basin(f, edge, seed, sensitivity, queue, links, seen, bounded) {
  const { width:w, data, texture }=f, n=edge.length;
  const buckets=new Int32Array(256).fill(-1);
  const max=maxLevel(sensitivity);
  const saturated=chromaAt(data,seed)>45;
  let count=0, limit=0, previous=0;
  const background=[w-1,n-w,n-1].every(i=>data[4*i+3] && sameAsCorner(data,i)) &&
    data[3] && Math.abs(f.light[seed]-f.light[0])>4 && !texture[0];
  // Vertex costs make the first visit optimal. A node reached at level l
  // can only reach neighbours at max(l, their barrier height).
  function visit(i,level) {
    if (seen[i] || !data[i*4+3]) return;
    seen[i]=1;
    // A smooth highlight can pass through the backdrop colour. Keep it
    // when both sides of the pixel continue a ramp along the same axis.
    if (background && sameAsCorner(data,i)) {
      const ramp=(i%w<w-1 && f.horizontal[i] && f.horizontal[i+1]) ||
        (f.vertical[i] && f.vertical[i+w]);
      if (edge[i]<3 || !ramp) return;
    }
    const bucket=Math.max(level,edge[i]);
    if (bucket>max+18) return;
    links[i]=buckets[bucket];
    buckets[bucket]=i;
  }
  buckets[0]=seed;
  links[seed]=-1;
  seen[seed]=1;
  flood: for (let level=0;level<=max+18;level++) {
    const before=count;
    if (level>max && count>=128) break;
    // Allow more growth in ribbed, saturated material. Ignore jumps
    // until the preceding growth curve has started to flatten.
    const jump=(saturated && before>4000 ? 4 : 2)+.02*sensitivity;
    const gradual=(saturated ? 1.26 : 1.10)+.001*sensitivity;
    const ceiling=before>8000 && previous>before*.86 ? before*gradual :
      previous>before*.67 ? before*jump : n;
    while (buckets[level]>=0) {
      if (!(count&8191)) yield;
      const i=buckets[level];
      buckets[level]=links[i];
      queue[count++]=i;
      // Auto already rejects this size. Never truncate the explicit edge mode.
      if(bounded && count>n*.32) return {count,limit:level,background};
      // Stop before a saddle opens onto a much larger neighbouring region.
      if (level>=(background ? 9 : 8) && before>=210 && count>ceiling) {
        count=before;
        break flood;
      }
      if (i%w) visit(i-1,level);
      if (i%w<w-1) visit(i+1,level);
      if (i>=w) visit(i-w,level);
      if (i+w<n) visit(i+w,level);
    }
    previous=before; limit=level;
  }
  return {count,limit,background};
}

export function* selectV2Steps(f,{points,sensitivity=50,offset=0,candidate='auto'}) {
  const {width:w,height:h,data,texture,light}=f,n=w*h;
  if (!Number.isInteger(offset) || Math.abs(offset)>4) throw new RangeError('Offset must be -4 to 4 pixels.');
  if (!['auto','edge','classic'].includes(candidate)) throw new RangeError('Unknown candidate.');
  if (!Number.isFinite(sensitivity)||sensitivity<0||sensitivity>100) throw new RangeError('Sensitivity must be 0–100.');
  if (!Array.isArray(points)||!points.length||points.length>16) throw new RangeError('Use 1–16 points.');
  const seeds=new Map();
  for (const {x,y,negative=false} of points) {
    if (!Number.isInteger(x)||!Number.isInteger(y)||x<0||x>=w||y<0||y>=h) throw new RangeError('Point outside image.');
    if (!data[4*(y*w+x)+3]) throw Error('Choose a visible pixel.');
    seeds.set(y*w+x,negative);
  }
  const pos=[],neg=[];
  for (const [p,negative] of seeds) (negative ? neg:pos).push(p);
  if (!pos.length) throw Error('Keep at least one positive point.');
  if (candidate==='classic' && !offset) return yield* classic(f,{points,sensitivity});
  const {edge}=yield* workspace(f);
  const queue=new Int32Array(n),links=new Int32Array(n),seen=new Uint8Array(n);
  const mask=new Uint8Array(n);
  const methods=[];
  let first=n,last=-1;
  const steps=[-1,1,-w,w];
  const valid=(p,d)=>d===0 ? p%w>0 : d===1 ? p%w<w-1 : d===2 ? p>=w : p+w<n;
  for (const p of pos) {
    seen.fill(0);
    let {count,limit,background}=yield* basin(f,edge,p,sensitivity,queue,links,seen,candidate==='auto');
    const chroma=chromaAt(data,p);
    let noise=0,samples=0;
    for(let j=-8;j<=8;j++)for(let i=-8;i<=8;i++){
      if (p%w+i<0||p%w+i>=w||p+j*w<0||p+j*w>=n) continue;
      noise+=Math.min(20,texture[p+i+j*w]);samples++;
    }
    noise/=samples;
    const spill=count>n*.32 || (limit>maxLevel(sensitivity) && count>n*.06);
    const narrow=chroma>45 && (count<2500 || (limit<maxLevel(sensitivity)*.75 && count<n*.02));
    const grain=noise>11 && chroma<35;
    const uncertain=count<220 || spill || narrow || grain;
    // A tiny basin on repeated grain may describe an individual rib.
    // Keep the original queue if the alternative has no stable boundary.
    const retry=!uncertain && ((noise>3 && count<n*.005 && limit<maxLevel(sensitivity)) ||
      neg.some(i=>seen[i]));
    let proposal;
    if(candidate==='auto' && (uncertain || retry) && n>=16384) {
      const prior=retry && queue.slice(0,count);
      proposal=yield* stable(f,edge,p,sensitivity,queue,links,seen,new Set(neg));
      if(proposal) ({count,limit}=proposal);
      else if(prior) queue.set(prior);
    }
    if (candidate==='classic' || (candidate==='auto' && uncertain && !proposal)) {
      if (points.length===1 && offset===0) {
        const result=yield* classic(f,{points,sensitivity});
        return {...result,methods:['V1']};
      }
      const v1=yield* classic(f,{points:[{x:p%w,y:Math.floor(p/w)}],sensitivity});
      for(let i=0;i<n;i++) {
        if (!(i&16383)) yield;
        if (v1.mask[i]) mask[i]=255;
      }
      methods.push('V1');
      continue;
    }
    methods.push((proposal?.method ?? 'Edge')+' '+limit);
    for(let i=0;i<count;i++) {
      if (!(i&16383)) yield;
      const j=queue[i];
      first=Math.min(j,first);
      last=Math.max(j,last);
      mask[j]=255;
    }
    // Snap the inside contour to the nearest gradient crest, one layer only.
    for(let i=0;i<count;i++) {
      if (!(i&8191)) yield;
      const a=queue[i];
      for(let d=0;d<4;d++) {
        const b=a+steps[d];
        if (!valid(a,d)||mask[b]||!data[4*b+3]||!valid(b,d)) continue;
        const c=b+steps[d];
        if (background && sameAsCorner(data,b)) continue;
        if (edge[b]>=edge[c] && Math.abs(light[b]-light[a])<=Math.abs(light[b]-light[c])) mask[b]=255;
      }
    }
  }
  // Bridge enclosed texture speckles with similar material on both axes.
  // No global hole fill. Long gaps, high contrast and alpha are protected.
  seen.set(mask);
  for (let i=Math.max(w,first-w);i<Math.min(n-w,last+w+1);i++) {
    if (!(i&16383)) yield;
    if (seen[i] || data[4*i+3]!==255 || i%w===0 || i%w===w-1) continue;
    if (!(seen[i-1]||seen[i+1]||seen[i-w]||seen[i+w])) continue;
    let total=0, delta=0;
    for(let d=0;d<4;d++) {
      let j=i;
      for(let t=0;t<8 && valid(j,d);t++) {
        j+=steps[d];
        if (seen[j]) {
          total++;
          delta+=Math.abs(light[j]-light[i]);
          break;
        }
      }
    }
    if (total===4 && delta<180 && edge[i]>0) mask[i]=255;
  }
  for (let pass=0;pass<Math.abs(offset);pass++) {
    seen.set(mask);
    for(let i=0;i<n;i++) {
      if (!(i&16383)) yield;
      if (!!seen[i] === (offset>0)||!data[4*i+3]) continue;
      for(let d=0;d<4;d++) if(valid(i,d)&&seen[i+steps[d]]!==seen[i]) {
        mask[i]=offset>0 ? 255:0;
        break;
      }
    }
  }
  for (const p of pos) mask[p]=255;
  if (neg.some(p=>mask[p])) {
    seen.fill(0);
    let tail=0;
    for(const p of [...neg,...pos]) if(mask[p]) {
      queue[tail++]=p;
      seen[p]=seeds.get(p) ? 2:1;
    }
    for(let i=0;i<tail;i++) {
      if (!(i&8191)) yield;
      const a=queue[i];
      if(seen[a]===2) mask[a]=0;
      for(let d=0;d<4;d++) {
        const b=a+steps[d];
        if(valid(a,d)&&mask[b]&&!seen[b]) {
          seen[b]=seen[a];
          queue[tail++]=b;
        }
      }
    }
  }
  // Reconstruction drops detached islands after erosion or exclusion.
  seen.fill(0);
  let selected=0, components=0, weak=0, rim=0, border=false;
  for(const p of pos) {
    if (seen[p]) continue;
    components++;
    seen[p]=255;
    queue[0]=p;
    let tail=1;
    for(let i=0;i<tail;i++) {
      if (!(i&8191)) yield;
      const a=queue[i];
      for(let d=0;d<4;d++) {
        if(!valid(a,d)){border=true; continue;}
        const b=a+steps[d];
        if (!mask[b]) {
          rim++;
          if(Math.max(edge[a],edge[b])<8) weak++;
        } else if(!seen[b]) {
          seen[b]=255;
          queue[tail++]=b;
        }
      }
    }
    selected+=tail;
  }
  const warnings=[];
  if (selected>.65*n) warnings.push('Over 65% selected. Check for background spill.');
  if (border) warnings.push('Touches the image edge.');
  if (selected<32) warnings.push('Tiny region. Try higher sensitivity.');
  if (rim && weak>.45*rim) warnings.push('Low contrast. Inspect the outline.');
  if (components>1) warnings.push(components+' separate regions. Check the gaps.');
  return {mask:seen,selected,components,warnings,methods};
}

export function prepareV2(f) {
  const iterator=workspace(f);
  while (!iterator.next().done) { /* cache the derived channel */ }
  return f;
}

export function selectV2(f,options) {
  const iterator=selectV2Steps(f,options);
  let step;
  do step=iterator.next(); while(!step.done);
  return step.value;
}
