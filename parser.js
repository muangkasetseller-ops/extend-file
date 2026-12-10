// ตัวอ่านใบปะหน้า: ดึงชื่อสินค้า / จำนวน / ขนส่ง / แพลตฟอร์ม จากข้อความในหน้า PDF
// ใช้ได้ทั้งในเบราว์เซอร์และใน Node (สำหรับทดสอบ)

export const CARRIERS = [
  'Flash', 'SPX', 'BEST', 'J&T', 'Kerry (KEX)', 'ไปรษณีย์ไทย', 'Ninja Van', 'DHL',
  'Lazada (LEX)', 'Shopee Xpress', 'Nim Express', 'SCG', 'ไม่ทราบขนส่ง'
];

// ---------- ค้นหาขนส่งจากชื่อไฟล์ ----------
export function carrierFromFilename(name) {
  const n = (name || '').toLowerCase();
  const rules = [
    [/flash/, 'Flash'],
    [/spx|shopee\s*express|shopee\s*xpress/, 'SPX'],
    [/best/, 'BEST'],
    [/j\s*&\s*t|j\s*and\s*t|jnt|\bjt\b|j&t/, 'J&T'],
    [/kerry|kex/, 'Kerry (KEX)'],
    [/ไปรษณีย์|thai\s*post|thaipost|\bems\b/, 'ไปรษณีย์ไทย'],
    [/ninja/, 'Ninja Van'],
    [/dhl/, 'DHL'],
    [/lex|lazada\s*express/, 'Lazada (LEX)'],
    [/nim/, 'Nim Express'],
    [/scg/, 'SCG'],
  ];
  for (const [re, c] of rules) if (re.test(n)) return c;
  return null;
}

// ---------- ค้นหาขนส่ง / แพลตฟอร์มจากข้อความในหน้า ----------
export function detectPlatform(text) {
  if (/Shopee Order No/i.test(text)) return 'Shopee';
  if (/TikTok|Package ID/i.test(text)) return 'TikTok';
  if (/Lazada|LZD/i.test(text)) return 'Lazada';
  if (/PAGE0[0-9A-F]{8,}/.test(text) || /ผู้ส่ง\s*:/.test(text)) return 'Page365';
  return 'อื่นๆ';
}

export function carrierFromText(text) {
  if (/\bTHT\d{5,}[A-Z0-9]+\b/.test(text)) return 'Flash';               // TikTok Flash
  if (/\bTH\d{5}[A-Z][A-Z0-9]{6,}\b/.test(text)) return 'Flash';         // Shopee Flash (TH58029EZHQZ9D)
  if (/\bTH26\d{10,11}[A-Z0-9]?\b/.test(text)) return 'SPX';             // SPX (TH2644377635697)
  if (/\b66[0-9]{12}\b/.test(text) && /BULKY|HOME|ROS/.test(text)) return 'BEST';
  if (/\b[A-Z]{2}\d{9}TH\b/.test(text)) return 'ไปรษณีย์ไทย';
  if (/\bKER[A-Z0-9]{8,}\b|Kerry/i.test(text)) return 'Kerry (KEX)';
  if (/J&T|\bJT\d{8,}/i.test(text)) return 'J&T';
  if (/Ninja/i.test(text)) return 'Ninja Van';
  if (/\bLEX[A-Z0-9]{6,}/.test(text)) return 'Lazada (LEX)';
  return null;
}

