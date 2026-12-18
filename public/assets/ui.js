/* Dropdowns, saved words, bank details and invoice pictures. */

/** Draws a dropdown in the site's own style. The real <select> stays underneath, so forms and scripts keep working with it. */
let ddCount = 0;
function dropdown(sel) {
  if (sel.dataset.dd || sel.multiple) return;
  sel.dataset.dd = 1;
  const label = sel.labels?.[0], name = sel.getAttribute('aria-label') || [...(label?.childNodes || [])].filter(n => n !== sel && !n.contains?.(sel)).map(n => n.textContent).join(' ').trim();
  const box = document.createElement('span'), btn = document.createElement('button'), id = `dd${++ddCount}`;
  box.className = 'dd';
  btn.type = 'button';
  btn.className = 'ddbtn';
  btn.setAttribute('role', 'combobox');
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
  sel.before(box);
  box.append(btn, sel);
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  if (label?.htmlFor) label.addEventListener('click', ev => { ev.preventDefault(); btn.focus(); });
  let pop = null, closedAt = 0, at = -1, typed = '', typedAt = 0;
  const sync = () => {
    const text = sel.selectedOptions[0]?.text || '', pic = sel.selectedOptions[0]?.dataset.pic;
    btn.firstChild.textContent = text;
    let img = btn.querySelector('img');
    if (pic) { if (!img) { img = document.createElement('img'); img.alt = ''; img.className = 'pagepic tiny'; btn.prepend(img); } if (img.getAttribute('src') !== pic) img.src = pic; } else img?.remove();
    btn.setAttribute('aria-label', `${name}: ${text}`);
    btn.disabled = sel.disabled;
    box.hidden = sel.hidden;
  };
  // Scripts that set the value directly are noticed too.
  for (const k of ['value', 'selectedIndex']) {
    const real = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, k);
    Object.defineProperty(sel, k, { configurable: true, get() { return real.get.call(sel); }, set(v) { real.set.call(sel, v); sync(); } });
  }
  sel.addEventListener('change', sync);
  sel.form?.addEventListener('reset', () => setTimeout(sync));
  new MutationObserver(sync).observe(sel, { childList: true, attributes: true, attributeFilter: ['hidden', 'disabled'] });
  const items = () => [...pop.querySelectorAll('[role=option]:not([hidden])')];
  const mark = i => {
    const all = items();
    all.forEach(x => x.classList.remove('at'));
    at = Math.max(0, Math.min(all.length - 1, i));
    const x = all[at], holder = pop.querySelector('input') || btn;
    if (!x) return holder.removeAttribute('aria-activedescendant');
    x.classList.add('at');
    x.scrollIntoView({ block: 'nearest' });
    holder.setAttribute('aria-activedescendant', x.id);
  };
  const choose = x => {
    close();
    btn.focus();
    if (!x || x.getAttribute('aria-disabled')) return;
    if (sel.selectedIndex === +x.dataset.i) return;
    sel.selectedIndex = +x.dataset.i;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const close = () => { if (pop) pop.hidePopover(); };
  const away = ev => { if (pop && !pop.contains(ev.target)) close(); };
  function open() {
    pop = document.createElement('div');
    pop.className = 'ddpop';
    pop.popover = 'auto';
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', name);
    list.id = id;
    [...sel.options].forEach((o, i) => {
      const x = document.createElement('div');
      x.setAttribute('role', 'option');
      x.id = `${id}-${i}`;
      x.dataset.i = i;
      x.textContent = o.text || ' ';
      if (o.dataset.pic) { const img = document.createElement('img'); img.src = o.dataset.pic; img.alt = ''; img.className = 'pagepic tiny'; x.prepend(img); x.classList.add('withpic'); }
      x.setAttribute('aria-selected', i === sel.selectedIndex);
      if (o.disabled) x.setAttribute('aria-disabled', 'true');
      list.append(x);
    });
    if (sel.options.length > 10) {
      const find = document.createElement('input');
      find.type = 'search';
      find.placeholder = 'Search';
      find.setAttribute('aria-label', `Search ${name}`);
      find.setAttribute('aria-controls', id);
      find.oninput = ev => { ev.stopPropagation(); const s = find.value.trim().toLowerCase(); list.childNodes.forEach(x => { x.hidden = !x.textContent.toLowerCase().includes(s); }); mark(0); };
      find.onkeydown = keys;
      pop.append(find);
    }
    pop.append(list);
    (sel.closest('dialog') || document.body).append(pop);
    list.onclick = ev => { const x = ev.target.closest('[role=option]'); if (x) choose(x); };
    list.onpointermove = ev => { const x = ev.target.closest('[role=option]'); if (x && !x.classList.contains('at')) { items().forEach(y => y.classList.remove('at')); x.classList.add('at'); at = items().indexOf(x); } };
    const mine = pop;
    pop.addEventListener('toggle', ev => {
      if (ev.newState !== 'closed') return;
      closedAt = Date.now();
      btn.setAttribute('aria-expanded', 'false');
      btn.removeAttribute('aria-activedescendant');
      removeEventListener('scroll', away, true);
      removeEventListener('resize', close);
      mine.remove();
      if (pop === mine) pop = null;
    });
    pop.showPopover();
    if (matchMedia('(max-width: 760px)').matches) {   // phones: a sheet from the bottom
      pop.classList.add('sheet');
      Object.assign(pop.style, { width: 'auto', maxHeight: '70vh', left: '0', right: '0', top: 'auto', bottom: '0' });
      btn.setAttribute('aria-expanded', 'true');
      btn.setAttribute('aria-controls', id);
      pop.querySelector('input')?.focus();
      mark(Math.max(0, sel.selectedIndex));
      addEventListener('resize', close);
      return;
    }
    const r = btn.getBoundingClientRect(), wide = Math.min(innerWidth - 16, Math.max(r.width, 190)), below = innerHeight - r.bottom - 14, above = r.top - 14, up = below < 220 && above > below;
    Object.assign(pop.style, { width: `${wide}px`, maxHeight: `${Math.min(340, up ? above : below)}px`, left: `${Math.max(8, Math.min(r.left, innerWidth - wide - 8))}px`, top: up ? 'auto' : `${r.bottom + 6}px`, bottom: up ? `${innerHeight - r.top + 6}px` : 'auto' });
    btn.setAttribute('aria-expanded', 'true');
    btn.setAttribute('aria-controls', id);
    pop.querySelector('input')?.focus();
    mark(Math.max(0, sel.selectedIndex));
    addEventListener('scroll', away, true);
    addEventListener('resize', close);
  }
  function keys(ev) {
    const k = ev.key;
    if (!pop) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { ev.preventDefault(); open(); }
      else if (k.length === 1 && !ev.ctrlKey && !ev.metaKey) { open(); }
      else return;
      if (k.length > 1 || k === ' ') return;
    }
    if (k === 'ArrowDown' || k === 'ArrowUp') { ev.preventDefault(); mark(at + (k === 'ArrowDown' ? 1 : -1)); }
    else if (k === 'Home' || k === 'End') { ev.preventDefault(); mark(k === 'Home' ? 0 : 1e6); }
    else if (k === 'Enter' || (k === ' ' && !pop.querySelector('input'))) { ev.preventDefault(); ev.stopPropagation(); choose(items()[at]); }
    else if (k === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); btn.focus(); }
    else if (k === 'Tab') close();
    else if (k.length === 1 && !pop.querySelector('input')) {
      typed = Date.now() - typedAt > 700 ? k : typed + k;
      typedAt = Date.now();
      const i = items().findIndex(x => x.textContent.toLowerCase().startsWith(typed.toLowerCase()));
      if (i >= 0) mark(i);
    }
  }
  btn.onkeydown = keys;
  btn.onclick = () => { if (pop) close(); else if (Date.now() - closedAt > 250) open(); };
  sync();
}
if ('popover' in HTMLElement.prototype) {
  document.querySelectorAll('select').forEach(dropdown);
  new MutationObserver(all => all.forEach(m => m.addedNodes.forEach(n => {
    if (n.nodeType !== 1) return;
    if (n.matches('select')) dropdown(n); else n.querySelectorAll('select').forEach(dropdown);
  }))).observe(document.body, { childList: true, subtree: true });
}

