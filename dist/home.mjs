import { designs } from './catalog.mjs';

const $ = (s) => document.querySelector(s);
const compare = $('.compare'),
  split = $('#split');
function syncSplit() {
  compare.style.setProperty('--split', split.value + '%');
  split.setAttribute(
    'aria-valuetext',
    split.value + ' percent sketch, ' + (100 - split.value) + ' percent render',
  );
}
split.addEventListener('input', syncSplit);
syncSplit();

for (const [id, { name, type }] of designs.entries()) {
  const button = document.createElement('button');
  button.dataset.id = id;
  button.setAttribute('aria-label', 'Compare ' + name);
  button.setAttribute('aria-pressed', id === 0);
  button.innerHTML = '<span class="photo"></span>';
  button.onclick = () => {
    compare.dataset.id = id;
    for (const thumb of $('.thumbs').children) thumb.setAttribute('aria-pressed', thumb === button);
    $('#item-name').textContent = name;
    $('#edit-study').textContent = 'Edit ' + name;
    $('#edit-study').href = link.href;
    $('.number b').textContent = String(id + 1).padStart(2, '0');
    split.value = id === 0 ? 48 : 50;
    syncSplit();
    if (!matchMedia('(prefers-reduced-motion:reduce)').matches)
      $('.art').animate(
        [
          { opacity: 0.2, transform: 'translateY(6px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 320 },
      );
  };
  $('.thumbs').append(button);
  const link = document.createElement('a');
  link.className = 'work';
  link.dataset.id = id;
  link.href = 'studio.html?study=' + id;
  link.innerHTML =
    '<span class="frame"><span class="photo"></span></span><strong>' +
    name +
    '</strong><small>' +
    type +
    '</small>';
  $('.works').append(link);
}

const menu = $('#menu'),
  toggle = $('.menu-toggle');
function setMenu(open) {
  menu.classList.toggle('open', open);
  toggle.setAttribute('aria-expanded', open);
}
toggle.onclick = () => {
  const open = !menu.classList.contains('open');
  setMenu(open);
  if (open) menu.querySelector('a').focus({ preventScroll: true });
};
document.addEventListener('click', (e) => {
  if (!toggle.contains(e.target)) setMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menu.classList.contains('open')) {
    setMenu(false);
    toggle.focus();
  }
});

const chapters = [...document.querySelectorAll('.chapter')];
const play = $('#play'),
  scrub = $('#scrub'),
  study = $('.study');
let running = false,
  frame,
  userControl = false,
  index = -1;
function show(time) {
  scrub.value = time;
  const step = Math.min(4, Math.floor(time / 200));
  if (index === step) return;
  index = step;
  chapters.forEach((el, i) => el.setAttribute('aria-pressed', i === step));
  study.dataset.step = step;
  $('.readout').textContent = chapters[step].querySelector('b').textContent;
}
function pause() {
  cancelAnimationFrame(frame);
  running = false;
  play.setAttribute('aria-label', 'Play process');
  play.querySelector('path').setAttribute('d', 'M7 4v16l13-8Z');
}
function start(time = 0) {
  pause();
  userControl = true;
  running = true;
  play.setAttribute('aria-label', 'Pause process');
  play.querySelector('path').setAttribute('d', 'M6 5h4v14H6zm8 0h4v14h-4Z');
  const begin = performance.now() - time * 14;
  function tick(now) {
    const pos = Math.max(0, (now - begin) / 14);
    show(Math.min(pos, 1000));
    if (pos < 1000) frame = requestAnimationFrame(tick);
    else pause();
  }
  frame = requestAnimationFrame(tick);
}
chapters.forEach(
  (el, i) =>
    (el.onclick = () => {
      userControl = true;
      pause();
      show(i * 200);
    }),
);
play.onclick = () => (running ? pause() : start(+scrub.value === 1000 ? 0 : +scrub.value));
scrub.oninput = () => {
  userControl = true;
  pause();
  show(+scrub.value);
};
$('#watch').onclick = () => {
  $('#process').scrollIntoView();
  start();
};
const sections = [...document.querySelectorAll('main > section')];
const navLinks = [...menu.children];
function scrollUpdate() {
  const height = innerHeight,
    process = sections[1].getBoundingClientRect();
  let current = 0;
  sections.forEach((section, i) => {
    if (section.getBoundingClientRect().top < height * 0.46) current = i;
  });
  if (document.documentElement.scrollHeight - scrollY - height < 5) current = 2;
  navLinks.forEach((a, i) => {
    if (i === current) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (!userControl && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const distance = (height * 0.64 - process.top) / (height * 0.28 + process.height * 0.36);
    show(Math.max(0, Math.min(1000, distance * 1000)));
  }
  if (process.bottom <= 0 || process.top >= height) {
    pause();
    userControl = false;
  }
}
show(0);
scrollUpdate();
window.addEventListener('scroll', scrollUpdate, { passive: true });
