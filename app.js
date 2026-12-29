/* Second Brain Notes. Everything is read from and saved to this device first (IndexedDB),
   then synced with the vault through the owner's own Apps Script (Code.gs). */
{
const $ = i => document.getElementById(i), pane = $('pane');
const el = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
const btn = (t, f, c = '') => el('button', { type: 'button', textContent: t, className: c, onclick: f });
const uid = () => crypto.randomUUID();
const WRITE = { Ideas: 'Human/Ideas', Journal: 'Human/Journal', Thoughts: 'Human/Thoughts', Inbox: 'Inbox' }, PICS = 'Human/Attachments';
const VIEWS = [['All', ''], ['My notes', 'Human'], ['Inbox', 'Inbox'], ["Claude's", 'Machine']];
const UNDO = 8000;

/* ---------- storage on this device ---------- */
let db;
const openDb = () => new Promise((ok, no) => { const r = indexedDB.open('second-brain', 1); r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('notes', { keyPath: 'k' }); d.createObjectStore('media', { keyPath: 'name' }); d.createObjectStore('kv'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = (s, mode, fn) => new Promise((ok, no) => { const t = db.transaction(s, mode), r = fn(t.objectStore(s)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); });
const put = (s, v, k) => tx(s, 'readwrite', o => o.put(v, k)), del = (s, k) => tx(s, 'readwrite', o => o.delete(k)), get = (s, k) => tx(s, 'readonly', o => o.get(k)), all = s => tx(s, 'readonly', o => o.getAll());

/* note: {k, uid, id, name, dir, text, h, m, dirty, rev, gone, err, at}
   h = checksum of the version last seen in Drive; dirty = has changes to send; gone = time it was deleted here */
let notes = new Map(), files = [], conf = null, view = 0, shown = 60, cur = null, ed = null, toastT;
const live = () => [...notes.values()].filter(n => !n.gone);
const base = n => n.name.replace(/\.md$/, '');
const STAMP = /^\d{4}-\d\d-\d\d \d{4} (?=\S)/;
const show = n => base(n).replace(STAMP, '') || 'Untitled';
const front = t => t.match(/^\ufeff?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/)?.[0] || '';
const body = n => n.text.slice(front(n.text).length).replace(/^\s*\n/, '');
const when = n => { const m = front(n.text).match(/^modified:\s*(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d))?/m); return m ? new Date(m[1] + 'T' + (m[2] || '12:00')) : new Date(n.m); };
const pinned = n => /^pinned:\s*true\s*$/m.test(front(n.text));
/** Sets (or with null removes) one property at the top of a note, leaving the rest untouched. */
function prop(t, k, v) {
  const f = front(t), re = new RegExp("^" + k + ":.*(?:\\r?\\n|$)", "m"), line = v == null ? "" : k + ": " + v + "\n";
  if (!f) return v == null ? t : "---\n" + line + "---\n" + t;
  const g = re.test(f) ? f.replace(re, () => line) : f.replace(/^(\ufeff?---\r?\n)/, a => a + line);
  return (/^\ufeff?---\s*---\s*$/.test(g) ? "" : g) + t.slice(f.length);
}
const now = () => { const d = new Date(); return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + "T" + two(d.getHours()) + ":" + two(d.getMinutes()); };
const touchDate = t => /^modified:/m.test(front(t)) ? prop(t, "modified", now()) : t;
const day = d => isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const plain = s => s.replace(/<[^>]+>|\[[ xX]\]|!?\[\[|\]\]|[#*_`>|]/g, '').replace(/\s+/g, ' ').trim();
const clean = s => s.replace(/[\\/:*?"<>|#^[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 80).trim();
const two = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())} `;
async function change(n, p) { Object.assign(n, p, { dirty: true, edited: true, rev: (n.rev || 0) + 1, m: new Date().toISOString(), err: '' }); await put('notes', n); }
function toast(t, act, fn) { const b = $('toast'); b.replaceChildren(t); if (act) b.append(btn(act, () => { b.hidden = true; fn(); })); b.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => b.hidden = true, act ? UNDO - 500 : 5000); }
const lost = e => toast(e?.name === 'QuotaExceededError' ? 'This device is out of space, so that wasn\u2019t saved.' : 'That couldn\u2019t be saved on this device. Copy your text before closing.');

/* ---------- list ---------- */
function chips() { $('chips').replaceChildren(...VIEWS.map(([t], i) => { const b = btn(t, () => { view = i; shown = 60; chips(); list(); $('side').scrollTop = 0; }); b.setAttribute('aria-pressed', i === view); return b; })); }
function list() {
  if (!syncing) status();
  const q = $('q').value.trim().toLowerCase().split(/\s+/).filter(Boolean), d = VIEWS[view][1];
  let a = live().filter(n => !d || n.dir === d || n.dir.startsWith(d + '/'));
  if (q.length) a = a.map(n => { const t = show(n).toLowerCase(), all = t + '\n' + n.dir.toLowerCase() + '\n' + n.text.toLowerCase(); return q.every(w => all.includes(w)) ? [n, t === q.join(' ') ? -1 : q.every(w => t.includes(w)) ? 0 : 1] : 0; }).filter(Boolean).sort((x, y) => x[1] - y[1] || when(y[0]) - when(x[0])).map(x => x[0]);
  else a.sort((x, y) => pinned(y) - pinned(x) || when(y) - when(x));
  const pins = q.length ? 0 : a.filter(pinned).length; let row = -1;
  $('list').replaceChildren(...a.slice(0, shown).map(n => {
    let p = plain(body(n)); const t = show(n); if (p.startsWith(t)) p = p.slice(t.length).trim();
    if (q.length) { const i = p.toLowerCase().indexOf(q[0]); if (i > 40) p = '\u2026' + p.slice(i - 25); }
    const b = el('button', { type: 'button', onclick: () => go(n) }, el('b', { textContent: t }), el('small', { textContent: [n.err || (n.dirty && 'Waiting to sync'), day(when(n)), p.slice(0, 120)].filter(Boolean).join(' \u00b7 ') }));
    row++; b.setAttribute('aria-current', cur === n); return el('li', {}, ...(pins && row === 0 ? [el('h3', { textContent: 'Pinned' })] : pins && row === pins ? [el('h3', { textContent: 'Notes' })] : []), b);
  }));
  $('more').hidden = a.length <= shown;
  $('msg').hidden = a.length > 0; $('msg').textContent = q.length ? 'No notes match that search.' : notes.size ? 'Nothing here yet. Press Write to add the first note.' : conf ? 'Copying your notes to this device\u2026' : 'No notes on this device yet.';
}

/* ---------- reading ---------- */
let urls = [];
let sideY = 0; /* where the list was scrolled to when a note was opened */
function clearPane() { if (!document.body.classList.contains('open')) sideY = $('side').scrollTop; urls.forEach(URL.revokeObjectURL); urls = []; pane.scrollTop = 0; }
async function go(n) { if (ed) await done(); if (notes.has(n.k) && !n.gone) read(n); }
function read(n) {
  clearPane(); cur = n; ed = null; list(); document.body.classList.add('open'); pane.className = 'read';
  const b = el('div', { id: 'body' });
  pane.replaceChildren(el('div', { className: 'bar' }, Object.assign(btn('Back', shut), { id: 'back' }), btn('Edit', () => edit(n)), btn(pinned(n) ? 'Unpin' : 'Pin', () => change(n, { text: prop(n.text, 'pinned', pinned(n) ? null : 'true') }).then(() => { read(n); soon(); }, lost)), btn('Delete', () => bin(n), 'bad')),
    el('h2', { textContent: show(n) }), el('p', { className: 'meta', textContent: [n.dir.replace(/^Human\/(Notes\/)?/, '') || 'Top of the vault', day(when(n)), n.dirty ? 'Saved here, waiting to sync' : ''].filter(Boolean).join(' \u00b7 ') }), b);
  paint(b, n);
}
function shut() { clearPane(); cur = ed = null; document.body.classList.remove('open'); list(); blank(); $('side').scrollTop = sideY; }
/** On a phone, dragging a note from the left edge goes back to the list, saving first if it was being edited. */
function swipeBack() {
  const c = document.body.classList, small = matchMedia('(max-width:699px)'); let s = null, busy = false;
  const move = x => { pane.style.transform = 'translateX(' + x + 'px)'; };
  const settle = async back => {
    busy = true; pane.style.transition = 'transform .2s ease-out'; move(back ? innerWidth : 0); await new Promise(r => setTimeout(r, 210));
    try { if (back) { const was = ed; if (was) await done(); if (c.contains('open')) shut(); if (was) soon(0); } } catch { /* done() already said it couldn't save; the note stays open */ }
    pane.style.transition = pane.style.transform = ''; c.remove('swipe'); busy = false;
  };
  pane.addEventListener('touchstart', e => { const t = e.touches[0]; if (s?.on) { s = null; settle(false); } else s = !busy && e.touches.length === 1 && t.clientX < 32 && small.matches && c.contains('open') ? { x: t.clientX, y: t.clientY, dx: 0, at: e.timeStamp, on: false } : null; }, { passive: true });
  pane.addEventListener('touchmove', e => {
    if (!s) return; const t = e.touches[0], dx = t.clientX - s.x, dy = Math.abs(t.clientY - s.y);
    if (!s.on) { if (dy > 10 && dy >= dx || dx < -10) return s = null; if (dx < 8 || dx <= dy) return; s.on = true; document.activeElement?.blur(); c.add('swipe'); $('side').scrollTop = sideY; }
    e.preventDefault(); s.dx = Math.max(0, dx); s.end = e.timeStamp; move(s.dx);
  }, { passive: false });
  const end = e => { if (!s?.on) return s = null; const { dx, at, end } = s; s = null; settle(e.type === 'touchend' && (dx > innerWidth * .35 || dx > 40 && dx / Math.max(1, end - at) > .4)); };
  pane.addEventListener('touchend', end); pane.addEventListener('touchcancel', end);
}
function blank() { pane.className = ''; pane.replaceChildren(el('div', { id: 'empty' }, el('h2', { textContent: 'What\u2019s on your mind?' }), el('p', { textContent: 'Pick a note to read it, or start a new one. It works with no signal and syncs to your Second Brain when you\u2019re back online.' }), el('div', { className: 'bar' }, btn('Write a note', write, 'go')))); }
const TICK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?=\s|$))/gm;
function paint(b, n) {
  let t = body(n); const h = t.match(/^\s*# (.+)\r?\n?/); if (h && h[1].trim() === show(n)) t = t.replace(h[0], '');
  b.innerHTML = DOMPurify.sanitize(marked.parse(t, { gfm: true, breaks: true }), { FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'iframe', 'img', 'svg', 'audio', 'video'], FORBID_ATTR: ['style', 'id', 'class', 'name'] });
  const ticks = [...b.querySelectorAll('input')], can = ticks.length === (n.text.match(TICK) || []).length;
  ticks.forEach((i, x) => { if (i.type !== 'checkbox') return i.remove(); i.disabled = !can; i.setAttribute('aria-label', plain(i.parentElement.textContent).slice(0, 80) || 'Item'); i.onchange = () => { let c = 0; change(n, { text: touchDate(n.text.replace(TICK, (m, a, v, z) => c++ === x ? a + (i.checked ? 'x' : ' ') + z : m)) }).then(() => { list(); soon(1500); }, lost); }; });
  b.querySelectorAll('a').forEach(a => { if (/^https?:\/\//.test(a.getAttribute('href') || '')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } else a.removeAttribute('href'); });
  b.querySelectorAll('table').forEach(x => { const w = el('div', { className: 'tb' }); x.replaceWith(w); w.append(x); });
  const w = document.createTreeWalker(b, 4), ns = []; while (w.nextNode()) if (!w.currentNode.parentElement.closest('code')) ns.push(w.currentNode);
  for (const x of ns) {
    const s = x.data.split(/(!?\[\[[^\]]+\]\])/); if (s.length < 2) continue;
    x.replaceWith(...s.map(p => {
      const k = p.match(/^(!?)\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/); if (!k) return p;
      const name = k[2].split('#')[0].split('/').pop().trim();
      if (k[1]) { const g = el('span', { className: 'media', textContent: name }); media(g, name); return g; }
      return btn(k[3] || k[2], () => { const f = live().find(n => base(n) === name) || live().find(n => base(n).toLowerCase() === name.toLowerCase()); f ? go(f) : toast('There\u2019s no note called ' + name + ' yet.'); }, 'wl');
    }));
  }
}
const isPic = m => /^image\/(png|jpe?g|gif|webp)$/.test(m);
async function media(g, name) {
  let r = await get('media', name).catch(() => null);
  const f = files.find(x => x.name === name), paintIt = () => {
    const u = URL.createObjectURL(r.blob); urls.push(u); const m = r.blob.type;
    g.replaceChildren(isPic(m) ? el('img', { src: u, alt: name }) : /^audio|mp4$/.test(m) ? el('span', {}, name, el('audio', { controls: true, src: u })) : el('a', { href: u, target: '_blank', textContent: 'Open ' + name }));
  };
  if (r) return paintIt();
  if (!f) return g.textContent = name + ' (not on this device yet)';
  const pull = async () => { g.textContent = 'Loading ' + name + '\u2026'; try { r = await fetchMedia(f); if (g.isConnected) paintIt(); } catch { g.replaceChildren(btn('Load ' + name, pull)); if (!navigator.onLine) g.append(' You\u2019re offline.'); } };
  isPic(f.mime) && navigator.onLine ? pull() : g.replaceChildren(btn('Load ' + name + (f.size > 1e5 ? ' (' + (f.size / 1e6).toFixed(1) + ' MB)' : ''), pull));
}
const unb64 = (s, type) => new Blob([Uint8Array.from(atob(s), c => c.charCodeAt(0))], { type });
async function fetchMedia(f) { const r = await api('media', { id: f.id }); if (!r.b64) throw Error('gone'); const m = { name: f.name, id: f.id, h: f.h, blob: unb64(r.b64, f.mime) }; await put('media', m); return m; }
function bin(n) {
  const old = { gone: 0, dirty: n.dirty }; n.gone = Date.now(); n.dirty = true;
  put('notes', n).then(() => { shut(); soon(UNDO + 500); toast('Note deleted.', 'Undo', () => { if (!notes.has(n.k)) return toast('It\u2019s already in your Google Drive trash.'); Object.assign(n, old); put('notes', n).then(() => read(n)); }); }, lost);
}

/* ---------- writing: every keystroke is kept on this device ---------- */
const fresh = p => ({ k: uid(), uid: uid(), id: null, name: '', dir: WRITE.Ideas, text: '', h: '', m: new Date().toISOString(), rev: 0, ...p });
async function write() { if (ed) await done(); edit(fresh({ dir: view === 2 ? WRITE.Inbox : WRITE.Ideas, name: stamp() + 'Untitled.md' }), true); }
let saveT;
function edit(n, isNew) {
  clearPane(); cur = n; ed = { n, isNew, was: { name: n.name, text: n.text, dir: n.dir, dirty: n.dirty, m: n.m, edited: n.edited, rev: n.rev }, fm: front(n.text) };
  document.body.classList.add('open'); pane.className = 'write';
  const src = isNew ? '' : body(n), title = el('input', { id: 'title', value: isNew ? '' : show(n), placeholder: 'Title', autocomplete: 'off', maxLength: 80 }), text = el('textarea', { id: 'text', value: src, placeholder: 'Start writing\u2026' }), sel = el('select', { id: 'folder' });
  const opts = { ...WRITE }; [...new Set(live().map(x => x.dir))].filter(d => d.startsWith('Human/Notes/') && !/Attachments$/.test(d)).sort().forEach(d => opts[d.slice(12)] = d); if (!Object.values(opts).includes(n.dir)) opts[n.dir || 'Top of the vault'] = n.dir;
  sel.append(...Object.entries(opts).map(([k, v]) => el('option', { value: v, textContent: k }))); sel.value = n.dir;
  title.setAttribute('aria-label', 'Title'); text.setAttribute('aria-label', 'Note'); sel.setAttribute('aria-label', 'Folder');
  const state = el('p', { id: 'state', textContent: 'Saves on this device as you type.' });
  const E = ed; E.start = text.value;
  E.flush = async () => {
    clearTimeout(saveT); if (!E.touched) return;
    const old = E.was.name.match(STAMP)?.[0] || (isNew ? n.name.match(STAMP)[0] : ''), t = clean(title.value) || clean(plain(text.value).slice(0, 50)) || 'Untitled';
    const p = { dir: sel.value, name: title.value === E.title0 ? E.was.name : free(old + t, n) + '.md' };
    if (text.value !== E.start || isNew) p.text = touchDate(E.fm + text.value); else p.text = E.was.text;
    notes.set(n.k, n); await change(n, p); state.textContent = 'Saved on this device.';
  };
  E.title0 = isNew ? null : title.value;
  const touch = () => { E.touched = true; state.textContent = 'Saving\u2026'; clearTimeout(saveT); saveT = setTimeout(() => E.flush().catch(lost), 300); };
  title.oninput = text.oninput = sel.onchange = touch;
  const line = a => { const s = text.selectionStart, l = text.value.lastIndexOf('\n', s - 1) + 1; text.setRangeText(a, l, l, 'end'); text.selectionStart = text.selectionEnd = s + a.length; text.focus(); touch(); };
  const wrap = (a, z) => { const s = text.selectionStart, m = text.value.slice(s, text.selectionEnd); text.setRangeText(a + m + z, s, text.selectionEnd, 'end'); if (!m) text.selectionStart = text.selectionEnd = s + a.length; text.focus(); touch(); };
  text.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey) return;
    const s = text.selectionStart, l = text.value.slice(text.value.lastIndexOf('\n', s - 1) + 1, s), m = l.match(/^(\s*)([-*] \[[ xX]\] |[-*] )(.*)$/);
    if (!m || s !== text.selectionEnd) return; e.preventDefault();
    m[3] ? text.setRangeText('\n' + m[1] + m[2].replace(/\[[xX]\]/, '[ ]'), s, s, 'end') : text.setRangeText('', s - l.length, s, 'end'); touch();
  };
  const file = el('input', { type: 'file', id: 'photo', accept: 'image/*', multiple: true, hidden: true });
  file.onchange = async () => { for (const f of [...file.files]) try { const name = await addPic(f, title.value); const s = text.selectionEnd; text.setRangeText((s && text.value[s - 1] !== '\n' ? '\n' : '') + '![[' + name + ']]\n', s, s, 'end'); touch(); } catch (e) { lost(e); } file.value = ''; };
  const undo = btn('Undo changes', async () => {
    clearTimeout(saveT); if (isNew) { notes.delete(n.k); await del('notes', n.k); ed = null; return shut(); }
    Object.assign(n, E.was); await put('notes', n); /* a note is never sent while it is open for editing */
    ed = null; read(n); soon();
  });
  pane.replaceChildren(el('form', { id: 'ed', onsubmit: e => { e.preventDefault(); done().then(() => soon(0)); } },
    el('div', { className: 'bar' }, el('button', { type: 'submit', className: 'go', textContent: 'Done' }), sel, undo), state, title, text,
    el('div', { className: 'bar', id: 'fmt' }, btn('Checklist', () => line('- [ ] ')), btn('Bullet', () => line('- ')), btn('Heading', () => line('## ')), btn('Bold', () => wrap('**', '**')), btn('Link a note', () => wrap('[[', ']]')), btn('Photo', () => file.click()), file)));
  list(); (isNew ? title : text).focus(); if (!isNew) text.setSelectionRange(text.value.length, text.value.length);
}
/** A name no other note uses, so links stay unambiguous. */
function free(b, n) { const taken = new Set(live().filter(x => x !== n).map(x => base(x).toLowerCase())); let t = b; for (let i = 2; taken.has(t.toLowerCase()); i++) t = b + ' ' + i; return t; }
async function done() {
  const E = ed; if (!E) return; const { n, isNew, was } = E;
  try { await E.flush(); } catch (e) { lost(e); throw e; }
  ed = null;
  if (isNew && (!E.touched || !plain(n.text) && !/!\[\[/.test(n.text) && /^Untitled( \d+)?$/.test(show(n)))) { notes.delete(n.k); await del('notes', n.k); return shut(); }
  if (!isNew && n.name !== was.name) {
    const old = show({ name: was.name }), b = body(n);
    if (b.startsWith('# ' + old + '\n')) await change(n, { text: n.text.slice(0, n.text.length - b.length) + '# ' + show(n) + b.slice(old.length + 2) });
  }
  if (!isNew && n.name !== was.name) await relink(was.name.replace(/\.md$/, ''), base(n));
  read(n);
}
/** Renaming a note updates the links that point to it, as Obsidian does. */
async function relink(a, b) {
  const re = new RegExp('(\\[\\[(?:[^\\]|#]*/)?)' + a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[\\]|#])', 'g');
  for (const n of live()) { const t = n.text.replace(re, (_, p) => p + b); if (t !== n.text) await change(n, { text: t }); }
}
async function addPic(f, title) {
  let blob = f;
  try { const i = await createImageBitmap(f), s = Math.min(1, 2000 / Math.max(i.width, i.height)); if (!/png|gif|webp/.test(f.type) || f.size > 2e6) { const c = el('canvas', { width: Math.round(i.width * s), height: Math.round(i.height * s) }), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(i, 0, 0, c.width, c.height); blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .85)) || f; } } catch { }
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }[blob.type] || clean(f.name.split('.').pop()) || 'jpg';
  const b = stamp() + (clean(title) || 'Photo'), have = new Set([...files, ...await all('media')].map(x => x.name.toLowerCase())); let name = b + '.' + ext;
  for (let i = 2; have.has(name.toLowerCase()); i++) name = b + ' ' + i + '.' + ext;
  await put('media', { name, blob, uid: uid(), dirty: true }); return name;
}

/* ---------- sync ---------- */
async function api(op, q = {}) {
  if (!navigator.onLine) throw { off: true };
  const c = new AbortController(), t = setTimeout(() => c.abort(), 120000);
  try {
    let r; try { r = await (await fetch(conf.url, { method: 'POST', body: JSON.stringify({ ...q, op, key: conf.key }), signal: c.signal, credentials: 'omit' })).json(); } catch { throw { off: true }; }
    if (r.error === 'key') throw { key: true }; if (r.error) throw { say: r.message || 'Google Drive had a problem.' };
    return r;
  } finally { clearTimeout(t); }
}
const b64 = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(b); });
let syncing = false, again = false, wait = 800, syncT, last = 0, problem = '';
const soon = (ms = 800) => { clearTimeout(syncT); syncT = setTimeout(sync, ms); };
function status(t) {
  const w = [...notes.values()].filter(n => n.dirty && n !== ed?.n).length;
  $('sync').textContent = t || (!conf ? 'Not connected' : problem === 'key' ? 'Key not accepted' : (!navigator.onLine ? 'Offline' : problem ? 'Not synced' : last ? 'Synced ' + new Date(last).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : 'Not synced yet') + (w ? ' \u00b7 ' + w + ' waiting' : ''));
}
async function sync() {
  if (!conf) return status(); if (syncing) { again = true; return; }
  if (!navigator.onLine) return status();
  syncing = true; again = false; wait = 800; status('Syncing\u2026');
  try { await push(); await pull(); last = Date.now(); problem = ''; await put('kv', last, 'last'); }
  catch (e) { problem = e?.key ? 'key' : e?.say || (e?.off ? 'Couldn\u2019t reach Google Drive.' : String(e?.message || e)); }
  syncing = false; status(); if (!ed) list();
  if (again) soon(wait); else if (!problem) pics();
}
async function push() {
  for (const m of (await all('media')).filter(x => x.dirty)) { const r = await api('upload', { uid: m.uid, name: m.name, mime: m.blob.type || 'image/jpeg', dir: PICS, b64: await b64(m.blob) }); await put('media', { name: m.name, blob: m.blob, id: r.file.id, h: r.file.h }); }
  for (const n of [...notes.values()].filter(n => n.dirty)) {
    if (ed?.n === n) continue;
    if (n.gone) {
      if (Date.now() - n.gone < UNDO) { wait = UNDO; again = true; continue; }
      const r = n.id ? await api('trash', { id: n.id, base: n.h }) : {};
      if (!n.gone) continue;
      if (r.conflict) { Object.assign(n, { gone: 0, dirty: false, h: '' }); await put('notes', n); toast('\u201c' + show(n) + '\u201d changed somewhere else, so it wasn\u2019t deleted.'); }
      else { notes.delete(n.k); await del('notes', n.k); }
      continue;
    }
    const rev = n.rev, text = n.text; let r;
    try { r = await api('save', { id: n.id, uid: n.uid, name: n.name, dir: n.dir, text, base: n.h }); }
    catch (e) { if (!e.say) throw e; n.err = 'Couldn\u2019t sync: ' + e.say; await put('notes', n); continue; }
    if (r.gone) { Object.assign(n, { id: null, uid: uid(), h: '' }); await put('notes', n); again = true; continue; }
    if (r.conflict) {
      const mine = fresh({ name: free(base(n) + ' (my copy)') + '.md', dir: n.dir, text: n.text, dirty: true, rev: 1, edited: true });
      await put('notes', mine); notes.set(mine.k, mine);
      Object.assign(n, r.file, { text: r.text, dirty: false, edited: false, err: '' }); await put('notes', n);
      if (cur === n && !ed) read(n); again = true; toast('\u201c' + show(n) + '\u201d also changed somewhere else. Both versions were kept.'); continue;
    }
    n.id = r.file.id; n.h = r.file.h; n.at = Date.now(); n.err = '';
    if (n.rev === rev) { n.dirty = false; n.m = r.file.m; } else again = true;
    await put('notes', n);
  }
}
async function pull() {
  const r = await api('list'), md = r.files.filter(f => /\.md$/i.test(f.name)), byId = new Map([...notes.values()].filter(n => n.id).map(n => [n.id, n]));
  files = r.files.filter(f => !/\.md$/i.test(f.name)); await put('kv', files, 'files');
  /* a short answer from Drive must never empty the device */
  if (byId.size > 20 && md.length < byId.size / 2) throw { say: 'Google Drive sent an incomplete list, so nothing was removed here.' };
  const want = [];
  for (const f of md) {
    const n = byId.get(f.id); byId.delete(f.id);
    if (!n) want.push(f.id);
    else if (!n.dirty && ed?.n !== n) { if (n.at && Date.now() - n.at < 3e5 && f.m < n.m) continue; if (n.h !== f.h) want.push(f.id); else if (n.name !== f.name || n.dir !== f.dir || n.m !== f.m) { Object.assign(n, { name: f.name, dir: f.dir, m: f.m }); await put('notes', n); } }
  }
  for (const n of byId.values()) if (!n.dirty && ed?.n !== n && !(n.at && Date.now() - n.at < 3e5)) { notes.delete(n.k); await del('notes', n.k); if (cur === n) shut(); }
  for (let i = 0; i < want.length; i += 40) {
    if (want.length > 40) status('Copying notes ' + i + ' of ' + want.length);
    const got = await api('read', { ids: want.slice(i, i + 40) });
    for (const f of got.files) {
      const n = [...notes.values()].find(x => x.id === f.id); if (n && (n.dirty || ed?.n === n)) continue;
      const x = Object.assign(n || fresh(), { id: f.id, name: f.name, dir: f.dir, text: f.text, h: f.h, m: f.m, edited: n?.edited || false, err: '' });
      await put('notes', x); notes.set(x.k, x); if (cur === x && !ed) read(x);
    }
    if (!ed) list();
  }
}
let picking = false;
async function pics() {
  if (picking || conf?.pics === false) return; picking = true;
  try {
    const have = new Map((await tx('media', 'readonly', o => o.getAllKeys())).map(k => [k, 1])), need = files.filter(f => isPic(f.mime) && !have.has(f.name)); let i = 0;
    for (const f of need) { if (!conf || conf.pics === false || !navigator.onLine) break; if (!syncing) status('Copying photos ' + ++i + ' of ' + need.length); await fetchMedia(f); }
  } catch { } picking = false; status();
}

/* ---------- connecting ---------- */
const encode = c => btoa(JSON.stringify([c.url, c.key])).replace(/=+$/, ''), decode = s => { try { const [url, key] = JSON.parse(atob(s.trim())); return good(url, key) ? { url, key } : null; } catch { return null; } };
const good = (u, k) => (/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u) && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) && /^\w{32,}$/.test(k || '');
function settings(code = '') {
  const d = $('set'), err = el('p', { className: 'err', role: 'alert' }), close = btn('Close', () => d.close());
  if (!conf || problem === 'key') {
    const a = el('input', { id: 'c-code', value: code, autocomplete: 'off', placeholder: 'Connection code, or the script link' }), k = el('input', { id: 'c-key', type: 'password', autocomplete: 'off', placeholder: 'Key (only with the script link)' }), go = el('button', { type: 'submit', className: 'go', textContent: 'Connect' });
    a.setAttribute('aria-label', 'Connection code or script link'); k.setAttribute('aria-label', 'Key');
    d.replaceChildren(el('form', { id: 'c-form', onsubmit: async e => {
      e.preventDefault(); const c = decode(a.value) || (good(a.value.trim(), k.value.trim()) ? { url: a.value.trim(), key: k.value.trim() } : null);
      if (!c) return err.textContent = 'That code doesn\u2019t look right. Copy it again.';
      const was = conf; go.disabled = true; go.textContent = 'Connecting\u2026'; conf = { ...was, ...c };
      try { await api('read', { ids: [] }); await put('kv', conf, 'conf'); problem = ''; navigator.storage?.persist?.(); d.close(); list(); sync(); }
      catch (x) { conf = was; err.textContent = x.key ? 'The key wasn\u2019t accepted.' : x.say || 'Couldn\u2019t reach the script. Check the link and your connection.'; go.disabled = false; go.textContent = 'Connect'; }
    } }, el('h2', { textContent: 'Connect your Second Brain' }), el('p', { textContent: 'On a device that\u2019s already connected, open Sync and copy the connection code. Anyone with the code can read your notes, so don\u2019t share it.' }), a, k, err, el('div', { className: 'bar' }, go, close)));
  } else {
    const q = el('div', { id: 'qr' }), on = el('input', { type: 'checkbox', id: 'c-pics', checked: conf.pics !== false }), mb = files.filter(f => isPic(f.mime)).reduce((s, f) => s + f.size, 0) / 1e6;
    on.onchange = () => { conf.pics = on.checked; put('kv', conf, 'conf'); if (on.checked) pics(); };
    d.replaceChildren(el('h2', { textContent: 'Sync' }), el('p', { textContent: `${live().length} notes on this device. ` + (problem || (last ? 'Last synced ' + new Date(last).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) + '.' : '')) }),
      el('label', {}, on, ` Keep photos on this device (${Math.round(mb)} MB)`),
      el('div', { className: 'bar' }, btn('Sync now', () => { d.close(); sync(); }, 'go'),
        btn('Add another device', () => { const g = qrcode(0, 'M'); g.addData(location.origin + location.pathname + '#' + encode(conf)); g.make(); q.innerHTML = g.createSvgTag({ cellSize: 5, margin: 4, scalable: true }); q.append(el('p', { textContent: 'Scan this with your phone\u2019s camera. Anyone who scans it can read your notes.' }), btn('Copy the code', () => navigator.clipboard.writeText(encode(conf)).then(() => toast('Copied.'), () => toast('Couldn\u2019t copy.')))); }),
        btn('Remove from this device', async e => { const w = [...notes.values()].some(n => n.dirty) || (await all('media')).some(m => m.dirty); if (e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = w ? 'Some notes haven\u2019t synced. Tap to lose them' : 'Tap again to remove'; return; } db.close(); indexedDB.deleteDatabase('second-brain').onsuccess = () => location.replace(location.pathname); }, 'bad'), close), q);
  }
  d.showModal();
}
/** A phone that scanned the code: show how to carry it into the installed app, which has its own storage. */
function scanned(code) {
  const d = $('set'), ios = /iPhone|iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform);
  if (!ios || navigator.standalone) return settings(code);
  d.replaceChildren(el('h2', { textContent: 'Put it on your Home Screen' }), el('ol', {}, el('li', {}, btn('Copy the code', e => navigator.clipboard.writeText(code).then(() => e.target.textContent = 'Copied', () => toast('Couldn\u2019t copy.')), 'go')), el('li', { textContent: 'Tap Share, then Add to Home Screen.' }), el('li', { textContent: 'Open Notes from your Home Screen and paste the code.' })), el('div', { className: 'bar' }, btn('Use it in this browser instead', () => { d.close(); settings(code); })));
  d.showModal();
}

/* ---------- start ---------- */
(async () => {
  const code = location.hash.length > 20 ? location.hash.slice(1) : ''; if (code) history.replaceState(null, '', location.pathname);
  chips(); blank(); swipeBack();
  try { db = await openDb(); } catch { $('msg').textContent = 'This browser won\u2019t let the app keep notes. Turn off private browsing and reload.'; $('new').disabled = true; return; }
  notes = new Map((await all('notes')).map(n => [n.k, n])); conf = await get('kv', 'conf') || null; files = await get('kv', 'files') || []; last = await get('kv', 'last') || 0;
  let qt; $('new').onclick = write; $('more').onclick = () => { shown += 60; list(); }; $('q').oninput = () => { clearTimeout(qt); qt = setTimeout(() => { shown = 60; list(); }, 120); }; $('sync').onclick = () => settings();
  addEventListener('online', () => sync()); addEventListener('offline', () => status());
  document.addEventListener('visibilitychange', () => { if (document.hidden) ed?.flush().catch(() => { }); else soon(300); });
  addEventListener('pagehide', () => ed?.flush().catch(() => { }));
  addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 's' && ed) { e.preventDefault(); $('ed').requestSubmit(); } });
  setInterval(() => { if (!document.hidden) sync(); }, 120000);
  list(); status(); document.body.dataset.ready = '1';
  if (!conf) code ? scanned(code) : settings(); else sync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
}
