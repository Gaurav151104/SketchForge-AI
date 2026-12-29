import { pattern, validatePreset } from './material-mapping-library.mjs';
import { feather } from './selection.mjs';

const clamp = x=>Math.max(0,Math.min(1,x));
const radians = a=>a*Math.PI/180;
function check(image) {
  const {width:w,height:h,data}=image;
  if (![w,h].every(v=>Number.isInteger(v)&&v>0&&v<=8192) || w*h>4000000 ||
      !(data instanceof Uint8ClampedArray) || data.length!==4*w*h) throw Error('Invalid RGBA image');
}
export function prepare(image) {
  check(image);
  const {width:w,height:h,data}=image;
  const lum=new Float32Array(w*h);
  for(let i=0,j=0;i<lum.length;i++,j+=4)
    lum[i]=(.2126*data[j]+.7152*data[j+1]+.0722*data[j+2])/255;
  return {image,lum};
}

// Map document coordinates into the texture plane. Positive angles turn
// the material clockwise on screen. Perspective approximates a tilted plane.
export function transform(p,w,h) {
  const a=radians(p.angle), c=Math.cos(a)*100/p.scale,s=Math.sin(a)*100/p.scale;
  return (x,y,out)=>{
    const z=1+p.perspective*.01*(y/h-.5);
    x=(x-w/2)/z;
    y=(y-h/2)/z;
    out[0]=x*c+y*s;
    out[1]=y*c-x*s;
    return out;
  };
}

export function tileIndex(x,n,mirror) {
  const period=mirror?2*n:n;
  const t=((x%period)+period)%period;
  return t<n?t:period-1-t;
}

// Overlap the last strip with the start in both axes. Interpolate
// premultiplied values so invisible RGB cannot bleed into a seam.
function axis(t,n,mirror,seam,out) {
  const band=mirror?0:Math.floor(n*seam/100);
  const length=n-band;
  const a=Math.floor(t), f=t-a;
  for(let j=0;j<2;j++) {
    const i=tileIndex(a+j,length,mirror), weight=j?f:1-f;
    const blend=band && i<band ? 1-i/band : 0;
    out[j*4]=i;
    out[j*4+1]=weight*(1-blend);
    out[j*4+2]=i+length;
    out[j*4+3]=weight*blend;
  }
}
export function sampler(texture,p) {
  check(texture);
  const {width,height,data}=texture;
  const xs=new Float64Array(8),ys=new Float64Array(8);
  return (u,v,out)=>{
    axis(u,width,p.tiling==='mirror',p.seam,xs);
    axis(v,height,p.tiling==='mirror',p.seam,ys);
    out.fill(0);
    for(let a=0;a<8;a+=2) for(let b=0;b<8;b+=2) {
      const weight=xs[a+1]*ys[b+1];
      if(!weight) continue;
      const j=4*(ys[b]*width+xs[a]), alpha=weight*data[j+3]/255;
      for(let k=0;k<3;k++) out[k]+=data[j+k]*alpha;
      out[3]+=alpha;
    }
    if(out[3]) for(let k=0;k<3;k++) out[k]/=out[3];
    return out;
  };
}

