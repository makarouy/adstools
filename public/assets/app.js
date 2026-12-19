'use strict';
const $ = (s, el = document) => el.querySelector(s);
const meta = n => $(`meta[name=${n}]`).content;

document.querySelectorAll('time[data-utc]').forEach(t => {
  t.textContent = new Date(t.dataset.utc).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'short' });
});
/** Asks before anything that is hard to undo. The form goes on only after a yes. */
document.addEventListener('submit', ev => {
  const f = ev.target, ask = ev.submitter?.dataset.ask || f.dataset.confirm;
  if (!ask || f.dataset.sure) return;
  ev.preventDefault();
  const by = ev.submitter, d = openDialog(ask, '<div class="acts"><button type="button" class="danger" data-yes></button><button type="button" data-no>Go back</button></div>');
  d.classList.add('small');
  $('[data-yes]', d).textContent = by?.textContent.trim() || 'Yes';
  $('[data-no]', d).onclick = () => d.close();
  $('[data-yes]', d).onclick = () => { d.close(); f.dataset.sure = 1; f.requestSubmit(by); };
  d.addEventListener('close', () => d.remove());
});
const menu = $('.menu');
/* On phones, More opens a sheet from the bottom. Tapping outside it or pressing Escape closes it. */
const sheet = open => { const on = $('#dock').classList.toggle('open', open); menu.setAttribute('aria-expanded', on); $('.scrim').hidden = !on; document.body.classList.toggle('sheet', on); };
if (menu) {
  menu.onclick = () => sheet(!$('#dock').classList.contains('open'));
  $('.scrim').onclick = () => sheet(false);
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && $('#dock').classList.contains('open')) sheet(false); });
}
/* Tips: close one, or switch them all off with the bulb button. Remembered on this device. */
const hiddenTips = (() => { try { return JSON.parse(localStorage.getItem('hiddenTips') || '[]'); } catch { return []; } })();
document.querySelectorAll('.tipbox').forEach(t => {
  if (hiddenTips.includes(t.dataset.tip)) t.hidden = true;
  $('.tipx', t).onclick = () => { t.hidden = true; hiddenTips.push(t.dataset.tip); try { localStorage.setItem('hiddenTips', JSON.stringify(hiddenTips)); } catch { /* this page only */ } };
});
const tipsBtn = $('.tipsbtn');
if (tipsBtn) tipsBtn.onclick = () => {
  const on = document.body.classList.toggle('notips') === false;
  tipsBtn.setAttribute('aria-pressed', on);
  document.cookie = `tips=${on ? 1 : 0}; path=/; max-age=31536000; samesite=lax`;
  if (on) { try { localStorage.removeItem('hiddenTips'); } catch { /* fine */ } document.querySelectorAll('.tipbox').forEach(t => { t.hidden = false; }); }
};
document.addEventListener('click', ev => {
  const h = ev.target.closest('.hint');
  document.querySelectorAll('.hint.open').forEach(x => { if (x !== h) x.classList.remove('open'); });
  if (h) { ev.preventDefault(); h.classList.toggle('open'); }
});
const findBtn = $('.findbtn');
if (findBtn) findBtn.onclick = () => { const on = $('.top').classList.toggle('searching'); findBtn.setAttribute('aria-expanded', on); if (on) $('.find input').focus(); };
if ($('#theme')) $('#theme').onclick = () => {
  const root = document.documentElement, dark = root.dataset.theme === 'dark' || (root.dataset.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.theme = dark ? 'light' : 'dark';
  try { document.cookie = `theme=${root.dataset.theme}; path=/; max-age=31536000; samesite=lax`; } catch { /* kept for this page only */ }
};
document.addEventListener('click', ev => { const me = $('.me[open]'); if (me && !me.contains(ev.target)) me.open = false; });

/* Calendar: the server sends times in UTC, and days are counted in the visitor's own time. */
document.querySelectorAll('[data-cal]').forEach(setUpCalendar);
function setUpCalendar(box) {
  const items = JSON.parse(box.dataset.items).map(i => ({ ...i, d: new Date(i.at) })), month = box.dataset.cal === 'month';
  const key = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`, today = key(new Date());
  const grid = document.createElement('div');
  let shown = new Date();
  shown.setDate(month ? 1 : shown.getDate());
  grid.className = 'cal';
  const head = month ? document.createElement('div') : null;
  if (month) {
    head.className = 'calhead';
    head.innerHTML = '<h2></h2><button type="button" aria-label="Earlier month">‹</button><button type="button">Today</button><button type="button" aria-label="Later month">›</button>';
    const [back, now, next] = head.querySelectorAll('button'), go = n => { shown = n ? new Date(shown.getFullYear(), shown.getMonth() + n, 1) : new Date(new Date().getFullYear(), new Date().getMonth(), 1); draw(); };
    back.onclick = () => go(-1);
    now.onclick = () => go(0);
    next.onclick = () => go(1);
    box.append(head);
  }
  box.append(grid);
  function draw() {
    grid.replaceChildren();
    const first = new Date(shown), days = [];
    if (month) { $('h2', head).textContent = shown.toLocaleDateString(LOC, { month: 'long', year: 'numeric' }); first.setDate(1 - (first.getDay() + 6) % 7); }
    const last = new Date(shown.getFullYear(), shown.getMonth() + 1, 0), n = month ? Math.ceil(((shown.getDay() + 6) % 7 + last.getDate()) / 7) * 7 : 7;
    for (let i = 0; i < n; i++) days.push(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
    if (month) for (const d of days.slice(0, 7)) { const h = document.createElement('div'); h.className = 'dow'; h.textContent = d.toLocaleDateString(LOC, { weekday: 'short' }); grid.append(h); }
    for (const d of days) {
      const cell = document.createElement('div'), mine = items.filter(i => key(i.d) === key(d)), name = document.createElement('div');
      cell.className = `${key(d) === today ? 'today' : ''} ${month && d.getMonth() !== shown.getMonth() ? 'out' : ''}`;
      name.className = 'day';
      name.innerHTML = '<span></span>';
      $('span', name).textContent = month ? d.getDate() : `${d.toLocaleDateString(LOC, { weekday: 'short' })} ${d.getDate()}`;
      cell.append(name);
      for (const i of mine.slice(0, 3)) {
        const a = document.createElement('a'), b = document.createElement('b');
        a.className = `ev ${{ published: 'done', failed: 'bad' }[i.status] || ''}`;
        a.href = `${meta('base')}${i.status === 'pending' ? 'scheduled.php' : 'posts.php'}`;
        a.title = `${i.d.toLocaleTimeString(LOC, { timeStyle: 'short' })}, ${i.page}: ${i.text}`;
        b.textContent = i.d.toLocaleTimeString(LOC, { timeStyle: 'short' });
        a.append(b, ` ${i.page}`);
        cell.append(a);
      }
      if (mine.length > 3) { const m = document.createElement('small'); m.textContent = `${mine.length - 3} more`; cell.append(m); }
      grid.append(cell);
    }
  }
  draw();
}

/* The writing box on the home screen carries its words into the new post. */

/* Payment page */
document.querySelectorAll('[data-qr]').forEach(c => {
  const q = qrcode(0, 'M');
  q.addData(c.dataset.qr, 'Byte');
  q.make();
  const n = q.getModuleCount(), g = c.getContext('2d');
  c.width = c.height = n * 8;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) g.fillRect(x * 8, y * 8, 8, 8);
  if (!c.closest('.qr')) return;
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'saveqr';
  save.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg><span></span>';
  $('span', save).textContent = T('Download QR as image');
  save.onclick = () => {   // white margin round the code so bank apps can read it
    const out = document.createElement('canvas'), m = 32;
    out.width = out.height = c.width + m * 2;
    const o = out.getContext('2d');
    o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height); o.drawImage(c, m, m);
    out.toBlob(blob => downloadBlob('khqr.png', blob), 'image/png');
  };
  c.closest('.qr').after(save);
});
/** Saves a file the page made, such as a QR picture. */
function downloadBlob(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
if ($('#paywait')) {
  const w = $('#paywait'), ends = w.dataset.ends && new Date(w.dataset.ends);
  const ask = async () => { try { if ((await api('pay_status', form({ order: w.dataset.order }))).paid) location.href = `${meta('base')}pay.php?order=${w.dataset.order}`; } catch { /* asked again in a moment */ } };
  const asking = setInterval(ask, 5000);
  setTimeout(() => clearInterval(asking), 40 * 60000);
  const tick = () => {
    if (!ends) return;
    const s = Math.round((ends - Date.now()) / 1000);
    $('#payclock').textContent = s > 0 ? `This code works for ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
    $('#payended').hidden = s > 0;
  };
  tick();
  setInterval(tick, 1000);
}

/* Reading things is safe to ask again. A request with no answer after 15 seconds is dropped and sent again on a fresh connection,
   instead of hanging for minutes until the browser gives up. */
const SAFE = new Set(['notes', 'progress', 'upload_where', 'library_list', 'recent_list', 'stickers', 'page_browse', 'presets', 'edit_status', 'pay_status', 'check']);
async function api(action, body, wait = 0) {
  if (SAFE.has(action) && !wait) {
    for (let n = 0; ; n++) {
      try { return await apiOnce(action, body, 15000); } catch (err) { if (!err.offline || n >= 2) throw err; await new Promise(r => setTimeout(r, 1500 * (n + 1))); }
    }
  }
  return apiOnce(action, body, wait);
}
async function apiOnce(action, body, wait = 0) {
  let res, data;
  const stop = new AbortController(), timer = wait ? setTimeout(() => stop.abort(), wait) : 0;
  try {
    res = await fetch(`${meta('base')}api.php?do=${action}`, { method: 'POST', headers: { 'X-CSRF': meta('csrf') }, body, signal: stop.signal });
    data = await res.json();
  } catch { throw Object.assign(new Error('The server didn’t answer. Check your connection and try again.'), { offline: true }); } finally { clearTimeout(timer); }
  if (data.error && !res.ok) throw new Error(data.error);
  return data;
}
const form = o => { const f = new FormData(); for (const k in o) f.append(k, o[k]); return f; };

