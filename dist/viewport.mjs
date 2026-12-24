const clamp = (n, limit) => Math.max(-limit, Math.min(n, limit));

// Coordinates are CSS pixels relative to the frame's top left.
export function anchored(view, from, to, factor, width, height) {
  const scale = Math.max(0.25, Math.min(16, view.scale * factor));
  const ratio = scale / view.scale;
  // Keep a handle on the artboard even at the extremes of a long pan.
  function position(axis, length) {
    const logical = to[axis] - (from[axis] - view[axis]) * ratio;
    return Math.min(length - 32, Math.max(32 - scale * length, logical));
  }
  return { scale, x: position('x', width), y: position('y', height) };
}

export function viewport(frame, board, canvas, draw) {
  const fit = () => ({ x: 0, y: 0, scale: 1 });
  let view = fit(),
    space = false,
    navigating = false;
  const pointers = new Map();
  const $ = (id) => document.getElementById(id);
  function paint() {
    board.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')';
    $('zoom').textContent = Math.round((100 * view.scale * frame.clientWidth) / canvas.width) + '%';
  }
  function move(a, b, factor) {
    view = anchored(view, a, b, factor, frame.clientWidth, frame.clientHeight);
    paint();
  }
  function zoom(factor) {
    const center = { x: frame.clientWidth / 2, y: frame.clientHeight / 2 };
    move(center, center, factor);
  }
  function reset() {
    view = fit();
    paint();
  }
  function actual() {
    reset();
    zoom(canvas.width / frame.clientWidth);
  }
  $('fit').onclick = reset;
  $('zoom').onclick = actual;
  $('in').onclick = () => zoom(1.25);
  $('out').onclick = () => zoom(0.8);
  new ResizeObserver(reset).observe(frame);

  function local(e) {
    const rect = frame.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
  frame.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (pointers.size) return;
      const p = local(e);
      move(p, p, Math.exp(clamp(-e.deltaY * (e.deltaMode ? 0.04 : 0.002), 0.5)));
    },
    { passive: false },
  );

  function span() {
    const [a, b = a] = pointers.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, length: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }
  frame.onpointerdown = (e) => {
    if (e.button > 1 || e.target.closest('button,input') || pointers.size >= 2) return;
    if (pointers.size && e.pointerType !== 'touch') return;
    const pan = space || draw.hand() || e.button === 1 || e.target !== canvas;
    if (!pointers.size && !pan && !draw.start(e)) return;
    frame.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 2) draw.cancel();
    navigating = pan || pointers.size > 1;
    frame.classList.toggle('panning', navigating);
  };
  frame.onpointermove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    const before = span();
    pointers.set(e.pointerId, local(e));
    if (navigating) {
      const after = span();
      move(before, after, after.length / before.length);
    } else draw.move(e);
  };
  frame.onpointerup =
    frame.onpointercancel =
    frame.onlostpointercapture =
      (e) => {
        if (!pointers.delete(e.pointerId)) return;
        if (!navigating) {
          if (e.type === 'pointerup') draw.end(e);
          else draw.cancel();
        }
        if (!pointers.size) frame.classList.remove('panning');
      };
  function setSpace(value) {
    space = value;
    frame.classList.toggle('space', value);
  }
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') setSpace(false);
  });
  window.addEventListener('blur', () => {
    setSpace(false);
    pointers.clear();
    frame.classList.remove('panning');
    draw.cancel();
  });
  return { reset, actual, zoom, setSpace };
}