export function* renderSteps(cache,mask,recipe,texture=null,step=1) {
  const p=validatePreset(recipe), {image,lum}=cache;
  const {width:w,height:h,data}=image;
  if(!(mask instanceof Uint8Array)||mask.length!==w*h||![1,2,3].includes(step))
    throw Error('Invalid mask or sampling step');
  let sum=0,count=0;
  for(let i=0;i<mask.length;i++) {
    if(!mask[i]) continue;
    if(mask[i]!==255) throw Error('Expected a binary mask');
    if(data[4*i+3]) { sum+=lum[i]; count++; }
  }
  const pixels=data.slice();
  if(!count||!p.opacity) return pixels;
  yield;
  // Worker messages clone the mask. Compare actual bytes, not object identity.
  let same=cache.radius===p.feather && !!cache.previous;
  for(let i=0;same && i<mask.length;i++) if(mask[i]!==cache.previous[i]) same=false;
  if(!same) {
    cache.previous=mask.slice();
    cache.radius=p.feather;
    cache.weights=feather(cache.previous,w,h,p.feather);
  }
  const mean=sum/count, weights=cache.weights;
  const grain=pattern(p.id), sample=texture && sampler(texture,p);
  const coord=transform(p,w,h), uv=new Float64Array(2), tex=new Float64Array(4);
  const dye=p.color.slice(1).match(/../g).map(v=>parseInt(v,16));
  const lx=Math.cos(radians(p.lamp)),ly=Math.sin(radians(p.lamp));
  const gloss=1-p.rough/100, metal=p.metal/100;
  const at=(i,j)=>mask[j]&&data[j*4+3]?lum[j]:lum[i];
  for(let y=0;y<h;y+=step) {
    if(y%(step*4)===0) yield;
    for(let x=0;x<w;x+=step) {
      // Shade one visible representative per preview block. Composite only
      // inside the original mask, including at sub-block edges and holes.
      if(step===1&&!mask[y*w+x]) continue;
      let i=-1;
      for(let b=y;b<Math.min(h,y+step)&&i<0;b++) for(let a=x;a<Math.min(w,x+step);a++) {
        const q=b*w+a;
        if(mask[q]&&data[4*q+3]) {i=q;break;}
      }
      if(i<0) continue;
      const col=i%w,row=Math.floor(i/w), l=lum[i];
      const dx=at(i,col>=3?i-3:i)-at(i,col+3<w?i+3:i);
      const dy=at(i,i-3*w)-at(i,i+3*w);
      const edge=Math.min(1,Math.abs(dx)+Math.abs(dy));
      const nx=dx*1.6,ny=dy*1.6, nz=1/Math.sqrt(1+nx*nx+ny*ny);
      const facing=(nx*lx+ny*ly)*nz;
      coord(col,row,uv);
      const u=uv[0]+p.seed*13,v=uv[1]-p.seed*7;
      const detail=grain(u,v)*p.strength*.01*(1-.65*edge);
      if(sample) sample(uv[0],uv[1],tex);
      const blend=sample?tex[3]:1;
      if(!blend) continue;
      const shade=Math.max(.04,1+(l-mean)*p.shadow*.01/(mean+.13));
      const band=(row/h-.5)*ly+(col/w-.5)*lx+facing*.6;
      const sheen=Math.exp(-((band-.14)**2)*(5+85*gloss));
      const env=p.id==='chrome' ? .33*Math.tanh(28*(band+.05))+.26*Math.cos(11*band) : .1*Math.cos(9*band);
      const rim=p.id==='velvet'?50*(1-nz)+12*Math.sin(5*band):0;
      const shine=p.reflect*.01*(sheen*(10+87*gloss*gloss)+rim);
      const keep=clamp((l-.72)/.28)*clamp((l-mean)*4);
      const diffuse=(1+detail+.17*facing+metal*env)*shade;
      for(let b=y;b<Math.min(h,y+step);b++) for(let a=x;a<Math.min(w,x+step);a++) {
        const q=b*w+a,j=q*4;
        if(!mask[q]||!data[j+3]) continue;
        const mix=blend*p.opacity*.01*weights[q]/255;
        for(let k=0;k<3;k++) {
          const base=sample ? tex[k]*dye[k]/255 : dye[k];
          const tone=base*diffuse+shine*(1-metal*.55+metal*.55*base/255);
          const target=tone+(255-tone)*keep;
          pixels[j+k]=data[j+k]+(255*clamp(target/255)-data[j+k])*mix;
        }
      }
    }
  }
  return pixels;
}
export function render(...args) {
  const iterator=renderSteps(...args);
  let result;
  do result=iterator.next(); while(!result.done);
  return result.value;
}