document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-copy]');
  if (!b) return;
  const field = b.previousElementSibling;
  try { await navigator.clipboard.writeText(field.value); b.textContent = 'Copied'; } catch { field.type = 'text'; field.select(); }
});

const showTab = () => { const t = $('.tabs [aria-current]'); if (t) t.parentElement.scrollLeft = t.offsetLeft - t.parentElement.offsetLeft - 40; };
showTab();

/** Uploads a file in pieces and resolves to its id. A piece that gets no answer is asked about and sent again,
    so a weak connection slows the upload down instead of stopping it. One file goes up at a time. */
const uploadSlots = { free: 1, wait: [] };
async function sendFile(file, name, kind, progress = () => {}, stopped = () => false) {
  if (uploadSlots.free > 0) uploadSlots.free--; else await new Promise(r => uploadSlots.wait.push(r));
  try {
    // One key per file: if an answer is lost and the start is sent again, the server gives back the same upload.
    const key = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    const start = await retry(() => api('upload_start', form({ kind, name, size: file.size, key }), 20000), 4);
    for (let at = 0; at < file.size && !stopped();) {
      const piece = file.slice(at, at + start.chunk);
      at = (await retry(async n => {
        if (n) { const w = await api('upload_where', form({ id: start.id })); if (w.received > at) return w; }   // the last try did arrive
        return api('upload_chunk', form({ id: start.id, offset: at, data: piece }), 45000);
      })).received;
      progress(at / file.size);
    }
    return start.id;
  } finally { const next = uploadSlots.wait.shift(); if (next) next(); else uploadSlots.free++; }
}
/** Tries again after 2, 4, 8… seconds when the server can't be reached. A clear "no" from the server stops at once. */
async function retry(job, tries = 6) {
  for (let n = 0; ; n++) {
    try { return await job(n); } catch (err) {
      if (!err.offline || n >= tries - 1) throw err;
      await new Promise(r => setTimeout(r, 2000 * 2 ** n));
    }
  }
}

if ($('#composer')) addEventListener('DOMContentLoaded', () => setUpComposer($('#composer')));

