import * as pdfjsLib from './lib/pdf.min.mjs';
import { parsePage, carrierFromFilename, CARRIERS } from './parser.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.mjs';
const { PDFDocument } = window.PDFLib;

const $ = s => document.querySelector(s);
const UNKNOWN = 'ไม่ทราบขนส่ง';
const MULTI = 'หลายรายการ (ใบเดียวมีหลายสินค้า)';
const NOTFOUND = '⚠ อ่านชื่อสินค้าไม่ได้ (ตรวจเอง)';

const state = { files: [], groups: [], nextId: 1 };
const srcCache = new Map(); // fileId -> PDFDocument (pdf-lib)

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// ---------------- อ่านไฟล์ ----------------
const drop = $('#drop'), input = $('#file');
drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') input.click(); });
input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => addFiles([...e.dataTransfer.files]));
// วางทั้งหน้าก็ได้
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
      const doc = await pdfjsLib.getDocument({
        data: bytes.slice(), disableFontFace: true, isEvalSupported: false,
      }).promise;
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
  txt.textContent = `อ่านเสร็จแล้ว ${state.files.length} ไฟล์ · ${state.files.reduce((a, f) => a + f.pages.length, 0)} หน้า`;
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
  const file = {
    id: state.nextId++, name: f.name, size: f.size, bytes, pages, platform,
    detected, carrier: detected || remembered || UNKNOWN,
  };
  state.files.push(file);
  render();
}

// ---------------- แยกกอง ----------------
function buildGroups() {
  const byPlatform = $('#optPlatform').checked;
  const multiTogether = $('#optMulti').checked;
  const map = new Map();
  for (const f of state.files) {
    let last = null;
    f.pages.forEach((pg, i) => {
      if (pg.continuation && last) { last.pageIdx.push(i); return; } // หน้าล้นต่อท้ายใบก่อนหน้า
      const entry = { file: f, pageIdx: [i], products: pg.products, qty: pg.products.reduce((a, p) => a + (p.qty || 0), 0) };
      last = entry;
      let title;
      if (!pg.products.length) title = NOTFOUND;
      else if (pg.products.length > 1 && multiTogether) title = MULTI;
      else title = pg.products.map(p => p.title).join(' + ');
      const plat = byPlatform ? f.platform : '';
      const key = [plat, f.carrier, title].join('\u0001');
      if (!map.has(key)) map.set(key, { platform: plat, carrier: f.carrier, title, entries: [] });
      map.get(key).entries.push(entry);
    });
  }
  const groups = [...map.values()];
  const special = t => (t === NOTFOUND ? 2 : t === MULTI ? 1 : 0);
  const carrierTotal = new Map();
  groups.forEach(g => { const k = g.platform + '\u0001' + g.carrier; carrierTotal.set(k, (carrierTotal.get(k) || 0) + g.entries.length); });
  groups.sort((a, b) =>
    (a.platform || '').localeCompare(b.platform || '', 'th') ||
    (carrierTotal.get(b.platform + '\u0001' + b.carrier) - carrierTotal.get(a.platform + '\u0001' + a.carrier)) ||
    a.carrier.localeCompare(b.carrier, 'th') ||
    special(a.title) - special(b.title) ||
    b.entries.length - a.entries.length ||
    a.title.localeCompare(b.title, 'th'));
  if ($('#optSortQty').checked) groups.forEach(g => g.entries.sort((a, b) => b.qty - a.qty));
  groups.forEach((g, i) => {
    g.no = i + 1;
    g.qty = g.entries.reduce((a, e) => a + e.qty, 0);
    g.pages = g.entries.reduce((a, e) => a + e.pageIdx.length, 0);
  });
  return groups;
}

