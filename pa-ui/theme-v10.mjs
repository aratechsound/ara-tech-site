const storageKey = 'paui-case-desk-theme';
const root = document.documentElement;
const skin = document.querySelector('#desk-skin');

function applyTheme(theme) {
  const selected = [...skin.options].some(option => option.value === theme) ? theme : 'dark';
  root.dataset.theme = selected;
  skin.value = selected;
  const logo = selected === 'light' ? 'black' : 'white';
  for (const image of document.querySelectorAll('.brand img')) {
    image.src = '/img/ara-tech-logo-horizontal-' + logo + '.png';
  }
  try {
    localStorage.setItem(storageKey, selected);
  } catch {
    // The selection remains active for this page when storage is unavailable.
  }
}

let initial = 'dark';
try {
  initial = localStorage.getItem(storageKey) || initial;
} catch {
  // Use the default when browser storage is unavailable.
}
applyTheme(initial);
skin.addEventListener('change', () => applyTheme(skin.value));

const rail = document.querySelector('.aside');
const railToggle = document.querySelector('#mobile-case-list');
const railClose = document.querySelector('#mobile-case-close');
const backdrop = document.querySelector('#mobile-case-backdrop');
function setRailOpen(open) {
  rail.classList.toggle('mobile-open', open);
  backdrop.hidden = !open;
  railToggle.setAttribute('aria-expanded', String(open));
}
railToggle.addEventListener('click', () => setRailOpen(true));
railClose.addEventListener('click', () => { setRailOpen(false); railToggle.focus(); });
backdrop.addEventListener('click', () => { setRailOpen(false); railToggle.focus(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && rail.classList.contains('mobile-open')) {
    setRailOpen(false);
    railToggle.focus();
  }
});
document.querySelector('#case-list').addEventListener('click', event => {
  if (event.target.closest('[data-case]') && matchMedia('(max-width: 1080px)').matches) setRailOpen(false);
});
matchMedia('(min-width: 1081px)').addEventListener('change', event => {
  if (event.matches) setRailOpen(false);
});