function setUpComposer(composer) {
  const left = +composer.dataset.left, formats = JSON.parse(composer.dataset.formats);   // {reel: {name, ok, why}}
  /* What each format can hold: [kinds, most files]. The person adds things first, and the format follows. */
  const HOLDS = { text: [[], 0], photo: [['photo'], +composer.dataset.photos], carousel: [['photo'], 5], ie: [['photo', 'video'], 5], cta: [['photo'], 1], video: [['video'], 1], reel: [['video'], 1], vcta: [['video'], 1], vcarousel: [['video', 'photo'], 2], story: [['photo', 'video'], 1] };
  let type = composer.dataset.type, picked = !!composer.dataset.picked, max, cards, kinds;
  const value = id => $(`#${id}`)?.value.trim() || '';
  const boxes = [...document.querySelectorAll('[name=page]')];
  const files = [];           // {file, kind, id, ready, li, url, removed, thumb}
  const drafts = [];          // other posts waiting to be sent: {values, files, separate}
  let busy = false, importing = false;

  const chosen = () => boxes.filter(b => b.checked);
  const later = () => $('[name=when]:checked')?.value === 'later';
  const separate = () => !!$('#separate')?.checked && files.length > 1;
  const problem = text => { $('#problem').textContent = text || ''; $('#problem').hidden = !text; };
  const tally = list => ({ p: list.filter(f => f.kind === 'photo').length, v: list.filter(f => f.kind === 'video').length });
  const holds = (t, { p, v }) => (t === 'vcarousel' ? p < 2 && v < 2 : p + v <= HOLDS[t][1]) && (!p || HOLDS[t][0].includes('photo')) && (!v || HOLDS[t][0].includes('video'));
  const enough = (t, { p, v }) => ({ text: true, cta: true, carousel: p > 1, vcarousel: v > 0, photo: p > 0, ie: p + v > 0, story: p + v > 0 })[t] ?? v > 0;
  const best = c => (c.p && c.v ? ['vcarousel'] : c.v ? ['video', 'vcta', 'reel', 'story'] : c.p ? ['photo', 'cta', 'carousel', 'ie', 'story'] : ['text', 'cta']).find(t => formats[t]?.ok && holds(t, c));
  /** The add box asks only for what the chosen format takes. */
  const dropLabel = () => {
    const only = picked && kinds?.length === 1 ? kinds[0] : '';
    $('#files').accept = only === 'photo' ? 'image/jpeg,image/png' : only === 'video' ? 'video/mp4' : 'image/jpeg,image/png,video/mp4';
    $('#drop > span').textContent = T(`Tap to choose, or drop ${max === 1 ? 'it' : 'them'} here. ${only === 'photo' ? 'JPG or PNG' : only === 'video' ? 'MP4' : 'JPG, PNG or MP4'}.`);
    $('#dropname').textContent = T(files.length ? 'Add more' : only === 'photo' ? (max === 1 ? 'Add a photo' : 'Add photos') : only === 'video' ? 'Add a video' : 'Add photos or a video');
  };
  const BUTTONS = [...$('#button').options].map(o => [o.value, o.text]);
  /** Why a button can't be used in this format, or '' (the server checks the same rules again). */
  const buttonWhy = v => v === 'NO_BUTTON' ? ''
    : !withButton() && !buttonFormat() ? 'Facebook doesn’t put buttons on ordinary Page posts. Choose the Button post format for a link with a button.'
    : !composer.dataset.ads ? 'Buttons need your ad account, and that isn’t possible yet (no ad account chosen, or the Meta app is still in Development mode).'
    : v === 'CALL_NOW' && type !== 'cta' ? 'Call now works only on a Button post with one link.' : '';
  const withButton = () => ['carousel', 'vcarousel', 'cta', 'vcta', 'ie'].includes(type);
  /** The format with a button that this one becomes when a button is chosen: a link or one photo, a Button post;
   *  several photos, a carousel; a video, Video with button. '' when there is none (Reel, Story, or not in the plan). */
  const buttonFormat = () => {
    const to = type === 'video' ? 'vcta' : type === 'photo' ? (files.length > 1 ? 'carousel' : 'cta') : type === 'text' ? 'cta' : '';
    return to && formats[to]?.ok && holds(to, tally(files)) ? to : '';
  };
  const buttonName = () => $('#button')?.selectedOptions[0].textContent;
  const make = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text) x.textContent = text; return x; };
  /** Under the list: why buttons are greyed out here, and the phone box for Call now. */
  function showButtonWhy() {
    const off = BUTTONS.map(([v]) => v).filter(v => buttonWhy(v));
    $('#buttonwhy').textContent = off.length ? T(buttonWhy(off[0])) : '';
    $('#buttonwhy').hidden = !off.length;
    $('#phonewrap').hidden = $('#button').value !== 'CALL_NOW';
  }
  $('#button').addEventListener('change', showButtonWhy);
  // Choosing a button on a video, photo or link post moves it to the format that carries buttons, keeping its files and words.
  $('#button').addEventListener('change', () => {
    const v = $('#button').value, to = withButton() || v === 'NO_BUTTON' ? '' : buttonFormat();
    if (!to) return;
    $(`[data-format="${to}"]`)?.click();
    $('#button').value = v;
    showButtonWhy();
    draw();
    problem(T(`Moved to ${formats[to].name}, the format that shows a button.`));
  });

  function draw() {
    $('#phonewrap').hidden = $('#button').value !== 'CALL_NOW';
    const n = chosen().length, posts = allPosts().reduce((sum, d) => sum + (d.separate ? d.files.length : 1), 0), total = n * posts;
    $('#count').textContent = `${n} chosen`;
    const pagePic = n ? $(".pagepic", chosen()[0].parentElement) : null, dot = $(".preview .who .dot");
    if (dot) dot.style.backgroundImage = pagePic?.src ? `url("${pagePic.src}")` : '';
    $('#pvpage').textContent = n ? chosen()[0].nextElementSibling.textContent + (n > 1 ? ` and ${n - 1} more` : '') : 'Choose your Pages';
    const c = tally(files);
    document.querySelectorAll('[data-format]').forEach(b => {
      const t = b.dataset.format;
      b.setAttribute('aria-pressed', t === type);
      b.classList.toggle('nofit', t !== type && !holds(t, c));
    });
    $('#morefits').hidden = picked || files.length > 0;
    // the preview
    const words = type === 'story' ? '' : $('#message').value.trim();
    $('#pvtext').textContent = words || (files.length || type === 'story' ? '' : 'Your words show here as you write.');
    $('#pvtext').classList.toggle('muted', !words);
    $('#pvempty').hidden = files.length > 0 || type === 'text';
    const own = value('link'), face = $('#pvlink');
    face.hidden = cards || !(withButton() || (type === 'text' && own));
    let site = 'facebook.com';
    try { if (own) site = new URL(own).hostname.replace('www.', ''); } catch { site = own; }
    $('small', face).textContent = site;
    $('strong', face).textContent = withButton() ? value('title') || 'Your headline' : site;
    $('.pvbtn', face).textContent = buttonName();
    $('.pvbtn', face).hidden = !withButton() || $('#button').value === 'NO_BUTTON';
    const follow = withButton() && $('#button').value === 'LIKE_PAGE';   // Follow always opens the Page itself
    for (const x of [$('#link'), ...files.map(f => f.link).filter(Boolean)]) {   // the typed link comes back if another button is chosen
      if (follow && x.value) { x.dataset.kept = x.value; x.value = ''; }
      if (!follow && x.dataset.kept) { x.value = x.value || x.dataset.kept; delete x.dataset.kept; }
      x.disabled = follow;
    }
    $('#link').placeholder = type === 'text' ? 'https://your-link.com' : follow ? 'Opens the Page it is posted on' : 'Each Page’s own link';
    document.querySelectorAll('#pvmedia figcaption').forEach((c, i) => {
      c.replaceChildren(make('span', '', files[i]?.title.value || `Card ${i + 1}`), ...($('#button').value === 'NO_BUTTON' ? [] : [make('span', 'pvbtn', buttonName())]));
    });
    if ($('#runat')) $('#runat').hidden = !later();
    const at = later() && $('#runat').value;
    $('#pvtime').textContent = at ? new Date(at).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'short' }) : 'Just now';
    const waiting = importing || [...files, ...drafts.flatMap(d => d.files)].some(f => !f.ready);
    if ($('#postgapwrap')) $('#postgapwrap').hidden = posts < 2;
    $('#send').textContent = busy ? 'Saving' : waiting ? (importing ? 'Adding files' : 'Uploading') : later() ? (posts > 1 ? `Schedule ${posts} posts` : 'Schedule') : total > n ? `Publish ${total} posts` : n > 1 ? `Send to ${n} Pages` : 'Send now';
    $('#send').disabled = busy || waiting;
    const shown = boxes.filter(b => !b.parentElement.hidden);
    $('#all').textContent = shown.length && shown.every(b => b.checked) ? 'Clear all' : 'Select all';
  }
  /* Several posts at once. The form always edits one; the others wait in drafts. */
  const FIELDS = ['message', 'link', 'title', 'body', 'comment', 'button', 'phone'];
  const read = () => ({ type, picked, values: Object.fromEntries(FIELDS.filter(k => $(`#${k}`)).map(k => [k, $(`#${k}`).value])), sticker: $('#sticker')?.value || '', stickerUrl: $('#sticker')?.dataset.url || '', separate: separate(), files: [...files] });
  const empty = d => !d.files.length && !d.sticker && !['message', 'link', 'title', 'body', 'comment'].some(k => d.values[k]?.trim());
  const allPosts = () => { const d = read(); return empty(d) && drafts.length ? drafts : [...drafts, d]; };
  function load(d) {
    picked = d.picked; composer.dataset.picked = picked ? '1' : '';
    files.length = 0;
    setType(d.type);
    for (const k in d.values) $(`#${k}`).value = d.values[k];
    if ($('#separate')) $('#separate').checked = d.separate;
    composer.dispatchEvent(new CustomEvent('sticker', { detail: [d.sticker, d.stickerUrl] }));
    files.splice(0, files.length, ...d.files);
    $('#filelist').replaceChildren(...files.map(f => f.li));
    dropLabel();
    drawMedia();
    draw();
  }
  const blank = () => ({ type: picked ? type : best({ p: 0, v: 0 }) || type, picked, values: Object.fromEntries(FIELDS.filter(k => $(`#${k}`)).map(k => [k, k === 'button' ? $('#button').value : ''])), sticker: '', separate: false, files: [] });
  function drawDrafts() {
    $('#drafts').hidden = !drafts.length;
    $('#draftlist').replaceChildren(...drafts.map((d, i) => {
      const li = make('li');
      const text = d.values.message || d.values.title || d.values.link || d.files[0]?.file.name || 'Sticker comment';
      if (d.files[0]) {
        const pic = make(d.files[0].kind === 'photo' ? 'img' : 'video', 'stick');
        pic.src = d.files[0].url;
        if (pic.tagName === 'IMG') pic.alt = '';
        li.append(pic);
      }
      const box = make('div', 'grow');
      box.append(make('strong', 'clip', `Post ${i + 1}, ${formats[d.type].name}`), make('span', 'clip', text));
      if (d.files.length > 1) box.append(make('small', '', d.separate ? `${d.files.length} posts, one for each photo` : `${d.files.length} files`));
      li.append(box);
      for (const [label, act] of [['Edit', () => { const now = read(); drafts.splice(i, 1); if (!empty(now)) drafts.splice(i, 0, now); load(d); drawDrafts(); $('#write').scrollIntoView({ block: 'start' }); }], ['Remove', () => { drafts.splice(i, 1); drawDrafts(); }]]) {
        const b = make('button', '', label);
        b.type = 'button';
        b.setAttribute('aria-label', `${label} post ${i + 1}`);
        b.onclick = act;
        li.append(b);
      }
      return li;
    }));
    draw();
  }
  $('#another').onclick = () => {
    const d = read();
    problem();
    if (empty(d)) return problem('Write this post first, then add another.');
    if (drafts.length >= 49) return problem('You can prepare 50 posts at a time.');
    drafts.push(d);
    load(blank());
    drawDrafts();
    $('#write').scrollIntoView({ block: 'start' });
  };
  $('#clearall').onclick = () => { drafts.length = 0; drawDrafts(); };
  composer.addEventListener('input', draw);

  $('#find').addEventListener('input', ev => {
    const s = ev.target.value.trim().toLowerCase();
    boxes.forEach(b => { b.parentElement.hidden = !b.nextElementSibling.textContent.toLowerCase().includes(s); });
  });
  $('#find').addEventListener('keydown', ev => { if (ev.key === 'Enter') ev.preventDefault(); });
  $('#all').onclick = () => {
    const shown = boxes.filter(b => !b.parentElement.hidden), on = !shown.every(b => b.checked);
    shown.forEach(b => { b.checked = on; });
    draw();
  };

  function drawMedia() {
    files.forEach(f => { const pic = $('.stick', f.li); if (pic && pic.src !== f.url) pic.src = f.url; });
    $('#pvmedia').replaceChildren(...files.map(f => {
      const el = make(f.kind === 'photo' ? 'img' : 'video');
      el.src = f.url;
      if (f.kind === 'photo') el.alt = ''; else { el.controls = true; el.muted = true; }
      if (!cards) return el;
      const fig = make('figure');
      fig.append(el, make('figcaption'));
      return fig;
    }));
  }
  function remove(f) {
    f.removed = true;
    const i = files.indexOf(f);
    if (i >= 0) files.splice(i, 1);
    URL.revokeObjectURL(f.url);
    f.li.remove();
    if (!picked) setType(best(tally(files)) || type);
    drawMedia();
    draw();
  }
  function videoInfo(url) {
    return new Promise(done => {
      const v = make('video');
      v.preload = 'metadata';
      v.onloadedmetadata = () => done({ s: v.duration, w: v.videoWidth, h: v.videoHeight });
      v.onerror = () => done(null);
      v.src = url;
    });
  }

  /** Lets the person pick a frame of the video, or their own picture, as its thumbnail. */
  function thumbPicker(f) {
    const box = make('div', 'thumb');
    box.innerHTML = '<canvas width="720" height="720" role="img" aria-label="Thumbnail"></canvas><div><label>Thumbnail from the video<input type="range" min="0" max="1" step="0.01" value="0.1"></label><label>Or use a picture<input type="file" accept="image/jpeg,image/png"></label><button type="button">Choose from image library</button></div>';
    const cv = $('canvas', box), range = $('[type=range]', box), v = make('video');
    const paint = (src, w, h) => { if (!w || !h) return; cv.width = w; cv.height = h; cv.getContext('2d').drawImage(src, 0, 0, w, h); };
    const seek = () => { if (v.duration) v.currentTime = Math.min(v.duration - 0.05, range.value * v.duration); };
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.onloadeddata = seek;
    v.onseeked = () => paint(v, v.videoWidth, v.videoHeight);
    v.src = f.url;
    range.oninput = seek;
    const use = async file => {
      if (!file) return;
      try { const img = await createImageBitmap(file); paint(img, img.width, img.height); }
      catch { problem('That picture couldn’t be opened. Use a JPG or PNG.'); }
    };
    $('[type=file]', box).onchange = ev => use(ev.target.files[0]);
    $('button', box).onclick = async () => use(await pickFromLibrary());
    f.newThumb = () => { v.src = f.url; };
    f.thumb = () => new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9));
    return box;
  }

  async function add(list) {
    problem();
    for (const file of list) {
      if (!['image/jpeg', 'image/png', 'video/mp4'].includes(file.type)) { problem(`${file.name}: use a JPG or PNG photo, or an MP4 video.`); continue; }
      const kind = file.type.startsWith('image/') ? 'photo' : 'video', mb = +composer.dataset[`${kind}mb`];
      if (file.size > mb * 1048576) { problem(`${file.name} is larger than ${mb} MB.`); continue; }
      if (!makeRoom(kind)) continue;
      const f = place(file, kind, URL.createObjectURL(file));
      if (!f) break;
      upload(f);
    }
  }
  /** Changes the format when the new file needs another one. Says no only when no format could hold it all. */
  function makeRoom(kind) {
    const c = tally(files), next = { ...c, [kind[0]]: c[kind[0]] + 1 }, fits = kinds.includes(kind);
    if (fits && (picked || holds(type, next))) return true;
    const t = best(next);
    if (t) {
      const said = picked;
      setType(t);
      if (said) problem(`Changed to ${formats[t].name}, which holds what you added.`);
      return true;
    }
    if (fits) return true;
    problem(`This post can’t take a ${kind} as well. Add another post for it.`);
    return false;
  }
  /** Switches the format and keeps everything that fits. */
  function setType(t) {
    type = t;
    [kinds, max] = HOLDS[t];
    cards = t === 'carousel' || t === 'vcarousel';
    composer.dataset.type = t;
    composer.dataset.picked = picked ? '1' : '';
    // Every button is listed; the ones Facebook won't take in this format are greyed out, and the reason is shown.
    const was = $('#button').value;
    $('#button').replaceChildren(...BUTTONS.map(([v, l]) => { const o = new Option(T(l), v); o.disabled = !!buttonWhy(v); return o; }));
    $('#button').value = buttonWhy(was) ? 'NO_BUTTON' : was;
    showButtonWhy();
    document.querySelectorAll('[data-for]').forEach(x => { x.hidden = !x.dataset.for.split(' ').includes(t); });
    $('#pvmedia').classList.toggle('cards', cards);
    dropLabel();
    if (t === 'vcarousel') files.sort((a, b) => (b.kind === 'video') - (a.kind === 'video'));   // the video is always card 1
    files.forEach(buildRow);
    $('#filelist').replaceChildren(...files.map(f => f.li));
    drawMedia();
    draw();
  }
  document.querySelectorAll('[data-format]').forEach(b => {
    b.onclick = () => {
      const t = b.dataset.format, x = formats[t];
      problem();
      if (!x.ok) return x.upgrade ? (location.href = x.upgrade) : problem(x.why);
      if (!holds(t, tally(files))) return problem(`${x.name} can’t hold what you added. ${{ text: 'Remove the files first.', photo: 'Remove the video first.' }[t] || 'Remove some files first.'}`);
      const hadLink = value('link');
      picked = true;
      setType(t);
      if (hadLink && $('#link').closest('[hidden]')) problem(`${x.name} has no link of its own. Put the link in your text, or choose a format with a button.`);
    };
  });
  /** One file's row: name, tools, and the fields its format needs. Built again when the format changes. */
  function buildRow(f) {
    const { kind, file } = f, old = [f.title?.value || '', f.link?.value || ''], li = make('li', 'item');
    li.innerHTML = '<div class="line"><span class="name"></span><small></small><span class="acts"><button type="button" data-edit hidden>Edit</button> <button type="button" data-remove>Remove</button></span><progress max="1" value="0"></progress></div>';
    $('.name', li).textContent = file.name;
    const pic = make(kind === 'photo' ? 'img' : 'video', 'stick');
    pic.src = f.url;
    if (kind === 'photo') pic.alt = ''; else { pic.muted = true; pic.preload = 'metadata'; }
    $('.line', li).prepend(pic);
    $('progress', li).setAttribute('aria-label', `Adding ${file.name}`);
    $('[data-remove]', li).onclick = () => remove(f);
    $('[data-edit]', li).onclick = () => edit(f);
    delete f.title;
    delete f.link;
    delete f.thumb;
    delete f.newThumb;
    if (cards) {
      const two = make('div', 'two');
      two.innerHTML = '<label>Card headline<input maxlength="100"></label><label>Card link <small>Optional</small><input type="url" placeholder="https://"></label>';
      [f.title, f.link] = two.querySelectorAll('input');
      [f.title.value, f.link.value] = old;
      f.link.placeholder = 'Same as the post';
      if (composer.dataset.saved) { savedWords(f.title, 'headline'); savedWords(f.link, 'link'); }
      li.append(two);
    }
    if (kind === 'video' && (type === 'vcarousel' || type === 'vcta')) li.append(thumbPicker(f));
    f.li = li;
    if (f.ready) rowReady(f, f.settings ? 'Edited' : 'Ready');
  }
  function rowReady(f, note = 'Ready') {
    $('progress', f.li)?.remove();
    $('.line small', f.li).textContent = note;
    $('[data-edit]', f.li).hidden = !composer.dataset.studio || (f.kind === 'video' && !composer.dataset.ffmpeg);
  }
  function place(file, kind, url) {
    const old = max === 1 ? files[0] : type === 'vcarousel' ? files.find(f => f.kind === kind) : null;
    if (old) { const keep = picked; picked = true; remove(old); picked = keep; }   // swapped for the new one, same format
    if (files.length >= max) { problem(`This format holds ${max} files.`); return null; }
    const f = { file, kind, url }, first = type === 'vcarousel' && kind === 'video';
    buildRow(f);
    first ? files.unshift(f) : files.push(f);
    first ? $('#filelist').prepend(f.li) : $('#filelist').append(f.li);
    $('#dropname').textContent = 'Add more';
    drawMedia();
    draw();
    return f;
  }

  /** Adds files from web links. Where a post takes one file, every extra link becomes its own post.
   *  The window stays open while it works: it shows which link it is on, then what was added and, for any
   *  link that didn't work, why. Those links stay in the box to fix or remove. */
  async function addLinks() {
    const d = openDialog('Add by link', '<form class="stack"><label>Links, one on each line<textarea rows="6" required placeholder="https://example.com/video1.mp4"></textarea></label><p class="muted">Use links to the file itself (.mp4, .mov, .webm, .jpg, .png), public Dropbox and Google Drive links, or links to public Facebook videos and Reels. Only use videos and photos you own or may share.</p><div class="linkstate" role="status" aria-live="polite" hidden><progress aria-label="Adding"></progress><p></p><ul class="err"></ul></div><button class="primary">Add</button></form>');
    d.classList.add('small');
    d.addEventListener('close', () => d.remove());
    const box = $('textarea', d), go = $('.primary', d), state = $('.linkstate', d), bar = $('progress', state), say = $('p', state), errs = $('ul', state);
    $('form', d).onsubmit = async ev => {
      ev.preventDefault();
      const urls = [...new Set(box.value.split(/\s+/).filter(Boolean))].slice(0, 50);
      if (!urls.length) return;
      box.readOnly = true; go.disabled = true; state.hidden = false; bar.hidden = false; errs.replaceChildren(); state.classList.remove('bad', 'good');
      const list = urls.map(url => ({ name: url.slice(0, 80), url, get: () => api('import_link', form({ url })) }));
      const bad = await addFromServer($('#fromlinks'), list,
        (i, n, job) => { say.textContent = T(`Adding ${i} of ${n}`) + ' · ' + job.name; });
      bar.hidden = true; box.readOnly = false; go.disabled = false;
      const added = urls.length - bad.length;
      const cap = jobs => jobs.some(j => j.caption === 'used') ? ' ' + T('The Facebook caption is in the post text. Change it as you like.') : jobs.some(j => j.caption === 'kept') ? ' ' + T('Your post text was kept. The Facebook caption wasn’t added.') : '';
      if (!bad.length) {
        state.classList.add('good');
        say.textContent = T(added === 1 ? 'Added 1 file.' : `Added ${added} files.`) + cap(list);
        setTimeout(() => d.open && d.close(), list.some(j => j.caption) ? 3000 : 1200);
        return;
      }
      state.classList.add('bad');
      say.textContent = added ? T(`Added ${added} of ${urls.length}. These links didn’t work:`) : T('These links didn’t work:');
      errs.append(...bad.map(b => make('li', '', `${b.job.name}: ${b.why}`)));
      box.value = bad.map(b => b.job.url).join('\n');   // only what still needs fixing
      box.focus();
    };
  }

  /** Lets the person pick files they used lately. */
  async function addRecent() {
    const d = openDialog('Used before', '<p class="muted" data-state>Loading</p><ul class="library"></ul><button type="button" class="primary" data-use hidden></button>');
    const picked = new Map(), use = $('[data-use]', d);
    const closed = new Promise(done => { d.addEventListener('close', () => { d.remove(); done(d.use ? [...picked.values()] : []); }); });
    use.onclick = () => { d.use = true; d.close(); };
    try {
      const list = (await api('recent_list', form({}))).files;
      $('[data-state]', d).textContent = list.length ? 'Choose one or more. When a post is full, the next file starts a new post.' : 'Nothing here yet. Files you add show up here for about 7 days.';
      $('ul', d).append(...list.map(m => {
        const li = make('li'), b = make('button'), pic = make(m.kind === 'photo' ? 'img' : 'video');
        b.type = 'button';
        b.setAttribute('aria-pressed', 'false');
        if (m.kind === 'photo') { pic.alt = ''; pic.loading = 'lazy'; } else { pic.preload = 'metadata'; pic.muted = true; }
        pic.src = m.url + (m.kind === 'photo' ? '' : '#t=0.5');
        b.append(pic, make('span', 'clip', m.name));
        b.onclick = () => {
          picked.has(m.id) ? picked.delete(m.id) : picked.set(m.id, m);
          b.setAttribute('aria-pressed', picked.has(m.id));
          use.hidden = !picked.size;
          use.textContent = picked.size === 1 ? 'Add 1 file' : `Add ${picked.size} files`;
        };
        li.append(b);
        return li;
      }));
    } catch (err) { $('[data-state]', d).textContent = err.message; }
    const list = await closed;
    if (list.length) await addFromServer($('#fromrecent'), list.map(m => ({ name: m.name, get: () => api('recent_use', form({ id: m.id })) })));
  }

  /** Adds files the server already has or fetches. Where a post takes one file, the rest become their own posts. */
  async function addFromServer(button, jobs, report) {
    const bad = [], failed = [], label = button.textContent, locked = [$('#fromlinks'), $('#fromrecent'), $('#another')].filter(Boolean);
    problem();
    locked.forEach(b => { b.disabled = true; });
    importing = true;
    for (const [i, job] of jobs.entries()) {
      button.textContent = `Adding ${i + 1} of ${jobs.length}`;
      report?.(i + 1, jobs.length, job);
      draw();
      try {
        const m = await job.get();
        while (!m.ready) { await new Promise(t => setTimeout(t, 1500)); m.ready = (await api('edit_status', form({ id: m.id }))).ready; }
        const full = !kinds.includes(m.kind) ? false : max === 1 ? files.length : type === 'vcarousel' ? files.some(f => f.kind === m.kind) : files.length >= max;
        if (full) {
          if (drafts.length >= 49) throw new Error('you can prepare 50 posts at a time.');
          const now = read();
          drafts.push(now);
          load({ ...now, files: [] });   // the next post starts with the same text, ready to change
          drawDrafts();
        }
        if (!full && !makeRoom(m.kind)) throw new Error(`this post can’t take a ${m.kind} as well.`);
        const f = place({ name: m.name }, m.kind, m.url);
        // A Facebook video brings its caption. It fills the post's text when that is empty, or still holds the
        // caption it filled before; text the person wrote is never replaced. They can change it before sending.
        if (m.caption && type !== 'story') {
          const box = $('#message'), now = box.value;
          if (!now.trim() || now === composer.dataset.fbCaption) { box.value = m.caption; composer.dataset.fbCaption = m.caption; box.dispatchEvent(new Event('input', { bubbles: true })); job.caption = 'used'; }
          else job.caption = 'kept';
        }
        f.id = m.id;
        f.ready = true;
        rowReady(f);
        if (m.kind === 'video') await checkVideo(f).catch(err => bad.push(`${m.name}: ${err.message}${composer.dataset.ffmpeg ? ' Click Edit to cut or crop it.' : ''}`));
      } catch (err) { bad.push(`${job.name}: ${err.message}`); failed.push({ job, why: err.message }); }
    }
    importing = false;
    locked.forEach(b => { b.disabled = false; });
    button.textContent = label;
    if (bad.length) problem(bad.join('\n'));
    draw();
    return failed;
  }

  /** Opens the Studio. Every edit starts from the file the person added, so nothing is lost by editing twice. */
  async function edit(f) {
    f.source ??= { url: f.url, id: f.id };
    const r = await openStudio({ kind: f.kind, url: f.source.url, name: f.file.name, settings: f.settings });
    if (!r || f.removed) return;
    const note = $('.line small', f.li), old = { url: f.url, id: f.id };
    f.ready = false;
    $('[data-edit]', f.li).disabled = true;
    draw();
    try {
      if (f.kind === 'photo') {
        note.textContent = 'Uploading';
        f.id = await sendFile(r.blob, f.file.name.replace(/\.\w+$/, '.jpg'), 'photo');
        f.url = URL.createObjectURL(r.blob);
      } else {
        note.textContent = 'Editing the video';
        const overlay = r.overlay ? await sendFile(r.overlay, 'text.png', 'photo') : '';
        const job = await api('edit_video', form({ id: f.source.id, overlay, ...r.cut }));
        let x;
        while (!(x = await api('edit_status', form({ id: job.id }))).ready) { if (f.removed) return; await new Promise(t => setTimeout(t, 1500)); }
        f.id = job.id;
        f.url = x.url;
        if (f.newThumb) f.newThumb();
        await checkVideo(f);
      }
      f.settings = r.settings;
      note.textContent = 'Edited';
    } catch (err) {
      Object.assign(f, old);
      note.textContent = 'Ready';
      problem(`${f.file.name}: ${err.message}`);
    }
    f.ready = true;
    $('[data-edit]', f.li).disabled = false;
    drawMedia();
    draw();
  }
  async function checkVideo(f, t = type) {
    if (t === 'reel' || t === 'story') {
        const i = await videoInfo(f.url), most = t === 'story' ? 60 : 90, what = t === 'story' ? 'Video Stories' : 'Reels';
        if (i && (i.s < 3 || i.s > most + 0.5)) throw new Error(`${what} must be 3 to ${most} seconds long.`);
        if (i && (i.w < 540 || i.h < 960 || Math.abs(i.w / i.h - 9 / 16) > 0.02)) throw new Error(`${what} must be vertical 9:16 and at least 540 x 960. This one is ${i.w} x ${i.h}.`);
    }
  }
  async function upload(f) {
    try {
      const fixable = f.kind === 'video' && composer.dataset.ffmpeg;
      if (f.kind === 'video' && !picked && formats.reel?.ok) {   // an upright, short video is most likely a Reel
        const i = await videoInfo(f.url);
        if (i && !picked && files.length === 1 && Math.abs(i.w / i.h - 9 / 16) < 0.02 && i.w >= 540 && i.s >= 3 && i.s <= 90) setType('reel');
      }
      if (f.kind === 'video' && !fixable) await checkVideo(f);
      const id = await sendFile(f.file, f.file.name, f.kind, p => { const bar = $('progress', f.li); if (bar) { bar.value = p; $('small', f.li).textContent = `${T('Uploading')} ${Math.floor(p * 100)}%`; } }, () => f.removed);
      if (f.removed) return;
      f.id = id;
      f.ready = true;
      rowReady(f);
      draw();
      if (fixable) await checkVideo(f).catch(err => problem(`${err.message} Click Edit to cut or crop it.`));
    } catch (err) {
      if (!f.removed) { remove(f); problem(`${f.file.name}: ${err.message}`); }
    }
  }
  if ($('#fromlinks')) $('#fromlinks').onclick = addLinks;
  if ($('#fromrecent')) $('#fromrecent').onclick = addRecent;
  if ($('#fromlib')) $('#fromlib').onclick = async () => { const x = await pickFromLibrary(); if (x) add([x]); };
  const drop = $('#drop');
  if (drop) {
    $('#files').onchange = ev => { add([...ev.target.files]); ev.target.value = ''; };
    drop.ondragover = ev => { ev.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = ev => { ev.preventDefault(); drop.classList.remove('over'); add([...ev.dataTransfer.files]); };
  }

  composer.onsubmit = async ev => {
    ev.preventDefault();
    problem();
    const pages = chosen().map(b => +b.value), when = later() ? $('#runat').value : '', posts = allPosts();
    const many = posts.length > 1, need = pages.length * posts.reduce((n, d) => n + (d.separate ? d.files.length : 1), 0);
    if (!pages.length) return problem('Choose at least one Page.');
    if (need > left) return problem(`You have ${left} posts left today, and this needs ${need}.`);
    if (later() && !when) return problem('Choose a date and time.');
    busy = true;
    draw();
    const targets = [], list = [];
    let stop = '', at = 0;
    try {
      const gap = +($('#gap')?.value || 0), postGap = many || need > pages.length ? +($('#postgap')?.value || 0) : 0, start = when ? new Date(when).getTime() : Date.now();
      for (const [i, d] of posts.entries()) {
        at = i + 1;
        for (const f of d.files) if (f.kind === 'video') await checkVideo(f, d.type);
        const media = d.files.map(f => f.id), withThumb = d.files.find(f => f.thumb);
        if (withThumb) {
          const pic = await withThumb.thumb();
          if (d.type === 'vcarousel' && d.files.length === 1) media.push(await sendFile(pic, 'card-2.jpg', 'photo'));   // no photo chosen: card 2 shows the thumbnail
          media.push(await sendFile(pic, 'thumbnail.jpg', 'photo'));
        }
        for (const g of d.separate ? d.files.map(f => [f]) : [d.files]) {
          const n = list.length, body = JSON.stringify({
            ...Object.fromEntries(Object.entries(d.values).map(([k, v]) => [k, v.trim()])), type: d.type, pages, sticker: d.sticker,
            media: d.separate ? g.map(f => f.id) : media, cards: d.files[0]?.title ? d.files.map(f => ({ title: f.title.value, link: f.link.value })) : [],
            run_at: when || (postGap && n) ? new Date(start + n * postGap * 60000).toISOString() : null, gap,
          });
          list.push({ body, name: d.separate ? g[0].file.name : many ? `post ${i + 1}` : '' });
          await api('check', body);   // every post is checked before any of them is saved
        }
      }
      for (const [i, p] of list.entries()) {
        at = i + 1;
        const r = await api('create', p.body);
        targets.push(...r.targets.map(t => ({ ...t, page: p.name ? `${t.page}, ${p.name}` : t.page })));
      }
    } catch (err) { stop = many ? `Post ${at}: ${err.message}` : err.message; }
    if (targets.length) await publish(targets, stop); else problem(stop);
    busy = false;
    draw();
  };

  async function publish(targets, stop) {
    composer.hidden = true;
    $('#results').hidden = false;
    const list = targets.map(t => {
      const li = make('li');
      li.innerHTML = '<div class="grow"><strong></strong><progress class="sendbar" max="100" hidden></progress><small class="err"></small></div><span class="tag pending">Waiting</span>';
      $('strong', li).textContent = t.page;
      $('#resultlist').append(li);
      return { ...t, li };
    });
    if (stop) $('#resultlist').append(make('li', 'err', `The other posts weren’t created: ${stop}`));
    const head = $('#resulthead');
    head.focus();
    const set = (t, cls, text, err = '') => { const g = $('.tag', t.li); g.className = `tag ${cls}`; g.textContent = text; $('.err', t.li).textContent = err; };
    const go = list.filter(t => t.now);
    list.filter(t => !t.now).forEach(t => set(t, 'pending', 'Scheduled'));
    // Posting runs on the server: leaving this page doesn't stop it, so the browser doesn't ask.
    if (go.length) { const n = make('p', 'muted bgnote'); n.innerHTML = `${T('You can leave this page. Posting keeps going in the background.')} <a href="${meta('base')}posts.php"></a>`; $('a', n).textContent = T('See Post History'); head.after(n); }
    let good = 0, halt = false;
    $('#stop').hidden = go.length < 2;
    $('#stop').onclick = () => { halt = true; $('#stop').disabled = true; $('#stop').textContent = 'Stopping'; };
    for (const t of go) {
      if (halt) {
        const x = await api('cancel', form({ id: t.id })).catch(() => ({}));
        set(t, x.status || 'pending', { cancelled: 'Cancelled', published: 'Published' }[x.status] || 'Check Posts page');
        if (x.status === 'published') good++;
        continue;
      }
      for (let left = Math.ceil((t.at * 1000 - Date.now()) / 1000); left > 0 && !halt; left = Math.ceil((t.at * 1000 - Date.now()) / 1000)) {   // the time between Pages
        set(t, 'pending', `Starts in ${left} sec`);
        await new Promise(r => setTimeout(r, Math.min(1000, left * 1000)));
      }
      if (halt) { const x = await api('cancel', form({ id: t.id })).catch(() => ({})); set(t, x.status || 'pending', { cancelled: 'Cancelled', published: 'Published' }[x.status] || 'Check Posts page'); continue; }
      set(t, 'publishing', T('Publishing'));
      // While it goes out, show how much of the files Facebook has, in %.
      const bar = $('.sendbar', t.li);
      let watching = true;
      const show = x => {
        if (x.status !== 'publishing') return;
        if (x.progress === null || x.progress === undefined) return;
        bar.hidden = false; bar.value = x.progress;
        set(t, 'publishing', x.progress >= 99 ? T('Facebook is processing') : `${T('Publishing')} ${x.progress}%`);
      };
      const watch = (async () => { while (watching) { await new Promise(r => setTimeout(r, 1500)); if (!watching) break; show(await api('progress', form({ id: t.id })).catch(() => ({}))); } })();
      let x;
      try { x = await api('publish', form({ id: t.id })); } catch {
        // The answer got lost (a slow or broken connection), but the server keeps going. Wait for it here.
        for (let i = 0; i < 1200; i++) { await new Promise(r => setTimeout(r, 1500)); x = await api('progress', form({ id: t.id })).catch(() => null); if (x && x.status !== 'publishing') break; if (x) show(x); }
      }
      watching = false;
      await watch;
      bar.hidden = true;
      if (x?.status === 'published') { good++; set(t, 'published', T('Published')); }
      else if (x?.status === 'failed') set(t, 'failed', T('Failed'), x.error || '');
      else set(t, 'publishing', T('Not confirmed'), T('No answer yet. Check the Posts page in a few minutes.'));
    }
    $('.bgnote')?.remove();
    $('#stop').hidden = true;
    const wait = list.length - go.length;
    head.textContent = [go.length ? `Published ${good} of ${go.length}` : '', wait ? `${wait} scheduled` : ''].filter(Boolean).join(', ');
    $('#done').hidden = false;
    // Everything went out: open the post history. Anything failed: stay here so the reasons can be read.
    if (go.length && good === go.length && !stop) {
      const note = make('p', 'muted', T('Opening your post history…'));
      $('#done').before(note);
      setTimeout(() => { location.href = `${meta('base')}posts.php?show=${wait ? 'all' : 'published'}`; }, 1600);
    }
  }
  if (composer.dataset.saved) { savedWords($('#title'), 'headline'); savedWords($('#link'), 'link'); }
  document.querySelectorAll('[data-mins]').forEach(sel => {
    const field = $(`#${sel.dataset.mins}`), own = field.closest('.custom');
    sel.onchange = () => { own.hidden = sel.value !== ''; if (sel.value !== '') field.value = sel.value; else field.focus(); draw(); };
  });
  setType(type);
}

