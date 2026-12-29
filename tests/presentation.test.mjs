import test from 'node:test';
import assert from 'node:assert/strict';
import { contain, drawBoard, formats, frames, inspect, palette, validateSize } from '../dist/presentation-engine.mjs';

test('centre portrait and landscape sources without stretching or cropping', () => {
  assert.deepEqual(contain(100, 200, 10, 20, 300, 200), [110,20,100,200]);
  assert.deepEqual(contain(300, 100, 10, 20, 150, 150), [10,70,150,50]);
});

test('rank dominant colours, ignore transparent pixels and cap at five', () => {
  const red = [255,0,0,255];
  const pixels = [0,255,0,255, ...red, ...red, 0,0,255,255, 255,255,255,255,
    0,0,0,255, 255,255,0,255, 23,45,67,0];
  assert.deepEqual(palette(pixels), ['#FF0000','#00FF00','#0000FF','#FFFFFF','#000000']);
  assert.deepEqual(palette([0,0,0,0]), []);
  assert.deepEqual(palette([...red,...red]), ['#FF0000']);
});

test('keep a colour accent when the image has many similar neutrals', () => {
  const greys = [0,20,40,60,80,100,120,140,160,180,200,220,240];
  assert.ok(palette([...greys.flatMap(v => [v,v,v,255]),250,84,31,255]).includes('#FA541F'));
});

test('reject unsafe image sizes and malformed or mismatched headers', () => {
  for (const size of [[0,8], [10000,1], [5000,5000], [2.5,1]]) assert.throws(() => validateSize(...size));
  validateSize(6000,4000);
  const png = new Uint8Array(24);
  png.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,20,0,0,0,10]);
  inspect(png.buffer,'image/png');
  assert.throws(() => inspect(png.buffer,'image/jpeg'));
  png[16] = 1;
  assert.throws(() => inspect(png.buffer,'image/png'));
  assert.throws(() => inspect(new ArrayBuffer(1),'image/webp'));
});

test('read JPEG frame dimensions and WebP extended headers', () => {
  inspect(Uint8Array.from([255,216,255,224,0,2,255,194,0,11,8,0,32,0,64,1,1,17,0]).buffer,'image/jpeg');
  const webp = new Uint8Array(30);
  webp.set(Buffer.from('RIFF0000WEBPVP8X'));
  inspect(webp.buffer,'image/webp');
  webp[26] = 1;
  assert.throws(() => inspect(webp.buffer,'image/webp'));
});

for (const layout of ['comparison', 'editorial', 'showcase']) {
  test(layout + ' keeps frames within bounds and separate', () => {
    for (const portrait of [true,false]) {
      const areas = frames(layout,portrait,900,700);
      areas.forEach(([x,y,w,h], i) => {
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x+w <= 900 && y+h <= 700);
        for (const [a,b,c,d] of areas.slice(i+1))
          assert.ok(x+w <= a || y+h <= b || a+c <= x || b+d <= y);
      });
    }
  });
  test(layout + ' renders every preset at output resolution', () => {
    const images = [1,2,3].map(n => ({width: n*160, height: 300}));
    const ctx = {
      setTransform() {}, fillRect() {}, fillText() {}, measureText: s => ({width: s.length*12}),
      drawImage(image,x,y,w,h) {
        assert.ok(Math.abs(w/h - image.width/image.height) < 1e-9);
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0);
        this.calls++;
      },
    };
    const canvas = { getContext: () => ctx };
    for (const [format,size] of Object.entries(formats)) {
      ctx.calls = 0;
      drawBoard(canvas, { layout, format, images, colours: ['#FFFFFF'],
        fields: {designer:'A', description:'Design notes '.repeat(12), materials:'Aluminium'} });
      assert.deepEqual([canvas.width,canvas.height],size);
      assert.equal(ctx.calls,3);
    }
  });
}
