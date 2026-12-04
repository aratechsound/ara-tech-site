const storageKey = 'paui-case-desk-theme';
const root = document.documentElement;
const controls = document.querySelectorAll('[data-theme-choice]');

function applyTheme(theme) {
  const selected = theme === 'light' ? 'light' : 'dark';
  root.dataset.theme = selected;
  controls.forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === selected));
  });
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
controls.forEach(button => button.addEventListener('click', () => applyTheme(button.dataset.themeChoice)));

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
  if (event.target.closest('[data-case]') && matchMedia('(max-width: 760px)').matches) setRailOpen(false);
});
matchMedia('(min-width: 761px)').addEventListener('change', event => {
  if (event.matches) setRailOpen(false);
});
