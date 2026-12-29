// Per-click 7-8-1 network fitted to a proposed binary mask. No persistent
// weights or external data. It can only change a one-pixel boundary band.
export function* localFit({data,texture,width:w,height:h},mask){
  const classes=[[],[]],counts=[0,0];
  for(let i=0;i<mask.length;i++){
    if(!(i&16383))yield;
    if(!data[4*i+3])continue;
    const y=+!!mask[i],n=++counts[y];
    // Deterministic bounded sampling without storing every pixel index.
    const j=n<=2048?n-1:Math.floor(((Math.imul(i,2654435761)>>>0)/4294967296)*n);
    if(j<2048)classes[y][j]=i;
  }
  if(classes.some(a=>!a.length))return mask;
  const a=Float64Array.from({length:56},(_,i)=>.25*Math.sin(i*37));
  const b=Float64Array.from({length:8},(_,i)=>.25*Math.cos(i*19));
  const x=new Float64Array(7),hidden=new Float64Array(8);
  function predict(i){
    for(let k=0;k<3;k++)x[k]=data[i*4+k]/128-1;
    x[3]=texture[i]/64;x[4]=2*(i%w)/w-1;x[5]=2*Math.floor(i/w)/h-1;x[6]=1;
    let z=0;
    for(let j=0;j<8;j++){
      let v=0;
      for(let k=0;k<7;k++)v+=x[k]*a[j*7+k];
      hidden[j]=Math.tanh(v);z+=b[j]*hidden[j];
    }
    return 1/(1+Math.exp(-z));
  }
  for(let t=0;t<4096;t++){
    if(!(t&511))yield;
    const y=t%2,group=classes[y],i=group[Math.floor(t*.61803398875%1*group.length)];
    const error=.04*(y-predict(i));
    for(let j=0;j<8;j++){
      const d=error*b[j]*(1-hidden[j]**2);
      b[j]+=error*hidden[j];
      for(let k=0;k<7;k++)a[j*7+k]+=d*x[k];
    }
  }
  const out=mask.slice();
  for(let i=0;i<mask.length;i++){
    if(!(i&8191))yield;
    if(!data[4*i+3])continue;
    const v=mask[i],x=i%w;
    if((!x||mask[i-1]===v)&&(x===w-1||mask[i+1]===v)&&
       (i<w||mask[i-w]===v)&&(i>=mask.length-w||mask[i+w]===v))continue;
    const p=predict(i);
    out[i]=p>.75?255:p<.25?0:v;
  }
  return out;
}