/** A small button beside a field: save what is written, or use something saved before. */
function savedWords(input, kind) {
  if (!input || input.dataset.words) return;
  input.dataset.words = 1;
  const wrap = document.createElement('span'), btn = document.createElement('button'), what = kind === 'link' ? 'link' : 'headline';
  wrap.className = 'words';
  if (input.dataset.for) { wrap.dataset.for = input.dataset.for; wrap.hidden = input.hidden; }
  btn.type = 'button';
  btn.setAttribute('aria-label', `Saved ${what}s`);
  btn.title = `Saved ${what}s`;
  btn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v16l-5-4-5 4z"/></svg>';
  input.before(wrap);
  wrap.append(input, btn);
  btn.onclick = async () => {
    const pop = document.createElement('div');
    pop.className = 'ddpop wordpop';
    pop.popover = 'auto';
    pop.innerHTML = '<p class="muted">Loading</p>';
    document.body.append(pop);
    pop.addEventListener('toggle', ev => { if (ev.newState === 'closed') pop.remove(); });
    pop.showPopover();
    const r = wrap.getBoundingClientRect(), wide = Math.min(innerWidth - 16, Math.max(260, r.width));
    Object.assign(pop.style, { width: `${wide}px`, maxHeight: '320px', left: `${Math.max(8, Math.min(r.right - wide, innerWidth - wide - 8))}px`, top: innerHeight - r.bottom > 240 ? `${r.bottom + 6}px` : 'auto', bottom: innerHeight - r.bottom > 240 ? 'auto' : `${innerHeight - r.top + 6}px` });
    const draw = (presets, err = '') => {
      const list = presets.filter(p => p.kind === kind), now = input.value.trim();
      pop.replaceChildren();
      if (err) { const p = document.createElement('p'); p.className = 'err'; p.textContent = err; pop.append(p); }
      if (now && !list.some(p => p.data.text === now)) {
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'saveit';
        save.textContent = `Save “${now.length > 44 ? `${now.slice(0, 44)}…` : now}”`;
        save.onclick = async () => { try { draw((await api('preset_save', form({ kind, text: now }))).presets); } catch (ex) { draw(presets, ex.message); } };
        pop.append(save);
      }
      for (const p of list) {
        const row = document.createElement('div'), use = document.createElement('button'), off = document.createElement('button');
        row.className = 'saved';
        use.type = off.type = 'button';
        use.textContent = p.data.text;
        off.textContent = 'Remove';
        off.setAttribute('aria-label', `Remove ${p.data.text}`);
        use.onclick = () => { input.value = p.data.text; input.dispatchEvent(new Event('input', { bubbles: true })); pop.hidePopover(); };
        off.onclick = async () => { try { draw((await api('preset_delete', form({ id: p.id }))).presets); } catch (ex) { draw(presets, ex.message); } };
        row.append(use, off);
        pop.append(row);
      }
      if (!pop.childNodes.length) { const p = document.createElement('p'); p.className = 'muted'; p.textContent = `Nothing saved yet. Write a ${what}, then tap here to save it.`; pop.append(p); }
    };
    try { draw((await api('presets', form({}))).presets); } catch (ex) { draw([], ex.message); }
  };
}

