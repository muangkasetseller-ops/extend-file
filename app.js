import * as pdfjsLib from './lib/pdf.min.mjs';
import { parsePage, carrierFromFilename, CARRIERS } from './parser.js?v=6';

pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.mjs';
const { PDFDocument } = window.PDFLib;

const $ = s => document.querySelector(s);
const UNKNOWN = 'ไม่ทราบขนส่ง';
const MULTI = 'หลายรายการ (ใบเดียวมีหลายสินค้า)';
const NOTFOUND = '⚠ อ่านชื่อสินค้าไม่ได้ (ตรวจเอง)';

// สีประจำขนส่ง
const CARRIER_STYLE = {
  'Flash': ['#eab308', '#fefce8', 'FL'], 'SPX': ['#f97316', '#fff7ed', 'SPX'], 'BEST': ['#dc2626', '#fef2f2', 'BE'],
  'J&T': ['#e11d48', '#fff1f2', 'J&T'], 'Kerry (KEX)': ['#ea580c', '#fff7ed', 'KEX'], 'ไปรษณีย์ไทย': ['#be123c', '#fff1f2', 'TP'],
  'Ninja Van': ['#b91c1c', '#fef2f2', 'NV'], 'DHL': ['#ca8a04', '#fefce8', 'DHL'], 'Lazada (LEX)': ['#2563eb', '#eff6ff', 'LEX'],
  'Shopee Xpress': ['#f97316', '#fff7ed', 'SX'], 'Nim Express': ['#7c3aed', '#f5f3ff', 'NIM'], 'SCG': ['#0891b2', '#ecfeff', 'SCG'],
};
const carrierStyle = c => CARRIER_STYLE[c] || ['#64748b', '#f1f5f9', '?'];

const state = { files: [], groups: [], nextId: 1, tab: 'all', q: '' };
const srcCache = new Map(); // fileId -> PDFDocument (pdf-lib)

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// จำตัวเลือกที่ผู้ใช้ตั้งไว้
const OPTS = ['optPlatform', 'optSmall', 'optMulti', 'optSortQty'];
OPTS.forEach(id => { const v = store.get('opt:' + id); if (v !== null) $('#' + id).checked = v === '1'; });
{ const v = store.get('opt:optSmallN'); if (v) $('#optSmallN').value = v; }

// ---------------- อ่านไฟล์ ----------------
const drop = $('#drop'), input = $('#file');
drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') input.click(); });
input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => addFiles([...e.dataTransfer.files]));
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { if (!drop.contains(e.target)) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });

let queue = Promise.resolve();
function addFiles(list) {
  const pdfs = list.filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!pdfs.length) { alert('กรุณาเลือกไฟล์ PDF'); return; }
  queue = queue.then(() => readAll(pdfs));
}

async function readAll(list) {
  const prog = $('#prog'), bar = prog.firstElementChild, txt = $('#progText');
  prog.classList.remove('hidden');
  for (const [k, f] of list.entries()) {
    if (state.files.some(x => x.name === f.name && x.size === f.size)) { txt.textContent = `ข้ามไฟล์ซ้ำ: ${f.name}`; continue; }
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const doc = await pdfjsLib.getDocument({ data: bytes.slice(), disableFontFace: true, isEvalSupported: false }).promise;
      const pages = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const r = await parsePage(page);
        delete r.text;
        pages.push(r);
        page.cleanup();
        if (p % 3 === 0 || p === doc.numPages) {
          bar.style.width = `${Math.round(((k + p / doc.numPages) / list.length) * 100)}%`;
          txt.textContent = `กำลังอ่าน ${f.name} — หน้า ${p}/${doc.numPages}`;
          await new Promise(r => setTimeout(r));
        }
      }
      await doc.destroy();
      addParsed(f, bytes, pages);
    } catch (err) {
      console.error(err);
      alert(`อ่านไฟล์ ${f.name} ไม่ได้: ${err.message || err}`);
    }
  }
  bar.style.width = '100%';
  txt.textContent = `✓ อ่านเสร็จแล้ว ${state.files.length} ไฟล์ · ${state.files.reduce((a, f) => a + f.pages.length, 0)} หน้า`;
  setTimeout(() => prog.classList.add('hidden'), 600);
}

