import { finishes, preset, surface } from './materials.mjs';

const extra = [
  ['cotton','Cotton fabric','#e6d8c5',85,12,0],
  ['velvet','Velvet','#682846',60,44,20],
  ['chrome','Polished chrome','#b9c8d2',7,94,0],
  ['wood','Natural wood','#bd8046',51,26,12],
  ['ceramic','Ceramic','#9bbdb8',17,69,0],
  ['marble','Marble','#e7e2d8',24,58,35],
];
export const library = [...finishes,...extra].map(([id,name,color,rough,reflect,angle]) => ({
  id, name: ({leather:'Genuine leather',mesh:'Woven mesh',gloss:'Glossy plastic',matte:'Matte plastic',canvas:'Canvas fabric'})[id] || name,
  color,rough,reflect,angle
}));
export const controls = [
  ['scale','Scale',20,400],['angle','Rotation',-180,180],['strength','Texture intensity',0,100],
  ['rough','Roughness',0,100],['metal','Metallic',0,100],['reflect','Highlight strength',0,100],
  ['shadow','Shadow strength',0,150],['lamp','Light direction',-180,180],
  ['perspective','Perspective',-60,60],['feather','Inner feather',0,24],
  ['opacity','Opacity',0,100],['seam','Seam reduction',0,40],['seed','Grain seed',0,999]
];
export function defaults(id) {
  const row = library.find(m=>m.id===id);
  if (!row) throw Error('Unknown material');
  const {color,rough,reflect,angle} = row;
  return {version:1,id,color,rough,reflect,angle,scale:100,strength:78,metal:
    id==='chrome'?96:id==='brushed'?84:0,shadow:100,lamp:-125,perspective:0,
    feather:2,opacity:100,seam:10,seed:17,tiling:'repeat'};
}
export function validatePreset(input) {
  const result = defaults(input?.id);
  if (input.version!==1 || typeof input.color!=='string' || !/^#[a-f0-9]{6}$/i.test(input.color)
      || !['mirror','repeat'].includes(input.tiling)) throw Error('Invalid mapping preset');
  for (const [key,,min,max] of controls) {
    const v=input[key];
    if (!Number.isInteger(v)||v<min||v>max) throw Error('Invalid '+key);
    result[key]=v;
  }
  return {...result,color:input.color,tiling:input.tiling};
}

const {sin,cos,floor,abs,exp} = Math;
function hash(x,y) {
  let h=Math.imul(x,374761393)^Math.imul(y,668265263);
  h=Math.imul(h^(h>>>13),1274126177);
  return ((h^(h>>>16))>>>0)/4294967296-.5;
}
function noise(x,y) {
  const i=floor(x),j=floor(y);
  let a=x-i,b=y-j;
  a*=a*(3-2*a);
  b*=b*(3-2*b);
  return (1-b)*((1-a)*hash(i,j)+a*hash(i+1,j))+b*((1-a)*hash(i,j+1)+a*hash(i+1,j+1));
}

// Bake the Lab's ten private grain functions through its public API.
// A neutral chip and a strength-zero reference cancel the Lab's own lighting.
const chips = new Map();
function chip(id) {
  if (chips.has(id)) return chips.get(id);
  const n=128*128, data=new Uint8ClampedArray(n*4).fill(128);
  const lab=surface({width:128,height:128,data},new Uint8Array(n).fill(255));
  const base={...preset(id),color:'#808080',reflect:0,angle:0};
  const flat=lab.render({...base,strength:0}).pixels;
  const grain=lab.render({...base,strength:100}).pixels;
  const map=Float32Array.from({length:n},(_,i)=>grain[i*4]/flat[i*4]-1);
  chips.set(id,map);
  return map;
}
function fold(n) {
  const p=n&255;
  return p<128?p:255-p;
}
export function pattern(id) {
  switch(id) {
    case 'wood': return (u,v)=>{
      const bend=4*noise(u/76,v/29)+noise(u/18,v/7);
      const ring=sin((v+bend)*.65+.8*sin(u*.017));
      return .10*ring-.18*exp(-60*(ring-.7)**2)+.17*noise(u/38,v/1.4);
    };
    case 'marble': return (u,v)=>{
      const cloud=noise(u/73,v/64), vein=sin(v*.036+u*.015+4*cloud+.45*noise(u/9,v/9));
      return .14*cloud-.36*exp(-100*vein*vein)-.12*exp(-9*vein*vein);
    };
    case 'cotton': return (u,v)=>.045*(sin(2*u)+cos(2*v))+.13*noise(u/2,v/4)+.08*hash(floor(u),floor(v));
    case 'velvet': return (u,v)=>.12*noise(u,v/6)+.16*noise(u/30,v/25)+.07*hash(floor(u),floor(v));
    case 'ceramic': return (u,v)=>.034*noise(u/6,v/6)-.12*Math.max(0,noise(u,v)-.36);
    case 'chrome': return (u,v)=>.012*noise(u/25,v);
    default: {
      const map=chip(id);
      return (u,v)=>map[fold(floor(v))*128+fold(floor(u))];
    }
  }
}