// ---------- ทำความสะอาดชื่อสินค้า ----------
export function cleanName(s) {
  return (s || '')
    .normalize('NFC')
    .replace(/ํา/g, 'ำ')       // ํา -> ำ
    .replace(/\(\s*ราคาต่อชิ้น[\s\S]*$/, '')  // ตัดราคาของ Page365
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- ดึงข้อความตำแหน่งต่างๆ จากหน้า ----------
async function getItems(page) {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const items = [];
  tc.items.forEach((it, i) => {
    if (!it.str || !it.str.trim()) return;
    const t = it.transform;
    if (Math.abs(t[1]) > 0.01 || Math.abs(t[2]) > 0.01) return; // ข้อความหมุน (เช่นเลขพัสดุแนวตั้ง)
    const h = Math.abs(t[3]);
    if (h < 1) return;
    items.push({ x: t[4], y: vp.height - t[5], h, w: it.width, s: it.str, i });
  });
  return items;
}

function joinItems(arr) {
  arr = [...arr].sort((a, b) => a.y - b.y || a.x - b.x || a.i - b.i);
  // รวมเป็นบรรทัด
  const lines = [];
  for (const it of arr) {
    let L = lines.find(l => Math.abs(l.y - it.y) < Math.max(1.5, it.h * 0.35));
    if (!L) { L = { y: it.y, items: [] }; lines.push(L); }
    L.items.push(it);
  }
  lines.sort((a, b) => a.y - b.y);
  return lines.map(L => {
    L.items.sort((a, b) => a.x - b.x || a.i - b.i);
    let s = '', end = null;
    for (const it of L.items) {
      if (end !== null && it.x - end > it.h * 0.2) s += ' ';
      s += it.s; end = Math.max(end ?? -1e9, it.x + it.w);
    }
    return s;
  }).join(' ');
}

function pageText(items) {
  return joinItems(items);
}

const find = (items, re) => items.find(it => re.test(it.s.trim()));

// รูปแบบ A: Shopee / TikTok ที่มีตาราง "Merchant Title"
function parseMerchantTitle(items) {
  const hdr = find(items, /^Merchant Title$/i) || find(items, /Merchant Title/i);
  if (!hdr) return null;
  const qtyHdr = items.find(it => /^Qty$/i.test(it.s.trim()) && Math.abs(it.y - hdr.y) < 2);
  const store = items.find(it => /^Store Name/i.test(it.s.trim()) && it.y > hdr.y);
  const yEnd = store ? store.y - 1 : hdr.y + 200;
  const minH = hdr.h * 1.1; // แถวรายการตัวใหญ่กว่าหัวตาราง (กันข้อความตารางเล็กที่ซ้อนอยู่)
  const region = items.filter(it => it.y > hdr.y + 1 && it.y < yEnd && it.h >= minH);
  const qtyX = qtyHdr ? qtyHdr.x - 12 : 230;
  const idxX = hdr.x - 6;
  const rowsStart = region.filter(it => it.x < idxX && /^\d+$/.test(it.s.trim())).sort((a, b) => a.y - b.y);
  if (!rowsStart.length) return null;
  const rows = rowsStart.map((r, k) => {
    // ตัวเลขลำดับอยู่กึ่งกลางแถว (ชื่อยาวหลายบรรทัด) → แบ่งแถวที่จุดกึ่งกลางระหว่างลำดับ
    const yTop = k === 0 ? hdr.y + 1 : (rowsStart[k - 1].y + r.y) / 2;
    const yBot = k + 1 < rowsStart.length ? (r.y + rowsStart[k + 1].y) / 2 : yEnd;
    const inRow = region.filter(it => it.y >= yTop && it.y < yBot && it !== r);
    const name = inRow.filter(it => it.x >= idxX && it.x < qtyX);
    const qty = inRow.filter(it => it.x >= qtyX && /^\d+$/.test(it.s.trim()));
    return { title: cleanName(joinItems(name)), qty: qty.length ? parseInt(qty[0].s, 10) : 1 };
  }).filter(r => r.title);
  return rows.length ? rows : null;
}

// รูปแบบ B: Page365 "# ชื่อสินค้า ชื่อแบบสินค้า จำนวน"
function parsePage365(items) {
  const hdr = find(items, /^ชื่อสินค้า$/);
  if (!hdr) return null;
  const sameRow = it => Math.abs(it.y - hdr.y) < 2;
  const qtyHdr = items.find(it => /^จำนวน$/.test(it.s.trim()) && sameRow(it));
  const varHdr = items.find(it => /^ชื่อแบบสินค้า$/.test(it.s.trim()) && sameRow(it));
  const note = items.find(it => /^หมายเหตุ/.test(it.s.trim()) && it.y > hdr.y);
  const yEnd = note ? note.y - 1 : hdr.y + 250;
  const region = items.filter(it => it.y > hdr.y + 1 && it.y < yEnd);
  const qtyX = qtyHdr ? qtyHdr.x - 12 : 240;
  const varX = varHdr ? varHdr.x - 20 : 170;
  const rowsStart = region.filter(it => it.x < 35 && /^\d+\.$/.test(it.s.trim())).sort((a, b) => a.y - b.y);
  if (!rowsStart.length) return null;
  const rows = rowsStart.map((r, k) => {
    const yTop = r.y - r.h * 0.6;
    const yBot = k + 1 < rowsStart.length ? rowsStart[k + 1].y - rowsStart[k + 1].h * 0.6 : yEnd;
    const inRow = region.filter(it => it.y >= yTop && it.y < yBot && it !== r);
    const name = inRow.filter(it => it.x >= 30 && it.x < varX);
    const qty = inRow.filter(it => it.x >= qtyX && /^\d+$/.test(it.s.trim()));
    return { title: cleanName(joinItems(name)), qty: qty.length ? parseInt(qty[0].s, 10) : 1 };
  }).filter(r => r.title);
  return rows.length ? rows : null;
}

// ---------- อ่านหนึ่งหน้า ----------
export async function parsePage(page) {
  const items = await getItems(page);
  const text = pageText(items);
  const products = parseMerchantTitle(items) || parsePage365(items) || [];
  // หน้าต่อท้าย (ข้อความล้นจากใบก่อนหน้า เช่น อีเมล/หมายเหตุ) — ไม่มีส่วนหัวใบปะหน้า
  const isLabel = /Merchant Title|ชื่อสินค้า|ผู้รับ|ผูรับ|Order ID|Order No/i.test(text);
  return {
    products,
    continuation: !products.length && !isLabel,
    platform: detectPlatform(text),
    carrier: carrierFromText(text),
    empty: items.length === 0,
    text,
  };
}
