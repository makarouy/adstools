/* Translates text that scripts add to the page, with the same word list the server uses. */
const LOC = document.documentElement.lang === 'km' ? 'km-KH' : undefined;
const T = (() => {
  const L = document.documentElement.lang === 'km' && window.LANG_KM;
  if (!L) return s => s;
  const pats = L.pats.map(([re, km]) => [new RegExp(`^${re}$`, 's'), km]);
  const tr = (s, depth = 0) => {
    if (!s) return s;
    if (Object.prototype.hasOwnProperty.call(L.exact, s)) return L.exact[s];
    if (depth > 1 || !/[A-Za-z]/.test(s)) return s;
    for (const [re, km] of pats) {
      const m = s.match(re);
      if (m) return km.replace(/\{(\d)\}/g, (_, i) => tr(m[+i] ?? '', depth + 1));
    }
    return s;
  };
  const ATTRS = ['placeholder', 'aria-label', 'title', 'alt', 'data-confirm', 'data-hint'];
  const skip = el => !el || el.closest('script,style,[contenteditable],[translate=no]');
  const typed = el => el.closest('textarea');   // what people type is never changed, only the hint
  const text = n => {
    if (skip(n.parentElement) || typed(n.parentElement)) return;
    const raw = n.data, key = raw.replace(/\s+/g, ' ').trim();
    if (!key) return;
    const out = tr(key);
    if (out !== key) n.data = (/^\s/.test(raw) ? ' ' : '') + out + (/\s$/.test(raw) ? ' ' : '');
  };
  const attrs = el => { if (skip(el)) return; for (const a of ATTRS) { const v = el.getAttribute(a); if (v) { const out = tr(v.trim()); if (out !== v.trim()) el.setAttribute(a, out); } } };
  const walk = root => {
    if (root.nodeType === 3) return text(root);
    if (root.nodeType !== 1) return;
    attrs(root);
    root.querySelectorAll(ATTRS.map(a => `[${a}]`).join(',')).forEach(attrs);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) text(n);
  };
  const start = () => {
    walk(document.body);
    new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') text(m.target);
        else if (m.type === 'attributes') attrs(m.target);
        else m.addedNodes.forEach(walk);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  return tr;
})();
