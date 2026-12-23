import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect, frame } from '../dist/intelligence/engine.mjs';

function sheet(w=80,h=60) {
  const data = new Uint8ClampedArray(w*h*4).fill(255);
  function dot(x,y,c=0) {
    const i = 4*(x+y*w);
    data.fill(c,i,i+3);
  }
  function box(x,y,size) {
    for (let i=0; i<=size; i++) {
      dot(x+i,y);
      dot(x+i,y+size);
      dot(x,y+i);
      dot(x+size,y+i);
    }
  }
  return { data, dot, box, run: options => inspect(data,w,h,options) };
}

test('repair is opt-in and closes a broken outline without mutating input', () => {
  const { box,dot,run,data } = sheet();
  box(10,10,40);
  for (let x=20; x<25; x++) dot(x,10,255);
  const before = data.slice();
  const open = run();
  assert.equal(open.closed,0);
  assert.equal(open.ends.length,2);
  assert.equal(open.pairs.length,1);
  const fixed = run({repair:true});
  assert.equal(fixed.closed,1);
  assert.equal(fixed.ends.length,0);
  assert.equal(fixed.paper[20*80+20],2);
  assert.equal(fixed.paper[0],1);
  assert.equal(open.ink[10*80+20],0);
  assert.deepEqual(data,before);
});

test('wide breaks, parallel stroke ends and intervening ink are not joined', () => {
  const { dot,run } = sheet();
  for (let i=5; i<=20; i++) {
    dot(i,10);
    dot(i,14);
    dot(i+25,10);
    dot(i,40);
    dot(i+20,40);
    dot(22,i+28);
  }
  const result = run({repair:true});
  assert.equal(result.pairs.length,0);
  assert.equal(result.ends.length,12);
});

test('two nested loops, edge contact and isolated noise', () => {
  const { dot,box,run } = sheet();
  box(0,0,50);
  box(15,15,12);
  dot(72,55);
  const result = run();
  assert.equal(result.removed,1);
  assert.equal(result.closed,2);
  assert.equal(result.clipped,true);
  assert.equal(result.ends.length,0);
  assert.equal(run({clean:false}).ink[55*80+72],1);
});

test('local contrast follows uneven paper and a tunable threshold', () => {
  const { dot,run } = sheet();
  for (let y=0;y<60;y++) for (let x=0;x<80;x++) dot(x,y,160+x-(y===30 ? 23 : 0));
  const { ink } = run();
  assert.equal(ink[30*80+10],1);
  assert.equal(ink[30*80+70],1);
  assert.equal(ink[20*80+10],0);
  assert.equal(run({offset:40}).bounds,null);
});

test('transparent and empty sheets have no fabricated readiness', () => {
  const { data,run } = sheet();
  data.fill(0);
  assert.equal(run().bounds,null);
  assert.match(run().advice,/No strokes/);
  assert.throws(()=>inspect(data,20,20));
});

test('full studio size keeps aspect and centers the retained ink', () => {
  const { box,run } = sheet(1200,800);
  box(80,125,199);
  const result = run();
  assert.equal(result.ink.length,960000);
  const [x,y,w,h] = frame(result.bounds,1200,800);
  assert.equal(w/h,1.5);
  assert.equal(x+180*w/1200,600);
  assert.equal(y+225*h/800,400);
  assert.deepEqual(frame(null,1200,800),[0,0,1200,800]);
});

test('repair limit measures blank pixels between the stroke caps', () => {
  for (const gap of [8,9]) {
    const { dot,run } = sheet();
    for (let i=0; i<18; i++) {
      for (let y=21; y<=24; y++) {
        dot(i+5,y);
        dot(i+23+gap,y);
      }
    }
    const result = run({repair:true});
    assert.equal(result.pairs.length, gap === 8 ? 1 : 0);
    assert.equal(result.ends.length, gap === 8 ? 2 : 4);
  }
});
