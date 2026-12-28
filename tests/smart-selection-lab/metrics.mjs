
const w=1200, h=800, n=w*h;
export const at = v => Math.floor(v*w/768);
export function polygon(rings) {
  const mask = new Uint8Array(n);
  for (const ring of rings) {
    for (let y=0; y<h; y++) {
      const py = (y+.5)*512/h;
      const cross = [];
      for (let i=0,j=ring.length-2; i<ring.length; j=i,i+=2) {
        const a = ring[i+1], b = ring[j+1];
        if ((a>py) !== (b>py)) cross.push((ring[i]+(py-a)*(ring[j]-ring[i])/(b-a))*w/768);
      }
      cross.sort((a,b) => a-b);
      for (let i=0; i<cross.length; i+=2)
        for (let x=Math.ceil(cross[i]-.5); x+.5<cross[i+1]; x++) mask[y*w+x] ^= 255;
    }
  }
  return mask;
}

export function boundary(m, width=w, height=h) {
  const w=width,h=height,n=w*h;
  const edge = [], near = new Uint8Array(n);
  for (let i=0; i<n; i++) {
    if (!m[i]) continue;
    const x=i%w, y=Math.floor(i/w);
    if (x && x<w-1 && m[i-1] && m[i+1] && m[i-w] && m[i+w]) continue;
    edge.push(i);
    for (let dy=-3; dy<=3; dy++) for (let dx=-3; dx<=3; dx++) {
      if (dx*dx+dy*dy<=9 && x+dx>=0 && x+dx<w && y+dy>=0 && y+dy<h) near[i+dy*w+dx]=1;
    }
  }
  return { edge, near };
}

export function metrics(mask, truth, width=w, height=h) {
  const n=width*height;
  if(mask.length!==n || truth.length!==n) throw Error('Metric dimension mismatch');
  let tp=0, fp=0, fn=0;
  for (let i=0; i<n; i++) {
    if (mask[i]) truth[i] ? tp++ : fp++;
    else if (truth[i]) fn++;
  }
  const a = boundary(mask,width,height), b = boundary(truth,width,height);
  const match = (x,y) => x.edge.filter(p => y.near[p]).length / (x.edge.length || 1);
  const p=match(a,b), r=match(b,a);
  return [tp/(tp+fp+fn), 2*p*r/(p+r || 1), fp/(tp+fp || 1)];
}

export function synthetic(kind) {
  const data = new Uint8ClampedArray(n*4), truth = new Uint8Array(n);
  for (let i=0; i<n; i++) {
    const x=i%w, y=Math.floor(i/w);
    const inside = (x-600)**2/360**2 + (y-400)**2/240**2 < 1;
    truth[i] = inside ? 255 : 0;
    const tone = [
      inside ? 172 : 194,
      inside ? 245 : 255,
      inside ? 16 : 7,
      inside ? 80+x*.11 : 225,
      inside ? 110+120*Math.exp(-((x-750)**2)/800) : 210,
      inside ? 130+38*Math.sin(x*.9)*Math.cos(y*.65) : 190,
      inside ? 92 : (x-600)**2/362**2 + (y-400)**2/242**2 < 1 ? 35 : 92,
      inside ? 160 : 160,
    ][kind];
    data[4*i]=data[4*i+1]=data[4*i+2]=tone;
    data[4*i+3]=255;
  }
  return { data, truth };
}
