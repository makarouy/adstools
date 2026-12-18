/* Charts for the dashboard. Everything is drawn here, with no outside library. */
const svg = (tag, attrs = {}, ...kids) => { const x = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) x.setAttribute(k, attrs[k]); x.append(...kids); return x; };
const node = (tag, cls = '', text = '') => { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== '') x.textContent = text; return x; };
const num = n => n.toLocaleString(LOC, { maximumFractionDigits: n < 10 ? 1 : 0 });

/** One floating note for the whole page. */
function tip(ev, title, lines) {
  let t = $('.tip');
  if (!title) { t?.remove(); return; }
  if (!t) { t = node('div', 'tip'); document.body.append(t); }
  t.replaceChildren(node('strong', '', title), ...lines.map(([cls, text]) => node('span', cls ? `k ${cls}` : '', text)));
  const r = t.getBoundingClientRect();
  t.style.left = `${Math.max(8, Math.min(ev.clientX - r.width / 2, innerWidth - r.width - 8))}px`;
  t.style.top = `${ev.clientY - r.height - 16 < 8 ? ev.clientY + 22 : ev.clientY - r.height - 16}px`;
}
/** Round numbers for the scale: 0, 5, 10 and so on. */
function steps(max) {
  const raw = Math.max(1, max) / 4, p = 10 ** Math.floor(Math.log10(raw)), s = Math.max(1, [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= raw));
  const out = [];
  for (let v = 0; v < max + s; v += s) out.push(v);
  return out.length > 1 ? out : [0, 1];
}
/** Columns over time. rows: [{label, long, parts: [[class, name, value]]}] */
function columns(box, rows, unit = '') {
  box.replaceChildren();
  const W = Math.max(180, box.clientWidth), H = +box.dataset.h || 220, left = W < 280 ? 30 : 44, bottom = 26, total = r => r.parts.reduce((n, p) => n + p[2], 0), ticks = steps(Math.max(...rows.map(total)));
  const top = ticks[ticks.length - 1], y = v => 10 + (H - bottom - 10) * (1 - v / top), slot = (W - left) / rows.length, wide = Math.min(26, slot * 0.66);
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `${box.dataset.name || 'Chart'}: ${num(rows.reduce((n, r) => n + total(r), 0))} in all` });
  s.append(svg('defs', {}, svg('linearGradient', { id: 'teal', x1: 0, x2: 0, y1: 0, y2: 1 }, svg('stop', { offset: 0, 'stop-color': '#6dc0b3' }), svg('stop', { offset: 1, 'stop-color': '#3f6563' }))));
  for (const v of ticks) s.append(svg('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: v ? 'grid' : 'base' }), svg('text', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, unit + num(v)));
  const every = Math.ceil(rows.length / Math.max(2, Math.floor((W - left) / (rows[0].label.length < 4 ? 20 : 74))));
  rows.forEach((r, i) => {
    const x = left + slot * i, cx = x + slot / 2, g = svg('g');
    let at = 0;
    const filled = r.parts.filter(p => p[2]);
    filled.forEach(([cls, , v], k) => {
      const h = y(at) - y(at + v), yy = y(at + v), last = k === filled.length - 1, hh = Math.max(1, h - (k ? 2 : 0)), rr = last ? Math.min(4, hh, wide / 2) : 0, l = cx - wide / 2;
      g.append(svg('path', { class: `bar ${cls}`, d: `M${l} ${yy + hh}V${yy + rr}q0 ${-rr} ${rr} ${-rr}h${wide - 2 * rr}q${rr} 0 ${rr} ${rr}V${yy + hh}z` }));
      at += v;
    });
    if ((rows.length - 1 - i) % every === 0) g.append(svg('text', { x: Math.min(cx, W - (r.label.length < 4 ? 6 : 22)), y: H - 6, 'text-anchor': 'middle' }, r.label));
    const hit = svg('rect', { x, y: 0, width: slot, height: H - bottom, class: 'hit' });
    hit.onpointermove = ev => tip(ev, r.long || r.label, r.parts.map(([cls, name, v]) => [r.parts.length > 1 ? cls : '', `${name ? `${name}: ` : ''}${unit}${unit ? v.toFixed(2) : num(v)}`]));
    hit.onpointerleave = () => tip();
    g.append(hit);
    s.append(g);
  });
  box.append(s);
}
/** Names with a bar and a number. rows: [[name, value, small text]] */
function ranking(box, rows, none, pics = {}) {
  box.replaceChildren();
  if (!rows.length) return box.append(node('p', 'muted', none));
  const top = Math.max(...rows.map(r => r[1]), 1), ul = node('ul', 'rank');
  for (const [name, v, small] of rows) {
    const li = node('li'), bar = node('span', 'track'), fill = node('span');
    fill.style.width = `${(v / top) * 100}%`;
    bar.append(fill);
    const label = node('strong', '', name);
    if (pics[name]) { const img = node('img', 'pagepic tiny'); img.src = pics[name]; img.alt = ''; label.prepend(img); }
    li.append(label, node('b', '', num(v)), bar, node('small', '', small));
    ul.append(li);
  }
  box.append(ul);
}

document.querySelectorAll('[data-series]').forEach(box => {
  const rows = JSON.parse(box.dataset.series).map(([d, n, bad]) => {
    const month = d.length === 7, at = new Date(`${month ? `${d}-15` : d}T12:00:00`);
    return { label: at.toLocaleDateString(LOC, month ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' }), long: at.toLocaleDateString(LOC, month ? { month: 'long', year: 'numeric' } : { dateStyle: 'medium' }),
      parts: bad === undefined ? [['main', '', n]] : [['sent', T('Published'), n], ['failed', T('Failed'), bad]] };
  });
  columns(box, rows, box.dataset.unit);
  new ResizeObserver(() => { if (box.isConnected && box.clientWidth !== +box.dataset.w) { box.dataset.w = box.clientWidth; columns(box, rows, box.dataset.unit); } }).observe(box);
});
/* Bars drawn on the server keep their length in data-w, since the page allows no inline styles. */
document.querySelectorAll('.track [data-w]').forEach(x => { x.style.width = `${Math.max(0, Math.min(100, +x.dataset.w))}%`; });

if ($('#dash')) setUpDashboard($('#dash'));
function setUpDashboard(dash) {
  const TYPES = JSON.parse(dash.dataset.types), DAY = 864e5;
  const all = JSON.parse(dash.dataset.sent).map(([at, ok, page, type, got, text]) => ({ at: new Date(at * 1000), ok, page, type, got, text, act: got ? got[0] + got[1] + got[2] : 0 }));
  const cell = k => $(`[data-k=${k}]`, dash), chart = k => $(`[data-chart=${k}]`, dash), start = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const sum = (list, f) => list.reduce((n, x) => n + f(x), 0), one = (n, w) => `${num(n)} ${w}${n === 1 ? '' : 's'}`;
  const dial = (k, p) => { cell(k).textContent = `${p}%`; $('.arc', cell(k).parentElement).setAttribute('stroke-dasharray', `${p} 100`); };
  function change(el, now, was, days) {
    el.className = '';
    if (!was) { el.textContent = now ? `None in the ${days} days before` : ''; return; }
    const p = Math.round((now / was - 1) * 100);
    el.textContent = p ? `${p > 0 ? 'Up' : 'Down'} ${Math.abs(p)}% from the ${days} days before` : `Same as the ${days} days before`;
    el.className = p > 0 ? 'up' : p < 0 ? 'down' : '';
  }
  function draw() {
    tip();
    const days = +$('#ddays').value, page = $('#dpage').value, today = start(new Date()), from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1), before = new Date(from - days * DAY);
    const mine = all.filter(x => !page || x.page === page), list = mine.filter(x => x.at >= from), old = mine.filter(x => x.at < from && x.at >= before), sent = list.filter(x => x.ok), known = sent.filter(x => x.got);
    cell('sent').textContent = num(sent.length);
    change(cell('sentd'), sent.length, old.filter(x => x.ok).length, days);
    cell('act').textContent = num(sum(sent, x => x.act));
    change(cell('actd'), sum(sent, x => x.act), sum(old, x => x.act), days);
    dial('rate', list.length ? Math.floor((sent.length / list.length) * 100) : 0);
    cell('rated').textContent = list.length ? `${num(sent.length)} of ${num(list.length)}` : 'No posts yet';
    const kinds = new Map(), active = new Set(sent.map(x => x.page)).size, pages = $('#dpage').options.length - 1;
    for (const x of sent) kinds.set(x.type, (kinds.get(x.type) || 0) + 1);
    const [fav, n] = [...kinds].sort((a, b) => b[1] - a[1])[0] || ['', 0];
    if (cell('fmt')) { cell('fmt').textContent = fav ? TYPES[fav] : 'No posts yet'; cell('fmtn').textContent = one(n, 'post'); dial('fmtp', sent.length ? Math.round((n / sent.length) * 100) : 0); }
    cell('pgn').textContent = page ? (active ? 'Yes' : 'No') : `${active} of ${pages}`;
    dial('pgp', page ? active * 100 : Math.min(100, Math.round((active / pages) * 100)));
    dial('day', +cell('day').dataset.set);
    ['likes', 'comments', 'shares'].forEach((k, i) => { cell(k).textContent = num(sum(known, x => x.got[i])); });
    cell('each').textContent = known.length ? num(sum(known, x => x.act) / known.length) : '0';
    columns(chart('week'), Array.from({ length: 7 }, (_, i) => { const day = new Date(2024, 0, 1 + i), got = sent.filter(x => (x.at.getDay() + 6) % 7 === i).length; return { label: day.toLocaleDateString(LOC, { weekday: 'narrow' }), long: day.toLocaleDateString(LOC, { weekday: 'long' }), parts: [['main', 'Sent', got]] }; }));
    // Days, or whole weeks when there are many.
    const size = days > 45 ? 7 : 1, slots = [];
    for (let i = days - 1; i >= 0; i -= size) slots.push({ a: new Date(today.getFullYear(), today.getMonth(), today.getDate() - i), b: new Date(today.getFullYear(), today.getMonth(), today.getDate() - Math.max(-1, i - size)), sent: 0, failed: 0, act: 0 });
    for (const x of list) { const s = slots.find(q => x.at >= q.a && x.at < q.b); if (!s) continue; x.ok ? s.sent++ : s.failed++; s.act += x.ok ? x.act : 0; }
    const label = d => d.toLocaleDateString(LOC, { day: 'numeric', month: 'short' }), long = s => size > 1 ? `${label(s.a)} – ${label(new Date(s.b - DAY / 2))}` : s.a.toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long' });
    columns(chart('posts'), slots.map(s => ({ label: label(s.a), long: long(s), parts: [['sent', 'Sent', s.sent], ['failed', 'Failed', s.failed]] })));
    columns(chart('act'), slots.map(s => ({ label: label(s.a), long: `Posted ${long(s)}`, parts: [['main', 'Engagement', s.act]] })));
    const group = (key, names) => { const m = new Map(); for (const x of sent) { const g = m.get(x[key]) || [0, 0]; g[0]++; g[1] += x.act; m.set(x[key], g); } return [...m].map(([k, [n, a]]) => [names?.[k] || k, a, `${one(n, 'post')}, ${num(a / n)} each`]).sort((a, b) => b[1] - a[1]).slice(0, 6); };
    ranking(chart('pages'), group('page'), 'No posts in this time.', JSON.parse(dash.dataset.pics || '{}'));
    ranking(chart('types'), group('type', TYPES), 'No posts in this time.');
    heat(chart('heat'), known);
    const best = chart('top'), top = known.filter(x => x.act).sort((a, b) => b.act - a.act).slice(0, 5);
    best.replaceChildren();
    if (!top.length) best.append(node('p', 'muted', sent.length ? 'No reactions yet. Numbers from Facebook arrive within an hour or so of posting.' : 'No posts in this time.'));
    else {
      const t = node('table', 'table'), head = node('tr');
      for (const [h, c] of [['Post', ''], ['Reactions', 'num'], ['Comments', 'num'], ['Shares', 'num']]) head.append(node('th', c, h));
      const thead = node('thead'), body = node('tbody');
      thead.append(head);
      for (const x of top) { const tr = node('tr'), td = node('td'); td.append(node('strong', 'clip', x.text || TYPES[x.type]), node('small', '', `${x.page}, ${x.at.toLocaleDateString(LOC, { dateStyle: 'medium' })}`)); tr.append(td, ...x.got.map((n, i) => { const c = node('td', 'num', num(n)); c.dataset.label = ['Reactions', 'Comments', 'Shares'][i]; return c; })); body.append(tr); }
      t.append(thead, body);
      best.append(t);
    }
    const t = node('table', 'table'), h = node('tr'), b = node('tbody'), th = node('thead');
    for (const [n, c] of [[size > 1 ? 'Week' : 'Day', ''], ['Sent', 'num'], ['Failed', 'num'], ['Engagement', 'num']]) h.append(node('th', c, n));
    for (const s of [...slots].reverse()) { const tr = node('tr'); tr.append(node('td', '', long(s)), node('td', 'num', num(s.sent)), node('td', 'num', num(s.failed)), node('td', 'num', num(s.act))); b.append(tr); }
    th.append(h);
    t.append(th, b);
    chart('table').replaceChildren(t);
  }
  /** Weekdays by three-hour blocks. A darker cell got more for each post. */
  function heat(box, list) {
    box.replaceChildren();
    const grid = Array.from({ length: 7 }, () => Array.from({ length: 8 }, () => [0, 0]));
    for (const x of list) { const c = grid[(x.at.getDay() + 6) % 7][Math.floor(x.at.getHours() / 3)]; c[0]++; c[1] += x.act; }
    const avg = ([n, a]) => (n ? a / n : 0), top = Math.max(...grid.flat().map(avg)), g = node('div', 'heat'), name = i => new Date(2024, 0, 1 + i).toLocaleDateString(LOC, { weekday: 'short' }), hour = h => new Date(2024, 0, 1, h % 24).toLocaleTimeString(LOC, { hour: 'numeric' });
    if (!top) return box.append(node('p', 'muted', 'This fills in once your posts have reactions or comments.'));
    let win = [0, 0];
    grid.forEach((r, i) => r.forEach((c, j) => { if (avg(c) > avg(grid[win[0]][win[1]])) win = [i, j]; }));
    g.append(node('span'), ...[0, 6, 12, 18].map(h => node('span', 'hours', hour(h))));
    grid.forEach((r, i) => {
      g.append(node('span', 'dayname', name(i)));
      r.forEach((c, j) => {
        const x = node('span', 'cell'), v = avg(c);
        x.style.setProperty('--v', `${c[0] ? 14 + Math.round((v / top) * 86) : 0}%`);
        x.onpointermove = ev => tip(ev, `${name(i)}, ${hour(j * 3)} to ${hour(j * 3 + 3)}`, [['', c[0] ? `${num(v)} for each post` : 'No posts'], ...(c[0] ? [['', one(c[0], 'post')]] : [])]);
        x.onpointerleave = () => tip();
        g.append(x);
      });
    });
    box.append(g);
    const p = node('p', 'bestline');
    p.append('Best so far: ', node('strong', '', `${name(win[0])}, ${hour(win[1] * 3)} to ${hour(win[1] * 3 + 3)}`));
    box.append(p);
  }
  $('#ddays').onchange = $('#dpage').onchange = draw;
  draw();
  let w = dash.clientWidth;
  new ResizeObserver(() => { if (dash.isConnected && Math.abs(dash.clientWidth - w) > 4) { w = dash.clientWidth; draw(); } }).observe(dash);
}


/** Line charts for the server page. data-lines: {t: [unix seconds], unit, max, s: [[name, colour key, [values]]]} */
function lines(box) {
  const d = JSON.parse(box.dataset.lines), W = Math.max(200, box.clientWidth), H = 170, left = 40, bottom = 24, n = d.t.length;
  const vals = d.s.flatMap(x => x[2]).filter(v => v !== null), ticks = steps(d.max ?? Math.max(1, ...vals)), top = Math.max(ticks[ticks.length - 1], d.max ?? 0);
  const x = i => left + (W - left - 6) * (n > 1 ? i / (n - 1) : 0), y = v => 8 + (H - bottom - 8) * (1 - v / top);
  const span = d.t[n - 1] - d.t[0], fmt = s => new Date(s * 1000).toLocaleString(LOC, span > 172800 ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' });
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': box.dataset.name || 'Chart' });
  for (const v of ticks) s.append(svg('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: v ? 'grid' : 'base' }), svg('text', { x: left - 6, y: y(v) + 4, 'text-anchor': 'end' }, num(v) + (d.unit === '%' ? '%' : '')));
  const marks = Math.min(5, n);
  for (let k = 0; k < marks; k++) { const i = Math.round(k * (n - 1) / Math.max(1, marks - 1)); s.append(svg('text', { x: x(i), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === marks - 1 ? 'end' : 'middle' }, fmt(d.t[i]))); }
  d.s.forEach(([, key, v], j) => {
    let path = '', pen = false;
    v.forEach((p, i) => { if (p === null) { pen = false; return; } path += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p).toFixed(1)}`; pen = true; });
    if (j === 0 && d.s.length === 1 && path) s.append(svg('path', { d: `${path}L${x(n - 1)},${y(0)}L${x(v.findIndex(p => p !== null))},${y(0)}Z`, class: `area l-${key}` }));
    s.append(svg('path', { d: path, class: `ln l-${key}` }));
  });
  const guide = svg('line', { y1: 8, y2: H - bottom, class: 'guide', visibility: 'hidden' });
  s.append(guide);
  s.addEventListener('pointermove', ev => {
    const r = s.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round((ev.clientX - r.left - left) / ((W - left - 6) / Math.max(1, n - 1)))));
    guide.setAttribute('x1', x(i)); guide.setAttribute('x2', x(i)); guide.setAttribute('visibility', 'visible');
    tip(ev, new Date(d.t[i] * 1000).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'short' }), d.s.map(([name, key, v]) => [`l-${key}`, `${name}: ${v[i] === null ? '–' : num(v[i]) + (d.unit || '')}`]));
  });
  s.addEventListener('pointerleave', () => { tip(); guide.setAttribute('visibility', 'hidden'); });
  box.replaceChildren(s);
}
function setUpLines(root = document) {
  root.querySelectorAll('[data-lines]').forEach(box => {
    lines(box);
    new ResizeObserver(() => { if (box.isConnected && box.clientWidth !== +box.dataset.w) { box.dataset.w = box.clientWidth; lines(box); } }).observe(box);
  });
  root.querySelectorAll('.track [data-w]').forEach(b => { b.style.width = `${Math.max(0, Math.min(100, +b.dataset.w))}%`; });
}
setUpLines();
/* The server page fetches fresh numbers every 30 seconds while it is on screen. */
const srv = $('#srv[data-refresh]');
if (srv) setInterval(async () => {
  if (document.hidden) return;
  try {
    const html = await (await fetch(location.href, { headers: { 'X-Refresh': '1' } })).text();
    const fresh = new DOMParser().parseFromString(html, 'text/html').querySelector('#srv');
    if (!fresh) return;
    tip();
    $('#srv').replaceChildren(...fresh.childNodes);
    setUpLines($('#srv'));
  } catch { /* try again next time */ }
}, +srv.dataset.refresh * 1000);
