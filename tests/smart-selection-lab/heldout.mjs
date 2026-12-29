// Frozen before selecting V2 parameters. Original procedural product-detail
// crops, not photos. Each entry specifies a different visible part and click.
// Coordinates are relative to the centre, in 600 x 400 design units.
const oval = (x,y,a,b) => (x/a)**2+(y/b)**2 < 1;
const box = (x,y,a,b,r=0) => {
  const dx=Math.max(0,Math.abs(x)-a+r), dy=Math.max(0,Math.abs(y)-b+r);
  return r ? dx*dx+dy*dy<r*r : !dx && !dy;
};
const cases = {
  sneaker: [
    ['lace',0,0,(x,y)=>Math.abs(x)<185 && Math.abs(y-20*Math.sin(x/60))<5],
    ['eyelet',32,0,(x,y)=>oval(x,y,43,39)&&!oval(x,y,23,20)],
    ['sole',0,55,(x,y)=>oval(x,y-25,240,58)&&y>25-30*Math.cos(x/85)],
    ['heel patch',0,0,(x,y)=>box(x+.3*y,y,78,101,36)&&x<48+y*y/300],
  ],
  car: [
    ['wheel rim',0,108,(x,y)=>oval(x,y,135,135)&&!oval(x,y,87,87)],
    ['side glass',0,0,(x,y)=>Math.abs(y)<65 && Math.abs(x)<158+.7*y && x> -140-y*.5],
    ['handle',0,0,(x,y)=>box(x,y,124,19,18)],
    ['headlamp',0,0,(x,y)=>oval(x,y+x*.2,150,48)&&y>-37],
  ],
  bag: [
    ['strap',0,-98,(x,y)=>y<53&&oval(x,y,132,113)&&!oval(x,y,110,85)],
    ['pocket',0,12,(x,y)=>box(x,y,140,105,35)&&y> -86],
    ['zip tab',0,33,(x,y)=>box(x-.25*y,y,24,65,12)&&!oval(x+9,y+35,9,14)],
    ['buckle',0,0,(x,y)=>box(x,y,104,58,14)&&!box(Math.abs(x)-48,y,38,42,7)],
  ],
  headphones: [
    ['cup pad',103,0,(x,y)=>oval(x,y,130,157)&&!oval(x,y,76,94)],
    ['fork',0,93,(x,y)=>y> -64&&oval(x,y,99,105)&&!oval(x,y,82,81)],
    ['cable',0,0,(x,y)=>Math.abs(y-55*Math.sin(x/65))<3.2],
    ['slider',0,0,(x,y)=>box(x+y*.27,y,32,105,6)],
  ],
  furniture: [
    ['backrest',0,0,(x,y)=>box(x,y,176+.08*y,104,48)],
    ['armrest',0,0,(x,y)=>box(x,y-x*.3,191,27,25)],
    ['leg',0,0,(x,y)=>Math.abs(x-y*.19)<23-y/20&&Math.abs(y)<165],
    ['seat seam',0,0,(x,y)=>Math.abs(y-x*x/750)<4&&Math.abs(x)<212],
  ],
  electronics: [
    ['monitor bezel',0,119,(x,y)=>box(x,y,202,129,13)&&!box(x,y,190,108,5)],
    ['keycap',0,0,(x,y)=>box(x,y,53,48,9)],
    ['camera lens',0,0,(x,y)=>oval(x,y,89,89)],
    ['vent',0,0,(x,y)=>box(x,y,128,49,12)&&!(Math.abs(x)<109&&Math.abs(y)<35&&Math.abs(x%24)>12)],
  ],
  watch: [
    ['dial',0,0,(x,y)=>oval(x,y,141,141)],
    ['minute hand',0,0,(x,y)=>Math.abs(x-y*.58)<5&&y>-132&&y<33],
    ['band',0,0,(x,y)=>box(x,y,71,170,30)&&!oval(x,y-89,9,11)&&!oval(x,y-130,9,11)],
    ['crown',0,0,(x,y)=>box(x,y,29,43,8)],
  ],
  household: [
    ['mug handle',83,0,(x,y)=>x>0&&oval(x,y,96,89)&&!oval(x,y,68,65)],
    ['kettle lid',0,0,(x,y)=>oval(x,y,142,52)],
    ['lamp shade',0,0,(x,y)=>Math.abs(x)<125+y*.45&&Math.abs(y)<103],
    ['switch',0,0,(x,y)=>box(x,y,53,82,13)],
  ],
};

export function* heldout() {
  const w=1200,h=800;
  let index=0;
  for (const [category,parts] of Object.entries(cases)) {
    for (const [part,cx,cy,contains] of parts) {
      const id=index++, style=(id*5+Math.floor(id/8))%8;
      const truth=new Uint8Array(w*h), data=new Uint8ClampedArray(w*h*4);
      for (let i=0;i<truth.length;i++) {
        const x=(i%w-600)/2, y=(Math.floor(i/w)-400)/2;
        const inside=contains(x,y);
        if (inside) truth[i]=255;
        const surround=box(x+25,y,252,178,42);
        const t=x+.32*y, wave=Math.sin(.55*t), grain=Math.cos(.62*y)*wave;
        const shine=112*Math.exp(-(((t-21)/19)**2));
        const base=[16,243,122,87,162,64,133,109][style];
        const wall=[7,254,134,169,206,82,151,141][style];
        // Confusable neighbours, highlight, ribbing, fading seam, shadow, speckle.
        const tone=inside ? base+[x/50,y/36,3*wave,shine,36*grain,15*Math.sin(t/75),t*.26,22*wave][style]
          : surround ? wall+4*Math.sin(y/80)+(style===7 ? 18*grain : 0) : 215+y*.04;
        const dye=style===2||style===5 ? (inside ? 38 : 30) : 0;
        data.set([tone+dye,tone,tone-dye/2,255],4*i);
      }
      // Deterministic one-pixel optical blur, leaving the geometric truth intact.
      for (const d of [4,4*w]) {
        const src=data.slice();
        for (let i=d;i<data.length-d;i++) {
          if (d===4 && (i<4 || i%(w*4)<4 || i%(w*4)>=4*w-4)) continue;
          data[i]=(src[i-d]+2*src[i]+src[i+d])/4;
        }
      }
      yield {part:category+' / '+part, data, truth, x:600+2*cx, y:400+2*cy, style};
    }
  }
}