/* Bank transfer: tap a bank to see its details, tap Copy to copy one. */
document.querySelectorAll('.bank input').forEach((b, i) => { b.onchange = () => document.querySelectorAll('.bankinfo').forEach(x => { x.hidden = +x.dataset.bank !== i; }); if (b.checked) b.onchange(); });
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-copytext]');
  if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copytext); b.textContent = 'Copied'; } catch { getSelection().selectAllChildren(b.previousElementSibling); b.textContent = 'Selected'; }
  setTimeout(() => { b.textContent = 'Copy'; }, 2000);
});
document.querySelectorAll('[data-addrow]').forEach(b => {
  b.onclick = () => {
    const rows = b.parentElement.querySelectorAll('.bankrow'), x = rows[rows.length - 1].cloneNode(true);
    if (rows.length >= 12) return;
    x.querySelectorAll('input').forEach(f => { f.value = ''; f.name = f.name.replace(/\[\d+\]/, `[${rows.length}]`); });
    b.before(x);
    $('input', x).focus();
  };
});
document.querySelectorAll('[data-filter]').forEach(f => { f.oninput = () => { const s = f.value.trim().toLowerCase(); f.nextElementSibling.querySelectorAll('li').forEach(li => { li.hidden = !$('strong', li).textContent.toLowerCase().includes(s); }); }; });

