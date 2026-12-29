// Run with scripts/start.mjs on port 4173. The adapter uses the real Worker
// headers and local static files, without contacting any provider.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');

async function serveWithPolicy() {
  const { default: worker } = await import('../../worker.mjs');
  const assets = {
    fetch: request => fetch('http://127.0.0.1:4173' + new URL(request.url).pathname,
      { redirect: 'error' }),
  };
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' || !req.url.startsWith('/')) return res.writeHead(405).end();
      const request = new Request('http://127.0.0.1' + req.url);
      const reply = await worker.fetch(request, { ASSETS: assets });
      const bytes = Buffer.from(await reply.arrayBuffer());
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      res.end(bytes);
    } catch (error) {
      console.error(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

(async()=>{
 const browser=await chromium.launch(process.env.CHROME_PATH ?
   { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
 let server;
 try {
 server = await serveWithPolicy();
 const origin = 'http://127.0.0.1:' + server.address().port;
 console.log(browser.version());
 for(const width of [1366,768,320]){
 const page=await browser.newPage({viewport:{width,height:900},acceptDownloads:true});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error') errors.push(m.text())});
 page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(origin + '/'))errors.push(r.url())});
 if(width===768) await page.addInitScript(()=>{window.Worker=undefined});
 const response = await page.goto(origin + '/smart-selection.html');
 assert.equal(response.status(), 200);
 assert.match(response.headers()['content-security-policy'], /worker-src 'self'/);
 assert.equal(response.headers()['x-content-type-options'], 'nosniff');
 await page.waitForFunction(()=>document.querySelector('#name').textContent==='Aero Runner');
 await page.locator('.gallery button').nth(1).click();
 await page.waitForFunction(()=>document.querySelector('#name').textContent==='Forma Headphones');
 await page.selectOption('#candidate','smart');
 const canvas=page.locator('#view');
 const pick=async(x,y)=>{
   const box=await canvas.boundingBox();
   await canvas.click({position:{x:box.width*x/768,y:box.height*y/512}});
 };
 await pick(40,32); await pick(356,338);
 await page.waitForFunction(()=>!document.querySelector('#sheet').disabled);
 const status=await page.locator('#status').textContent();
 console.log(width,status,await page.locator('#coverage').textContent(),errors);
 assert.match(status, /V3/);
 assert.match(status,width===768 ? /fallback/ : /worker/);
 assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
 assert.equal(await page.locator('#scores table').count(),3);

 await page.click('#v1'); assert.equal(await page.inputValue('#candidate'),'classic');
 await page.click('#v2'); assert.equal(await page.inputValue('#candidate'),'smart');
 assert.match(await page.locator('#confidence').textContent(),/Boundary confidence/);
 for(const view of ['edge','mask','fill']) await page.selectOption('#visual',view);
 await page.locator('#offset').press('ArrowRight');
 await page.waitForFunction(()=>!document.querySelector('#sheet').disabled);
 if(width===1366){
  await page.selectOption('#visual','mask');
 for(const id of ['sheet','export']){
   const [d]=await Promise.all([page.waitForEvent('download'),page.click('#'+id)]);
   const png=require('node:fs').readFileSync(await d.path());
   const dimensions=[png.readUInt32BE(16),png.readUInt32BE(20)];
   assert.deepEqual(dimensions,id==='sheet' ? [1680,1300] : [1200,800]);
   if(id==='export'){
     const count=await page.evaluate(async base64=>{
       const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
       const img=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
       const canvas=document.createElement('canvas');
       canvas.width=img.width;canvas.height=img.height;
       const g=canvas.getContext('2d');
       g.drawImage(img,0,0);img.close();
       const data=g.getImageData(0,0,canvas.width,canvas.height).data;
       const expected=document.querySelector('#view').getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
       let white=0;
       for(let j=0;j<data.length;j+=4){
         const v=data[j];
         if((v!==0 && v!==255)||v!==data[j+1]||v!==data[j+2]||data[j+3]!==255)
           throw Error('Mask PNG contains nonbinary or transparent pixels');
         if(v!==expected[j])throw Error('PNG differs from mask preview');
         if(v) white++;
       }
       return white;
     },png.toString('base64'));
     assert.ok(count>0 && count<1200*800);
     assert.equal(count,Number((await page.locator('#pixels').textContent()).split(' of ')[0].replace(/\D/g,'')));
   }
  }
  for(const tool of ['positive','negative']) {
    await page.check('[value="'+tool+'"]');
    await pick(tool==='positive'?360:380,310);
    await page.waitForFunction(()=>!document.querySelector('#sheet').disabled);
  }
 }
 await page.check('[value="paint"]');
 await pick(100,100);
 assert.equal(await page.locator('#status').textContent(),'Brush correction applied.');
 await page.click('#undo'); await page.click('#redo'); await page.click('#reset');
 assert.equal(await page.locator('#coverage').textContent(),'0%');
 await page.setInputFiles('#file','dist/assets/shoe.webp');
 await page.waitForFunction(()=>document.querySelector('#name').textContent==='shoe.webp');
 assert.equal(await page.inputValue('#candidate'),'classic');
 assert.deepEqual(errors,[]);
 await page.close();
 }
 } finally {server?.close(); await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
