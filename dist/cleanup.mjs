// Keep diagnostics separate from the pixels saved to the design.
export function cleanupPanel(image) {
  const $ = id => document.getElementById('clean-' + id);
  const modal = $('dialog'), ctx = $('preview').getContext('2d');
  const { width, height } = image;
  let worker, candidate, report, timer;
  function paint() {
    ctx.putImageData(image, 0, 0);
    if (!candidate) return;
    const split = Math.round(width * $('split').value / 100);
    if (split < width) ctx.putImageData(candidate, 0, 0, split, 0, width - split, height);
    ctx.fillStyle = '#f46929';
    if (split > 0 && split < width) ctx.fillRect(split, 0, 3, height);
    if ($('markers').checked) for (const {x,y} of report.ends) {
      if (x >= split) ctx.fillRect(x-4, y-4, 9, 9);
    }
  }
  function stop() {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
  }
  function scan() {
    stop();
    candidate = null;
    $('apply').disabled = true;
    $('status').dataset.tone = 'pending';
    $('status').textContent = 'Checking strokes…';
    paint();
    timer = setTimeout(() => {
      const fail = () => {
        stop();
        $('status').dataset.tone = 'error';
        $('status').textContent = 'Could not inspect this sketch. Your design is unchanged.';
      };
      try {
        const task = worker = new Worker(new URL('./intelligence/worker.mjs', import.meta.url), {type:'module'});
        task.onerror = () => { if (worker === task) fail(); };
        task.onmessage = ({data}) => {
          if (worker !== task) return;
          if (data.error) return fail();
          stop();
          report = data;
          $('status').dataset.tone = '';
          if (!data.bounds) {
            $('status').textContent = data.advice;
            return;
          }
          candidate = new ImageData(width, height);
          const pixels = candidate.data;
          for (let i=0; i<data.ink.length; i++) {
            const j = i*4;
            pixels[j] = pixels[j+1] = pixels[j+2] = data.ink[i] ? 0 : 255;
            pixels[j+3] = 255;
          }
          const same = pixels.every((v,i) => v === image.data[i]);
          $('apply').disabled = same;
          const areas = data.closed === 1 ? '1 enclosed area' : data.closed + ' enclosed areas';
          const gaps = data.pairs.length === 1 ? '1 possible gap' : data.pairs.length + ' possible gaps';
          const summary = data.limited ? areas : areas + ' · ' + gaps;
          $('status').textContent = summary + '. ' + (same ? 'No pixel changes.' : data.advice);
          paint();
        };
        const pixels = image.data.slice();
        task.postMessage({pixels,width,height,options:{
          offset:Number($('offset').value),clean:$('noise').checked,repair:$('repair').checked
        }}, [pixels.buffer]);
      } catch { fail(); }
    }, 120);
  }
  $('repair').checked = false;
  $('noise').checked = $('markers').checked = true;
  $('split').value = 50;
  $('offset').value = 12;
  $('split').oninput = $('markers').onchange = paint;
  $('offset').oninput = $('noise').onchange = $('repair').onchange = scan;
  modal.showModal();
  return new Promise(resolve => {
    function finish(result) {
      stop();
      modal.oncancel = $('cancel').onclick = $('apply').onclick = null;
      $('split').oninput = $('markers').onchange = null;
      $('offset').oninput = $('noise').onchange = $('repair').onchange = null;
      modal.close();
      resolve(result);
    }
    modal.oncancel = $('cancel').onclick = () => finish(null);
    $('apply').onclick = () => finish(candidate);
    scan();
  });
}