/* ---- Invoice ---- */
document.querySelectorAll('[data-invoice]').forEach(setUpInvoice);
async function setUpInvoice(box) {
  const d = JSON.parse(box.dataset.invoice), c = $('canvas', box);
  try { await Promise.all(['400 24px Kantumruy', '700 24px Kantumruy'].map(f => document.fonts.load(f, 'Aaក'))); } catch { /* the device's own font is used */ }
  drawInvoice(c, d);
  box.querySelectorAll('[data-save-as]').forEach(b => {
    b.onclick = () => c.toBlob(blob => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `invoice-${d.no}.${b.dataset.saveAs}`.replace(/[^\w.-]/g, '-');
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }, b.dataset.saveAs === 'png' ? 'image/png' : 'image/jpeg', 0.93);
  });
  $('[data-print]', box).onclick = () => print();
}
function drawInvoice(c, d) {
  const g = c.getContext('2d'), W = c.width, H = c.height, L = 100, R = W - 100, ink = '#1d2024', soft = '#5a616b';
  const cash = n => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const day = s => new Date(s).toLocaleDateString(LOC || 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const font = (size, bold) => { g.font = `${bold ? 700 : 400} ${size}px Kantumruy, "Noto Sans Khmer", "Khmer OS", sans-serif`; };
  const put = (t, x, y, { size = 26, bold = false, color = ink, right = false } = {}) => { font(size, bold); g.fillStyle = color; g.textAlign = right ? 'right' : 'left'; g.fillText(t, x, y); };
  /** Writes text inside a width, over several lines, and returns where the next line goes. */
  const flow = (t, x, y, wide, opt = {}) => {
    const step = (opt.size || 26) * 1.45;
    font(opt.size || 26, opt.bold);
    for (const para of String(t).split('\n')) {
      let line = '';
      const parts = para.match(/\S+\s*|\s+/g) || [''];
      for (let w of parts) {
        if (g.measureText(line + w).width <= wide) { line += w; continue; }
        if (line.trim()) { put(line, x, y, opt); y += step; line = ''; }
        while (g.measureText(w).width > wide) { let n = w.length; while (n > 1 && g.measureText(w.slice(0, n)).width > wide) n--; put(w.slice(0, n), x, y, opt); y += step; w = w.slice(n); }
        line = w;
      }
      put(line, x, y, opt);
      y += step;
    }
    return y;
  };
  const rule = (y, thick = 2, color = '#dfe3e7') => { g.fillStyle = color; g.fillRect(L, y, R - L, thick); };
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.fillStyle = d.accent;
  g.fillRect(0, 0, W, 18);
  g.beginPath();
  g.roundRect(L, 92, 76, 76, 20);
  g.fill();
  const [r, gr, b] = [1, 3, 5].map(i => parseInt(d.accent.slice(i, i + 2), 16));
  font(44, true);
  g.textAlign = 'center';
  g.fillStyle = r * 0.299 + gr * 0.587 + b * 0.114 > 130 ? ink : '#fff';
  g.fillText(d.letter, L + 38, 146);
  let y = flow(d.seller.name, L + 98, 130, 520, { size: 36, bold: true });
  if (d.seller.about) y = flow(d.seller.about, L + 98, y - 8, 520, { size: 22, color: soft });
  put(T('Invoice'), R, 140, { size: 60, bold: true, right: true });
  put(d.no, R, 186, { size: 28, color: soft, right: true });
  const tag = d.paid ? T('PAID') : T('NOT PAID');
  font(24, true);
  const tw = g.measureText(tag).width + 44;
  g.fillStyle = d.paid ? '#d7f0ea' : '#ffe9c2';
  g.beginPath();
  g.roundRect(R - tw, 212, tw, 48, 24);
  g.fill();
  put(tag, R - 22, 245, { size: 24, bold: true, color: d.paid ? '#0c6a5b' : '#8a4b00', right: true });

  y = Math.max(y + 40, 350);
  rule(y - 50);
  put(T('Billed to'), L, y, { size: 22, color: soft });
  let left = flow(d.client.name, L, y + 42, 500, { size: 30, bold: true });
  left = flow(d.client.email, L, left, 500, { size: 24 });
  if (d.client.about) left = flow(d.client.about, L, left, 500, { size: 24, color: soft });
  let right = y;
  for (const [k, v] of [[T('Invoice date'), day(d.made)], [T('Order'), String(d.order)], ...(d.paid ? [[T('Paid on'), day(d.paid_at)], [T('Paid with'), d.method]] : []), ...(d.ref ? [[T('Reference'), d.ref]] : [])]) {
    put(k, 660, right, { size: 22, color: soft });
    right = flow(v, 840, right, R - 840, { size: 24 }) + 10;
  }
  y = Math.max(left, right) + 50;
  g.fillStyle = '#eef1f3';
  g.beginPath();
  g.roundRect(L, y, R - L, 64, 14);
  g.fill();
  put(T('Description'), L + 28, y + 41, { size: 24, bold: true });
  put(T('Amount'), R - 28, y + 41, { size: 24, bold: true, right: true });
  y += 116;
  put(cash(d.full), R - 28, y, { size: 28, right: true });
  y = flow(T(d.item), L + 28, y, 700, { size: 28, bold: true });
  if (d.order_note) y = flow(d.order_note, L + 28, y, 700, { size: 24, color: soft });
  y += 14;
  rule(y);
  y += 56;
  if (d.full - d.total > 0.004) {
    put(`-${cash(d.full - d.total)}`, R - 28, y, { size: 26, right: true });
    y = flow(d.why ? d.why.split(', ').map(w => T(w)).join(', ') : T('Discount'), L + 28, y, 700, { size: 26 }) + 14;
  }
  put(d.paid ? T('Total paid') : T('Total to pay'), L + 28, y + 24, { size: 34, bold: true });
  put(cash(d.total), R - 28, y + 26, { size: 46, bold: true, right: true });
  if (d.riel) put(T(`Paid as ${d.riel.toLocaleString('en-US')} KHR`), R - 28, y + 70, { size: 24, color: soft, right: true });
  rule(H - 150);
  if (d.note) flow(T(d.note), L, H - 100, R - L, { size: 24, color: soft });
}
