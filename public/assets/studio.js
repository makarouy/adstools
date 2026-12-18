'use strict';
/* Photo and video Studio, and the image library picker. Uses the helpers in app.js. */

function openDialog(title, html) {
  const d = document.createElement('dialog');
  d.className = 'studio';
  d.setAttribute('aria-label', title);
  d.innerHTML = `<div class="head"><h2></h2><button type="button" data-x>Close</button></div>${html}`;
  $('h2', d).textContent = title;
  $('[data-x]', d).onclick = () => d.close();
  document.body.append(d);
  d.showModal();
  return d;
}

/** Lets the person choose a saved image. Resolves to a File, or null. */
async function pickFromLibrary() {
  const d = openDialog('My pictures', '<p class="muted" data-state>Loading</p><ul class="library"></ul>');
  const result = new Promise(done => { d.addEventListener('close', () => { d.remove(); done(d.picked || null); }); });
  try {
    const { images } = await api('library_list', form({}));
    $('[data-state]', d).textContent = images.length ? 'Choose an image.' : 'No images yet. Add some on the My pictures page.';
    $('ul', d).append(...images.map(i => {
      const li = document.createElement('li');
      li.innerHTML = '<button type="button"><img alt="" loading="lazy"><span class="clip"></span></button>';
      $('img', li).src = i.thumb;
      $('span', li).textContent = i.name;
      $('button', li).onclick = async () => {
        $('[data-state]', d).textContent = 'Opening';
        try {
          const b = await (await fetch(i.url)).blob();
          d.picked = new File([b], i.name, { type: i.mime });
          d.close();
        } catch { $('[data-state]', d).textContent = 'That image couldn’t be opened. Try again.'; }
      };
      return li;
    }));
  } catch (err) { $('[data-state]', d).textContent = err.message; }
  return result;
}

const RATIOS = { original: 0, '1:1': 1, '4:5': 4 / 5, '9:16': 9 / 16, '16:9': 16 / 9 };

/**
 * Opens the editor. Resolves to null when closed, or to
 * {settings, blob} for a photo and {settings, overlay, cut} for a video.
 */