// ---------------- แสดงผล ----------------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function render() {
  const has = state.files.length > 0;
  ['#filesCard', '#optCard', '#resultCard'].forEach(s => $(s).classList.toggle('hidden', !has));
  // ตารางไฟล์
  const opts = c => CARRIERS.map(x => `<option ${x === c ? 'selected' : ''}>${esc(x)}</option>`).join('');
  $('#fileRows').innerHTML = state.files.map(f => `
    <tr>
      <td style="word-break:break-all">${esc(f.name)}</td>
      <td class="hide-sm">${esc(f.platform)}</td>
      <td class="num">${f.pages.length}</td>
      <td><select data-file="${f.id}" class="${f.carrier === UNKNOWN ? 'unknown' : ''}">${opts(f.carrier)}</select>
        ${f.detected ? '' : '<span class="pill warn">เลือกเอง</span>'}</td>
      <td><button data-remove="${f.id}" title="เอาไฟล์นี้ออก">✕</button></td>
    </tr>`).join('');
  $('#unknownNotice').classList.toggle('hidden', !state.files.some(f => f.carrier === UNKNOWN));

  // กอง
  state.groups = buildGroups();
  const groups = state.groups;
  const totalPages = groups.reduce((a, g) => a + g.pages, 0);
  $('#resultTitle').textContent = `ผลการแยกกอง · ${groups.length} กอง · ${totalPages} หน้า`;
  let html = '', lastHead = null;
  for (const g of groups) {
    const head = (g.platform ? g.platform + ' · ' : '') + g.carrier;
    if (head !== lastHead) {
      if (lastHead !== null) html += '</tbody></table></div>';
      const sameHead = groups.filter(x => x.platform === g.platform && x.carrier === g.carrier);
      const n = sameHead.reduce((a, x) => a + x.pages, 0);
      html += `<div class="carrier-block">
        <div class="carrier-head"><h3>${esc(head)}</h3><span class="muted">${sameHead.length} กอง · ${n} หน้า</span>
          <span class="spacer"></span>
          <button data-carrier="${esc(g.platform + '\u0001' + g.carrier)}">PDF ขนส่งนี้ (เรียงตามกอง)</button></div>
        <table><thead><tr><th style="width:44px">กอง</th><th>ชื่อสินค้า</th><th class="num">ใบ</th><th class="num hide-sm">ชิ้นรวม</th><th></th></tr></thead><tbody>`;
      lastHead = head;
    }
    const qtyMap = new Map();
    g.entries.forEach(e => qtyMap.set(e.qty, (qtyMap.get(e.qty) || 0) + 1));
    const pills = [...qtyMap.entries()].sort((a, b) => b[0] - a[0])
      .map(([q, n]) => `<span class="pill">${q} ชิ้น × ${n} ใบ</span>`).join('');
    const list = g.entries.map(e => {
      const pg = e.pageIdx.map(i => i + 1).join(',');
      const items = e.products.map(p => `${esc(p.title)} ×${p.qty}`).join(', ');
      return `<div>${esc(e.file.name)} หน้า ${pg}${g.title === MULTI || g.title === NOTFOUND ? ' — ' + (items || '-') : ''}</div>`;
    }).join('');
    html += `<tr>
      <td><span class="stack-no">${g.no}</span></td>
      <td><div class="title">${esc(g.title)}</div>
        <div>${pills}</div>
        <details><summary>ดูรายการหน้า</summary><div class="pages">${list}</div></details></td>
      <td class="num"><b>${g.pages}</b></td>
      <td class="num hide-sm">${g.qty}</td>
      <td class="num"><button data-group="${g.no}">⬇ PDF</button></td>
    </tr>`;
  }
  if (lastHead !== null) html += '</tbody></table></div>';
  $('#groups').innerHTML = html;
}

// ---------------- เหตุการณ์ ----------------
$('#fileRows').addEventListener('change', e => {
  const id = +e.target.dataset.file; if (!id) return;
  const f = state.files.find(x => x.id === id);
  f.carrier = e.target.value;
  if (!f.detected) {
    store.set('carrier:' + f.platform, f.carrier);
    // ไฟล์อื่นแพลตฟอร์มเดียวกันที่ยังไม่ได้เลือก ให้ใช้ค่าเดียวกัน
    state.files.forEach(x => { if (!x.detected && x.platform === f.platform && x.carrier === UNKNOWN) x.carrier = f.carrier; });
  }
  render();
});
$('#fileRows').addEventListener('click', e => {
  const id = +e.target.dataset.remove; if (!id) return;
  state.files = state.files.filter(x => x.id !== id); srcCache.delete(id); render();
});
$('#clearBtn').addEventListener('click', () => { state.files = []; srcCache.clear(); render(); });
['#optPlatform', '#optMulti', '#optSortQty'].forEach(s => $(s).addEventListener('change', render));

