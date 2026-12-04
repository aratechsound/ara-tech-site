const mailElements = new Set(['table','tbody','thead','tfoot','tr','td','th','p','br','a','div',
  'span','strong','b','em','i','ul','ol','li','hr','img','header','footer','main']);
const layoutAttributes = ['style','role','width','height','cellspacing','cellpadding','border','align','alt'];
const localImages = new Set([
  '/img/ara-tech-logo-horizontal-white.png',
  '/img/ara-tech-logo-horizontal-black.png',
  '/img/ara-tech-line-official-qr.png'
]);

function previewDocument(html) {
  const source = document.createElement('template');
  source.innerHTML = html;
  const output = document.createElement('template');
  function append(parent, node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.nodeValue));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || !mailElements.has(node.localName)) return;
    const item = document.createElement(node.localName);
    for (const name of layoutAttributes) {
      if (node.hasAttribute(name)) item.setAttribute(name, node.getAttribute(name));
    }
    if (node.localName === 'img') {
      const path = (node.getAttribute('src') || '').replace(/^https:\/\/ara-tech\.cc(?=\/)/, '');
      if (!localImages.has(path)) return;
      item.src = path;
    }
    for (const child of node.childNodes) append(item, child);
    parent.append(item);
  }
  for (const child of source.content.childNodes) append(output.content, child);
  const imageSources=[...localImages].map(path=>new URL(path,location.href).href).join(' ');
  // The frame permits parent inspection for sizing. The markup has no links,
  // forms or active elements, and the frame cannot execute scripts or navigate.
  return '<!doctype html><html lang="ja"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src '+imageSources+'; '+
    'style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'">'+
    '<style>html,body{margin:0;padding:0;background:#f3f6f9;color:#1f2933;'+
    'overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans JP","Yu Gothic",Meiryo,sans-serif}</style>'+
    '</head><body>'+output.innerHTML+'</body></html>';
}

export function createMailReview(frame) {
  let observer;
  function measure() {
    if (!frame.hasAttribute('srcdoc')) return;
    const body = frame.contentDocument?.body;
    if (!body) return;
    const resize = () => {
      const height = Math.ceil(body.getBoundingClientRect().height);
      if (height > 0) frame.style.height = height + 'px';
    };
    observer?.disconnect();
    observer = new ResizeObserver(resize);
    observer.observe(body);
    resize();
  }
  frame.addEventListener('load', measure);
  function clear() {
    observer?.disconnect();
    frame.removeAttribute('srcdoc');
    frame.style.removeProperty('height');
  }
  return {
    show(html){ frame.srcdoc = previewDocument(html); },
    clear,
    dispose(){ clear(); frame.removeEventListener('load',measure); }
  };
}