async function openStudio({ kind, url, name, settings }) {
  const s = { ratio: 'original', x: 0.5, y: 0.5, zoom: 1, turn: 0, light: 100, contrast: 100, color: 100, text: '', size: 8, ink: '#ffffff', band: true, tx: 0.5, ty: 0.85, logo: null, corner: 'tr', logosize: 18, start: 0, end: 0, mute: false, ...settings };
  const photo = kind === 'photo';
  const tune = photo && 'filter' in CanvasRenderingContext2D.prototype;
  const range = (k, label, min, max, step = 0.01) => `<label>${label}<input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}"></label>`;
  const d = openDialog(photo ? 'Photo Studio' : 'Video Studio', `<div class="bench"><div class="stage"><canvas></canvas>${photo ? '' : '<div class="two"><button type="button" data-play>Play the cut</button><span data-time></span></div>'}</div><div class="tools">
    ${photo ? '' : `<fieldset><legend>Cut</legend><div class="two"><label>Start, in seconds<input type="number" data-k="start" min="0" step="0.1"></label><label>End, in seconds<input type="number" data-k="end" min="0" step="0.1"></label></div><label class="check"><input type="checkbox" data-k="mute"><span>Remove the sound</span></label></fieldset>`}
    <fieldset><legend>Crop</legend><label>Shape<select data-k="ratio">${Object.keys(RATIOS).map(r => `<option value="${r}">${{ original: 'Original', '1:1': 'Square 1:1', '4:5': 'Tall 4:5', '9:16': 'Vertical 9:16', '16:9': 'Wide 16:9' }[r]}</option>`).join('')}</select></label>${range('zoom', 'Zoom', 1, 4)}<div class="two">${range('x', 'Left to right', 0, 1)}${range('y', 'Top to bottom', 0, 1)}</div>${photo ? '<button type="button" data-turn>Rotate</button>' : ''}</fieldset>
    ${tune ? `<fieldset><legend>Color</legend>${range('light', 'Brightness', 40, 180, 1)}${range('contrast', 'Contrast', 40, 180, 1)}${range('color', 'Color strength', 0, 220, 1)}</fieldset>` : ''}
    <fieldset><legend>Text</legend><label>Words<textarea data-k="text" rows="2" maxlength="300"></textarea></label><div class="two">${range('size', 'Size', 3, 20, 0.5)}<label>Color<input type="color" data-k="ink"></label></div><div class="two">${range('tx', 'Left to right', 0, 1)}${range('ty', 'Top to bottom', 0, 1)}</div><label class="check"><input type="checkbox" data-k="band"><span>Dark box behind the text</span></label></fieldset>
    <fieldset><legend>Logo</legend><button type="button" data-logo>Choose from image library</button><label>Or upload<input type="file" data-logofile accept="image/jpeg,image/png"></label><div class="two"><label>Corner<select data-k="corner"><option value="tl">Top left</option><option value="tr">Top right</option><option value="bl">Bottom left</option><option value="br">Bottom right</option></select></label>${range('logosize', 'Size', 5, 50, 1)}</div><button type="button" data-nologo>Remove logo</button></fieldset>
    </div></div><p class="notice bad" data-bad role="alert" hidden></p><button type="button" class="primary big" data-save>Save changes</button>`);
  const cv = $('canvas', d), ctx = cv.getContext('2d');
  const bad = t => { $('[data-bad]', d).textContent = t; $('[data-bad]', d).hidden = !t; };
  let src, W = 0, H = 0, playing = false;

  const turned = () => s.turn % 2 === 1;
  function crop() {
    const w = turned() ? H : W, h = turned() ? W : H, r = RATIOS[s.ratio] || w / h;
    const cw = Math.min(w, h * r) / s.zoom, ch = cw / r;
    return { x: (w - cw) * s.x, y: (h - ch) * s.y, w: cw, h: ch, full: w, tall: h };
  }
  function outSize() {
    const c = crop(), even = n => Math.max(64, 2 * Math.round(n / 2));
    let k = Math.min(1, (photo ? 2048 : 1920) / Math.max(c.w, c.h));
    if (!photo && s.ratio === '9:16') k = Math.max(k, 720 / c.w);   // Reels and Stories have a minimum size
    return { w: even(c.w * k), h: even(c.h * k) };
  }
  function drawBase(g, w, h) {
    const c = crop();
    g.save();
    if (tune) g.filter = `brightness(${s.light}%) contrast(${s.contrast}%) saturate(${s.color}%)`;
    g.scale(w / c.w, h / c.h);
    g.translate(-c.x, -c.y);
    if (s.turn) { g.translate(c.full / 2, c.tall / 2); g.rotate(s.turn * Math.PI / 2); g.translate(-W / 2, -H / 2); }
    g.drawImage(src, 0, 0, W, H);
    g.restore();
  }
  function lines(g, width) {
    const out = [];
    const cut = t => window.Intl?.Segmenter ? [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(t)].map(x => x.segment) : t.split(/(?<=\s)/);
    for (const row of s.text.split('\n')) {
      let now = '';
      for (const word of cut(row)) {
        if (now && g.measureText(now + word).width > width) { out.push(now.trim()); now = word; } else now += word;
      }
      out.push(now.trim());
    }
    return out;
  }
  function drawOver(g, w, h) {
    if (s.logo) {
      const lw = w * s.logosize / 100, lh = lw * s.logo.height / s.logo.width, m = Math.min(w, h) * 0.04;
      g.drawImage(s.logo, s.corner[1] === 'l' ? m : w - lw - m, s.corner[0] === 't' ? m : h - lh - m, lw, lh);
    }
    if (!s.text.trim()) return;
    const px = Math.min(w, h) * s.size / 100, pad = px * 0.45;
    g.font = `700 ${px}px Kantumruy, system-ui, "Noto Sans Khmer", "Khmer OS", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const rows = lines(g, w * 0.88), gap = px * 1.4, tall = rows.length * gap, wide = Math.max(...rows.map(r => g.measureText(r).width)) + pad * 2;
    const left = wide / 2, cx = Math.min(Math.max(s.tx * w, left), Math.max(left, w - left)), cy = Math.min(Math.max(s.ty * h, tall / 2), Math.max(tall / 2, h - tall / 2));
    if (s.band) { g.fillStyle = 'rgba(0,0,0,.62)'; g.fillRect(cx - left, cy - tall / 2, wide, tall); }
    g.fillStyle = s.ink;
    rows.forEach((r, i) => g.fillText(r, cx, cy - tall / 2 + gap * (i + 0.5)));
  }
  function draw() {
    if (!W) return;
    const o = outSize(), k = Math.min(1, 900 / Math.max(o.w, o.h));
    cv.width = o.w * k;
    cv.height = o.h * k;
    drawBase(ctx, cv.width, cv.height);
    drawOver(ctx, cv.width, cv.height);
  }
  const layer = paintBase => {
    const c = document.createElement('canvas'), o = outSize();
    c.width = o.w; c.height = o.h;
    if (paintBase) { const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, o.w, o.h); drawBase(g, o.w, o.h); }
    drawOver(c.getContext('2d'), o.w, o.h);
    return new Promise(r => c.toBlob(r, paintBase ? 'image/jpeg' : 'image/png', 0.92));
  };

  d.addEventListener('input', ev => {
    const k = ev.target.dataset.k;
    if (!k) return;
    s[k] = ev.target.type === 'checkbox' ? ev.target.checked : /range|number/.test(ev.target.type) ? +ev.target.value : ev.target.value;
    if (k === 'start' || k === 'end') src.currentTime = Math.min(s[k], src.duration - 0.05);
    draw();
  });
  const setLogo = async file => { if (!file) return; try { s.logo = await createImageBitmap(file); bad(''); draw(); } catch { bad('That logo couldn’t be opened. Use a JPG or PNG.'); } };
  $('[data-logo]', d).onclick = async () => setLogo(await pickFromLibrary());
  $('[data-logofile]', d).onchange = ev => setLogo(ev.target.files[0]);
  $('[data-nologo]', d).onclick = () => { s.logo = null; draw(); };
  if (photo) $('[data-turn]', d).onclick = () => { s.turn = (s.turn + 1) % 4; draw(); };

  const result = new Promise(done => { d.addEventListener('close', () => { playing = false; if (src?.pause) src.pause(); d.remove(); done(d.saved || null); }); });
  try {
    if (photo) {
      src = new Image();
      src.src = url;
      await src.decode();
      [W, H] = [src.naturalWidth, src.naturalHeight];
    } else {
      src = document.createElement('video');
      src.playsInline = true;
      src.preload = 'auto';
      await new Promise((ok, no) => { src.onloadeddata = ok; src.onerror = no; src.src = url; });
      [W, H] = [src.videoWidth, src.videoHeight];
      if (!s.end) s.end = Math.floor(src.duration * 10) / 10;
      src.onseeked = draw;
      src.currentTime = Math.max(0.01, s.start);
      const tick = () => {
        if (!playing) return;
        if (src.currentTime >= s.end) { src.pause(); playing = false; $('[data-play]', d).textContent = 'Play the cut'; }
        $('[data-time]', d).textContent = `${src.currentTime.toFixed(1)} s`;
        draw();
        requestAnimationFrame(tick);
      };
      $('[data-play]', d).onclick = async () => {
        playing = !playing;
        $('[data-play]', d).textContent = playing ? 'Stop' : 'Play the cut';
        if (!playing) return src.pause();
        src.muted = s.mute;
        src.currentTime = s.start;
        await src.play();
        tick();
      };
    }
  } catch { bad(`${name} couldn’t be opened for editing.`); $('[data-save]', d).disabled = true; }
  await Promise.all([document.fonts.load('700 20px Kantumruy', 'a'), document.fonts.load('700 20px Kantumruy', 'ក')]).catch(() => {});
  d.querySelectorAll('[data-k]').forEach(i => { i.type === 'checkbox' ? i.checked = s[i.dataset.k] : i.value = s[i.dataset.k]; });
  draw();

  $('[data-save]', d).onclick = async () => {
    if (!photo && !(s.end - s.start >= 0.5 && s.end <= src.duration + 0.1)) return bad(`Choose a start and end inside the video (0 to ${src.duration.toFixed(1)} seconds).`);
    $('[data-save]', d).disabled = true;
    if (photo) d.saved = { settings: s, blob: await layer(true) };
    else {
      const c = crop(), o = outSize();
      d.saved = { settings: s, overlay: s.text.trim() || s.logo ? await layer(false) : null, cut: { start: s.start, end: s.end, mute: s.mute ? 1 : '', cx: c.x / c.full, cy: c.y / c.tall, cw: c.w / c.full, ch: c.h / c.tall, w: o.w, h: o.h } };
    }
    d.close();
  };
  return result;
}

/* Stickers and saved presets. Used where a first comment, a button or an auto-reply is written. */

/** Resolves to {id, url, name} or null. */
async function pickSticker() {
  const d = openDialog('Stickers', '<ul class="library stickers"></ul><h3>Your image library</h3><p class="muted" data-state>Loading</p><ul class="library stickers"></ul>');
  const result = new Promise(done => { d.addEventListener('close', () => { d.remove(); done(d.picked || null); }); });
  const fill = (ul, list) => ul.append(...list.map(i => {
    const li = document.createElement('li');
    li.innerHTML = '<button type="button"><img alt="" loading="lazy"><span class="clip"></span></button>';
    $('img', li).src = i.thumb;
    $('span', li).textContent = i.name;
    $('button', li).onclick = () => { d.picked = { id: i.id, url: i.thumb, name: i.name }; d.close(); };
    return li;
  }));
  const [pack, own] = d.querySelectorAll('ul');
  try {
    fill(pack, (await api('stickers', form({}))).stickers);
    const { images } = await api('library_list', form({}));
    $('[data-state]', d).textContent = images.length ? 'Any saved image can be a sticker.' : 'Pictures you add on the My pictures page also show here.';
    fill(own, images.map(i => ({ ...i, id: `lib:${i.id}` })));
  } catch (err) { $('[data-state]', d).textContent = err.message; }
  return result;
}

function setUpExtras(root = document) {
  const changed = () => root.dispatchEvent(new Event('input', { bubbles: true }));
  const spot = $('[data-sticker]', root);
  let setSticker = () => {};
  if (spot) {
    spot.className = 'stickerbar';
    spot.innerHTML = '<input type="hidden" id="sticker" name="sticker"><img class="stick" alt="" hidden><button type="button" data-add>Add a sticker</button><button type="button" data-off hidden>Remove sticker</button>';
    const field = $('#sticker', spot), img = $('img', spot);
    setSticker = (id, url, name = 'Sticker') => {
      field.value = id || '';
      field.dataset.url = url || '';
      img.hidden = $('[data-off]', spot).hidden = !id;
      if (id) { img.src = url; img.alt = name; }
      $('[data-add]', spot).textContent = id ? 'Change sticker' : 'Add a sticker';
      changed();
    };
    $('[data-add]', spot).onclick = async () => { const x = await pickSticker(); if (x) setSticker(x.id, x.url, x.name); };
    $('[data-off]', spot).onclick = () => setSticker();
    root.addEventListener('sticker', ev => setSticker(...ev.detail));
    if (spot.dataset.sticker) setSticker(spot.dataset.sticker, spot.dataset.url);
  }
  const bars = [...root.querySelectorAll('[data-presets]')];
  if (!bars.length) return;
  let presets = [], urls = {};
  const kinds = {
    comment: {
      label: 'Saved comments',
      read: () => ({ text: $('#comment', root).value, sticker: $('#sticker', root)?.value || '' }),
      write: x => { $('#comment', root).value = x.text; setSticker(urls[x.sticker] ? x.sticker : '', urls[x.sticker]); },
    },
    button: {
      label: 'Saved buttons',
      read: () => ({ button: $('#button', root).value, link: $('#link', root).value, title: $('#title', root)?.value || '' }),
      write: x => { if ([...$('#button', root).options].some(o => o.value === x.button)) $('#button', root).value = x.button; $('#link', root).value = x.link; if ($('#title', root)) $('#title', root).value = x.title; },
    },
  };
  function show(bar, pick = '') {
    const kind = bar.dataset.presets, list = presets.filter(p => p.kind === kind), sel = $('select', bar);
    sel.replaceChildren(new Option(list.length ? 'Choose one' : 'None saved yet', ''), ...list.map(p => new Option(p.name, p.id)));
    sel.value = pick;
    $('[data-del]', bar).hidden = !sel.value;
  }
  for (const bar of bars) {
    const k = kinds[bar.dataset.presets];
    bar.className = 'presets';
    bar.innerHTML = '<label><span></span><select></select></label><button type="button" data-save>Save as preset</button><button type="button" data-del hidden>Delete preset</button>';
    $('span', bar).textContent = k.label;
    const sel = $('select', bar);
    sel.onchange = () => {
      const p = presets.find(x => x.id === +sel.value);
      $('[data-del]', bar).hidden = !p;
      if (p) { k.write(p.data); changed(); }
    };
    $('[data-save]', bar).onclick = () => {
      const d = openDialog('Save as preset', '<form class="stack"><label>Name<input maxlength="80" required></label><p class="muted">Using a name you already have replaces that preset.</p><p class="notice bad" role="alert" hidden></p><button class="primary">Save</button></form>');
      d.classList.add('small');
      d.addEventListener('close', () => d.remove());
      $('input', d).value = sel.selectedOptions[0]?.value ? sel.selectedOptions[0].text : '';
      $('input', d).focus();
      $('form', d).onsubmit = async ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const name = $('input', d).value.trim();
        try {
          ({ presets } = await api('preset_save', form({ kind: bar.dataset.presets, name, ...k.read() })));
          show(bar, presets.find(p => p.kind === bar.dataset.presets && p.name.toLowerCase() === name.toLowerCase())?.id || '');
          d.close();
        } catch (err) { $('.notice', d).textContent = err.message; $('.notice', d).hidden = false; }
      };
    };
    $('[data-del]', bar).onclick = async () => { ({ presets } = await api('preset_delete', form({ id: sel.value }))); show(bar); };
    show(bar);
  }
  (async () => {
    try {
      const [a, b, c] = await Promise.all([api('presets', form({})), api('stickers', form({})), api('library_list', form({}))]);
      presets = a.presets;
      for (const s of b.stickers) urls[s.id] = s.thumb;
      for (const i of c.images) urls[`lib:${i.id}`] = i.thumb;
      bars.forEach(bar => show(bar));
    } catch { /* the page still works without presets */ }
  })();
}
if ($('[data-presets]')) setUpExtras($('[data-presets]').closest('form'));

/* Delete posts page */
if ($('#browse')) setUpBrowse();
function setUpBrowse() {
  const list = $('#found'), queue = new Map(), more = $('#more'), state = $('#browsestate');
  let after = '', turn = 0, working = false;
  const say = (t, bad) => { state.textContent = t; state.hidden = !t; state.classList.toggle('bad', !!bad); };
  const count = () => {
    if (!list.isConnected) return;
    const boxes = [...list.querySelectorAll('input')], on = boxes.filter(b => b.checked).length, n = queue.size;
    $('#queued').textContent = n ? `${n} selected` : 'Tap the posts you want to delete';
    $('#delete').textContent = n ? `Delete ${n}` : 'Delete';
    $('#delete').disabled = !n || working;
    $('#unpick').hidden = !n || working;
    $('#pickall').disabled = !boxes.length || working;
    $('#pickall').checked = on > 0 && on === boxes.length;
    $('#pickall').indeterminate = on > 0 && on < boxes.length;
    $('.selbar').classList.toggle('on', n > 0);
  };
  async function load(fresh) {
    const mine = ++turn, page = $('#bpage').value, kind = $('#bkind').value, name = $('#bpage').selectedOptions[0].text;
    if (fresh) { after = ''; list.replaceChildren(); }
    more.hidden = true;
    say('Loading');
    try {
      const r = await api('page_browse', form({ page, kind, after }));
      if (mine !== turn) return;   // another Page was chosen meanwhile
      after = r.after;
      for (const p of r.items) {
        const li = document.createElement('li'), key = `${page}:${p.id}`;
        li.innerHTML = '<label class="check"><input type="checkbox"><img class="stick" alt="" hidden><span class="grow"><span class="clip"></span><small></small></span></label><a target="_blank" rel="noopener" hidden>View</a><span class="tag"></span>';
        $('.clip', li).textContent = p.text || 'No text';
        $('small', li).textContent = `${name}, ${new Date(p.time).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'short' })}`;
        if (p.picture) { $('img', li).src = p.picture; $('img', li).hidden = false; }
        if (p.link) { $('a', li).href = p.link; $('a', li).hidden = false; }
        const box = $('input', li);
        box.checked = queue.has(key);
        if (box.checked) queue.get(key).li = li;
        box.onchange = () => { box.checked ? queue.set(key, { page, id: p.id, li }) : queue.delete(key); count(); };
        list.append(li);
      }
      more.hidden = !after;
      say(list.children.length ? '' : 'Nothing found.');
    } catch (err) { if (mine === turn) say(err.message, true); }
    count();
  }
  $('#bpage').onchange = $('#bkind').onchange = () => load(true);
  more.onclick = () => load(false);
  $('#pickall').onchange = ev => {
    const on = ev.target.checked;
    list.querySelectorAll('input').forEach(b => { if (b.checked !== on) { b.checked = on; b.onchange(); } });
  };
  $('#unpick').onclick = () => { queue.clear(); list.querySelectorAll('input').forEach(b => { b.checked = false; }); count(); };
  $('#delete').onclick = () => {
    const n = queue.size, d = openDialog(n === 1 ? 'Delete 1 post?' : `Delete ${n} posts?`, '<p>They are removed from Facebook for good, with their comments and reactions. This can’t be undone.</p><button type="button" class="danger" data-yes>Delete from Facebook</button>');
    d.classList.add('small');
    d.addEventListener('close', () => d.remove());
    $('[data-yes]', d).onclick = () => { d.close(); run(); };
  };
  async function run() {
    let done = 0, failed = 0, halt = false;
    const total = queue.size, stop = $('#stopdelete');
    working = true;
    stop.hidden = false;
    stop.onclick = () => { halt = true; };
    for (const [key, p] of [...queue]) {
      if (halt) break;
      say(`Deleting ${done + failed + 1} of ${total}`);
      count();
      const tag = $('.tag', p.li);
      try {
        await api('page_delete', form({ page: p.page, id: p.id }));
        done++;
        queue.delete(key);
        p.li.remove();
      } catch (err) { failed++; tag.className = 'tag failed'; tag.textContent = err.message; }
    }
    working = false;
    stop.hidden = true;
    say(`${done} deleted${failed ? `, ${failed} not deleted. The reason is shown beside each one.` : ''}${halt ? ' Stopped.' : ''}`, failed);
    count();
  }
  load(true);
}

/* Scheduled page */
document.querySelectorAll('form[data-when]').forEach(f => {
  const d = new Date(f.dataset.when), pad = n => String(n).padStart(2, '0');
  $('[type=datetime-local]', f).value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  f.addEventListener('submit', () => { $('[name=run_at]', f).value = new Date($('[type=datetime-local]', f).value).toISOString(); });
});
if ($('#bulkall')) $('#bulkall').onclick = () => {
  const boxes = [...document.querySelectorAll('[name="ids[]"]')], on = !boxes.every(b => b.checked);
  boxes.forEach(b => { b.checked = on; });
};

/* Image library page */
if ($('#libfiles')) $('#libfiles').onchange = async ev => {
  const box = $('#libstate'), list = [...ev.target.files];
  let good = 0, last = '';
  ev.target.value = '';
  box.hidden = false;
  box.classList.remove('bad');
  for (const f of list) {
    box.textContent = `Uploading ${f.name} (${good + 1} of ${list.length})`;
    try { await api('library_add', form({ id: await sendFile(f, f.name, 'photo') })); good++; } catch (err) { last = `${f.name}: ${err.message}`; }
  }
  if (last) { box.classList.add('bad'); box.textContent = `${good} added. ${last}`; } else location.reload();
};

/* Live page */
if ($('#liveform')) setUpLive();
function setUpLive() {
  const f = $('#liveform'), go = $('#golive'), file = () => $('[name=source]:checked', f).value === 'file';
  const on = go.dataset.live === 'on';
  const draw = () => { if ($('#livefile')) $('#livefile').hidden = !file(); if (on) return; go.textContent = file() ? 'Go live' : 'Get stream key'; go.disabled = file() && !$('#livemedia').value; };
  f.addEventListener('change', draw);
  draw();
  f.addEventListener('submit', () => { if (!on) { go.disabled = true; go.textContent = T('Starting Live…'); } });
  const pv = () => {
    if (!$('#lvpage')) return;
    const sel = $('[name=page]', f), title = $('[name=title]', f).value.trim(), text = $('[name=text]', f).value.trim(), v = $('#lvvideo'), show = file() && !!v.getAttribute('src');
    $('#lvpage').textContent = sel.selectedOptions[0]?.text || '';
    $('#lvtext').textContent = [title, text].filter(Boolean).join('\n') || T('Your title and text show here.');
    $('#lvtext').classList.toggle('muted', !title && !text);
    v.hidden = !show;
    $('#lvempty').hidden = show;
    $('#lvempty span').textContent = T(file() ? 'Add a video to see it here' : 'Your camera or screen from OBS');
  };
  f.addEventListener('input', pv);
  f.addEventListener('change', pv);
  pv();
  if (!$('#livevideo')) return;
  $('#livevideo').onchange = async ev => {
    const v = ev.target.files[0], bar = $('#liveup');
    if (!v) return;
    if ($('#lvvideo')) { $('#lvvideo').src = URL.createObjectURL(v); $('#lvvideo').play().catch(() => {}); pv(); }
    $('#livemedia').value = '';
    draw();
    bar.hidden = false;
    $('#livename').textContent = `Uploading ${v.name}`;
    try { $('#livemedia').value = await sendFile(v, v.name, 'video', p => { bar.value = p; }); $('#livename').textContent = `${v.name} is ready`; }
    catch (err) { $('#livename').textContent = `${v.name}: ${err.message}`; }
    bar.hidden = true;
    draw();
  };
}
