import { localFit } from './smart-selection-fit.mjs';
import { selectV2Steps } from './smart-selection-v2.mjs';

// A pixel graph with costs on links, not vertices. A one-pixel line can
// have strong edges on both sides without becoming expensive along its axis.
const planes = new WeakMap();
function* graph(f) {
  if (planes.has(f)) return planes.get(f);
  const {width:w,height:h,data,texture,horizontal,vertical}=f,n=w*h;
  const right=new Uint8Array(n),down=new Uint8Array(n);
  function cost(i,j,d,wide,raw) {
    if(!data[4*i+3] || !data[4*j+3]) return 255;
    const a=4*(wide?i-d:i),b=4*(wide?j+d:j);
    const span=(Math.abs(data[a]-data[b])+Math.abs(data[a+1]-data[b+1])+
      Math.abs(data[a+2]-data[b+2]))/3;
    const grain=Math.min(texture[i],texture[j],32);
    return Math.min(254,Math.round((raw*.72+span*.28)/(1+grain*.025)));
  }
  for(let i=0;i<n;i++){
    if(!(i&8191)) yield;
    const x=i%w;
    right[i]=x===w-1?255:cost(i,i+1,1,x>0&&x<w-2,horizontal[i+1]);
    down[i]=i>=n-w?255:cost(i,i+w,w,i>=w&&i<n-2*w,vertical[i+w]);
  }
  const result={right,down};
  planes.set(f,result);
  return result;
}

// Each boundary link contributes to the region score. Penalize frame
// contact, very small fragments, and ragged or poorly supported contours.
function quality(count,rim,support,frame,n,bias) {
  if(!count || !rim) return 0;
  const scale=Math.min(1,Math.sqrt(count/Math.max(36,n*.002)));
  const compact=Math.min(1,6*Math.sqrt(count)/rim);
  return support/rim*(.28+.72*compact)*scale*(1-frame/rim)*
    Math.max(.05,1-count/n)*Math.pow(count/n,bias);
}
const strength=v=>Math.min(1,Math.sqrt(v/55));

function* grow(f,g,pos,neg,sensitivity) {
  const {width:w,height:h}=f,n=w*h;
  const {right,down}=g;
  const order=new Int32Array(n),next=new Int32Array(n),prev=new Int32Array(n);
  const heads=new Int32Array(255).fill(-1);
  const price=new Uint8Array(n).fill(255),inside=new Uint8Array(n);
  const ceiling=Math.round(18+sensitivity*1.4),bias=(sensitivity-50)*.002;
  let rim=0,support=0,frame=0,size=0,best=0,score=0;
  function offer(q,v) {
    const old=price[q];
    if(v>=old || v>ceiling) return;
    if(old!==255){
      if(prev[q]<0) heads[old]=next[q]; else next[prev[q]]=next[q];
      if(next[q]>=0) prev[next[q]]=prev[q];
    }
    prev[q]=-1; next[q]=heads[v];
    if(next[q]>=0) prev[next[q]]=q;
    heads[v]=q;price[q]=v;
  }
  function link(q,c,level) {
    if(q<0){rim++;frame++;return;}
    const s=inside[q]?-1:1;
    rim+=s;support+=s*strength(c);
    if(s>0) offer(q,Math.max(c,level));
  }
  for(const p of pos) offer(p,0);
  levels: for(let l=0;l<=ceiling;l++){
    if(heads[l]<0) continue;
    while(heads[l]>=0){
      const i=heads[l];
      if(neg.has(i)||size>n*.55) break levels;
      heads[l]=next[i];
      if(heads[l]>=0) prev[heads[l]]=-1;
      order[size++]=i;inside[i]=1;
      if(!(size&4095)) yield;
      const x=i%w;
      link(x?i-1:-1,right[i-1],l);
      link(x<w-1?i+1:-1,right[i],l);
      link(i>=w?i-w:-1,down[i-w],l);
      link(i<n-w?i+w:-1,down[i],l);
    }
    const q=quality(size,rim,support,frame,n,bias);
    if(q>score){score=q;best=size;}
  }
  inside.fill(0);
  for(let i=0;i<best;i++) inside[order[i]]=255;
  return {mask:inside,score,size:best};
}

