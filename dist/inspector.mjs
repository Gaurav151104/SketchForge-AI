const $ = (q) => document.querySelector(q);
const all = (q) => document.querySelectorAll(q);
const sizes = { pen: 5, box: 5, ellipse: 5, erase: 36, mask: 54, pick: 48 };
const labels = {
  pen: 'Pencil',
  box: 'Rounded rectangle',
  ellipse: 'Ellipse',
  erase: 'Eraser',
  mask: 'Selection brush',
  pick: 'Color selection',
  lasso: 'Freehand lasso',
  hand: 'Pan',
};

// Tool settings are UI state. Document changes go through the controller's commit path.
export function createInspector({ active, stopCompare, update, hint }) {
  let tool = 'pen',
    mode = 'replace',
    material = 'satin';
  const selecting = () => ['mask', 'pick', 'lasso'].includes(tool);
  function sync() {
    for (const button of all('[data-tool]'))
      button.setAttribute('aria-pressed', button.dataset.tool === tool);
    for (const [id, name] of [
      ['brush', 'mask'],
      ['wand', 'pick'],
      ['loop', 'lasso'],
    ])
      $('#' + id).setAttribute('aria-pressed', name === tool);
    for (const b of all('[data-mode]')) b.setAttribute('aria-pressed', mode === b.dataset.mode);
  }
  function panel(id) {
    for (const b of all('[data-panel]')) b.setAttribute('aria-pressed', b.dataset.panel === id);
    for (const el of all('.panel')) el.hidden = el.id !== id;
    $('#tool-controls').hidden = id === 'exchange' || !sizes[tool] || (id === 'finish' && selecting());
    $('.studies').hidden = id !== 'finish';
  }
  for (const button of all('[data-panel]'))
    button.onclick = () => {
      if (button.dataset.panel === 'selection' && !selecting()) setTool('mask');
      else panel(button.dataset.panel);
    };

  function setTool(next) {
    if (active()) return;
    stopCompare();
    tool = next;
    $('.board-frame').classList.toggle('hand', tool === 'hand');
    $('#tool').textContent = labels[tool];
    $('#size-label').textContent =
      tool === 'pick'
        ? 'Color tolerance'
        : tool === 'mask' || tool === 'erase'
          ? 'Brush size'
          : 'Stroke width';
    if (sizes[tool]) {
      const size = $('#size');
      size.max = tool === 'pick' ? 110 : tool === 'mask' || tool === 'erase' ? 200 : 48;
      size.value = sizes[tool];
      size.oninput();
    }
    if (tool === 'mask') mode = 'add';
    if (tool === 'pick' || tool === 'lasso') mode = 'replace';
    panel(selecting() ? 'selection' : 'finish');
    hint(
      {
        pen: 'Draw a closed outline, then choose a finish.',
        box: 'Drag to draw a rounded rectangle.',
        ellipse: 'Drag to draw an oval.',
        erase: 'Brush to erase.',
        mask: 'Brush to select. Hold Alt to subtract.',
        pick: 'Click a color. Adjust tolerance and click again.',
        lasso: 'Trace a component. Release to close the selection.',
        hand: 'Drag to pan. Scroll or pinch to zoom.',
      }[tool],
    );
    update();
  }
  $('#size').oninput = () => {
    sizes[tool] = Number($('#size').value);
    $('#measure').value = sizes[tool] + (tool === 'pick' ? '' : ' px');
  };
  for (const b of all('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
  $('#brush').onclick = () => setTool('mask');
  $('#wand').onclick = () => setTool('pick');
  $('#loop').onclick = () => setTool('lasso');
  for (const b of all('[data-mode]'))
    b.onclick = () => {
      if (!selecting()) setTool('mask');
      mode = b.dataset.mode;
      update();
    };
  function chooseFinish(type) {
    material = type;
    for (const b of all('[data-material]')) b.setAttribute('aria-pressed', b.dataset.material === material);
  }
  for (const b of all('[data-material]')) b.onclick = () => chooseFinish(b.dataset.material);
  const custom = $('#custom');
  function chooseColor(hex) {
    custom.value = hex;
    $('.hex').textContent = hex.toUpperCase();
    let found = false;
    for (const b of all('[data-color]')) {
      const pressed = b.dataset.color === hex;
      b.setAttribute('aria-pressed', pressed);
      found ||= pressed;
    }
    custom.classList.toggle('active', !found);
  }
  for (const [color, label] of [
    ['#fa541f', 'Orange'],
    ['#2e3033', 'Graphite'],
    ['#bcb7ab', 'Stone'],
    ['#375dcc', 'Cobalt'],
    ['#3e887d', 'Teal'],
    ['#c59acd', 'Lilac'],
  ]) {
    const b = document.createElement('button');
    b.dataset.color = color;
    b.title = label;
    b.style.background = color;
    b.setAttribute('aria-label', label);
    b.onclick = () => chooseColor(color);
    custom.before(b);
  }
  chooseColor(custom.value);
  custom.oninput = () => chooseColor(custom.value);
  function adjustSize(delta) {
    if (!sizes[tool]) return;
    $('#size').value = sizes[tool] + delta;
    $('#size').oninput();
  }
  function finish() {
    const color = custom.value
      .slice(1)
      .match(/../g)
      .map((c) => parseInt(c, 16));
    return { material, color };
  }
  return {
    sync,
    setTool,
    selecting,
    chooseFinish,
    chooseColor,
    adjustSize,
    finish,
    settings: () => ({ tool, mode, size: sizes[tool], selecting: selecting() }),
  };
}