function mostCommon(arr) {
  const m = new Map(); arr.filter(Boolean).forEach(v => m.set(v, (m.get(v) || 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

function addParsed(f, bytes, pages) {
  const platform = mostCommon(pages.map(p => p.platform)) || 'อื่นๆ';
  const detected = carrierFromFilename(f.name) || mostCommon(pages.map(p => p.carrier));
  const remembered = store.get('carrier:' + platform);
  state.files.push({
    id: state.nextId++, name: f.name, size: f.size, bytes, pages, platform,
    detected, carrier: detected || remembered || UNKNOWN,
  });
  render();
}

// ---------------- แยกกอง ----------------
function buildGroups() {
  const byPlatform = $('#optPlatform').checked;
  const multiTogether = $('#optMulti').checked;
  const mergeSmall = $('#optSmall').checked;
  const smallN = Math.max(2, parseInt($('#optSmallN').value, 10) || 8);
  const map = new Map();
  for (const f of state.files) {
    let last = null;
    f.pages.forEach((pg, i) => {
      if (pg.continuation && last) { last.pageIdx.push(i); return; } // หน้าล้นต่อท้ายใบก่อนหน้า
      const entry = { file: f, pageIdx: [i], products: pg.products, qty: pg.products.reduce((a, p) => a + (p.qty || 0), 0) };
      entry.name = pg.products.map(p => p.title).join(' + ');
      last = entry;
      let title;
      if (!pg.products.length) title = NOTFOUND;
      else if (pg.products.length > 1 && multiTogether) title = MULTI;
      else title = entry.name;
      const plat = byPlatform ? f.platform : '';
      const key = [plat, f.carrier, title].join('\u0001');
      if (!map.has(key)) map.set(key, { platform: plat, carrier: f.carrier, title, entries: [], kind: title === NOTFOUND ? 'warn' : title === MULTI ? 'multi' : 'normal' });
      map.get(key).entries.push(entry);
    });
  }
  let groups = [...map.values()];

  // รวมกองเล็ก (น้อยกว่า N ใบ) ของขนส่งเดียวกันเป็นกองเดียว
  if (mergeSmall) {
    const keep = [], small = new Map();
    for (const g of groups) {
      if (g.kind !== 'warn' && g.entries.length < smallN) {
        const k = g.platform + '\u0001' + g.carrier;
        if (!small.has(k)) small.set(k, []);
        small.get(k).push(g);
      } else keep.push(g);
    }
    for (const parts of small.values()) {
      if (parts.length === 1) { keep.push(parts[0]); continue; } // กองเล็กแค่กองเดียว ไม่ต้องรวม
      parts.sort((a, b) => a.title.localeCompare(b.title, 'th'));
      keep.push({
        platform: parts[0].platform, carrier: parts[0].carrier, kind: 'merged', limit: smallN,
        title: `รวมสินค้าที่น้อยกว่า ${smallN} ใบ (${parts.length} ชนิด)`,
        parts: parts.map(p => ({ title: p.title, n: p.entries.length })),
        entries: parts.flatMap(p => sortEntries(p.entries)),
      });
    }
    groups = keep;
  }

  const rank = { normal: 0, multi: 1, merged: 2, warn: 3 };
  const carrierTotal = new Map();
  groups.forEach(g => { const k = g.platform + '\u0001' + g.carrier; carrierTotal.set(k, (carrierTotal.get(k) || 0) + g.entries.length); });
  groups.sort((a, b) =>
    (a.platform || '').localeCompare(b.platform || '', 'th') ||
    (carrierTotal.get(b.platform + '\u0001' + b.carrier) - carrierTotal.get(a.platform + '\u0001' + a.carrier)) ||
    a.carrier.localeCompare(b.carrier, 'th') ||
    rank[a.kind] - rank[b.kind] ||
    b.entries.length - a.entries.length ||
    a.title.localeCompare(b.title, 'th'));
  groups.forEach((g, i) => {
    if (g.kind !== 'merged') g.entries = sortEntries(g.entries);
    g.no = i + 1;
    g.qty = g.entries.reduce((a, e) => a + e.qty, 0);
    g.pages = g.entries.reduce((a, e) => a + e.pageIdx.length, 0);
  });
  return groups;
}
function sortEntries(entries) {
  return $('#optSortQty').checked ? [...entries].sort((a, b) => b.qty - a.qty) : entries;
}

// ---------------- แสดงผล ----------------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => n.toLocaleString('th-TH');

function render() {
  const has = state.files.length > 0;
  ['#filesCard', '#resultCard'].forEach(s => $(s).classList.toggle('hidden', !has));
  $('#drop').classList.toggle('compact', has);
  document.querySelector('main').classList.toggle('nofiles', !has);
  $('#step1').classList.toggle('done', has);
  $('#pickText').textContent = has ? 'เพิ่มไฟล์อีก' : 'เลือกไฟล์ PDF';

  // ไฟล์
  const opts = c => CARRIERS.map(x => `<option ${x === c ? 'selected' : ''}>${esc(x)}</option>`).join('');
  $('#fileRows').innerHTML = state.files.map(f => `
    <div class="file">
      <div class="info"><div class="nm" title="${esc(f.name)}">${esc(f.name)}</div>
        <div class="meta">${esc(f.platform)} · ${fmt(f.pages.length)} หน้า</div></div>
      <label>ขนส่ง <select data-file="${f.id}" class="${f.carrier === UNKNOWN ? 'unknown' : ''}">${opts(f.carrier)}</select></label>
      <button class="link" data-remove="${f.id}" title="เอาไฟล์นี้ออก" aria-label="เอาไฟล์ออก">✕</button>
    </div>`).join('');
  const unknown = state.files.some(f => f.carrier === UNKNOWN);
  $('#unknownNotice').classList.toggle('hidden', !unknown);
  $('#filesCard').classList.toggle('done', !unknown);

  // กอง
  state.groups = buildGroups();
  const groups = state.groups;
  $('#sPages').textContent = fmt(groups.reduce((a, g) => a + g.pages, 0));
  $('#sStacks').textContent = fmt(groups.length);
  $('#sQty').textContent = fmt(groups.reduce((a, g) => a + g.qty, 0));

  const blocks = [];
  for (const g of groups) {
    const key = g.platform + '\u0001' + g.carrier;
    let b = blocks[blocks.length - 1];
    if (!b || b.key !== key) { b = { key, platform: g.platform, carrier: g.carrier, groups: [] }; blocks.push(b); }
    b.groups.push(g);
  }
  if (state.tab !== 'all' && !blocks.some(b => b.key === state.tab)) state.tab = 'all';

  // แท็บขนส่ง
  const tab = (key, label, abbr, c, sub) => `<button class="tab ${state.tab === key ? 'on' : ''}" data-tab="${esc(key)}" style="--c:${c}">
    <span class="dot">${esc(abbr)}</span><span><b>${label}</b><span>${sub}</span></span></button>`;
  const total = groups.reduce((a, g) => a + g.pages, 0);
  $('#tabs').innerHTML = tab('all', 'ทั้งหมด', 'ALL', '#0f172a', `${groups.length} กอง · ${fmt(total)} ใบ`) +
    blocks.map(b => {
      const [c, , abbr] = carrierStyle(b.carrier);
      const n = b.groups.reduce((a, g) => a + g.pages, 0);
      return tab(b.key, esc((b.platform ? b.platform + ' ' : '') + b.carrier), abbr, c, `${b.groups.length} กอง · ${fmt(n)} ใบ`);
    }).join('');

  // รายการกอง
  const q = state.q.trim().toLowerCase();
  const html = blocks.filter(b => state.tab === 'all' || b.key === state.tab).map(b => {
    const [c, soft, abbr] = carrierStyle(b.carrier);
    const shown = b.groups.filter(g => !q || g.title.toLowerCase().includes(q) || (g.parts || []).some(p => p.title.toLowerCase().includes(q)));
    if (!shown.length) return '';
    const n = b.groups.reduce((a, g) => a + g.pages, 0);
    return `<section class="carrier" style="--c:${c};--c-soft:${soft}">
      <div class="c-head">
        <div class="dot">${esc(abbr)}</div>
        <div><div class="c-title">${esc((b.platform ? b.platform + ' · ' : '') + b.carrier)}</div>
          <div class="c-meta">${b.groups.length} กอง · ${fmt(n)} ใบ</div></div>
        <span class="spacer"></span>
        <button data-carrier="${esc(b.key)}" title="PDF ไฟล์เดียวของขนส่งนี้ เรียงตามกอง">⬇ ทั้งขนส่ง</button>
      </div>
      ${shown.map(stackHtml).join('')}
    </section>`;
  }).join('');
  $('#groups').innerHTML = html || `<div class="empty">ไม่พบสินค้าที่ค้นหา</div>`;
}

function stackHtml(g) {
  const tag = { merged: '<span class="tag merged">รวมกองเล็ก</span>', multi: '<span class="tag multi">หลายสินค้า</span>', warn: '<span class="tag warn">ตรวจเอง</span>' }[g.kind] || '';
  const title = g.kind === 'merged' ? `สินค้าที่มีน้อยกว่า ${g.limit} ใบ (${g.parts.length} ชนิด)` : g.title;
  let detail;
  if (g.kind === 'merged') {
    detail = `<div class="q">${g.parts.map(p => `<span>${esc(p.title)} — <b>${p.n} ใบ</b></span>`).join('')}</div>`;
  } else if (g.kind === 'normal') {
    const qtyMap = new Map();
    g.entries.forEach(e => qtyMap.set(e.qty, (qtyMap.get(e.qty) || 0) + 1));
    detail = `<div class="q">${[...qtyMap.entries()].sort((a, b) => b[0] - a[0]).map(([q, n]) => `<span>สั่ง ${q} ชิ้น: <b>${n} ใบ</b></span>`).join('')}</div>`;
  } else {
    detail = `<ul>${g.entries.map(e => `<li>${esc(e.products.map(p => `${p.title} ×${p.qty}`).join(', ') || e.file.name + ' หน้า ' + (e.pageIdx[0] + 1))}</li>`).join('')}</ul>`;
  }
  const cls = ({ merged: 'merged', multi: 'multi', warn: 'warnrow' }[g.kind] || '') + (g.kind === 'normal' && g.pages >= 10 ? ' big' : '');
  return `<div class="stack ${cls}">
    <div class="no" title="กองที่ ${g.no}">${g.no}</div>
    <div><div class="t">${esc(title)}${tag}${g.kind === 'normal' && g.pages >= 10 ? '<span class="tag hot">กองใหญ่</span>' : ''}</div>
      <details><summary>รายละเอียด</summary><div class="det">${detail}</div></details></div>
    <div class="count"><b>${fmt(g.pages)}</b><span>ใบ</span><small>${fmt(g.qty)} ชิ้น</small></div>
    <button class="dl" data-group="${g.no}">⬇ PDF</button>
  </div>`;
}


// ---------------- เหตุการณ์ ----------------
$('#fileRows').addEventListener('change', e => {
  const id = +e.target.dataset.file; if (!id) return;
  const f = state.files.find(x => x.id === id);
  f.carrier = e.target.value;
  if (!f.detected) {
    store.set('carrier:' + f.platform, f.carrier);
    state.files.forEach(x => { if (!x.detected && x.platform === f.platform && x.carrier === UNKNOWN) x.carrier = f.carrier; });
  }
  render();
});
$('#fileRows').addEventListener('click', e => {
  const b = e.target.closest('[data-remove]'); if (!b) return;
  const id = +b.dataset.remove;
  state.files = state.files.filter(x => x.id !== id); srcCache.delete(id); render();
});
$('#clearBtn').addEventListener('click', () => { state.files = []; srcCache.clear(); render(); });
OPTS.forEach(id => $('#' + id).addEventListener('change', e => { store.set('opt:' + id, e.target.checked ? '1' : '0'); render(); }));
$('#optSmallN').addEventListener('focus', e => e.target.select());
$('#optSmallN').addEventListener('input', e => {
  store.set('opt:optSmallN', e.target.value);
  if (!$('#optSmall').checked) { $('#optSmall').checked = true; store.set('opt:optSmall', '1'); }
  render();
});

$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]'); if (!b) return;
  state.tab = b.dataset.tab; render();
});
$('#q').addEventListener('input', e => { state.q = e.target.value; render(); });

$('#groups').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.group) {
    const g = state.groups.find(x => x.no === +b.dataset.group);
    await busy(b, async () => download(await buildPdf(g.entries), groupFileName(g)));
  } else if (b.dataset.carrier !== undefined) {
    const [plat, carrier] = b.dataset.carrier.split('\u0001');
    const gs = state.groups.filter(g => g.platform === plat && g.carrier === carrier);
    await busy(b, async () => download(await buildPdf(gs.flatMap(g => g.entries)), safe(`${prefix({ platform: plat, carrier })} - ทั้งหมด เรียงตามกอง (${gs.reduce((a, g) => a + g.pages, 0)} ใบ)`) + '.pdf'));
  }
});

