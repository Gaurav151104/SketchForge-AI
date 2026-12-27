// Optional offline chart export with an existing Sharp installation.
const { readFileSync }=require('node:fs');
const { join }=require('node:path');
const sharp=require('sharp');
const dir=process.argv[2];
const w=1200,h=800;
const engines=['wand','v1','v2'];
const read=file=>readFileSync(join(dir,file));
const panels=[
  ['gallery',0,8,'Sneaker'],['gallery',8,8,'Headphones'],['gallery',16,6,'Chair'],
  ['synthetic',0,8,'Stress tests'],
  ...[0,8,16,24].map((start,i)=>['heldout',start,8,'Test '+(i+1)]),
];
const text=(x,y,s,size=17,color='#1d211f',weight=400)=>
  '<text x="'+x+'" y="'+y+'" fill="'+color+'" font-family="DejaVu Sans" font-size="'+size+'" font-weight="'+weight+'">'+s+'</text>';
async function sheet([group,start,count,title]) {
  const runs=engines.map(m=>JSON.parse(read(group+'-'+m+'.json')).rows);
  const width=1320,height=150+count*240;
  const layers=[];
  let label=text(30,38,'SKETCHFORGE    /    MAGIC SELECT     +     '+group.toUpperCase(),16,'#953610',700);
  label+=text(30,81,title,33,'#191917',700);
  label+=text(400,79,'Blue = selected pixels     •     Percent = IoU     •     Full frame',20);
  ['Target + click','Studio wand','Magic Select V1','Magic Select V2'].forEach((s,j)=>{
    label+=text(30+318*j,122,s,19,'#191917',700);
  });
  for(let row=0;row<count;row++) {
    const id=row+start,rec=runs[0][id],base=group+'-'+id;
    const image=read(base+'.rgba');
    for (const [j,method] of ['truth',...engines].entries()) {
      const mask=read(base+'-'+method+'.bin'),rgba=Buffer.from(image);
      for(let p=0;p<mask.length;p++) if(mask[p]) {
        const edge=!mask[p-1]||!mask[p+1]||!mask[p-w]||!mask[p+w];
        const alpha=edge ? 1 : .63;
        rgba[4*p]=rgba[4*p]*(1-alpha);
        rgba[4*p+1]=rgba[4*p+1]*(1-alpha)+150*alpha;
        rgba[4*p+2]=rgba[4*p+2]*(1-alpha)+224*alpha;
      }
      const left=30+318*j, top=136+row*240;
      const input=await sharp(rgba,{raw:{width:w,height:h,channels:4}}).resize(306,204).png().toBuffer();
      layers.push({input,top,left});
      if (!j) {
        label+='<circle cx="'+(left+rec.x*.255)+'" cy="'+(top+rec.y*.255)+'" r="5" fill="#ff4d0a" stroke="white" stroke-width="2"/>';
      }
      label+=text(left,top+226,j ? (100*runs[j-1][id].iou).toFixed(1)+'%' : rec.part,17,'#191917',j===3?700:400);
    }
  }
  const svg='<svg width="'+width+'" height="'+height+'" xmlns="http://www.w3.org/2000/svg">'+label+'</svg>';
  layers.push({input:Buffer.from(svg),top:0,left:0});
  const name='docs/SMART_SELECTION_'+title.toUpperCase().replace(' ','_')+'.jpg';
  await sharp({create:{width,height,channels:3,background:'#f4f3ef'}}).composite(layers).jpeg({quality:82,mozjpeg:true}).toFile(name);
  console.log(name);
}
(async()=>{ for(const panel of panels) await sheet(panel); })().catch(e=>{console.error(e);process.exitCode=1});