/* Admin: gift length "Other", and acting on many people at once. */
document.querySelectorAll('.daypick').forEach(sel => {
  const box = sel.closest('form, .bulkbar, span'), other = box?.querySelector('.otherdays');
  const show = () => { if (other) other.hidden = sel.value !== 'other'; };
  sel.addEventListener('change', show); show();
});
if ($('#bulk .bulkbar')) {
  const f = $('#bulk'), bar = $('.bulkbar', f), boxes = [...f.querySelectorAll('input[name="ids[]"]')], all = $('.allpeople', f), pick = $('.bulkpick', f);
  const sync = () => {
    const n = boxes.filter(b => b.checked).length;
    bar.hidden = !n;
    $('.picked', bar).textContent = T(n === 1 ? '1 person ticked' : `${n} people ticked`);
    if (all) { all.checked = n && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
  };
  boxes.forEach(b => b.addEventListener('change', sync));
  all?.addEventListener('change', () => { boxes.forEach(b => { b.checked = all.checked; }); sync(); });
  const mode = () => ['gift', 'days', 'discount'].forEach(k => { const part = $(`.b-${k}`, f); part.hidden = pick.value !== k; part.querySelectorAll('input,select').forEach(x => { x.disabled = part.hidden; }); });
  pick.addEventListener('change', mode); mode(); sync();
}

/* Select many and delete: a bar form plus checkboxes that point to it with form="...". */
document.querySelectorAll('form[data-many]').forEach(f => {
  const boxes = [...document.querySelectorAll(`input[form="${f.id}"][name="ids[]"]`)], all = $('.pickall', f), count = $('.picked', f), go = [...f.querySelectorAll('.pickgo')];
  if (!boxes.length) { f.hidden = true; return; }
  const sync = () => {
    const k = boxes.filter(b => b.checked).length;
    f.classList.toggle('on', k > 0);
    go.forEach(b => { const want = b.value === 'many_delete' ? 'published' : b.value === 'many_cancel' ? 'pending' : b.value === 'many_remove' ? 'failed cancelled' : ''; b.disabled = !boxes.some(x => x.checked && (!want || want.split(' ').includes(x.dataset.kind))); });
    count.textContent = T(k ? (k === 1 ? '1 selected' : `${k} selected`) : 'None selected');
    all.checked = k > 0 && k === boxes.length; all.indeterminate = k > 0 && k < boxes.length;
    boxes.forEach(b => b.closest('li')?.classList.toggle('chosen', b.checked));
  };
  boxes.forEach(b => b.addEventListener('change', sync));
  all.addEventListener('change', () => { boxes.forEach(b => { b.checked = all.checked; }); sync(); });
  sync();
});

/* Scroll hints: any box that scrolls shows a soft edge and an arrow on each side that has more to see. */
(() => {
  const seen = new WeakSet(), free = (el, p) => ['none', 'normal'].includes(getComputedStyle(el, p).content);
  const mark = el => {
    const x = el.scrollWidth - el.clientWidth > 4, y = el.scrollHeight - el.clientHeight > 4, c = el.classList;
    c.toggle('sx-l', x && el.scrollLeft > 4); c.toggle('sx-r', x && el.scrollLeft < el.scrollWidth - el.clientWidth - 4);
    c.toggle('sy-t', y && el.scrollTop > 4); c.toggle('sy-b', y && el.scrollTop < el.scrollHeight - el.clientHeight - 4);
  };
  const ro = new ResizeObserver(list => list.forEach(e => mark(e.target)));
  const look = root => {
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!(el instanceof HTMLElement) || seen.has(el) || el.closest('svg, textarea, select, .chart, .tip')) continue;
      const s = getComputedStyle(el), sx = /(auto|scroll)/.test(s.overflowX), sy = /(auto|scroll)/.test(s.overflowY);
      if (!sx && !sy || el === document.body || el === document.documentElement) continue;
      if (!free(el, '::before') || !free(el, '::after')) continue;
      seen.add(el); el.classList.add('scrolls', s.display.includes('flex') && s.flexDirection.startsWith('row') ? 'flexrow' : 'blockbox');
      el.addEventListener('scroll', () => mark(el), { passive: true });
      ro.observe(el); mark(el);
    }
  };
  look(document.body);
  let wait;
  new MutationObserver(() => { clearTimeout(wait); wait = setTimeout(() => look(document.body), 300); }).observe(document.body, { childList: true, subtree: true });
})();

