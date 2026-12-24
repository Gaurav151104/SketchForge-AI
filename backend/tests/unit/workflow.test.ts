import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { emphasize, renderSize } from '../../src/providers/comfyui/comfyProvider.ts';
import { bindWorkflow, loadWorkflow } from '../../src/providers/comfyui/workflow.ts';
import { tempDir } from '../helpers.ts';

test('bundled workflows load and bind every logical input', () => {
  const gen = loadWorkflow('sketch-to-image');
  const graph = bindWorkflow(gen, {
    prompt: 'red sneaker',
    negativePrompt: 'blurry',
    seed: 99,
    steps: 12,
    strength: 0.6,
    width: 768,
    height: 512,
    checkpoint: 'a.safetensors',
    controlnet: 'cn.safetensors',
    image: 'sketchforge/x.png',
    cfg: 6,
  });
  assert.equal(graph['5']!.inputs.text, 'red sneaker');
  assert.equal(graph['9']!.inputs.seed, 99);
  assert.equal(graph['7']!.inputs.strength, 0.6);
  assert.equal(graph['2']!.inputs.image, 'sketchforge/x.png');
  assert.equal('_meta' in graph['1']!, false, 'UI metadata is stripped');
  assert.equal(gen.graph['5']!.inputs.text, '', 'template is not mutated');

  const inpaint = loadWorkflow('inpaint');
  const g2 = bindWorkflow(inpaint, { strength: 0.4, mask: 'm.png' });
  assert.equal(g2['7']!.inputs.denoise, 0.4);
  assert.equal(g2['3']!.inputs.image, 'm.png');
  assert.equal(inpaint.output, '9');
});

test('unknown bindings and broken binding files are rejected', () => {
  assert.throws(() => bindWorkflow(loadWorkflow('inpaint'), { controlnet: 'x' }), /no binding named "controlnet"/);
  assert.throws(() => loadWorkflow('../etc'), /Invalid workflow name/);
  const dir = tempDir('wf');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ '1': { class_type: 'SaveImage', inputs: { images: [] } } }));
  writeFileSync(path.join(dir, 'bad.bindings.json'), JSON.stringify({ output: '1', inputs: { seed: ['2', 'seed'] } }));
  assert.throws(() => loadWorkflow('bad', dir), /missing node 2/);
  writeFileSync(path.join(dir, 'bad.bindings.json'), JSON.stringify({ output: '1', inputs: { seed: ['1', 'seed'] } }));
  assert.throws(() => loadWorkflow('bad', dir), /no input "seed"/);
});

test('edit prompts are weighted without letting user brackets break the group', () => {
  assert.equal(emphasize('orange sole'), '(orange sole:1.3)');
  assert.equal(emphasize('(glossy:1.2) orange sole', 1.3), '((glossy:1.2) orange sole:1.3)', 'balanced weights are kept');
  assert.equal(emphasize('sole) blue', 1.3), '(sole\\) blue:1.3)', 'a stray closing bracket is escaped');
  assert.equal(emphasize('red (sole', 1.3), '(red \\(sole:1.3)');
  assert.equal(emphasize('a \\(literal\\) b'), '(a \\(literal\\) b:1.3)', 'escaped brackets are left alone');
  assert.equal(emphasize(') (', 1.3), '(\\) \\(:1.3)');
});

test('render size keeps the aspect ratio on multiples of 8', () => {
  assert.deepEqual(renderSize(1200, 800, 768), { width: 768, height: 512 });
  assert.deepEqual(renderSize(296, 216, 768), { width: 768, height: 560 });
  assert.deepEqual(renderSize(1200, 30, 768), { width: 768, height: 64 });
});