$('#groups').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.group) {
    const g = state.groups.find(x => x.no === +b.dataset.group);
    await busy(b, async () => download(await buildPdf(g.entries), groupFileName(g)));
  } else if (b.dataset.carrier !== undefined) {
    const [plat, carrier] = b.dataset.carrier.split('\u0001');
    const gs = state.groups.filter(g => g.platform === plat && g.carrier === carrier);
    await busy(b, async () => download(await buildPdf(gs.flatMap(g => g.entries)), safe(`${plat ? plat + ' ' : ''}${carrier} - เรียงตามกอง`) + '.pdf'));
  }
});

$('#oneBtn').addEventListener('click', e => busy(e.target, async () =>
  download(await buildPdf(state.groups.flatMap(g => g.entries)), `ใบปะหน้า-เรียงตามกอง-${today()}.pdf`)));

$('#zipBtn').addEventListener('click', e => busy(e.target, async () => {
  const zip = new JSZip();
  for (const g of state.groups) {
    $('#busy').textContent = `กำลังสร้างกอง ${g.no}/${state.groups.length}…`;
    const folder = safe((g.platform ? g.platform + ' ' : '') + g.carrier);
    zip.file(`${folder}/${groupFileName(g)}`, await buildPdf(g.entries));
  }
  $('#busy').textContent = 'กำลังบีบอัดไฟล์ ZIP…';
  const blob = await zip.generateAsync({ type: 'blob' });
  download(blob, `แยกกอง-${today()}.zip`);
}));

$('#csvBtn').addEventListener('click', () => {
  const byPlat = $('#optPlatform').checked;
  const rows = [['กอง', ...(byPlat ? ['แพลตฟอร์ม'] : []), 'ขนส่ง', 'ชื่อสินค้า', 'จำนวนใบ', 'จำนวนชิ้นรวม']];
  state.groups.forEach(g => rows.push([g.no, ...(byPlat ? [g.platform] : []), g.carrier, g.title, g.pages, g.qty]));
  // ยอดรวมรายสินค้า (นับทุกใบ รวมใบหลายรายการ) สำหรับหยิบของ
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
  // รวบหน้าที่มาจากไฟล์เดียวกันติดกันให้ copy ทีเดียว (เร็วขึ้น) แต่คงลำดับเดิม
  let i = 0;
  const flat = entries.flatMap(e => e.pageIdx.map(p => ({ file: e.file, p })));
  while (i < flat.length) {
    let j = i; while (j < flat.length && flat[j].file === flat[i].file) j++;
    const src = await getSrc(flat[i].file);
    const copied = await out.copyPages(src, flat.slice(i, j).map(x => x.p));
    copied.forEach(pg => out.addPage(pg));
    i = j;
  }
  return out.save();
}

// ---------------- อื่นๆ ----------------
function safe(s) { return String(s).replace(/[\\/:*?"<>|#%&{}$!'@+`=]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110); }
function groupFileName(g) {
  // ชื่อภาษาไทยใช้ 3 ไบต์/ตัว — ตัดชื่อสินค้าไม่ให้ยาวเกินที่ Windows/มือถือรับได้
  let t = safe(g.title); if (t.length > 55) t = t.slice(0, 55).trim() + '…';
  return `${String(g.no).padStart(2, '0')} ${t} (${g.pages} ใบ).pdf`;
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
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'กำลังสร้าง…';
  try { await fn(); } catch (err) { console.error(err); alert('เกิดข้อผิดพลาด: ' + (err.message || err)); }
  finally { btn.disabled = false; btn.textContent = old; $('#busy').textContent = ''; }
}