$('#oneBtn').addEventListener('click', e => busy(e.currentTarget, async () =>
  download(await buildPdf(state.groups.flatMap(g => g.entries)), `ใบปะหน้า-เรียงตามกอง-${today()}.pdf`)));

$('#zipBtn').addEventListener('click', e => busy(e.currentTarget, async () => {
  const zip = new JSZip();
  for (const g of state.groups) {
    $('#busy').textContent = `กำลังสร้างกอง ${g.no}/${state.groups.length}…`;
    zip.file(`${safe(prefix(g))}/${groupFileName(g)}`, await buildPdf(g.entries));
  }
  $('#busy').textContent = 'กำลังบีบอัดไฟล์ ZIP…';
  download(await zip.generateAsync({ type: 'blob' }), `แยกกอง-${today()}.zip`);
}));

$('#csvBtn').addEventListener('click', () => {
  const byPlat = $('#optPlatform').checked;
  const rows = [['กอง', ...(byPlat ? ['แพลตฟอร์ม'] : []), 'ขนส่ง', 'ชื่อสินค้า', 'จำนวนใบ', 'จำนวนชิ้นรวม']];
  state.groups.forEach(g => rows.push([g.no, ...(byPlat ? [g.platform] : []), g.carrier, g.title, g.pages, g.qty]));
  const tot = new Map();
  state.groups.forEach(g => g.entries.forEach(e => e.products.forEach(p => {
    const k = [byPlat ? g.platform : '', g.carrier, p.title].join('\u0001');
    tot.set(k, (tot.get(k) || 0) + (p.qty || 0));
  })));
  rows.push([], ['ยอดหยิบของรายสินค้า (รวมทุกใบ)'], [...(byPlat ? ['แพลตฟอร์ม'] : []), 'ขนส่ง', 'ชื่อสินค้า', 'จำนวนชิ้น']);
  [...tot.entries()].sort((a, b) => a[0].localeCompare(b[0], 'th')).forEach(([k, q]) => {
    const [pl, c, t] = k.split('\u0001'); rows.push([...(byPlat ? [pl] : []), c, t, q]);
  });
  const csv = '﻿' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `สรุปยอด-${today()}.csv`);
});


