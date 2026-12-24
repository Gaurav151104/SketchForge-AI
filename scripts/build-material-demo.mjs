// Build the single-file demo without new runtime packages or a local server.
// Each dependency has its own scope. Fail closed if the module layout changes.
import { readFile, writeFile } from 'node:fs/promises';
const read = path => readFile(new URL('../dist/' + path, import.meta.url), 'utf8');
const asset = async path => (await readFile(new URL('../dist/assets/' + path, import.meta.url))).toString('base64');
async function inline(file, names, bindings = '') {
  const code = (await read(file + '.mjs'))
    .replace(/^import .*?;$/gm, '')
    .replace(/^export default /gm, 'const defaultExport = ')
    .replace(/^export /gm, '');
  if (/^import |^export /m.test(code) || /<\/script/i.test(code)) throw Error('Cannot inline ' + file);
  return 'const {' + names + '} = (()=>{\n' + bindings + '\n' + code + '\nreturn {' + names + '};})();';
}
const modules = [
  await inline('normals', 'defaultExport'),
  await inline('engine', 'pickArea', 'const layers = defaultExport;'),
  await inline('selection', 'feather,maskPixels,composite'),
  await inline('exchange', 'download'),
  await inline('materials', 'surface,parameters,preset,finishes'),
  await inline('material-sheet', 'anchor,designSheet'),
  await inline('material-lab', 'openLab'),
];
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'">
<title>SketchForge · Aero Runner material study</title>
<style>
body{margin:0;background:#e8e7e2}
[hidden]{display:none!important}
${await read('material-lab.css')}
#material-lab::backdrop{background:#e8e7e2}
</style></head><body>
<noscript>Enable JavaScript to try the finishes.</noscript>
<script type="module">
${modules.join('\n')}
const img=new Image();
img.src='data:image/webp;base64,${await asset('shoe.webp')}';
await img.decode();
const c=document.createElement('canvas');c.width=1200;c.height=800;
const g=c.getContext('2d');
g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);
g.drawImage(img,120,80,960,640);
const image=g.getImageData(0,0,1200,800);
const mask=pickArea(image.data,1200,800,952,352,48);
// Hand-refined boundary for this particular sample. The pull loop touches the cage.
for(let x=0;x<1200;x++){
  const seam=x<953 ? 215 : x<970 ? 215+(x-953)*1.1 : 234-(x-970)*5;
  for(let y=0;y<Math.max(215,seam);y++) mask[y*1200+x]=0;
}
openLab({image, mask, standalone:true, name:'Aero Runner', part:'Heel cage'});
</script></body></html>`;
await writeFile(process.argv[2] || 'SketchForge-Materials.html', html);
