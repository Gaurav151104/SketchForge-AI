import { finishes } from './materials.mjs';

// Anchor the annotation on a real selected pixel, including for hollow masks.
export function anchor(mask, width, bounds) {
  const tx = bounds.x + bounds.width * 0.65, ty = bounds.y + bounds.height * 0.4;
  let best = Infinity, hit;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    const d = (x - tx) ** 2 + (y - ty) ** 2;
    if (d < best) { best = d; hit = { x, y }; }
  }
  return hit;
}

// A fixed landscape canvas keeps labels independent of browser zoom and viewport.
export function designSheet({ source, current, options, recipe, pin, title, part, designer }) {
  const sheet = document.createElement('canvas');
  sheet.width = 2000;
  sheet.height = 1414;
  const g = sheet.getContext('2d');
  const ink = '#1a1b1e', paper = '#f6f5f0', accent = '#e95022', grey = '#5a5b60';
  function rect(x, y, w, h, color) {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  }
  function text(s, x, y, size, max, color = ink, weight = 400) {
    g.fillStyle = color;
    g.font = weight + ' ' + size + 'px ' + (size <= 23 ? 'monospace' : 'Arial, sans-serif');
    let v = s;
    if (g.measureText(v).width > max) {
      while (v && g.measureText(v + '…').width > max) v = v.slice(0, -1);
      v += '…';
    }
    g.fillText(v, x, y);
  }
  function picture(c, x, y, width) {
    rect(x, y, width, width * 2 / 3, 'white');
    g.drawImage(c, x, y, width, width * 2 / 3);
  }
  rect(0, 0, 2000, 1414, paper);
  rect(75, 61, 16, 25, accent);
  text('SKETCHFORGE   /   MATERIAL STUDY', 110, 82, 22, 700);
  text(title, 72, 167, 66, 1320, ink, 700);
  text('DESIGNER', 1460, 83, 21, 420, grey);
  text(designer || '—', 1460, 146, 34, 452, ink, 700);
  rect(75, 202, 1850, 2, ink);
  picture(current, 75, 244, 1200);
  const px = 75 + pin.x, py = 244 + pin.y;
  g.beginPath();
  g.arc(px, py, 10, 0, Math.PI * 2);
  g.fillStyle = accent;
  g.fill();
  g.strokeStyle = 'white';
  g.lineWidth = 4;
  g.stroke();
  g.beginPath();
  g.moveTo(px + 12, py);
  g.lineTo(1288, py);
  g.lineTo(1288, 1122);
  g.lineTo(1310, 1122);
  g.strokeStyle = accent;
  g.lineWidth = 2;
  g.stroke();
  picture(source, 1325, 244, 600);
  text('01   /   REFERENCE', 1325, 684, 22, 580, grey);
  text('02   /   SELECTED FINISH', 75, 1092, 23, 700, grey);
  rect(75, 1135, 150, 150, recipe.color);
  text(finishes.find(f => f[0] === recipe.id)[1], 260, 1190, 47, 920, ink, 700);
  text(recipe.color.toUpperCase() + '   /   sRGB', 262, 1240, 25, 560, grey);
  text('Texture ' + recipe.strength + '%     Scale ' + recipe.scale + '%     Grain ' + recipe.angle + '°', 75, 1350, 21, 1100);
  text('Roughness ' + recipe.rough + '%     Reflection ' + recipe.reflect + '%     Light ' + recipe.lamp + '°', 75, 1318, 21, 1100);
  text('03   /   COLOURWAYS', 1325, 759, 22, 600, grey);
  options.forEach(({canvas, color}, i) => {
    const x = 1325 + 310 * i;
    picture(canvas, x, 785, 290);
    rect(x, 1000, 30, 30, color);
    text(color.toUpperCase(), x+45, 1024, 23, 230);
  });
  rect(1325, 1082, 600, 2, ink);
  text('COMPONENT', 1325, 1130, 22, 560, grey);
  text(part, 1325, 1190, 40, 595, ink, 700);
  text('PROCEDURAL PREVIEW', 1325, 1350, 21, 580, grey);
  return sheet;
}