// ---------------- สร้าง PDF ----------------
async function getSrc(file) {
  if (!srcCache.has(file.id)) srcCache.set(file.id, await PDFDocument.load(file.bytes, { ignoreEncryption: true }));
  return srcCache.get(file.id);
}

async function buildPdf(entries) {
  const out = await PDFDocument.create();
  const flat = entries.flatMap(e => e.pageIdx.map(p => ({ file: e.file, p })));
  let i = 0;
  while (i < flat.length) {
    let j = i; while (j < flat.length && flat[j].file === flat[i].file) j++;
    const copied = await out.copyPages(await getSrc(flat[i].file), flat.slice(i, j).map(x => x.p));
    copied.forEach(pg => out.addPage(pg));
    i = j;
  }
  return out.save();
}

// ---------------- อื่นๆ ----------------
function safe(s) { return String(s).replace(/[\\/:*?"<>|#%&{}$!'@+`=]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110); }
function prefix(g) { return `${g.platform ? g.platform + ' ' : ''}${g.carrier}`; }
function groupFileName(g) {
  // ชื่อขนส่งนำหน้า เช่น "TikTok Flash - 01 SPKG วินซาซิน 100 กรัม (32 ใบ).pdf"
  let t = safe(g.title); if (t.length > 50) t = t.slice(0, 50).trim() + '…';
  return `${safe(prefix(g))} - ${String(g.no).padStart(2, '0')} ${t} (${g.pages} ใบ).pdf`;
}
function today() { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; }

function download(data, name) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: 'application/pdf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

async function busy(btn, fn) {
  const old = btn.innerHTML; btn.disabled = true; btn.textContent = 'กำลังสร้าง…';
  try { await fn(); } catch (err) { console.error(err); alert('เกิดข้อผิดพลาด: ' + (err.message || err)); }
  finally { btn.disabled = false; btn.innerHTML = old; $('#busy').textContent = ''; }
}
