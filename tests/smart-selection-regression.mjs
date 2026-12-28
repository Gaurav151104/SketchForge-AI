#!/usr/bin/env node
// Offline accuracy gate. With an optional directory of the four decoded
// reference images, also run the hash-checked photographic regression.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const folder=mkdtempSync(join(tmpdir(),'magic-regression-'));
const lab='smart-selection-lab/';
const run=(args,stdio='inherit')=>execFileSync(process.execPath,args,{
  cwd:import.meta.dirname,stdio,encoding:'utf8'
});
try {
  run(['--test','smart-selection.test.mjs','smart-selection-v2.test.mjs','smart-selection-v3.test.mjs']);
  run([lab+'evaluate-products.mjs',folder]);
  const {summary}=JSON.parse(readFileSync(join(folder,'products.json'),'utf8'));
  const [single,corrected]=summary.filter(r=>r.method==='V3');
  assert.ok(single.iou>=.50 && single.bf>=.51 && single.leak<=.22 && single.failures<=23,
    'V3 photo regression');
  assert.ok(corrected.iou>=.57 && corrected.bf>=.59 && corrected.leak<=.23 &&
    corrected.failures<=20,'V3 refinement regression');
  for(const [group,minIoU,minBF,maxLeak,maxFailures] of [
    ['synthetic',.89,.84,.11,1],['heldout',.69,.68,.26,8]
  ]){
    run([lab+'compare.mjs','v2',group,folder]);
    const result=JSON.parse(readFileSync(join(folder,group+'-v2.json'),'utf8'));
    assert.ok(result.rows.every(row=>!row.error),group+' returned invalid mask');
    assert.ok(result.iou>=minIoU && result.bf>=minBF && result.leak<=maxLeak,
      group+' accuracy regression');
    assert.ok(result.rows.filter(row=>row.failed).length<=maxFailures,group+' failures');
  }
  if(process.argv[2]){
    const result=JSON.parse(run([lab+'evaluate-photos.mjs',resolve(process.argv[2])],'pipe'));
    console.log(result.summary);
    const {iou,bf,leak,failed}=result.summary.v2;
    assert.ok(iou>=.50 && bf>=.45 && leak<=.20 && failed<=8,'photo regression');
  }else console.log('Legacy photo set skipped. Pass the local RGBA directory to include them.');
}finally{
  rmSync(folder,{recursive:true,force:true});
}