/** Admin date range: a calendar in the page's own look opens under each date, in place of the browser's. */
const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function datePickers() {
  document.querySelectorAll('.dates input[type=date]').forEach(input => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ddbtn datebtn';
    b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/></svg><span></span>';
    input.type = 'hidden';
    input.after(b);
    input.paint = () => { $('span', b).textContent = input.value ? new Date(`${input.value}T00:00`).toLocaleDateString(LOC, { day: 'numeric', month: 'short', year: 'numeric' }) : '–'; };
    input.paint();
    b.onclick = () => { const open = $('.datepop')?.owner === b; closeDates(); if (!open) openDates(input, b); };
  });
}
function closeDates() { const p = $('.datepop'); if (p) { p.owner.setAttribute('aria-expanded', 'false'); p.remove(); } }
function openDates(input, b) {
  const pop = document.createElement('div'), f = input.form, from = $('[name=from]', f), to = $('[name=to]', f);
  const min = input === to ? from?.value || '' : '', max = [input.max, input === from ? to?.value : ''].filter(Boolean).sort()[0] || '';
  const off = k => (min && k < min) || (max && k > max);
  const start = input.value ? new Date(`${input.value}T00:00`) : new Date();
  let shown = new Date(start.getFullYear(), start.getMonth(), 1);
  pop.className = 'ddpop datepop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', b.closest('label')?.firstChild?.textContent.trim() || 'Date');
  pop.owner = b;
  const draw = () => {
    const today = isoDay(new Date()), first = new Date(shown);
    first.setDate(1 - (first.getDay() + 6) % 7);
    const days = Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
    pop.innerHTML = '<div class="dphead"><button type="button" data-m="-1" aria-label="Earlier month">‹</button><strong></strong><button type="button" data-m="1" aria-label="Later month">›</button></div><div class="dpgrid"></div><div class="dpfoot"><button type="button" data-today>Today</button></div>';
    $('strong', pop).textContent = shown.toLocaleDateString(LOC, { month: 'long', year: 'numeric' });
    const grid = $('.dpgrid', pop);
    days.slice(0, 7).forEach(d => grid.append(Object.assign(document.createElement('span'), { className: 'dow', textContent: d.toLocaleDateString(LOC, { weekday: 'narrow' }) })));
    days.forEach(d => {
      const k = isoDay(d), x = document.createElement('button');
      x.type = 'button'; x.dataset.d = k; x.textContent = d.toLocaleDateString(LOC, { day: 'numeric' });
      x.disabled = !!off(k);
      x.setAttribute('aria-label', d.toLocaleDateString(LOC, { dateStyle: 'full' }));
      if (d.getMonth() !== shown.getMonth()) x.classList.add('out');
      if (k === today) x.classList.add('now');
      if (from?.value && to?.value && k > from.value && k < to.value) x.classList.add('mid');
      if (k === from?.value || k === to?.value) x.classList.add('end');
      x.setAttribute('aria-pressed', k === input.value);
      grid.append(x);
    });
    $('[data-m="1"]', pop).disabled = !!max && isoDay(new Date(shown.getFullYear(), shown.getMonth() + 1, 1)) > max;
    $('[data-m="-1"]', pop).disabled = !!min && isoDay(new Date(shown.getFullYear(), shown.getMonth(), 0)) < min;
    $('[data-today]', pop).disabled = !!off(today);
  };
  const pick = k => { input.value = k; input.paint(); closeDates(); b.focus(); };
  pop.addEventListener('click', ev => {
    const m = ev.target.closest('[data-m]'), d = ev.target.closest('[data-d]');
    if (m) { const s = m.dataset.m; shown = new Date(shown.getFullYear(), shown.getMonth() + +s, 1); draw(); $(`[data-m="${s}"]`, pop)?.focus(); }
    else if (ev.target.closest('[data-today]')) pick(isoDay(new Date()));
    else if (d) pick(d.dataset.d);
  });
  pop.addEventListener('keydown', ev => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key], all = [...pop.querySelectorAll('[data-d]')], i = all.indexOf(document.activeElement);
    if (step && i >= 0) { ev.preventDefault(); all[i + step]?.focus(); }
  });
  document.body.append(pop);
  draw();
  b.setAttribute('aria-expanded', 'true');
  const r = b.getBoundingClientRect(), w = Math.min(300, innerWidth - 24), below = innerHeight - r.bottom - 12;
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(12, Math.min(r.left, innerWidth - w - 12))}px`;
  pop.style.top = `${below >= pop.offsetHeight || below >= r.top ? r.bottom + 6 : Math.max(12, r.top - 6 - pop.offsetHeight)}px`;
  ($('[aria-pressed=true]', pop) || $('[data-d]:not(:disabled)', pop))?.focus();
}
document.addEventListener('click', ev => { if ($('.datepop') && !ev.composedPath().some(n => n.classList?.contains('datepop') || n.classList?.contains('datebtn'))) closeDates(); });
document.addEventListener('keydown', ev => { const p = $('.datepop'); if (ev.key === 'Escape' && p) { const b = p.owner; closeDates(); b.focus(); } });
addEventListener('scroll', ev => { if ($('.datepop') && !ev.target.closest?.('.datepop')) closeDates(); }, true);
addEventListener('resize', () => closeDates());
if (document.querySelector('.dates input[type=date]')) datePickers();

/* Live: the video on one side, the post details on the other. Auto Reply: your rules and recent replies beside the add form. */
(() => {
  const f = $('#liveform');
  if (f && !f.querySelector('.livecol') && $('#livefile', f)) {
    const media = document.createElement('div'), meta = document.createElement('div');
    media.className = 'livecol livemedia'; meta.className = 'livecol';
    media.append(f.firstElementChild, $('#livefile', f));
    meta.append(...f.children);
    f.append(media, meta);
    const go = $('#golive'), pv = $('.livebench .preview');
    if (go && pv && getComputedStyle(pv).display !== 'none') { if (!go.hasAttribute('form')) go.setAttribute('form', 'liveform'); pv.append(go); }
  }
  const rule = $('#rule');
  if (rule && !$('.replydesk')) {
    const desk = document.createElement('div');
    const box = (cls, head, ...els) => { const s = document.createElement('section'); s.className = `panel ${cls}`; s.append(head, ...els.filter(Boolean)); return s; };
    const h2 = rule.nextElementSibling?.tagName === 'H2' ? rule.nextElementSibling : null, recent = h2?.nextElementSibling?.matches('ul.list') ? h2.nextElementSibling : null;
    desk.className = 'replydesk';
    rule.before(desk);
    const rules = $('.list.rules');
    desk.append(...(rules ? [box('rulebox', Object.assign(document.createElement('h2'), { textContent: T('Your rules') }), $('#many'), rules)] : []), rule);
    if (h2) desk.append(box('recentbox', h2, recent));
  }
})();


/** The bell opens what happened lately: failed and published posts, Auto Reply, schedule, payments, Live. */
(() => {
  const bell = $('[data-bell]');
  if (!bell) return;
  const ICON = { bad: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.01"/>', good: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', reply: '<path d="M4 5h16v11H11l-5 4v-4H4z"/><path d="M8 10.5h8"/>', wait: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>', pay: '<path d="M4 12V4h8l8 8-8 8z"/><circle cx="8.5" cy="8.5" r="1"/>', live: '<circle cx="12" cy="12" r="2.5"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9"/>' };
  const rel = new Intl.RelativeTimeFormat(LOC, { numeric: 'auto' });
  const ago = iso => { const m = Math.round((Date.now() - new Date(iso)) / 60000); if (m < -1) return m > -60 ? rel.format(-m, 'minute') : rel.format(Math.round(-m / 60), 'hour'); return m < 1 ? T('Just now') : m < 60 ? rel.format(-m, 'minute') : m < 1440 ? rel.format(-Math.round(m / 60), 'hour') : rel.format(-Math.round(m / 1440), 'day'); };
  let notes = null, view = 'all';
  const dot = () => {
    const n = (notes || []).filter(x => x.new).length;
    let i = $('i', bell);
    if (!i && n) { i = document.createElement('i'); bell.append(i); }
    if (i && notes) i.hidden = !n;
    bell.setAttribute('aria-label', n ? T('Notifications, {n} unread').replace('{n}', n) : T('Notifications'));
  };
  // Kept for 2 minutes in this tab, so moving between pages doesn't ask the server each time.
  const load = async (fresh = false) => {
    try { const c = JSON.parse(sessionStorage.getItem('notes') || 'null'); if (!fresh && c && Date.now() - c.at < 120000) { notes = c.items; dot(); return; } } catch { /* ask */ }
    try { notes = (await api('notes', new FormData())).items || []; try { sessionStorage.setItem('notes', JSON.stringify({ at: Date.now(), items: notes })); } catch { /* fine */ } } catch { notes = notes || []; }
    dot();
  };
  const close = () => { $('.notepop')?.remove(); bell.setAttribute('aria-expanded', 'false'); };
  const draw = pop => {
    const list = (notes || []).filter(n => view === 'all' || n.new);
    $('ul', pop).replaceChildren(...(notes === null ? [Object.assign(document.createElement('li'), { className: 'npnone', textContent: T('Loading…') })]
      : list.length ? list.map(n => {
        const li = document.createElement('li'), a = document.createElement('a');
        a.href = n.h;
        if (n.new) a.className = 'new';
        a.innerHTML = `<span class="puck n-${n.k}"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICON[n.k] || ICON.good}</svg></span><span class="grow"><strong></strong><span></span><small></small></span>`;
        const [s, t, m] = a.querySelectorAll('.grow>*');
        s.textContent = n.t; t.textContent = n.p; m.textContent = ago(n.when || n.at);
        li.append(a);
        return li;
      }) : [Object.assign(document.createElement('li'), { className: 'npnone', textContent: T('You’re all caught up.') })]));
    pop.querySelectorAll('[data-f]').forEach(b => b.setAttribute('aria-pressed', b.dataset.f === view));
    $('[data-readall]', pop).disabled = !(notes || []).some(n => n.new);
  };
  const open = async () => {
    const pop = document.createElement('div');
    pop.className = 'notepop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', T('Notifications'));
    pop.innerHTML = '<div class="nphead"><h2></h2><button type="button" class="linklike" data-readall></button></div><div class="npf"><button type="button" data-f="all"></button><button type="button" data-f="unread"></button></div><ul></ul><a class="npall"></a>';
    $('h2', pop).textContent = T('Notifications');
    $('[data-readall]', pop).textContent = T('Mark all as read');
    $('[data-f=all]', pop).textContent = T('All');
    $('[data-f=unread]', pop).textContent = T('Unread');
    $('.npall', pop).textContent = T('See all posts');
    $('.npall', pop).href = `${meta('base')}posts.php`;
    document.body.append(pop);
    const r = bell.getBoundingClientRect(), w = pop.offsetWidth;
    pop.style.top = `${r.bottom + scrollY + 10}px`;
    pop.style.left = `${Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) + scrollX}px`;
    pop.addEventListener('click', async ev => {
      const f = ev.target.closest('[data-f]');
      if (f) { view = f.dataset.f; draw(pop); }
      if (ev.target.closest('[data-readall]')) { notes.forEach(n => { n.new = false; }); draw(pop); dot(); try { sessionStorage.removeItem('notes'); await api('notes_seen', new FormData()); } catch {} }
    });
    bell.setAttribute('aria-expanded', 'true');
    draw(pop);
    $('[data-f]', pop).focus();
    await load(true);
    if (pop.isConnected) draw(pop);
  };
  bell.addEventListener('click', ev => { ev.preventDefault(); if ($('.notepop')) close(); else open(); });
  document.addEventListener('click', ev => { if ($('.notepop') && !ev.target.closest('.notepop, [data-bell]')) close(); });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && $('.notepop')) { close(); bell.focus(); } });
  (window.requestIdleCallback || setTimeout)(load);
})();

/** Admin, Functions: each message box offers ready messages. The admin can still write one, and save it for next time. */
(() => {
  const boxes = document.querySelectorAll('[name^=note_]');
  if (!boxes.length) return;
  const PRESETS = {
    soon: ['មុខងារនេះនឹងមកដល់ឆាប់ៗនេះ សូមរង់ចាំបន្តិច', 'មុខងារថ្មី! នឹងបើកឲ្យប្រើក្នុងពេលឆាប់ៗ', 'This is coming soon. Thanks for waiting.'],
    maintenance: ['កំពុងជួសជុលបន្តិច សូមព្យាយាមម្តងទៀតពេលក្រោយ', 'កំពុងកែលម្អ នឹងប្រើបានវិញក្នុងរយៈពេលខ្លី', 'We’re fixing this now. Please try again later.'],
    develop: ['កំពុងរៀបចំមុខងារនេះ នឹងបើកឲ្យប្រើឆាប់ៗ', 'កំពុងសាកល្បង សូមអរគុណដែលរង់ចាំ', 'We’re still building this. It opens soon.'],
    off: ['មុខងារនេះផ្អាកជាបណ្តោះអាសន្ន', 'មុខងារនេះមិនទាន់បើកសម្រាប់គណនីរបស់អ្នកទេ', 'This is paused for now.'],
    any: ['សូមដំឡើង Plan ដើម្បីប្រើមុខងារនេះ', 'ត្រូវការជំនួយ? សូមទាក់ទងមកយើងតាម Telegram', 'Need help? Message us on Telegram.'],
  };
  const GROUPS = { soon: 'Coming soon', maintenance: 'In maintenance', develop: 'In development', off: 'Hidden or paused', any: 'Any time' };
  const KEY = 'adstools-notes';
  let own = [];
  try { own = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch {}
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(own.slice(0, 30))); } catch {} };
  const closePick = () => { const p = $('.notepick'); if (p) { p.owner.setAttribute('aria-expanded', 'false'); p.remove(); } };
  const openPick = (input, b) => {
    const pop = document.createElement('div'), state = input.closest('.sw')?.querySelector('select')?.value, now = input.value.trim();
    pop.className = 'ddpop wordpop notepick';
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('aria-label', b.getAttribute('aria-label'));
    pop.owner = b;
    const choose = text => { input.value = text; closePick(); input.focus(); };
    const option = text => { const o = document.createElement('button'); o.type = 'button'; o.setAttribute('role', 'option'); o.setAttribute('aria-selected', text === now); o.textContent = text; o.onclick = () => choose(text); return o; };
    const head = text => Object.assign(document.createElement('p'), { className: 'pickhead', textContent: T(text) });
    if (now && !own.includes(now) && !Object.values(PRESETS).flat().includes(now)) {
      const save = document.createElement('button');
      save.type = 'button'; save.className = 'saveit'; save.textContent = T('Save “{x}” to your messages').replace('{x}', now.slice(0, 60));
      save.onclick = () => { own.unshift(now); keep(); closePick(); openPick(input, b); };
      pop.append(save);
    }
    if (own.length) {
      pop.append(head('Your messages'));
      own.forEach(text => {
        const row = document.createElement('div'), del = document.createElement('button');
        row.className = 'saved';
        del.type = 'button'; del.textContent = T('Remove'); del.setAttribute('aria-label', `${T('Remove')} ${text}`);
        del.onclick = () => { own = own.filter(x => x !== text); keep(); closePick(); openPick(input, b); };
        row.append(option(text), del);
        pop.append(row);
      });
    }
    [state, ...Object.keys(PRESETS)].filter((k, i, a) => PRESETS[k] && a.indexOf(k) === i).forEach(k => pop.append(head(GROUPS[k]), ...PRESETS[k].map(option)));
    document.body.append(pop);
    b.setAttribute('aria-expanded', 'true');
    const r = b.parentElement.getBoundingClientRect(), w = Math.min(Math.max(r.width, 300), innerWidth - 24), below = innerHeight - r.bottom - 16;
    pop.style.position = 'fixed';
    pop.style.width = `${w}px`;
    pop.style.left = `${Math.max(12, Math.min(r.left, innerWidth - w - 12))}px`;
    if (below >= 260 || below >= r.top - 16) { pop.style.top = `${r.bottom + 6}px`; pop.style.maxHeight = `${Math.max(160, below)}px`; }
    else { pop.style.maxHeight = `${r.top - 22}px`; pop.style.top = `${Math.max(12, r.top - 6 - pop.offsetHeight)}px`; }
    pop.querySelector('[role=option]')?.focus();
  };
  boxes.forEach(input => {
    const wrap = document.createElement('span'), b = document.createElement('button');
    wrap.className = 'words';
    input.replaceWith(wrap);
    input.placeholder = T('Choose a message or write your own');
    b.type = 'button';
    b.setAttribute('aria-haspopup', 'listbox');
    b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-label', T('Ready messages'));
    b.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
    b.onclick = () => { const was = $('.notepick')?.owner === b; closePick(); if (!was) openPick(input, b); };
    wrap.append(input, b);
  });
  document.addEventListener('click', ev => { if ($('.notepick') && !ev.target.closest('.notepick, .words')) closePick(); });
  document.addEventListener('keydown', ev => { const p = $('.notepick'); if (ev.key === 'Escape' && p) { const o = p.owner; closePick(); o.focus(); } });
  addEventListener('scroll', ev => { if ($('.notepick') && !ev.target.closest?.('.notepick')) closePick(); }, true);
  addEventListener('resize', closePick);
})();
/** New post, Schedule: one button opens a calendar with quick picks and a time, in the page's own look. */
const pad2 = n => String(n).padStart(2, '0');
function whenPicker() {
  const input = $('#runat');
  if (!input || input.dataset.pretty) return;
  input.dataset.pretty = 1;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'ddbtn datebtn whenbtn';
  b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
  b.setAttribute('aria-label', input.getAttribute('aria-label') || 'Date and time');
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/></svg><span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  input.classList.add('whenhide'); input.tabIndex = -1;
  input.after(b);
  // The button shows only while Schedule is picked, like the field it stands for.
  const sync = () => { b.hidden = input.hidden || !!input.closest('[hidden]'); if (b.hidden) closeDates(); };
  new MutationObserver(sync).observe(input, { attributes: true, attributeFilter: ['hidden'] });
  sync();
  input.paint = () => {
    const km = document.documentElement.lang === 'km';
    b.classList.toggle('empty', !input.value);
    $('span', b).textContent = input.value ? new Date(input.value).toLocaleString(LOC, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : (km ? 'ជ្រើសថ្ងៃ និងម៉ោង' : 'Choose date and time');
  };
  input.paint();
  b.onclick = () => { const open = $('.datepop')?.owner === b; closeDates(); if (!open) openWhen(input, b); };
}
function openWhen(input, b) {
  const km = document.documentElement.lang === 'km', pop = document.createElement('div'), now = new Date();
  let pick = input.value ? new Date(input.value) : new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1, 0);
  let shown = new Date(pick.getFullYear(), pick.getMonth(), 1);
  const at = (dd, h, m = 0) => { const d = new Date(now); d.setDate(d.getDate() + dd); d.setHours(h, m, 0, 0); return d; };
  const quick = [
    [km ? 'ក្នុង ១ ម៉ោង' : 'In 1 hour', new Date(Math.ceil((now.getTime() + 36e5) / 3e5) * 3e5)],
    now.getHours() < 19 ? [km ? 'យប់នេះ ៨:០០' : 'Tonight 8:00 pm', at(0, 20)] : [km ? 'ស្អែក ៨:០០ យប់' : 'Tomorrow 8:00 pm', at(1, 20)],
    [km ? 'ស្អែក ៨:០០ ព្រឹក' : 'Tomorrow 8:00 am', at(1, 8)],
  ];
  pop.className = 'ddpop datepop whenpop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', b.getAttribute('aria-label'));
  pop.setAttribute('translate', 'no');
  pop.owner = b;
  const save = () => { input.value = `${isoDay(pick)}T${pad2(pick.getHours())}:${pad2(pick.getMinutes())}`; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); input.paint(); };
  const draw = () => {
    const today = isoDay(now), first = new Date(shown), chosen = isoDay(pick);
    first.setDate(1 - (first.getDay() + 6) % 7);
    const days = Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
    const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === pick.getHours() ? ' selected' : ''}>${new Date(2000, 0, 1, h).toLocaleTimeString(LOC, { hour: 'numeric' })}</option>`).join('');
    const mins = Array.from({ length: 12 }, (_, i) => i * 5).map(m => `<option value="${m}"${m === pick.getMinutes() - pick.getMinutes() % 5 ? ' selected' : ''}>:${pad2(m)}</option>`).join('');
    pop.innerHTML = `<div class="dpquick">${quick.map(([t, d], i) => `<button type="button" data-q="${i}" aria-pressed="${+d === +pick}">${t}</button>`).join('')}</div><div class="dphead"><button type="button" data-m="-1" aria-label="${km ? 'ខែមុន' : 'Earlier month'}">‹</button><strong></strong><button type="button" data-m="1" aria-label="${km ? 'ខែក្រោយ' : 'Later month'}">›</button></div><div class="dpgrid"></div><div class="dptime"><span>${km ? 'ម៉ោង' : 'Time'}</span><select data-h aria-label="${km ? 'ម៉ោង' : 'Hour'}">${hours}</select><select data-min aria-label="${km ? 'នាទី' : 'Minute'}">${mins}</select></div><div class="dpfoot"><button type="button" class="go" data-done>${km ? 'រួចរាល់' : 'Done'}</button></div>`;
    $('strong', pop).textContent = shown.toLocaleDateString(LOC, { month: 'long', year: 'numeric' });
    const grid = $('.dpgrid', pop);
    days.slice(0, 7).forEach(d => grid.append(Object.assign(document.createElement('span'), { className: 'dow', textContent: d.toLocaleDateString(LOC, { weekday: 'narrow' }) })));
    days.forEach(d => {
      const k = isoDay(d), x = document.createElement('button');
      x.type = 'button'; x.dataset.d = k; x.textContent = d.toLocaleDateString(LOC, { day: 'numeric' });
      x.disabled = k < today;
      x.setAttribute('aria-label', d.toLocaleDateString(LOC, { dateStyle: 'full' }));
      if (d.getMonth() !== shown.getMonth()) x.classList.add('out');
      if (k === today) x.classList.add('now');
      x.setAttribute('aria-pressed', k === chosen);
      grid.append(x);
    });
    $('[data-m="-1"]', pop).disabled = shown.getFullYear() === now.getFullYear() && shown.getMonth() <= now.getMonth();
  };
  pop.addEventListener('click', ev => {
    const m = ev.target.closest('[data-m]'), d = ev.target.closest('[data-d]'), q = ev.target.closest('[data-q]');
    if (m) { shown = new Date(shown.getFullYear(), shown.getMonth() + +m.dataset.m, 1); draw(); $(`[data-m="${m.dataset.m}"]`, pop)?.focus(); }
    else if (q) { pick = new Date(quick[+q.dataset.q][1]); shown = new Date(pick.getFullYear(), pick.getMonth(), 1); save(); closeDates(); b.focus(); }
    else if (d) { const [y, mo, da] = d.dataset.d.split('-').map(Number); pick = new Date(y, mo - 1, da, pick.getHours(), pick.getMinutes()); save(); draw(); $('[aria-pressed=true][data-d]', pop)?.focus(); }
    else if (ev.target.closest('[data-done]')) { save(); closeDates(); b.focus(); }
  });
  pop.addEventListener('change', ev => {
    if (ev.target.matches('[data-h]')) pick.setHours(+ev.target.value);
    if (ev.target.matches('[data-min]')) pick.setMinutes(+ev.target.value);
    pick = new Date(pick); save();
    $('.dpquick', pop).querySelectorAll('[data-q]').forEach(x => x.setAttribute('aria-pressed', +quick[+x.dataset.q][1] === +pick));
  });
  pop.addEventListener('keydown', ev => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key], all = [...pop.querySelectorAll('[data-d]')], i = all.indexOf(document.activeElement);
    if (step && i >= 0) { ev.preventDefault(); all[i + step]?.focus(); }
  });
  document.body.append(pop);
  draw();
  b.setAttribute('aria-expanded', 'true');
  const r = b.getBoundingClientRect(), w = Math.min(330, innerWidth - 24), below = innerHeight - r.bottom - 12;
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(12, Math.min(r.left, innerWidth - w - 12))}px`;
  pop.style.top = `${below >= pop.offsetHeight || below >= r.top ? r.bottom + 6 : Math.max(12, r.top - 6 - pop.offsetHeight)}px`;
  ($('[data-d][aria-pressed=true]', pop) || $('[data-q]', pop))?.focus();
}

if ($('#runat')) whenPicker();
