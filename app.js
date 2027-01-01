/* Second Brain Notes. Everything is read from and saved to this device first (IndexedDB),
   then synced with the vault through the owner's own Apps Script (Code.gs). */
{
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
const btn = (t, f, c = '') => el('button', { type: 'button', textContent: t, className: c, onclick: f });
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const h = html => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const uid = () => crypto.randomUUID(), clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const wideQ = matchMedia('(min-width:760px)'), calm = matchMedia('(prefers-reduced-motion:reduce)'), wide = () => wideQ.matches;
const LOOSE = 'Human/Notes/Unsorted Scraps', INBOX = 'Inbox', PLACES = [LOOSE, INBOX, 'Human/Ideas', 'Human/Journal', 'Human/Thoughts'], PICS = 'Human/Attachments', SHARED = 'Shared';
const UNDO = 8000, PAGE = 60;

/* ---------- storage on this device ---------- */
let db;
const openDb = () => new Promise((ok, no) => { const r = indexedDB.open('second-brain', 1); r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('notes', { keyPath: 'k' }); d.createObjectStore('media', { keyPath: 'name' }); d.createObjectStore('kv'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = (s, mode, fn) => new Promise((ok, no) => { const t = db.transaction(s, mode), r = fn(t.objectStore(s)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); });
const put = (s, v, k) => tx(s, 'readwrite', o => o.put(v, k)), del = (s, k) => tx(s, 'readwrite', o => o.delete(k)), get = (s, k) => tx(s, 'readonly', o => o.get(k)), all = s => tx(s, 'readonly', o => o.getAll());

/* note: {k, uid, id, name, dir, text, h, m, dirty, rev, gone, err, at}
   h = checksum of the version last seen in Drive; dirty = has changes to send; gone = time it was deleted here */
let notes = new Map(), files = [], conf = null, cur = null, ed = null;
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
/** Saves a change on this device and marks it to be sent. A note only counts as edited now if its text changed. */
async function change(n, p) { const m = p.text === undefined || p.text === n.text ? n.m : new Date().toISOString(); Object.assign(n, p, { dirty: true, edited: true, rev: (n.rev || 0) + 1, m, err: '' }); await put('notes', n); }
const lost = e => { console.error(e); toast(e?.name === 'QuotaExceededError' ? 'This device is out of space, so that wasn’t saved.' : 'That couldn’t be saved on this device. Copy your text before closing.'); };

/* ---------- Markdown, one line at a time. A line you don't touch is written back exactly as it was. ---------- */
const LINE = /^([ \t]*)(?:([-*+]|\d+[.)]) \[([ xX])\](?: |$)|([-*+]) |(#{1,6}) )?([\s\S]*)$/;
function parseLine(raw, code) {
  const r = raw.replace(/\r$/, ''); if (code) return { k: 'x', s: r, pre: '', ind: 0 };
  const m = r.match(LINE), ind = Math.min(4, Math.ceil(m[1].replace(/\t/g, '    ').length / 4));
  if (m[2]) return { k: 'c', d: m[3] !== ' ', pre: m[1] + m[2] + ' ', ind, s: m[6] };
  if (m[4]) return { k: 'b', pre: m[1] + m[4] + ' ', ind, s: m[6] };
  if (m[5]) return { k: 'h', pre: m[5] + ' ', ind: 0, s: m[6] };
  return { k: 'p', pre: '', ind: 0, s: r };
}
const INLINE = /(\\[\\`*_{}[\]()#+\-.!>~|])|(`[^`]+`)|(!?)\[\[([^\]|]+)(?:\|([^\]]*))?\]\]|\[([^\]]*)\]\((https?:[^)\s]+)\)|(https?:\/\/[^\s<>"]*[^\s<>"'.,;:!?)\]*])|(<br\s*\/?>)|(<\/?u>)|\*\*(?=\S)(?!\*[^*]+\*\*(?!\*))(.*?\S)\*\*(?!\*)|~~(?=\S)(.*?\S)~~|(?<![\d*])\*(?=\S)((?:\*\*[^*]+\*\*|[^*])+?)(?<=\S)\*(?![\d*])/g;
const last_ = s => s.split('#')[0].split('/').pop().trim();
/** Markdown inside a line, as HTML. Anything it doesn't know stays visible as typed. */
function inline(s, live = true) {
  s = s.replace(/<u>(.*?)<\/u>/g, '\u0001$1\u0002');
  const go = s => { let o = '', i = 0; for (const m of s.matchAll(INLINE)) {
    o += esc(s.slice(i, m.index)); i = m.index + m[0].length; const raw = live ? ` data-raw="${esc(m[0])}"` : '';
    if (m[1]) o += live ? `<span${raw} data-t="${esc(m[1][1])}">${esc(m[1][1])}</span>` : esc(m[1][1]);
    else if (m[2]) o += esc(m[2]);
    else if (m[3]) o += `<span class="media" data-media="${esc(last_(m[4]))}"${raw}${live ? ' contenteditable="false"' : ''}>${esc(last_(m[4]))}</span>`;
    else if (m[4]) o += `<a class="wl" data-note="${esc(last_(m[4]))}"${raw}${live ? ' contenteditable="false"' : ''}>${esc((m[5] || last_(m[4])).replace(STAMP, ''))}</a>`;
    else if (m[7]) o += live ? `<a data-url="${esc(m[7])}"${raw} data-t="${esc(m[6] || m[7])}">${esc(m[6] || m[7])}</a>` : esc(m[6] || m[7]);
    else if (m[8]) o += live ? `<a data-url="${esc(m[8])}">${esc(m[8])}</a>` : esc(m[8]);
    else if (m[9]) o += live ? `<br${raw}>` : ' ';
    else if (m[10]) o += live ? `<wbr${raw}>` : '';
    else if (m[11] != null) o += '<b>' + go(m[11]) + '</b>';
    else if (m[12] != null) o += '<s>' + go(m[12]) + '</s>';
    else o += '<i>' + go(m[13]) + '</i>';
  } return o + esc(s.slice(i)); };
  return go(s).replace(/\u0001/g, '<u>').replace(/\u0002/g, '</u>');
}
const wrap = (a, s, z = a) => { const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/); return m[2] ? m[1] + a + m[2] + z + m[3] : s; };
/** The reverse: what is on screen in one line, back to Markdown. */
function ser(node) {
  let o = ''; for (const c of node.childNodes) {
    if (c.nodeType === 3) { o += c.data.replace(/\u00a0/g, ' ').replace(/\u200b/g, ''); continue; } if (c.nodeType !== 1) continue;
    const t = c.nodeName, d = c.dataset;
    if (d.raw != null && (d.t == null || c.textContent === d.t)) o += d.raw;
    else if (t === 'BR') { if (c.nextSibling) o += '\n'; }
    else if (/^(DIV|P|LI)$/.test(t)) o += (o ? '\n' : '') + ser(c);
    else { const s = ser(c), w = c.style?.fontWeight; o += t === 'B' || t === 'STRONG' || t === 'SPAN' && (w === 'bold' || +w > 500) ? wrap('**', s) : t === 'I' || t === 'EM' ? wrap('*', s) : t === 'U' ? wrap('<u>', s, '</u>') : /^(S|STRIKE|DEL)$/.test(t) ? wrap('~~', s) : s; }
  } return o;
}
/** Everything the screens need to know about a note, worked out once per version. */
const memo = new WeakMap();
function V(n) {
  let v = memo.get(n); if (v && v.text === n.text && v.name === n.name && v.m === n.m) return v;
  const fm = front(n.text), rest = n.text.slice(fm.length), lead = rest.match(/^\s*\n/)?.[0] || '', all = rest.slice(lead.length), tail = all.match(/\s*$/)[0], b = all.slice(0, all.length - tail.length), raws = b ? b.split('\n') : [];
  let code = false; const L = raws.map(r => { const f = /^\s*(```|~~~)/.test(r), x = parseLine(r, code || f); if (f) code = !code; return x; });
  const s = show(n), t2 = s.replace(/ \d+$/, ''), f = L[0], c = f && f.k !== 'x' ? [clean(f.s), clean(plain(f.s))] : [];
  const titled = !!f && (c.some(x => x && (x === s || x === t2 || t2.length > 12 && x.startsWith(t2))) || clean(plain(b).slice(0, 50)) === t2);
  const rows = L.map((x, i) => ({ ...x, i })).slice(titled ? 1 : 0).filter(x => x.s.trim() || x.k === 'c');
  v = { text: n.text, name: n.name, m: n.m, lead, tail, raws, L, titled, rows, title: titled ? plain(f.s) || s : s, tk: titled ? f : null, at: when(n), pin: pinned(n), todo: /^source:\s*Apple Notes/m.test(fm) && !/^reviewed:/m.test(fm), seen: fm.match(/^reviewed:\s*(\d{4}-\d\d-\d\d)/m)?.[1], low: (s + '\n' + n.dir + '\n' + n.text).toLowerCase(), rich: sideOf(n.dir) === 'machine' || L.some(x => x.k === 'x' || /^\s*\|.*\|\s*$/.test(x.s)) };
  memo.set(n, v); return v;
}
const mine = d => d.startsWith('Human/') || d === 'Human'; // the Inbox is where Claude's chats save, so it is on the machine side
const ours = d => d === SHARED || d.startsWith(SHARED + '/'); // notes the owner and Claude both edit
const sideOf = d => mine(d) ? 'me' : ours(d) ? 'shared' : 'machine', sideNow = () => at === 'claude' ? 'machine' : at === 'shared' ? 'shared' : 'me';
const byTime = a => a.sort((x, y) => V(y).at - V(x).at);
const loose = () => byTime(live().filter(n => n.dir === LOOSE && !V(n).todo)); // old notes still in the clean-up game wait there instead

/* ---------- folders: whatever is in the vault, each with a colour that stays put ---------- */
let tint = {};
function dirs(empty) { const s = new Set(live().map(n => n.dir).filter(d => mine(d) && d !== PICS)); if (empty) PLACES.forEach(d => s.add(d)); return [...s].filter(d => d !== LOOSE && d !== INBOX).sort((a, b) => full(a).localeCompare(full(b))); }
const full = d => d === LOOSE ? 'Unsorted' : mine(d) ? d.split('/').pop() : d ? d.split('/').pop() : 'Top of the vault';
const first_ = d => full(d).split(/,| and | & /)[0];
let shorts = new Map();
function name(d) { return shorts.get(d) || full(d); }
function shade(d) { return d === LOOSE ? 'cu' : d === INBOX ? 'ci' : ours(d) ? 'cs' : !mine(d) ? 'cm' : 'c' + (tint[d] ?? 0) % 16; }
function nameFolders(save) {
  const a = dirs(true), seen = {}; a.forEach(d => seen[first_(d)] = (seen[first_(d)] || 0) + 1);
  shorts = new Map(a.map(d => [d, seen[first_(d)] > 1 && first_(d) !== full(d) ? full(d) : first_(d)]));
  if (!save) return; /* colours are only given out once every folder is known */
  const order = [...a].sort((x, y) => y.startsWith('Human/Notes/') - x.startsWith('Human/Notes/') || full(x).localeCompare(full(y))), used = new Set(Object.values(tint)); let i = 0, add = 0;
  for (const d of order) if (tint[d] == null) { while (used.has(i)) i++; used.add(i); tint[d] = i; add++; }
  if (add) put('kv', tint, 'tint').catch(() => { });
}
const dot = d => `<i class="sw8 ${shade(d)}"></i>`;
/** Learns which words belong to which folder from the notes already filed, on this device only. */
const tokens = s => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []);
let brain = null;
function learn() {
  const nf = {}, wf = {}, wc = new Map(); let T = 0;
  for (const n of live()) { if (!mine(n.dir) || n.dir === LOOSE || n.dir === INBOX) continue; T++; nf[n.dir] = (nf[n.dir] || 0) + 1; const w = wf[n.dir] ||= new Map(); for (const x of tokens(show(n) + ' ' + body(n))) { w.set(x, (w.get(x) || 0) + 1); wc.set(x, (wc.get(x) || 0) + 1); } }
  brain = { nf, wf, wc, T };
}
function guess(n) {
  if (!brain) learn(); const { nf, wf, wc, T } = brain, ws = [...tokens(show(n) + ' ' + body(n))].filter(x => wc.has(x)); if (!ws.length) return null;
  const r = Object.keys(nf).filter(d => nf[d] >= 5).map(d => [d, ws.reduce((s, x) => s + clamp(Math.log(((wf[d].get(x) || 0) + .5 * wc.get(x) / T + .02) / (nf[d] + 1) / ((wc.get(x) + .02) / T)), -1.2, 3), .35 * Math.log(nf[d] / T))]).sort((a, b) => b[1] - a[1]);
  return r.length && (r.length < 2 || r[0][1] - r[1][1] >= 1.5) ? r[0][0] : null;
}

const P = { back: 'M15 5l-7 7 7 7', more: 'M5 12h.01M12 12h.01M19 12h.01', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16.2 16.2L21 21', pen: 'M4 20l1-4.5L16.5 4a2 2 0 013 0l.5.5a2 2 0 010 3L8.5 19 4 20z', check: 'M5 12.5l4.5 4.5L19 7', tasks: 'M4 6.5l1.5 1.5L8 5M4 16.5l1.5 1.5L8 15M12 7h8M12 17h8', bold: 'M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z', ital: 'M10 5h8M6 19h8M14 5l-4 14', under: 'M7 4v7a5 5 0 0010 0V4M6 20h12', head: 'M6 5v14M18 5v14M6 12h12', dots: 'M5 7h.01M5 12h.01M5 17h.01M10 7h10M10 12h10M10 17h10', pin: 'M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7', folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z', trash: 'M5 7h14M10 4h4M7 7l1 13h8l1-13', x: 'M6 6l12 12M18 6L6 18', photo: 'M4 6h16v13H4zM4 16l4.5-4.5 4 4 3-3L20 17M9 9.5h.01', link: 'M10 14l4-4M8 11l-2 2a3.5 3.5 0 005 5l2-2M16 13l2-2a3.5 3.5 0 00-5-5l-2 2', skip: 'M5 6l7 6-7 6M13 6l7 6-7 6', undo: 'M9 7L4 12l5 5M4 12h10a5 5 0 010 10', up: 'M12 19V5M6 11l6-6 6 6', down: 'M7 10l5 5 5-5' };
const I = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;

const day0 = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const ago = d => Math.round((day0(new Date()) - day0(d)) / 864e5);
const group = d => { const a = ago(d); return a <= 0 ? 'Today' : a === 1 ? 'Yesterday' : a < 7 ? 'This past week' : d.toLocaleDateString('en-US', { month: 'long', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }); };
const ago_ = d => { const a = ago(d); return a <= 0 ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : a === 1 ? 'Yesterday' : a < 7 ? d.toLocaleDateString('en-US', { weekday: 'long' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }); };

/* ---------- motion: one critically damped spring, always interruptible ---------- */
function spring(x, paint, response = .36) {
  let v = 0, to = x, raf = 0, last = 0, end = null; const w = 2 * Math.PI / response;
  const step = t => {
    const dt = Math.min(.032, (t - last) / 1000 || .016); last = t; const d = x - to, c = v + w * d, e = Math.exp(-w * dt);
    x = to + (d + c * dt) * e; v = (v - w * c * dt) * e;
    if (Math.abs(x - to) < s.eps && Math.abs(v) < s.eps * 20) { x = to; v = 0; raf = 0; paint(x); const f = end; end = null; f?.(); } else { paint(x); raf = requestAnimationFrame(step); }
  };
  const s = {
    eps: .001, get x() { return x; }, get target() { return to; },
    jump(n) { cancelAnimationFrame(raf); raf = 0; end = null; x = to = n; v = 0; paint(x); },
    to(n, vel, done) { to = n; if (vel != null) v = vel; end = done || null; if (calm.matches || document.hidden) { const f = end; s.jump(n); f?.(); } else if (!raf) { last = performance.now(); raf = requestAnimationFrame(step); } }
  };
  return s;
}
/** Follows the finger 1:1 along one axis. start() may return false to decline. */
function drag(el, { axis = 'x', can = () => true, start = () => { }, move, end }) {
  let s = null;
  el.addEventListener('pointerdown', e => { if (!e.button && e.isPrimary && can(e)) s = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, o: 0, p: [] }; });
  el.addEventListener('pointermove', e => {
    if (!s || e.pointerId !== s.id) return; const dx = e.clientX - s.x, dy = e.clientY - s.y, a = axis === 'x' ? dx : dy, b = axis === 'x' ? dy : dx;
    if (!s.on) { if (Math.abs(b) > 10 && Math.abs(b) >= Math.abs(a)) return s = null; if (Math.abs(a) < 9) return; if (start(a, e) === false) return s = null; s.on = true; s.o = a; try { el.setPointerCapture(e.pointerId); } catch { } }
    s.p.push([e.timeStamp, a]); if (s.p.length > 5) s.p.shift(); move(a - s.o);
  });
  const fin = e => {
    if (!s || e.pointerId !== s.id) return; const c = s; s = null; if (!c.on) return;
    const [a, b] = [c.p[0], c.p.at(-1)], stale = e.timeStamp - b[0] > 90, v = stale || b[0] === a[0] ? 0 : (b[1] - a[1]) / (b[0] - a[0]) * 1000;
    const stop = k => { k.stopPropagation(); k.preventDefault(); }; el.addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => el.removeEventListener('click', stop, true), 60);
    end(b[1] - c.o, e.type === 'pointercancel' ? 0 : v);
  };
  el.addEventListener('pointerup', fin); el.addEventListener('pointercancel', fin);
}

/* ---------- small shared surfaces ---------- */
const app = $('#app'), box = $('#lbox'), nbox = $('#nbox');
let toastT;
function toast(t, act, fn) { $('#toast')?.remove(); const b = h(`<div id="toast" role="status"><span>${esc(t)}</span></div>`); if (act) b.append(btn(act, () => { b.remove(); fn(); })); app.append(b); clearTimeout(toastT); toastT = setTimeout(() => b.remove(), act ? UNDO - 500 : 5000); }
function layer(cls, inner, label) {
  $('#toast')?.remove(); const was = document.activeElement, l = h(`<div class="layer ${cls}"><button class="scrim" type="button" aria-label="Close"></button><div class="pop" role="dialog" aria-label="${esc(label)}">${inner}</div></div>`);
  const close = () => { l.remove(); removeEventListener('keydown', key, true); was?.isConnected && was.focus({ preventScroll: true }); }, key = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  app.append(l); $('.scrim', l).onclick = close; addEventListener('keydown', key, true); l.close = close; return l;
}
function menu(r, items) {
  dropKeys(); const l = layer('menu', items.map((x, i) => `<button type="button" data-i="${i}"${x.bad ? ' class="bad"' : ''}>${I(x.i)}<span>${x.t}</span></button>`).join(''), 'Note actions'), p = $('.pop', l), H = app.clientHeight, W = innerWidth;
  p.style.left = clamp(r.right - p.offsetWidth, 10, W - p.offsetWidth - 10) + 'px'; const below = r.bottom + 6 + p.offsetHeight < H; p.style.top = (below ? r.bottom + 6 : Math.max(10, r.top - p.offsetHeight - 6)) + 'px'; p.style.transformOrigin = below ? 'top right' : 'bottom right';
  p.onclick = e => { const b = e.target.closest('[data-i]'); if (b) { l.close(); items[b.dataset.i].fn(); } }; $('button', p).focus({ preventScroll: true });
}
function pick(label, now, fn) {
  dropKeys(); const l = layer('sheet', `<h2>${label}</h2><div class="picks">${[LOOSE, ...dirs(true), SHARED, INBOX].map(d => `<button type="button" data-f="${esc(d)}"${d === now ? ' aria-current="true"' : ''}>${dot(d)}<span>${d === INBOX ? 'Inbox (Machine notes)' : d === SHARED ? 'Shared with Claude' : esc(full(d))}</span></button>`).join('')}</div>`, label);
  $('.picks', l).onclick = e => { const b = e.target.closest('[data-f]'); if (b) { l.close(); fn(b.dataset.f); } };
}
const typing = () => document.activeElement?.matches('input:not([type=checkbox]),textarea,[contenteditable=true]');
const dropKeys = () => { if (typing()) document.activeElement.blur(); };

/* ---------- the phone's keyboard: the app is exactly as tall as the space above it, so the bar can't end up behind it ---------- */
let tall = 0, tallW = 0;
function fit() {
  const v = window.visualViewport; if (!v || v.scale > 1.01) return;
  if (tallW !== innerWidth) { tallW = innerWidth; tall = 0; }
  tall = Math.max(tall, v.height, document.documentElement.clientHeight);
  const kb = typing() && tall - v.height > 120, H = kb ? v.height + 'px' : '', T = kb && v.offsetTop > .5 ? `translateY(${v.offsetTop}px)` : '';
  if (app.style.height !== H) app.style.height = H; if (app.style.transform !== T) app.style.transform = T;
  const under = kb && !wide() && !!ed && document.activeElement === ed.e, K = under ? Math.max(0, Math.round(tall - v.height)) + 'px' : ''; app.classList.toggle('under-keys', under); if (app.style.getPropertyValue('--keys') !== K) app.style.setProperty('--keys', K);
  if (document.documentElement.classList.toggle('kb', kb)) keepCaret(); else if (scrollY) scrollTo(0, 0);
}
let fitEnd = 0, fitting = 0;
/** iPhones report the keyboard late, so keep measuring while it slides. */
function fitFor(ms = 900) { fitEnd = performance.now() + ms; if (fitting) return; const f = () => { fit(); fitting = performance.now() < fitEnd ? requestAnimationFrame(f) : 0; }; fitting = requestAnimationFrame(f); }
if (window.visualViewport) { visualViewport.addEventListener('resize', () => fitFor(300)); visualViewport.addEventListener('scroll', fit); addEventListener('focusin', () => fitFor()); addEventListener('focusout', () => fitFor()); addEventListener('orientationchange', () => { tall = 0; fitFor(); }); }
/** Keeps the line being typed in sight, above the keyboard. */
function keepCaret() {
  const e = ed?.e; if (!e || document.activeElement !== e) return; const s = getSelection(); if (!s.rangeCount || !e.contains(s.anchorNode)) return;
  let r = s.getRangeAt(0).getBoundingClientRect(); if (!r.height) r = (line(e) || e).getBoundingClientRect();
  const b = nbox.getBoundingClientRect(), low = Math.min(b.bottom, app.getBoundingClientRect().bottom) - 14, top = $('#nbar').getBoundingClientRect().bottom + 6; if (r.bottom > low) nbox.scrollTop += r.bottom - low; else if (r.top < top) nbox.scrollTop -= top - r.top;
}

/* ---------- where you are: 0 folders, 1 list, 2 note. Fingers and springs both move one number. ---------- */
const panes = ['folders', 'list', 'note'].map(i => $('#' + i));
let depth = 1, at = 'all', q = '', pinsOpen = false, swiped = null, shown = PAGE;
const pos = spring(1, p => { if (wide()) return; panes.forEach((e, i) => { const d = i - p; e.style.transform = `translate3d(${d > 0 ? d * 100 : d * 28}%,0,0)`; e.style.visibility = d >= 1 || d < -1 ? 'hidden' : 'visible'; e.style.boxShadow = i && d > 0 && d < 1 ? '0 0 40px #0004' : ''; }); }, .38);
function nav(d, v) {
  if (d < 2 && depth === 2) { dropKeys(); if (!wide()) closeNote(); }
  depth = d; if (!wide()) panes[d].style.visibility = 'visible'; /* a hidden page can't take the cursor */
  panes.forEach((e, i) => e.inert = !wide() && i !== d); pos.to(d, v);
}
panes.slice(1).forEach((e, i) => { const me = i + 1; drag(e, {
  can: x => !wide() && !x.target.closest('.pins') && !(document.activeElement === ed?.e && x.clientX > 32), start: a => a > 0 && !swiped,
  move: d => pos.jump(clamp(me - d / innerWidth, me - 1, me)), end: (d, v) => nav(d + v * .18 > innerWidth * .45 ? me - 1 : me, -v / innerWidth)
}); });
wideQ.addEventListener('change', () => { panes.forEach(e => { e.style.transform = e.style.visibility = e.style.boxShadow = ''; }); if (!wide()) { depth = 1; closeNote(); } nav(depth); pos.jump(depth); seen = ''; refresh(); });

/* ---------- folders ---------- */
let seenF = '';
function folders() {
  const c = {}; let m = 0, k = 0, s = 0; for (const n of live()) { c[n.dir] = (c[n.dir] || 0) + 1; mine(n.dir) ? m++ : ours(n.dir) ? s++ : k++; }
  const r = (id, icon, label, x) => `<li><button type="button" data-f="${esc(id)}"${at === id ? ' aria-current="true"' : ''}>${icon}<span>${esc(label)}</span><small>${x || 0}</small></button></li>`, a = dirs();
  const o = `<ul class="fl">${r('all', I('dots'), 'All notes', m)}${r(LOOSE, dot(LOOSE), 'Unsorted', c[LOOSE])}</ul>${a.length ? `<h2 class="g">My folders</h2><ul class="fl">${a.map(d => r(d, dot(d), wide() ? name(d) : full(d), c[d])).join('')}</ul>` : ''}<h2 class="g">You and Claude</h2><ul class="fl">${r('shared', dot(SHARED), 'Shared', s)}</ul>${k ? `<h2 class="g">From Claude</h2><ul class="fl">${r('claude', '<i class="sw8 cm"></i>', 'Machine notes', k)}</ul>` : ''}`;
  if (o !== seenF) $('#fbox').innerHTML = seenF = o;
}
const label = () => at === 'all' ? 'Notes' : at === 'claude' ? 'Machine notes' : at === 'shared' ? 'Shared' : full(at);
const inView = n => at === 'all' ? mine(n.dir) : at === 'claude' || at === 'shared' ? sideOf(n.dir) === sideNow() : n.dir === at;

/* ---------- list: short notes are shown whole, so most never need opening ---------- */
const dash = x => ` data-k="${x.k}"${x.d ? ' data-d="1"' : ''}${x.ind ? ` data-in="${x.ind}"` : ''}`;
const mark = (s, w) => w.length ? esc(s).replace(new RegExp('(' + w.map(x => esc(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi'), '<mark>$1</mark>') : esc(s);
const lines = (a, w = []) => a.map(x => `<div class="ln"${dash(x)} data-i="${x.i}">${w.length ? mark(plain(x.s), w) : x.k === 'x' ? esc(x.s) : inline(x.s, false) || '&nbsp;'}</div>`).join('');
const head = (v, w = []) => `<strong${v.tk?.k === 'c' ? ` class="ln"${dash(v.tk)} data-i="0"` : ''}>${mark(v.title, w)}</strong>`;
function row(n, w) {
  const v = V(n), long = !w.length && (v.rows.length > 7 || v.rich && v.rows.length > 3); let a = long ? v.rows.slice(0, 3) : v.rows;
  if (w.length) { const i = a.findIndex(x => w.some(k => x.s.toLowerCase().includes(k))); a = a.slice(Math.max(0, i), Math.max(0, i) + 4); }
  const note = [ago_(v.at), at === 'all' || at === 'claude' || w.length ? dot(n.dir) + esc(name(n.dir)) : '', long ? v.rows.length - 3 + ' more lines' : '', n.err ? `<em>${esc(n.err)}</em>` : ''].filter(Boolean).join('<i class="gap"></i>');
  return `<div class="row" data-id="${n.k}"><div class="acts"><button type="button" data-a="pin">${I('pin')}${v.pin ? 'Unpin' : 'Pin'}</button><button type="button" data-a="move">${I('folder')}Move</button><button type="button" data-a="bin">${I('trash')}Delete</button></div><div class="face" role="button" tabindex="0"${cur === n && wide() ? ' aria-current="true"' : ''}>${head(v, w)}<div class="rest">${lines(a, w)}</div><small>${note}</small></div></div>`;
}
const pinCard = n => { const v = V(n); return `<div class="pin" role="button" tabindex="0" data-id="${n.k}"><strong>${esc(v.title)}</strong><div class="rest">${lines(v.rows.slice(0, 3))}</div><small>${dot(n.dir)}${esc(name(n.dir))}</small></div>`; };
function found(w) { const s = w.join(' '); return live().map(n => { const v = V(n); if (!w.every(x => v.low.includes(x))) return 0; const t = v.title.toLowerCase(); return [n, t === s ? 0 : w.every(x => t.includes(x)) ? 1 : 2]; }).filter(Boolean).sort((x, y) => x[1] - y[1] || V(y[0]).at - V(x[0]).at).map(x => x[0]); }
let seen = '', rest = [], words = [], lastG = '';
const rows = (a) => a.map(n => { const g = words.length ? '' : group(V(n).at), o = (g !== lastG ? `<h2 class="g">${g}</h2>` : '') + row(n, words); lastG = g; return o; }).join('');
/** Yours, shared or the machine's. Yours is where the app starts; going back returns to the folder you were in. */
let home_ = 'all';
function flip(to) { const now = sideNow(); if (to === now) return; if (now === 'me') home_ = at; at = to === 'machine' ? 'claude' : to === 'shared' ? 'shared' : home_; shown = PAGE; folders(); list(); box.scrollTop = 0; }
let said = { text: '', bad: false };
function list() {
  $$('#side button').forEach(b => b.setAttribute('aria-pressed', b.dataset.side === sideNow()));
  words = q.trim().toLowerCase().split(/\s+/).filter(Boolean); const w = words, a = w.length ? found(w).filter(n => sideOf(n.dir) === sideNow()) : byTime(live().filter(inView)), pins = w.length ? [] : a.filter(n => V(n).pin); rest = w.length ? a : a.filter(n => !V(n).pin);
  let o = `<div class="hd"><h1>${w.length ? 'Results' : esc(label())}</h1><button id="sync2" type="button"${said.bad ? ' class="bad"' : ''}>${esc(said.text)}</button></div>`; const c = w.length || at !== 'all' && at !== LOOSE ? 0 : loose().length;
  if (!w.length) o += tidyCard();
  if (c) o += `<button class="loose" type="button"><span>${c} loose note${c > 1 ? 's' : ''}</span><b>Sort</b></button>`;
  if (pins.length) o += `<h2 class="g first"><button class="fold" type="button" aria-expanded="${pinsOpen}" aria-label="Pinned, ${pinsOpen ? 'show as a strip' : 'show as a list'}">Pinned${I('down')}</button></h2>` + (pinsOpen ? pins.map(n => row(n, w)).join('') : `<div class="pins">${pins.map(pinCard).join('')}</div>`);
  lastG = ''; o += rows(rest.slice(0, shown));
  if (!a.length) o += `<p class="none">${w.length ? 'Nothing in ' + ({ me: 'your', shared: 'shared', machine: 'machine' })[sideNow()] + ' notes matches “' + esc(q.trim()) + '”.' : !notes.size && conf ? 'Copying your notes to this device…' : !notes.size ? 'No notes on this device yet.' : at === 'claude' ? 'No machine notes yet.' : at === 'shared' ? 'No shared notes yet. Notes here are ones you and Claude both edit. Press the yellow button to write one.' : 'This folder is empty. Press the yellow button to write the first note.'}</p>`;
  if (o === seen) return; seen = o; swiped = null; const px = $('.pins', box)?.scrollLeft || 0, y = box.scrollTop; box.innerHTML = o; const p = $('.pins', box); if (p) p.scrollLeft = px; box.scrollTop = y; dress(box);
}
/** Adds the next notes as you near the end, without disturbing the ones already there. */
function grow() { if (shown >= rest.length) return; const t = h('<div></div>'), o = rows(rest.slice(shown, shown + PAGE)); shown += PAGE; seen += o; t.innerHTML = o; dress(t); box.append(...t.childNodes); }
function dress(r) { $$('.row', r).forEach(swipe); $$('[data-media]', r).forEach(g => thumb(g, g.dataset.media)); }
const thumbs = new Map();
async function thumb(g, f) { let u = thumbs.get(f); if (u === undefined) { const r = await get('media', f).catch(() => null); if (!r || !isPic(r.blob.type)) return; thumbs.set(f, u = URL.createObjectURL(r.blob)); } g.replaceChildren(el('img', { src: u, alt: 'Photo' })); }
function refresh() { if (!syncing) status(); if (!S.hidden || !G.hidden) return folders(); if (swiped) return; folders(); list(); if (wide() && !cur) { const n = byTime(live().filter(inView)); if (n.length) open(n.find(x => V(x).pin) || n[0]); } else stampLine(); }
function swipe(r) {
  const f = $('.face', r), s = spring(0, x => { f.style.transform = x ? `translate3d(${x}px,0,0)` : ''; r.classList.toggle('sw', x < -1); }, .32); s.eps = .3; let from = 0;
  r.shut = () => { s.to(0); if (swiped === r) swiped = null; };
  drag(r, { start: a => { if (a > 0 && !s.x) return false; if (swiped && swiped !== r) swiped.shut(); from = s.x; swiped = r; }, move: d => { const x = Math.min(0, from + d); s.jump(x < -222 ? -222 + (x + 222) * .3 : x); }, end: (d, v) => { const o = s.x + v * .15 < -100; if (!o) swiped = null; s.to(o ? -222 : 0, v); } });
}
/** Ticks a checklist line straight from the list. */
async function tick(n, c) {
  if (ed?.n === n) await ed.flush(); const v = V(n), i = +c.dataset.i, L = v.L[i]; if (!L || L.k !== 'c') return; const raws = [...v.raws]; raws[i] = raws[i].replace(/\[([ xX])\]/, L.d ? '[ ]' : '[x]');
  L.d ? delete c.dataset.d : c.dataset.d = '1'; await change(n, { text: touchDate(n.text.slice(0, front(n.text).length) + v.lead + raws.join('\n') + v.tail) }); if (cur === n) open(n, { keep: true }); soon(1500);
}
box.addEventListener('click', e => {
  if (e.target.closest('.fold')) { pinsOpen = !pinsOpen; return list(); }
  if (e.target.closest('.loose')) return sortOpen(); const r = e.target.closest('.row,.pin'); if (!r) return; const n = notes.get(r.dataset.id), a = e.target.closest('[data-a]')?.dataset.a; if (!n || n.gone) return refresh();
  if (a) return act(a, n, r); if (swiped) return swiped.shut();
  const c = e.target.closest('.ln[data-k=c]'); if (c && !words.length && e.clientX - c.getBoundingClientRect().left < 34) return tick(n, c).catch(lost); visit(n);
});
box.addEventListener('keydown', e => { if (e.target.matches('.face,.pin') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.target.click(); } });
box.addEventListener('scroll', () => { swiped?.shut(); if (box.scrollHeight - box.scrollTop - box.clientHeight < 900) grow(); }, { passive: true });
box.addEventListener('contextmenu', e => { const r = e.target.closest('.row,.pin'), n = r && notes.get(r.dataset.id); if (!n || !wide()) return; e.preventDefault(); menu(new DOMRect(e.clientX, e.clientY, 200, 0), actions(n)); });
const actions = n => [{ i: 'pin', t: V(n).pin ? 'Unpin' : 'Pin to top', fn: () => act('pin', n) }, { i: 'folder', t: 'Move to a folder', fn: () => act('move', n) }, { i: 'trash', t: 'Delete', bad: 1, fn: () => act('bin', n) }];
function act(a, n, r) {
  if (a === 'pin') { swiped = null; const on = V(n).pin; (async () => { if (ed?.n === n) await ed.flush(); await change(n, { text: prop(n.text, 'pinned', on ? null : 'true') }); refresh(); toast(on ? 'Unpinned' : 'Pinned to the top'); soon(); })().catch(lost); }
  if (a === 'move') pick('Move to', n.dir, d => moveTo(n, d));
  if (a === 'bin') { swiped = null; const go = () => bin(n); r?.offsetHeight && !calm.matches ? r.animate([{ height: r.offsetHeight + 'px', opacity: 1 }, { height: 0, opacity: 0 }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }).onfinish = go : go(); }
}
async function moveTo(n, d, quiet) { const was = n.dir; if (was === d) { swiped?.shut(); return; } swiped = null; try { if (ed?.n === n) await ed.flush(); await change(n, { dir: d }); } catch (e) { return lost(e); } refresh(); soon(); if (!quiet) toast('Moved to ' + name(d), 'Undo', () => moveTo(n, was, true)); }
function trash(n) { n.back = n.dirty; n.gone = Date.now(); n.dirty = true; put('notes', n).catch(lost); soon(UNDO + 500); }
/** Brings a deleted note back, as a new file if the old one already went to Drive's trash. */
function restore(n) { const kept = notes.has(n.k); Object.assign(n, { gone: 0 }, kept ? { dirty: n.back } : { id: null, uid: uid(), h: '', dirty: true }); notes.set(n.k, n); put('notes', n).catch(lost); soon(); }
async function bin(n) { if (cur === n) { if (!wide() && depth === 2) nav(1); const p = closeNote(); await p; if (!notes.has(n.k)) return refresh(); } trash(n); refresh(); toast('Note deleted', 'Undo', () => { restore(n); refresh(); }); }

/* ---------- a note: the first line is its title, and there is no edit mode ---------- */
const fresh = p => ({ k: uid(), uid: uid(), id: null, name: '', dir: LOOSE, text: '', h: '', m: new Date().toISOString(), rev: 0, ...p });
const held = n => ed?.n === n && (ed.dirty || document.activeElement === ed.e || Date.now() - ed.at < 3000);
const line = e => { let a = getSelection().anchorNode; if (!a || !e.contains(a) || a === e) return e.lastElementChild; while (a.parentNode !== e) a = a.parentNode; return a.nodeType === 1 ? a : null; };
function caretEnd(e) { e.focus({ preventScroll: true }); const r = document.createRange(); r.selectNodeContents(e.lastElementChild || e); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
const block = (x, html) => { const d = h(`<div${dash(x)}></div>`); if (x.pre) d.dataset.pre = x.pre; d.innerHTML = html ?? (x.k === 'x' ? esc(x.s) : inline(x.s)) ?? ''; if (!d.childNodes.length) d.append(el('br')); return d; };
const sig = d => (d.dataset.k || 'p') + (d.dataset.d === '1' ? 1 : 0) + ser(d);
function editor(n, isNew) {
  const v = V(n), e = h('<div class="ed" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Note" autocapitalize="sentences"></div>'), orig = new WeakMap();
  const T = v.titled ? v.tk : { k: 'p', s: isNew ? '' : v.title }, first = block({ ...T, k: T.k === 'h' ? 'p' : T.k, pre: T.k === 'h' ? '' : T.pre }); e.append(first); orig.set(first, { sig: sig(first), title: true });
  v.L.forEach((x, i) => { if (v.titled && !i) return; const d = block(x); e.append(d); orig.set(d, { sig: sig(d), raw: v.raws[i] }); });
  const E = { n, e, isNew, was: n.name, at: 0, dirty: false, touched: false };
  const put_ = (d, s) => { const k = d.dataset.k, p = d.dataset.pre; return k === 'c' ? (p || '- ') + (d.dataset.d === '1' ? '[x] ' : '[ ] ') + s : k === 'b' ? (p || '- ') + s : k === 'h' ? (p || '## ') + s : s; };
  /** The note's text and file name as they are on screen now. */
  E.out = () => {
    const [t, ...more] = [...e.children], o = t && orig.get(t), kept = o?.title && o.sig === sig(t), all = more.map(d => { const x = orig.get(d); return x?.raw != null && x.sig === sig(d) ? x.raw : put_(d, ser(d)); }), s = t ? ser(t).trim() : '';
    let lead;
    if (kept) lead = v.titled ? [v.raws[0]] : []; else if (!s) lead = []; else lead = [t.dataset.k !== 'p' || /!\[\[/.test(s) ? put_(t, s) : (v.titled ? v.tk.k === 'h' ? v.tk.pre : '' : all.some(x => x.trim()) ? '# ' : '') + s];
    const b = [...lead, ...all].join('\n'), text = front(n.text) + (b ? v.lead + b + v.tail : '');
    let nm = E.was; if (!kept) { const p = clean(plain(s.replace(/!\[\[[^\]]*\]\]/g, ''))) || clean(plain(all.join(' ').replace(/!\[\[[^\]]*\]\]/g, '')).slice(0, 50)) || (/!\[\[/.test(b) ? 'Photo' : 'Untitled'); nm = free((E.was.match(STAMP)?.[0] || '') + p, n) + '.md'; }
    return { text, name: nm, empty: !b.trim() || !plain(b) && !/!\[\[/.test(b) };
  };
  let t;
  E.flush = async () => {
    clearTimeout(t); if (!E.dirty) return; E.dirty = false; const o = E.out(); if (isNew && o.empty && !notes.has(n.k)) return;
    if (o.text === n.text && o.name === n.name) return; notes.set(n.k, n);
    try { await change(n, { text: touchDate(o.text), name: o.name }); } catch (x) { E.dirty = true; throw x; }
  };
  const blank = () => e.classList.toggle('blank', !e.textContent.trim() && e.children.length < 2 && !$('.media', e) && e.firstElementChild?.dataset.k === 'p');
  E.touch = () => {
    for (const c of [...e.childNodes]) if (c.nodeName !== 'DIV') { if (c.nodeType === 3 && !c.data && c.nextSibling) { c.remove(); continue; } const at_ = getSelection().anchorNode, o = getSelection().anchorOffset, d = h('<div data-k="p"></div>'); c.replaceWith(d); d.append(c); if (at_ === c) getSelection().collapse(c, o); else if (at_ === e) getSelection().collapse(d, d.childNodes.length); }
    if (!e.firstChild) { e.append(h('<div data-k="p"><br></div>')); getSelection().collapse(e.firstChild, 0); }
    E.touched = E.dirty = true; E.at = Date.now(); blank(); clearTimeout(t); t = setTimeout(() => E.flush().then(() => { if (ed === E) { stampLine(); if (wide()) { folders(); list(); } } soon(4000); }, lost), 300);
  };
  e.addEventListener('input', () => { E.touch(); keepCaret(); });
  e.addEventListener('paste', x => { x.preventDefault(); const a = x.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').split('\n'); if (a.length > 300) return document.execCommand('insertText', false, a.join('\n')); a.forEach((s, i) => { if (i) document.execCommand('insertParagraph'); if (s) document.execCommand('insertText', false, s); }); });
  e.addEventListener('drop', x => x.preventDefault());
  e.addEventListener('click', x => {
    const u = x.target.closest('[data-url]'), l = x.target.closest('[data-note]'), c = x.target.closest('[data-k=c]');
    if (u) return void window.open(u.dataset.url, '_blank', 'noopener,noreferrer'); if (l) return follow(l.dataset.note);
    if (c && x.clientX - c.getBoundingClientRect().left < 34 + 22 * (c.dataset.in || 0)) { c.dataset.d = c.dataset.d === '1' ? '' : '1'; E.touch(); }
  });
  e.addEventListener('keydown', x => {
    const c = line(e); if (!c || x.isComposing) return; const k = c.dataset.k;
    if (x.key === 'Enter' && (x.ctrlKey || x.metaKey) && k === 'c') { x.preventDefault(); c.dataset.d = c.dataset.d === '1' ? '' : '1'; return E.touch(); }
    if (x.key === 'Enter' && /[cbh]/.test(k) && !c.textContent) { x.preventDefault(); plainLine(c); return E.touch(); }
    if (x.key === 'Enter' && !x.shiftKey) setTimeout(() => { const m = line(e); if (m && m !== c) { delete m.dataset.d; if (k === 'h') plainLine(m); E.touch(); } });
    if (x.key === 'Backspace' && /[cbh]/.test(k)) { const s = getSelection(), r = s.isCollapsed && document.createRange(); if (r) { r.setStart(c, 0); r.setEnd(s.anchorNode, s.anchorOffset); if (!r.toString()) { x.preventDefault(); plainLine(c); E.touch(); } } }
  });
  blank(); $$('[data-media]', e).forEach(g => media(g, g.dataset.media)); return E;
}
const plainLine = c => { c.dataset.k = 'p'; delete c.dataset.pre; delete c.dataset.d; delete c.dataset.in; };
function fmt(k) { const E = ed; if (!E) return; if (document.activeElement !== E.e) caretEnd(E.e); if (k === 'bold' || k === 'italic' || k === 'underline') document.execCommand(k); else { const c = line(E.e), on = c?.dataset.k === k; if (!c) return; if (on) plainLine(c); else { c.dataset.k = k; delete c.dataset.pre; delete c.dataset.d; } } E.touch(); }
function stampLine() { const s = $('.stamp', nbox); if (!s || !cur) return; const o = `${ago_(when(cur))}<button type="button">${dot(cur.dir)}${esc(name(cur.dir))}</button>${cur.err ? `<em>${esc(cur.err)}</em>` : ''}`; if (s.dataset.o !== o) { s.innerHTML = o; s.dataset.o = o; } }
function tools(rich) { $('#nbar .fmt').hidden = rich; $('#nbar .edit').hidden = !rich; }
/** Shows a note. keep: same place, because only its text was refreshed. */
function open(n, { keep, isNew, edit } = {}) {
  const y = keep ? nbox.scrollTop : 0, was = cur, rich = V(n).rich && !edit && !isNew; if (ed) closeNote(ed.n === n); cur = n;
  const s = h('<p class="stamp"></p>'); s.onclick = e => e.target.closest('button') && act('move', n);
  if (rich) { const b = el('div', { id: 'body' }); nbox.replaceChildren(s, el('h2', { textContent: show(n) }), b); paint(b, n); }
  else { ed = editor(n, isNew); nbox.replaceChildren(s, ed.e); }
  tools(rich); stampLine(); nbox.scrollTop = y; if (wide() && was !== n) list();
}
/** Leaves a note: saves it, drops it if nothing was written, and fixes links if its name changed. */
function closeNote(quiet) {
  const E = ed; ed = null; cur = null; if (!E) return Promise.resolve();
  const made = E.isNew && !quiet, p = E.flush();
  return p.then(async () => {
    const n = E.n; if (E.isNew && (!notes.has(n.k) || E.touched && E.out().empty)) { if (n.id) trash(n); else { notes.delete(n.k); await del('notes', n.k); } return refresh(); }
    if (n.name !== E.was && !E.isNew) await relink(E.was.replace(/\.md$/, ''), base(n));
    if (E.touched) soon(300); if (!quiet) refresh();
    if (made && n.dir === LOOSE && !n.gone) { brain = null; const d = guess(n); if (d) toast('Saved in Unsorted', 'Move to ' + name(d), () => moveTo(n, d, true)); }
  }).catch(e => { lost(e); if (!ed) { ed = E; cur = E.n; nbox.replaceChildren(h('<p class="stamp"></p>'), E.e); tools(false); nav(2); } });
}
/** The open note was deleted somewhere else. */
function closed() { ed = null; cur = null; nbox.replaceChildren(); if (!wide() && depth === 2) nav(1); refresh(); }
function visit(n) { if (cur !== n || !nbox.firstChild) open(n); nav(2); }
function follow(f) { const n = live().find(n => base(n) === f) || live().find(n => base(n).toLowerCase() === f.toLowerCase()); n ? visit(n) : toast('There’s no note called ' + f + ' yet.'); }
/* nothing here may wait: iPhones only open the keyboard straight from a tap */
function create() { sortShut(); tidyShut(); if (at === 'claude') at = 'all'; const n = fresh({ dir: at === 'shared' ? SHARED : mine(at) && at !== 'all' && at !== 'claude' ? at : LOOSE, name: stamp() + 'Untitled.md' }); open(n, { isNew: true }); nav(2); caretEnd(ed.e); fitFor(); }

/* photos and links to other notes */
let spot = null;
function insert(d) { const e = ed.e, l = spot?.parentNode === e ? spot : e.lastElementChild; l && l !== e.firstElementChild && !l.textContent.trim() && !$('.media', l) ? l.replaceWith(d) : l ? l.after(d) : e.append(d); const p = h('<div data-k="p"><br></div>'); d.after(p); spot = p; e.focus({ preventScroll: true }); getSelection().collapse(p, 0); ed.touch(); keepCaret(); }
$('#photo').onchange = async e => {
  const E = ed, a = [...e.target.files]; e.target.value = ''; if (!E) return;
  for (const f of a) try { const nm = await addPic(f, E.e.firstElementChild?.textContent || ''); if (ed !== E) return; const d = block({ k: 'p', s: `![[${nm}]]` }); insert(d); $$('[data-media]', d).forEach(g => media(g, nm)); } catch (x) { lost(x); }
};
function linkNote() {
  const l = layer('sheet', '<h2>Link a note</h2><input class="seek" placeholder="Find a note" aria-label="Find a note" autocomplete="off"><div class="hits"></div>', 'Link a note'), s = $('.seek', l), hits = $('.hits', l);
  const draw = () => { const w = s.value.toLowerCase().split(/\s+/).filter(Boolean), a = (w.length ? found(w) : byTime(live().filter(n => sideOf(n.dir) !== 'machine'))).filter(n => n !== cur).slice(0, 7); hits.innerHTML = a.map(n => `<button type="button" data-id="${n.k}">${esc(V(n).title)}</button>`).join('') || '<p class="none">No note matches that.</p>'; };
  draw(); s.oninput = draw; s.focus({ preventScroll: true }); hits.onclick = v => { const n = notes.get(v.target.closest('[data-id]')?.dataset.id); if (!n) return; l.close(); if (ed) insert(block({ k: 'p', s: `[[${base(n)}${show(n) !== base(n) ? '|' + show(n) : ''}]]` })); };
}

/* ---------- sort: one loose note, one tap. Swipe right takes the suggestion, left skips. ---------- */
const S = $('#sort'), deck = $('.deck', S); let queue = [], past = [], filed = 0, top_ = null;
const slide = spring(1, p => { S.style.transform = `translate3d(${p * 100}%,0,0)`; S.style.opacity = wide() ? 1 - p : 1; }, .38);
function sortOpen() { if (swiped) swiped.shut(); brain = null; queue = loose(); past = []; filed = 0; $('.grid', S).innerHTML = dirs(true).filter(d => d.startsWith('Human/Notes/') || live().some(n => n.dir === d)).map(d => `<button type="button" data-f="${esc(d)}">${dot(d)}<span>${esc(name(d))}</span></button>`).join(''); S.hidden = false; slide.jump(1); slide.to(0); panes.forEach(p => p.inert = !wide() || p !== panes[0]); draw(); $('#sBack').focus({ preventScroll: true }); }
function sortShut(v) { if (S.hidden || S.inert) return; S.inert = true; panes.forEach((p, i) => p.inert = !wide() && i !== depth); slide.to(1, v, () => { S.hidden = true; S.inert = false; refresh(); }); folders(); list(); soon(); }
drag(S, { can: e => !wide() && (!e.target.closest('.card') || e.clientX < 28), start: a => a > 0, move: d => slide.jump(clamp(d / innerWidth)), end: (d, v) => d + v * .18 > innerWidth * .45 ? sortShut(v / innerWidth) : slide.to(0, v / innerWidth) });
const card = (n, cls = '') => { const v = V(n); return h(`<div class="card ${cls}"><div class="txtbox"><div class="ln"${v.tk && v.tk.k !== 'h' ? dash(v.tk) : ''}>${esc(v.title)}</div>${lines(v.rows.slice(0, 12))}</div><small>${ago_(v.at)}</small></div>`); };
function draw(back) {
  queue = queue.filter(n => notes.has(n.k) && !n.gone && n.dir === LOOSE); const n = queue[0], g = n && guess(n), best = $('#gbest'); $$('.card:not(.fly),.done', deck).forEach(x => x.remove()); top_ = null;
  $('#sLeft').textContent = n ? queue.length + ' left' : ''; $('#sUndo').disabled = !past.length; $('.foot', S).inert = !n; $('.foot', S).style.visibility = n ? '' : 'hidden';
  if (!n) { const d = h(`<div class="done"><h2>All sorted</h2><p>${filed ? filed + ' note' + (filed > 1 ? 's' : '') + ' filed. ' : ''}New loose notes will wait here until you want them.</p></div>`); d.append(btn('Back to notes', () => sortShut())); deck.prepend(d); return; }
  best.className = g ? shade(g) : 'none'; best.disabled = !g; best.textContent = g ? 'Looks like ' + name(g) : 'Pick a folder';
  if (queue[1]) deck.prepend(card(queue[1], 'under'));
  const c = card(n); if (g) c.append(h(`<span class="say yes ${shade(g)}">${esc(name(g))}</span>`)); c.append(h('<span class="say no">Skip</span>')); dress(c); const under = $('.under', deck); under ? under.after(c) : deck.prepend(c);
  const s = spring(0, x => { c.style.transform = x ? `translate3d(${x}px,0,0) rotate(${x * .035}deg)` : ''; if (g) $('.yes', c).style.opacity = clamp(x / 80); $('.no', c).style.opacity = clamp(-x / 80); const u = $('.under', deck), f = clamp(Math.abs(x) / 200); if (u) u.style.transform = `translateY(${10 - 10 * f}px) scale(${.95 + .05 * f})`; }, .34); s.eps = .3; top_ = { n, g, c };
  drag(c, { can: e => wide() || e.clientX >= 28, move: d => s.jump(d > 0 && !g ? d * .25 : d), end: (d, v) => { const to = d + v * .18; to > 120 && g ? file(g) : to < -120 ? skip() : s.to(0, v); } });
  if (!calm.matches) c.animate(back ? [{ transform: 'translateY(-40px) scale(.9)', opacity: 0 }, {}] : [{ transform: 'translateY(10px) scale(.95)' }, {}], { duration: 240, easing: 'cubic-bezier(.2,.9,.3,1)' });
}
/* the old card leaves on its own while the next one is already in your hand */
function leave(to, op) { const c = top_.c; c.classList.add('fly'); c.inert = true; if (calm.matches) return c.remove(); c.animate([{ transform: c.style.transform || 'none', opacity: 1 }, { transform: to, opacity: op }], { duration: 300, easing: 'cubic-bezier(.4,0,.3,1)', fill: 'forwards' }).onfinish = () => c.remove(); }
function file(d) {
  if (!top_) return; const n = top_.n, b = $$('.grid [data-f]', S).find(x => x.dataset.f === d), a = deck.getBoundingClientRect(), t = (b || $('#gbest')).getBoundingClientRect();
  leave(`translate3d(${t.left + t.width / 2 - a.left - a.width / 2}px,${t.top + t.height / 2 - a.top - a.height / 2}px,0) scale(.1)`, .2); if (b && !calm.matches) b.animate([{ scale: 1 }, { scale: 1.1, offset: .6 }, { scale: 1 }], { duration: 520 });
  const q = [...queue], put_ = d => change(n, { dir: d }).then(() => soon(2500), lost); put_(d); filed++; past.push(() => { put_(LOOSE); filed--; queue = q; }); queue = queue.slice(1); draw();
}
function skip() { if (!top_) return; if (queue.length < 2) return sortShut(); const q = [...queue]; leave('translate3d(-130%,0,0) rotate(-10deg)', 0); past.push(() => { queue = q; }); queue = [...queue.slice(1), queue[0]]; draw(); }
function drop() { if (!top_) return; const n = top_.n, q = [...queue]; leave('translate3d(0,60px,0) scale(.8)', 0); trash(n); past.push(() => { restore(n); queue = q; }); queue = queue.slice(1); draw(); }
$('.grid', S).onclick = e => { const b = e.target.closest('[data-f]'); if (b) file(b.dataset.f); }; $('#gbest').onclick = () => top_?.g && file(top_.g);
$('#sSkip').onclick = skip; $('#sBin').onclick = drop; $('#sBack').onclick = () => sortShut(); $('#sUndo').onclick = () => { past.pop()?.(); draw(true); };


/* ---------- TEMPORARY: the clean-up game for the notes that came from Apple Notes. Ten at a time: trash, keep, move or explain.
   A note that has been looked at gets "reviewed: DATE" at its top, so every device agrees on what is left. The card on the
   list goes away by itself when nothing is left; the README says what to delete then. ---------- */
const G = $('#tidy'), gdeck = $('.deck', G), START = 686, ROUND = 10, STEPS = [0, 10, 25, 50, 90, 140, 200, 270, 350, 440, 540, 640, 686];
let tlog = { bin: {}, later: [] }, scope = '', did = [], gpast = [], gtop = null, gnext = null;
const today = (back = 0) => { const d = new Date(); d.setDate(d.getDate() - back); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); };
const made = n => front(n.text).match(/^created:\s*(\d{4}-\d\d-\d\d)/m)?.[1] || '';
const hash = s => { let x = 7; for (const c of s) x = Math.imul(x, 31) + c.charCodeAt(0) | 0; return x >>> 0; };
/** What is left, shuffled the same way every time: "not sure" ones wait until the end, after the pinned ones. */
function pending(d) { const l = new Map(tlog.later.map((k, i) => [k, i + 2])), r = n => l.get(n.k) ?? (V(n).pin ? 1 : 0); return live().filter(n => V(n).todo && (!d || n.dir === d)).map(n => [n, r(n), hash(n.k)]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0]); }
function score() {
  const left = live().filter(n => V(n).todo).length, done = clamp(START - left, 0, START), lvl = STEPS.filter(s => s <= done).length, days = new Set(Object.keys(tlog.bin).filter(d => tlog.bin[d] > 0)); let now_ = tlog.bin[today()] || 0;
  for (const n of live()) { const r = V(n).seen; if (r) { days.add(r); if (r === today()) now_++; } }
  let run = 0; for (let i = days.has(today()) ? 0 : 1; days.has(today(i)); i++) run++;
  return { left, done, lvl, today: now_, run, next: STEPS[lvl] ? STEPS[lvl] - done : 0 };
}
const count = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
/** The card at the top of the list. In a folder, it plays only that folder. */
function tidyCard() {
  const d = at === 'all' ? '' : at; if (!last || d && !mine(d)) return ''; const a = pending(d); if (!a.length) return ''; const s = score();
  const small = d ? `${a.length} left in this folder` : [`Level ${s.lvl}`, `${s.left} left`, s.run > 1 ? `${s.run} days in a row` : s.today ? `${s.today} today` : ''].filter(Boolean).join(' · ');
  return `<button class="tidy" type="button"><span><b>Keep or trash “${esc(V(a[0]).title)}”?</b><small>${small}</small></span><i>Play</i>${d ? '' : `<progress max="${START}" value="${s.done}" aria-label="Old notes checked"></progress>`}</button>`;
}
const gslide = spring(1, p => { G.style.transform = `translate3d(${p * 100}%,0,0)`; G.style.opacity = wide() ? 1 - p : 1; }, .38);
function tidyOpen() { if (swiped) swiped.shut(); sortShut(); scope = at === 'all' ? '' : at; if (cur) closeNote(); brain = null; did = []; gpast = []; gnext = null; G.hidden = false; gslide.jump(1); gslide.to(0); panes.forEach(p => p.inert = !wide() || p !== panes[0]); deal(); $('#tBack').focus({ preventScroll: true }); }
function tidyShut(v) { if (G.hidden || G.inert) return; G.inert = true; gtop = null; panes.forEach((p, i) => p.inert = !wide() && i !== depth); gslide.to(1, v, () => { G.hidden = true; G.inert = false; refresh(); }); folders(); list(); soon(); }
drag(G, { can: e => !wide() && (!e.target.closest('.card') || e.clientX < 28), start: a => a > 0, move: d => gslide.jump(clamp(d / innerWidth)), end: (d, v) => d + v * .18 > innerWidth * .45 ? tidyShut(v / innerWidth) : gslide.to(0, v / innerWidth) });
/** Other notes from the same few days: often the only clue to what an old one was about. */
function nearby(n) { const t = Date.parse(made(n)); if (!t) return ''; const a = live().filter(x => x !== n && mine(x.dir)).map(x => [x, Math.abs(Date.parse(made(x)) - t) / 864e5]).filter(x => x[1] <= 3).sort((x, y) => x[1] - y[1]).slice(0, 3).map(x => esc(V(x[0]).title)); return a.length ? `<small class="near">Same week: ${a.join(' · ')}</small>` : ''; }
function tcard(n, under) {
  const v = V(n), c = h(`<div class="card${under ? ' under' : ''}"><div class="txtbox"><div class="ln"${v.tk && v.tk.k !== 'h' ? dash(v.tk) : ''}>${v.titled && v.tk.k !== 'x' ? inline(v.tk.s) : esc(v.title)}</div>${v.rows.map(x => `<div class="ln"${dash(x)}>${x.k === 'x' ? esc(x.s) : inline(x.s) || '&nbsp;'}</div>`).join('') || (under ? '' : '<div class="ln empty">Nothing else in this note.</div>')}</div><div class="about">${under ? '' : nearby(n)}<small>${dot(n.dir)}${esc(name(n.dir))}<i class="gap"></i>${made(n) ? 'Written ' + day(new Date(made(n) + 'T12:00')) : ago_(v.at)}</small></div></div>`);
  if (!under) $$('[data-media]', c).forEach(g => media(g, g.dataset.media));
  c.addEventListener('click', e => { const u = e.target.closest('[data-url]'); if (u) window.open(u.dataset.url, '_blank', 'noopener,noreferrer'); }); return c;
}
function deal(back) {
  const a = pending(scope); if (gnext && a.includes(gnext)) a.unshift(...a.splice(a.indexOf(gnext), 1)); gnext = null; const n = a[0], over = !n || did.length >= ROUND; $$('.card:not(.fly),.done', gdeck).forEach(x => x.remove()); gtop = null;
  $('#tLeft').textContent = scope ? `${a.length} left in ${name(scope)}` : a.length + ' left'; $('#tUndo').disabled = !gpast.length; $('.foot', G).inert = over; $('.foot', G).style.visibility = over ? 'hidden' : '';
  $('.pips', G).replaceChildren(...Array.from({ length: ROUND }, (_, i) => el('i', { className: did[i] || '' })));
  if (over) return finish(a.length);
  const g = guess(n), best = $('#tBest'); best.hidden = !g || g === n.dir; if (!best.hidden) { best.className = shade(g); best.textContent = 'Move to ' + name(g); best.dataset.f = g; }
  if (a[1]) gdeck.prepend(tcard(a[1], true));
  const c = tcard(n); c.append(h('<span class="say yes">Keep</span>'), h('<span class="say no">Trash</span>')); const under = $('.under', gdeck); under ? under.after(c) : gdeck.prepend(c); gtop = { n, c };
  const s = spring(0, x => { c.style.transform = x ? `translate3d(${x}px,0,0) rotate(${x * .035}deg)` : ''; $('.yes', c).style.opacity = clamp(x / 80); $('.no', c).style.opacity = clamp(-x / 80); if (under) { const f = clamp(Math.abs(x) / 200); under.style.transform = `translateY(${10 - 10 * f}px) scale(${.95 + .05 * f})`; } }, .34); s.eps = .3;
  drag(c, { can: e => wide() || e.clientX >= 28, move: d => s.jump(d), end: (d, v) => { const to = d + v * .18; to > 120 ? settle('keep') : to < -120 ? settle('bin') : s.to(0, v); } });
  if (!calm.matches) c.animate(back ? [{ transform: 'translateY(-40px) scale(.9)', opacity: 0 }, {}] : [{ transform: 'translateY(10px) scale(.95)' }, {}], { duration: 240, easing: 'cubic-bezier(.2,.9,.3,1)' });
}
const saveLog = () => put('kv', tlog, 'tidy').catch(lost);
function away(to, op) { const c = gtop.c; c.classList.add('fly'); c.inert = true; if (calm.matches) return c.remove(); c.animate([{ transform: c.style.transform || 'none', opacity: 1 }, { transform: to, opacity: op }], { duration: 300, easing: 'cubic-bezier(.4,0,.3,1)', fill: 'forwards' }).onfinish = () => c.remove(); }
const OUT = { bin: ['translate3d(-130%,0,0) rotate(-10deg)', 0], keep: ['translate3d(130%,0,0) rotate(10deg)', 0], move: ['translate3d(0,70%,0) scale(.2)', .2], add: ['translate3d(0,-110%,0)', 0] };
/** One decision. kind: bin, keep, move ({dir}) or add ({text}). */
function settle(kind, p = {}) {
  if (!gtop) return; const n = gtop.n; if (!notes.has(n.k) || n.gone) return deal(); const lvl = score().lvl, was = { text: n.text, dir: n.dir }, d = today(); away(...OUT[kind]);
  if (kind === 'bin') { tlog.bin[d] = (tlog.bin[d] || 0) + 1; saveLog(); trash(n); gpast.push(() => { tlog.bin[d]--; saveLog(); restore(n); did.pop(); gnext = n; }); }
  else {
    const text = prop(p.text ?? n.text, 'reviewed', d); change(n, { text, dir: p.dir ?? n.dir }).then(() => soon(2500), lost);
    gpast.push(() => { change(n, { text: n.text === text ? was.text : prop(n.text, 'reviewed', null), dir: was.dir }).then(() => soon(2500), lost); did.pop(); gnext = n; });
  }
  did.push(kind); const up = score().lvl > lvl; deal(); if (up) { party(); if (gtop) toast('Level ' + score().lvl + '!'); }
}
function later() { if (!gtop) return; const n = gtop.n, was = [...tlog.later]; if (pending(scope).length < 2) return tidyShut(); away('translate3d(0,-60px,0) scale(.85)', 0); tlog.later = [...was.filter(k => k !== n.k && notes.has(k)), n.k]; saveLog(); gpast.push(() => { tlog.later = was; saveLog(); gnext = n; }); deal(); }
function explain() {
  if (!gtop) return; const n = gtop.n, l = layer('sheet', `<h2>What is this note about?</h2><textarea rows="4" aria-label="Details to add" placeholder="Add what’s missing. It goes at the end of the note."></textarea><div class="two"><button type="button" class="full">Open the note</button><button type="button" class="go">Add and keep</button></div>`, 'Add details'), t = $('textarea', l);
  $('.full', l).onclick = () => { l.close(); tidyShut(); visit(n); };
  $('.go', l).onclick = () => { const s = t.value.trim(); if (!s) return t.focus(); l.close(); if (gtop?.n === n) settle('add', { text: touchDate(n.text.replace(/\s*$/, '') + '\n\n' + s + '\n') }); };
  t.focus({ preventScroll: true }); fitFor();
}
function finish(left) {
  const s = score(), c = k => did.filter(x => x === k).length, tally = [[c('bin'), 'trashed'], [c('keep'), 'kept'], [c('move'), 'moved'], [c('add'), 'explained']].filter(x => x[0]).map(x => x.join(' ')).join(', ');
  const d = h(`<div class="done"><h2>${!s.left ? 'Every old note is checked' : !left ? esc(name(scope)) + ' is clear' : 'Round done'}</h2>${tally ? `<p>${tally}</p>` : ''}<div class="lvl"><b>Level ${s.lvl}</b><progress max="${START}" value="${s.done}"></progress><span>${s.done} of ${START} checked</span></div><p>${[s.next ? count(s.next, 'more note') + ' to level ' + (s.lvl + 1) : '', count(s.today, 'note') + ' today', s.run > 1 ? s.run + ' days in a row' : ''].filter(Boolean).join('. ')}.</p></div>`);
  if (s.left) d.append(btn(left ? 'Another ' + Math.min(ROUND, left) : 'Keep going', () => { if (!left) scope = ''; did = []; gpast = []; deal(); })); d.append(btn(s.left ? 'Done for now' : 'Back to notes', () => tidyShut(), s.left ? 'quiet' : '')); gdeck.prepend(d); if (did.length) party();
}
function party() {
  if (calm.matches) return; const r = gdeck.getBoundingClientRect();
  for (let i = 0; i < 26; i++) { const b = el('i', { className: 'bit c' + i % 16 }), a = Math.random() * 6.3, f = 90 + Math.random() * 170; b.style.left = r.left - G.getBoundingClientRect().left + r.width / 2 + 'px'; b.style.top = r.top + r.height / 3 + 'px'; G.append(b); b.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${Math.cos(a) * f}px,${Math.sin(a) * f - 60}px) rotate(${f * 2}deg)`, opacity: 1, offset: .5, easing: 'ease-in' }, { transform: `translate(${Math.cos(a) * f * 1.2}px,${Math.sin(a) * f + 200}px) rotate(${f * 5}deg)`, opacity: 0 }], { duration: 1100 + Math.random() * 500, easing: 'cubic-bezier(.1,.8,.3,1)' }).onfinish = () => b.remove(); }
}
$('#tBack').innerHTML = I('back') + 'Notes'; $('#tBin').innerHTML = I('trash') + 'Trash'; $('#tKeep').innerHTML = I('check') + 'Keep'; $('#tMove').innerHTML = I('folder') + 'Move'; $('#tAdd').innerHTML = I('pen') + 'Add details';
$('#tBack').onclick = () => tidyShut(); $('#tUndo').onclick = () => { gpast.pop()?.(); deal(true); }; $('#tBin').onclick = () => settle('bin'); $('#tKeep').onclick = () => settle('keep'); $('#tLater').onclick = later; $('#tAdd').onclick = explain;
$('#tBest').onclick = e => settle('move', { dir: e.currentTarget.dataset.f }); $('#tMove').onclick = () => { if (!gtop) return; const n = gtop.n; pick('Move to', n.dir, d => { if (gtop?.n === n) settle(d === n.dir ? 'keep' : 'move', { dir: d }); }); };
box.addEventListener('click', e => { if (e.target.closest('.tidy')) tidyOpen(); });
/* ---------- end of the clean-up game ---------- */

/* ---------- notes with tables or code, and Claude's notes, are shown laid out ---------- */
const TICK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?=\s|$))/gm;
function paint(b, n) {
  let t = body(n); const hd = t.match(/^\s*# (.+)\r?\n?/); if (hd && hd[1].trim() === show(n)) t = t.replace(hd[0], '');
  b.innerHTML = DOMPurify.sanitize(marked.parse(t, { gfm: true, breaks: true }), { FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'iframe', 'img', 'svg', 'audio', 'video'], FORBID_ATTR: ['style', 'id', 'class', 'name'] });
  const ticks = [...b.querySelectorAll('input')], can = ticks.length === (n.text.match(TICK) || []).length;
  ticks.forEach((i, x) => { if (i.type !== 'checkbox') return i.remove(); i.disabled = !can; i.setAttribute('aria-label', plain(i.parentElement.textContent).slice(0, 80) || 'Item'); i.onchange = () => { let c = 0; change(n, { text: touchDate(n.text.replace(TICK, (m, a, v, z) => c++ === x ? a + (i.checked ? 'x' : ' ') + z : m)) }).then(() => { refresh(); soon(1500); }, lost); }; });
  b.querySelectorAll('a').forEach(a => { if (/^https?:\/\//.test(a.getAttribute('href') || '')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } else a.removeAttribute('href'); });
  b.querySelectorAll('table').forEach(x => { const w = el('div', { className: 'tb' }); x.replaceWith(w); w.append(x); });
  const w = document.createTreeWalker(b, 4), ns = []; while (w.nextNode()) if (!w.currentNode.parentElement.closest('code')) ns.push(w.currentNode);
  for (const x of ns) {
    const s = x.data.split(/(!?\[\[[^\]]+\]\])/); if (s.length < 2) continue;
    x.replaceWith(...s.map(p => {
      const k = p.match(/^(!?)\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/); if (!k) return p;
      const name = k[2].split('#')[0].split('/').pop().trim();
      if (k[1]) { const g = el('span', { className: 'media', textContent: name }); media(g, name); return g; }
      return btn(k[3] || k[2], () => { const f = live().find(n => base(n) === name) || live().find(n => base(n).toLowerCase() === name.toLowerCase()); f ? visit(f) : toast('There\u2019s no note called ' + name + ' yet.'); }, 'wl');
    }));
  }
}
const isPic = m => /^image\/(png|jpe?g|gif|webp)$/.test(m);
async function media(g, name) {
  let r = await get('media', name).catch(() => null);
  const f = files.find(x => x.name === name), paintIt = () => {
    const u = URL.createObjectURL(r.blob); const m = r.blob.type;
    g.replaceChildren(isPic(m) ? el('img', { src: u, alt: name }) : /^audio|mp4$/.test(m) ? el('span', {}, name, el('audio', { controls: true, src: u })) : el('a', { href: u, target: '_blank', textContent: 'Open ' + name }));
  };
  if (r) return paintIt();
  if (!f) return g.textContent = name + ' (not on this device yet)';
  const pull = async () => { g.textContent = 'Loading ' + name + '\u2026'; try { r = await fetchMedia(f); if (g.isConnected) paintIt(); } catch { g.replaceChildren(btn('Load ' + name, pull)); if (!navigator.onLine) g.append(' You\u2019re offline.'); } };
  isPic(f.mime) && navigator.onLine ? pull() : g.replaceChildren(btn('Load ' + name + (f.size > 1e5 ? ' (' + (f.size / 1e6).toFixed(1) + ' MB)' : ''), pull));
}
const unb64 = (s, type) => new Blob([Uint8Array.from(atob(s), c => c.charCodeAt(0))], { type });
async function fetchMedia(f) { const r = await api('media', { id: f.id }); if (!r.b64) throw Error('gone'); const m = { name: f.name, id: f.id, h: f.h, blob: unb64(r.b64, f.mime) }; await put('media', m); return m; }

/** A name no other note uses, so links stay unambiguous. */
function free(b, n) { const taken = new Set(live().filter(x => x !== n).map(x => base(x).toLowerCase())); let t = b; for (let i = 2; taken.has(t.toLowerCase()); i++) t = b + ' ' + i; return t; }
/** Renaming a note updates the links that point to it, as Obsidian does. */
async function relink(a, b) {
  const re = new RegExp('(\\[\\[(?:[^\\]|#]*/)?)' + a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[\\]|#])', 'g');
  for (const n of live()) { if (ed?.n === n && ed.touched) continue; const t = n.text.replace(re, (_, p) => p + b); if (t !== n.text) { await change(n, { text: t }); if (cur === n) open(n, { keep: true }); } }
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
function status(t) { // shown beside the list's title and under the folders
  const w = [...notes.values()].filter(n => n.dirty).length;
  const s = t || (!conf ? 'Not connected' : problem === 'key' ? 'Key not accepted' : (!navigator.onLine ? 'Offline' : problem ? 'Not synced' : last ? 'Synced ' + new Date(last).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : 'Not synced yet') + (w ? ', ' + w + ' waiting' : ''));
  $('#sync').textContent = s; said = { text: s, bad: !!(!conf || problem || !navigator.onLine) }; const b = $('#sync2'); if (b) { b.textContent = s; b.className = said.bad ? 'bad' : ''; }
}
async function sync() {
  if (!conf) return status(); if (syncing) { again = true; return; }
  if (!navigator.onLine) return status();
  syncing = true; again = false; wait = 800; status('Syncing\u2026');
  try { await push(); await pull(); last = Date.now(); problem = ''; await put('kv', last, 'last'); }
  catch (e) { problem = e?.key ? 'key' : e?.say || (e?.off ? 'Couldn\u2019t reach Google Drive.' : String(e?.message || e)); }
  syncing = false; status(); refresh();
  if (again) soon(wait); else if (!problem) pics();
}
async function push() {
  for (const m of (await all('media')).filter(x => x.dirty)) { const r = await api('upload', { uid: m.uid, name: m.name, mime: m.blob.type || 'image/jpeg', dir: PICS, b64: await b64(m.blob) }); await put('media', { name: m.name, blob: m.blob, id: r.file.id, h: r.file.h }); }
  for (const n of [...notes.values()].filter(n => n.dirty)) {
    if (ed?.n === n) { if (Date.now() - ed.at < 2500) { wait = Math.max(wait, 3000); again = true; continue; } await ed.flush(); }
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
      if (ed?.n === n) await ed.flush();
      const copy = fresh({ name: free(base(n) + ' (my copy)') + '.md', dir: n.dir, text: n.text, dirty: true, rev: 1, edited: true });
      await put('notes', copy); notes.set(copy.k, copy);
      Object.assign(n, r.file, { text: r.text, dirty: false, edited: false, err: '' }); await put('notes', n);
      if (cur === n) open(ed?.touched ? copy : n); again = true; toast('\u201c' + show(n) + '\u201d also changed somewhere else. Both versions were kept.'); continue;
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
    else if (!n.dirty && !held(n)) { if (n.at && Date.now() - n.at < 3e5 && f.m < n.m) continue; if (n.h !== f.h) want.push(f.id); else if (n.name !== f.name || n.dir !== f.dir || n.m !== f.m) { Object.assign(n, { name: f.name, dir: f.dir, m: f.m }); await put('notes', n); } }
  }
  for (const n of byId.values()) if (!n.dirty && !held(n) && !(n.at && Date.now() - n.at < 3e5)) { notes.delete(n.k); await del('notes', n.k); if (cur === n) closed(); }
  for (let i = 0; i < want.length; i += 40) {
    if (want.length > 40) status('Copying notes ' + i + ' of ' + want.length);
    const got = await api('read', { ids: want.slice(i, i + 40) });
    for (const f of got.files) {
      const n = [...notes.values()].find(x => x.id === f.id); if (n && (n.dirty || held(n))) continue;
      const x = Object.assign(n || fresh(), { id: f.id, name: f.name, dir: f.dir, text: f.text, h: f.h, m: f.m, edited: n?.edited || false, err: '' });
      await put('notes', x); notes.set(x.k, x); if (cur === x) open(x, { keep: true });
    }
    refresh();
  }
  nameFolders(true); brain = null;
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
  dropKeys(); const d = $('#set'), err = el('p', { className: 'err', role: 'alert' }), close = btn('Close', () => d.close());
  if (!conf || problem === 'key') {
    const a = el('input', { id: 'c-code', value: code, autocomplete: 'off', placeholder: 'Connection code, or the script link' }), k = el('input', { id: 'c-key', type: 'password', autocomplete: 'off', placeholder: 'Key (only with the script link)' }), go = el('button', { type: 'submit', className: 'go', textContent: 'Connect' });
    a.setAttribute('aria-label', 'Connection code or script link'); k.setAttribute('aria-label', 'Key');
    d.replaceChildren(el('form', { id: 'c-form', onsubmit: async e => {
      e.preventDefault(); const c = decode(a.value) || (good(a.value.trim(), k.value.trim()) ? { url: a.value.trim(), key: k.value.trim() } : null);
      if (!c) return err.textContent = 'That code doesn\u2019t look right. Copy it again.';
      const was = conf; go.disabled = true; go.textContent = 'Connecting\u2026'; conf = { ...was, ...c };
      try { await api('read', { ids: [] }); await put('kv', conf, 'conf'); problem = ''; navigator.storage?.persist?.(); d.close(); refresh(); sync(); }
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
  const d = $('#set'), ios = /iPhone|iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform);
  if (!ios || navigator.standalone) return settings(code);
  d.replaceChildren(el('h2', { textContent: 'Put it on your Home Screen' }), el('ol', {}, el('li', {}, btn('Copy the code', e => navigator.clipboard.writeText(code).then(() => e.target.textContent = 'Copied', () => toast('Couldn\u2019t copy.')), 'go')), el('li', { textContent: 'Tap Share, then Add to Home Screen.' }), el('li', { textContent: 'Open Notes from your Home Screen and paste the code.' })), el('div', { className: 'bar' }, btn('Use it in this browser instead', () => { d.close(); settings(code); })));
  d.showModal();
}

/* ---------- buttons and keys ---------- */
$('#ffind').innerHTML = I('search') + '<span>Search</span>'; $('#lfind').innerHTML = I('search') + '<input id="q" type="search" enterkeyhint="search" placeholder="Search" aria-label="Search notes" autocomplete="off"><button id="qx" type="button" aria-label="Clear search" hidden>' + I('x') + '</button>';
$('#toF').innerHTML = I('back') + 'Folders'; $('#toL').innerHTML = I('back'); $('#more').innerHTML = I('more'); $('#sBack').innerHTML = I('back') + 'Notes'; $('#sSkip').innerHTML = I('skip') + 'Skip'; $('#sBin').innerHTML = I('trash') + 'Delete';
$('#nbar').innerHTML = `<div class="fmt" role="toolbar" aria-label="Formatting">${[['c', 'tasks', 'Checklist'], ['b', 'dots', 'Bullets'], ['h', 'head', 'Heading'], ['bold', 'bold', 'Bold'], ['italic', 'ital', 'Italic'], ['underline', 'under', 'Underline'], ['photo', 'photo', 'Add a photo'], ['link', 'link', 'Link a note']].map(([k, i, t]) => `<button type="button" data-x="${k}" aria-label="${t}" title="${t}">${I(i)}</button>`).join('')}</div><button class="edit" type="button" hidden>${I('pen')}Edit</button>`;
$$('.new').forEach(b => { b.innerHTML = I('pen'); b.onclick = create; });
$('#nbar').addEventListener('pointerdown', e => { if (e.target.closest('[data-x]')) e.preventDefault(); }); /* formatting must not steal the cursor */
$('#nbar').addEventListener('mousedown', e => { if (e.target.closest('[data-x]')) e.preventDefault(); });
$('#nbar').addEventListener('click', e => { if (e.target.closest('.edit')) { const n = cur; if (n) { open(n, { edit: true }); caretEnd(ed.e); } return; } const x = e.target.closest('[data-x]')?.dataset.x; if (!x || !ed) return; if (x === 'photo' || x === 'link') { spot = line(ed.e); x === 'photo' ? $('#photo').click() : linkNote(); } else fmt(x); });
$('#toF').onclick = () => nav(0); $('#toL').onclick = () => nav(1);
$('#more').onclick = e => cur && menu(e.currentTarget.getBoundingClientRect(), actions(cur));
const show_ = id => { sortShut(); tidyShut(); at = id; q = $('#q').value = ''; $('#qx').hidden = true; shown = PAGE; folders(); list(); box.scrollTop = 0; nav(wide() ? depth : 1); };
$('#fbox').onclick = e => { const b = e.target.closest('[data-f]'); if (b) show_(b.dataset.f); };
$('#ffind').onclick = () => { show_('all'); $('#q').focus({ preventScroll: true }); };
let qt; $('#q').oninput = e => { q = e.target.value; $('#qx').hidden = !q; clearTimeout(qt); qt = setTimeout(() => { shown = PAGE; list(); box.scrollTop = 0; }, 90); };
$('#q').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('#qx').onclick = () => { clearTimeout(qt); q = $('#q').value = ''; $('#qx').hidden = true; shown = PAGE; list(); };
$('#side').onclick = e => { const b = e.target.closest('[data-side]'); if (b) flip(b.dataset.side); };
$('#sync').onclick = () => settings(); $('#lbox').addEventListener('click', e => { if (e.target.closest('#sync2')) settings(); });
document.addEventListener('selectionchange', () => { if (document.documentElement.classList.contains('kb')) keepCaret(); });
addEventListener('keydown', e => {
  if ($('#set').open || $('.layer')) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); ed?.flush().then(() => soon(0), lost); return; }
  if (!G.hidden) { if (e.key === 'Escape') tidyShut(); if (e.key === 'ArrowRight') settle('keep'); if (e.key === 'ArrowLeft') settle('bin'); if (e.key === 'ArrowDown') later(); if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && gpast.length) { e.preventDefault(); $('#tUndo').click(); } return; }
  if (!S.hidden) { if (e.key === 'Escape') sortShut(); if (e.key === 'ArrowRight' && top_?.g) file(top_.g); if (e.key === 'ArrowLeft') skip(); if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && past.length) { e.preventDefault(); $('#sUndo').click(); } return; }
  if (e.key === 'Escape') { if (q) $('#qx').click(); else if (typing()) document.activeElement.blur(); else if (!wide() && depth) nav(depth - 1); return; }
  if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); if (!wide()) nav(1); $('#q').focus(); } if (e.key === 'n') { e.preventDefault(); create(); }
});

/* ---------- start ---------- */
(async () => {
  const code = location.hash.length > 20 ? location.hash.slice(1) : ''; if (code) history.replaceState(null, '', location.pathname);
  nav(1); pos.jump(1); fit();
  try { db = await openDb(); } catch { box.innerHTML = '<p class="none">This browser won’t let the app keep notes. Turn off private browsing and reload.</p>'; $$('.new').forEach(b => b.disabled = true); return; }
  notes = new Map((await all('notes')).map(n => [n.k, n])); conf = await get('kv', 'conf') || null; files = await get('kv', 'files') || []; last = await get('kv', 'last') || 0; tint = await get('kv', 'tint') || {}; tlog = await get('kv', 'tidy') || tlog; nameFolders(notes.size > 0);
  addEventListener('online', () => sync()); addEventListener('offline', () => status());
  document.addEventListener('visibilitychange', () => { if (document.hidden) ed?.flush().catch(() => { }); else soon(300); });
  addEventListener('pagehide', () => ed?.flush().catch(() => { }));
  setInterval(() => { if (!document.hidden) sync(); }, 120000);
  refresh(); status(); document.body.dataset.ready = '1';
  if (!conf) code ? scanned(code) : settings(); else sync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();

}
