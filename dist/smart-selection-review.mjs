import { maskPixels } from './selection.mjs';
import { scores } from './smart-selection-scores.mjs';

const $=id=>document.getElementById(id);
export function report() {
  for (const [caption,rows] of scores) {
    const table=document.createElement('table');
    table.createCaption().textContent=caption;
    for (const [i,row] of [['Method','IoU','BF1','Mean'],...rows].entries()) {
      const tr=table.insertRow();
      for(const [j,value] of row.entries()) {
        const cell=document.createElement(i && j ? 'td':'th');
        cell.textContent=i && j ? value+(j===3?' ms':'%') : value;
        tr.append(cell);
      }
    }
    $('scores').append(table);
  }
}

export function outline(mask,w,h) {
  const pixels=new Uint8ClampedArray(mask.length*4);
  for(let i=0;i<mask.length;i++) {
    if (!mask[i]) continue;
    if(i%w && i%w<w-1 && mask[i-1] && mask[i+1] && mask[i-w] && mask[i+w]) continue;
    pixels.set([250,84,31,255],i*4);
    // White outside keyline improves contrast on saturated products.
    for(const j of [i-w,i+w,i%w ? i-1:i,i%w<w-1 ? i+1:i])
      if(j>=0 && j<w*h && !mask[j]) pixels.fill(255,4*j,4*j+4);
  }
  return pixels;
}

function preview(image,mask,kind) {
  const {width:w,height:h}=image;
  const canvas=document.createElement('canvas');
  canvas.width=w;
  canvas.height=h;
  const ctx=canvas.getContext('2d');
  ctx.putImageData(image,0,0);
  if(!mask) return canvas;
  const pixels=maskPixels(mask,kind!=='mask');
  if(kind!=='mask') {
    const edge=outline(mask,w,h);
    for(let i=0;i<pixels.length;i+=4) {
      if(edge[i+3]) pixels.set(edge.subarray(i,i+4),i);
      else {
        const a=pixels[i+3] ? .46:0;
        for(let c=0;c<3;c++) pixels[i+c]=image.data[i+c]*(1-a)+pixels[i+c]*a;
        pixels[i+3]=image.data[i+3];
      }
    }
  }
  ctx.putImageData(new ImageData(pixels,w,h),0,0);
  return canvas;
}

// Sample directly at thumbnail size. Build full-resolution overlays only
// when a comparison sheet is explicitly requested.
export function thumbnailPixels(image,mask,w,h) {
  const result=new Uint8ClampedArray(w*h*4);
  const {data,width,height}=image;
  for(let y=0;y<h;y++) {
    const row=Math.floor((y+.5)*height/h)*width;
    for(let x=0;x<w;x++) {
      const p=row+Math.floor((x+.5)*width/w);
      const k=4*(y*w+x);
      const a=mask[p] ? .58:0;
      result[k]=data[4*p]*(1-a)+27*a;
      result[k+1]=data[4*p+1]*(1-a)+173*a;
      result[k+2]=data[4*p+2]*(1-a)+210*a;
      result[k+3]=data[4*p+3];
    }
  }
  return result;
}

export function thumbnails(image,pair,classic) {
  document.querySelector('.pair').hidden=!pair;
  if(!pair) return;
  $('variantName').textContent=pair.version;
  for(const id of ['v1','v2']) {
    const button=$(id);
    const canvas=button.querySelector('canvas');
    const ctx=canvas.getContext('2d');
    const pixels=thumbnailPixels(image,pair[id],canvas.width,canvas.height);
    ctx.putImageData(new ImageData(pixels,canvas.width,canvas.height),0,0);
    button.setAttribute('aria-pressed',String(classic===(id==='v1')));
    $('time'+id[1]).textContent=pair[id+'Ms'].toFixed(1)+' ms';
  }
}

export function downloadSheet(image,state) {
  const {pair,mask,candidate,sensitivity,offset}=state;
  const canvas=document.createElement('canvas');
  canvas.width=1680;
  canvas.height=1300;
  const g=canvas.getContext('2d');
  g.fillStyle='#f9f8f4';
  g.fillRect(0,0,1680,1300);
  g.fillStyle='#191917';
  g.font='bold 36px sans-serif';
  g.fillText('SketchForge AI   /   Magic Select',32,54);
  g.font='22px monospace';
  g.fillText('Sensitivity '+sensitivity+'    Offset '+offset+' px    Active '+candidate,830,54);
  const panes=[['Original',null],['Active mask',mask,'mask'],
    ['V1   '+pair.v1Ms.toFixed(1)+' ms',pair.v1],
    [pair.version+' '+pair.variant+'   '+pair.v2Ms.toFixed(1)+' ms',pair.v2]];
  panes.forEach(([label,m,kind],i)=>{
    const x=32+816*(i%2), y=118+598*Math.floor(i/2);
    g.fillText(label,x,y-12);
    g.drawImage(preview(image,m,kind),x,y,800,800*2/3);
  });
  canvas.toBlob(blob=>{
    if(!blob) return;
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download='magic-select-comparison.png';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  });
}