function* rate(mask,w,g,sensitivity) {
  const n=mask.length;
  let size=0,rim=0,frame=0,support=0;
  function side(j,c){
    if(j<0){rim++;frame++;}
    else if(!mask[j]){rim++;support+=strength(c);}
  }
  for(let i=0;i<n;i++){
    if(!(i&16383)) yield;
    if(!mask[i]) continue;
    size++;
    const x=i%w;
    side(x?i-1:-1,g.right[i-1]);side(x<w-1?i+1:-1,g.right[i]);
    side(i>=w?i-w:-1,g.down[i-w]);side(i<n-w?i+w:-1,g.down[i]);
  }
  return quality(size,rim,support,frame,n,(sensitivity-50)*.002);
}

// Local graph energy descent. Change only perimeter pixels. Matching
// neighbours attract strongly across faint links and weakly at sharp edges.
function* refine(f,g,mask,pins,offset) {
  const {width:w,data}=f,n=mask.length,out=mask.slice();
  for(let pass=0;pass<=Math.abs(offset);pass++){
    if(pass) mask=out.slice();
    for(let i=0;i<n;i++){
      if(!(i&8191)) yield;
      if(!data[4*i+3] || pins.has(i)) continue;
      const x=i%w;
      let yes=0,no=0,touch=false;
      function vote(j,c){
        if(mask[j]!==mask[i]) touch=true;
        const weight=1/(1+c*c/144);
        if(mask[j]) yes+=weight; else no+=weight;
      }
      if(x)vote(i-1,g.right[i-1]);
      if(x<w-1)vote(i+1,g.right[i]);
      if(i>=w)vote(i-w,g.down[i-w]);
      if(i<n-w)vote(i+w,g.down[i]);
      if(!touch)continue;
      if(pass)out[i]=offset>0?255:0;
      else if(yes>2*no+.25)out[i]=255;
      else if(no>2*yes+.25)out[i]=0;
    }
  }
  return out;
}

export function* selectV3Steps(f,options) {
  const {points,sensitivity=50,offset=0,candidate='smart'}=options;
  if(!['smart','graph','contour'].includes(candidate)) throw Error('Unknown V3 candidate');
  // V2 validates every prompt and supplies the conservative proposal.
  if(!Number.isInteger(offset)||Math.abs(offset)>4)throw RangeError('Invalid offset');
  const base=yield* selectV2Steps(f,{points,sensitivity});
  const {width:w,height:h}=f,n=w*h;
  const pins=new Map(points.map(({x,y,negative})=>[y*w+x,!!negative]));
  const pos=[],neg=new Set();
  for(const [i,negative] of pins) if(negative)neg.add(i);else pos.push(i);
  const g=yield* graph(f);
  const proposal=yield* grow(f,g,pos,neg,sensitivity);
  const original=yield* rate(base.mask,w,g,sensitivity);
  // A sharper external outline often encloses multiple parts. Avoid
  // replacing a substantial inner component with its whole container.
  const enlarged=base.selected>n*.01 && proposal.size>1.6*base.selected;
  const useGraph=proposal.score>0 && (candidate==='graph'||(!enlarged && proposal.score>original*1.12));
  const chosen=useGraph?proposal.mask:base.mask;
  const fitted=candidate==='smart'?yield* localFit(f,chosen):chosen;
  const mask=yield* refine(f,g,fitted,pins,offset);
  const result=new Uint8Array(n),queue=new Int32Array(n);
  let selected=0,components=0;
  for(const [i,negative] of pins)mask[i]=negative?0:255;
  function add(i){
    if(mask[i]&&!result[i]){result[i]=255;queue[selected++]=i;}
  }
  for(const p of pos){
    if(result[p]) continue;
    components++;
    const start=selected;
    add(p);
    for(let j=start;j<selected;j++){
      if(!(j&8191))yield;
      const i=queue[j];
      if(i%w)add(i-1);
      if(i%w<w-1)add(i+1);
      if(i>=w)add(i-w);
      if(i<n-w)add(i+w);
    }
  }
  const score=useGraph?proposal.score:original;
  const warnings=useGraph?[]:base.warnings.slice();
  if(selected<24||selected>n*.6)warnings.push('Check region size.');
  const disagree=proposal.size>0 && Math.max(base.selected,proposal.size)>2*Math.min(base.selected,proposal.size);
  if(disagree) warnings.push('Candidates disagree on area.');
  const confidence=score<.25||warnings.length?'Low':score<.55?'Moderate':'Strong';
  if(confidence==='Low') warnings.push('Inspect the boundary. Add a point or exclude spill.');
  return {mask:result,selected,components,methods:[useGraph?'Graph':'V2',...(candidate==='smart'?['Local fit']:[])],confidence,warnings};
}
export function selectV3(f,options){
  const steps=selectV3Steps(f,options);
  let r;
  do r=steps.next();while(!r.done);
  return r.value;
}
