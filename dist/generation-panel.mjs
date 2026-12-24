import { generateLocal, decision, demoPixels, protectedResult, settleLater, transient } from './generation.mjs';
import { feather } from './selection.mjs';
import { checkpoint } from './versions.mjs';

export function generatePanel(doc, commit, hint) {
  const $ = id => document.getElementById('gen-' + id);
  const modal = $('dialog'), base = doc.image, mask = doc.mask.some(Boolean) ? doc.mask : null;
  let controller, job, result, label, locked = false;
  function notify(message, tone = '') {
    $('state').dataset.tone = tone;
    $('state').textContent = message;
  }
  const show = frame => $('image').getContext('2d').putImageData(frame, 0, 0);
  const server = () => $('mode').value === 'server';
  const cloud = () => $('mode').value === 'cloud';
  const controls = () => {
    const pending = Boolean(controller);
    $('image').setAttribute('aria-busy', String(pending || locked));
    $('mode').disabled = pending || !!result || locked;
    $('settings').disabled = $('mode').disabled;
    $('start').hidden = pending || !!result;
    $('cancel').hidden = !pending;
    $('accept').hidden = $('discard').hidden = $('before').hidden = !result;
    $('close').disabled = pending || locked || !!result;
    $('accept').disabled = $('discard').disabled = locked;
    $('before').textContent = 'Show original';
    $('before').setAttribute('aria-pressed','false');
    $('source').textContent = label || (cloud() ? 'Cloudflare AI' : server() ? 'Local API' : 'Demo · no AI');
  };
  const reset = () => {
    job = result = label = null;
    show(base);
    $('prompt-wrap').hidden = !server() && !cloud();
    $('prompt-wrap').querySelector('details').hidden = cloud();
    $('color-wrap').hidden = server() || cloud();
    $('start').textContent = cloud() ? 'Send to Cloudflare' : server() ? 'Submit to local server' : 'Preview demo';
    notify(cloud() ? 'Uploads the full canvas and prompt to Cloudflare. Name the part in your prompt. Your selection limits what is applied locally. Stopping may still use quota.' : server() ? 'Sends this canvas, prompt and any mask to 127.0.0.1:8787. The server may use a mock provider.'
      : mask ? 'Try a local tint on your selection.' : 'Try local shading on a closed sketch. For a photo, select a part first.');
    controls();
  };
  $('mode').value = 'demo';
  if (location.protocol === 'https:' && /^sketchforge-studio-preview\.[a-z0-9-]+\.workers\.dev$/.test(location.hostname) &&
      !$('mode').querySelector('[value=cloud]')) {
    $('mode').add(new Option('Cloudflare AI · private preview','cloud'));
  }
  const local = ['http://127.0.0.1:4173','http://localhost:4173'].includes(location.origin);
  const option = $('mode').querySelector('[value=server]');
  option.disabled = !local;
  if (!local) option.textContent = 'Local backend (run Studio on port 4173)';
  $('scope').textContent = mask ? 'Selected area · ' + doc.feather + ' px feather' : 'Full canvas';
  $('mode').onchange = reset;
  $('prompt').value = mask ? 'Change the selected material to dark blue suede. Preserve seams and outlines.'
    : 'Studio product photograph on white. Preserve the sketch proportions and orientation.';
  $('sketch-options').hidden = Boolean(mask);
  $('edit-options').hidden = !mask;
  $('cleanup').checked = true;
  $('background').value = 'studio';
  $('edit-mode').value = 'restyle';
  $('detail').value = '0';
  function showDetail() {
    const percent = Math.round($('detail').valueAsNumber * 100) + '%';
    $('detail-value').value = percent;
    $('detail').setAttribute('aria-valuetext', percent);
  }
  $('detail').oninput = showDetail;
  showDetail();
  $('strength').placeholder = mask ? '1.0' : '0.75';
  $('close').onclick = () => modal.close();
  modal.oncancel = e => { if ($('close').disabled) e.preventDefault(); };
  $('before').onclick = () => {
    const original = $('before').getAttribute('aria-pressed') !== 'true';
    $('before').setAttribute('aria-pressed', original);
    $('before').textContent = original ? 'Show result' : 'Show original';
    show(original ? base : result);
  };
  $('cancel').onclick = () => {
    controller?.abort();
    notify('Stopping…');
  };
  $('start').onclick = async () => {
    if (controller || result) return;
    const params = {};
    if (server()) for (const key of ['seed','steps','strength']) {
      const input = $(key);
      if (!input.validity.valid) {
        input.closest('details').open = true;
        input.reportValidity();
        return;
      }
      if (input.value !== '') params[key] = input.valueAsNumber;
    }
    // Send only overrides valid for this job. The API supplies all other defaults.
    if (server()) {
      if (mask) {
        if ($('edit-mode').value !== 'restyle') params.editMode = $('edit-mode').value;
        if ($('detail').valueAsNumber > 0) params.detail = $('detail').valueAsNumber;
      } else {
        if (!$('cleanup').checked) params.cleanup = false;
        if ($('background').value !== 'studio') params.background = $('background').value;
      }
    }
    const prompt = $('prompt').value.trim();
    if ((server() || cloud()) && !prompt) {
      $('prompt').focus();
      return notify('Enter a prompt first.', 'error');
    }
    controller = new AbortController();
    const {signal} = controller;
    controls();
    notify('Preparing preview…');
    let finished;
    try {
      let pixels;
      if (cloud()) {
        const {renderCloud} = await import('./cloud.mjs');
        signal.throwIfAborted();
        pixels = await renderCloud(base,mask,doc.feather,prompt,signal);
        label = 'Cloudflare AI';
      } else if (server()) {
        ({pixels,label} = await generateLocal({ image: base, mask, feather: doc.feather,
          prompt, params, signal, notify, clientRef: doc.id, terminal: value => { finished = value; }, started: id => { job = id; } }));
      } else {
        await new Promise(resolve => requestAnimationFrame(resolve));
        signal.throwIfAborted();
        const color = $('color').value.slice(1).match(/../g).map(hex => parseInt(hex,16));
        const weights = mask && feather(mask, base.width, base.height, doc.feather);
        const data = demoPixels(base, weights, color);
        pixels = protectedResult(base, {width:base.width,height:base.height,data}, mask);
        label = 'Demo · no AI';
      }
      signal.throwIfAborted();
      result = new ImageData(pixels,base.width,base.height);
      show(result);
      notify('Review the preview. Your canvas is unchanged until you accept.', 'success');
    } catch (error) {
      let message = signal.aborted ? 'Stopped. Canvas unchanged.' :
        error.message === 'Failed to fetch' ? cloud() ? 'Cloudflare connection failed.' : 'Local server unavailable. Start the backend or use Demo.' : error.message;
      // A server that is down gets the decision when it is back, so no job runs on unseen.
      const settle = async (action, failure) => {
        try { await decision(job, action); }
        catch (err) {
          if (!transient(err)) return void (message += ' ' + failure + ' job ' + job + '.');
          settleLater(job, action);
          message += action === 'cancel' ? ' The job will be cancelled when the local server is back.'
            : ' The result will be discarded when the local server is back.';
        }
      };
      if (job && !finished) await settle('cancel', 'Could not confirm cancellation of');
      if (finished === 'succeeded') await settle('discard', 'Could not discard');
      job = null;
      notify(message, signal.aborted ? '' : 'error');
    } finally { controller = null; controls(); }
  };
  async function resolve(accept) {
    if (!result || locked) return;
    show(result);
    locked = true;
    controls();
    try {
      let next;
      if (accept) {
        const saved = await checkpoint(doc, 'Before preview');
        next = await checkpoint({...saved,image:result,empty:false}, label + ' result');
      }
      if (job) await decision(job,accept ? 'accept' : 'discard');
      if (accept) {
        commit({...next,mask:new Uint8Array(doc.mask.length)});
        hint(label + ' applied. Undo or open Versions to review.');
        modal.close();
      } else reset();
    } catch (err) {
      notify('Could not save decision. ' + err.message + ' Retry, or close to leave this job undecided.', 'error');
    } finally {
      locked = false;
      controls();
      if (result && modal.open) $('close').disabled = false;
    }
  }
  $('accept').onclick = () => resolve(true);
  $('discard').onclick = () => resolve(false);
  modal.onclose = () => {
    result = null;
    for (const id of ['cancel','close','accept','discard','before','start']) $(id).onclick = null;
    $('mode').onchange = null;
    $('detail').oninput = null;
    modal.onclose = modal.oncancel = null;
  };
  reset();
  modal.showModal();
}
