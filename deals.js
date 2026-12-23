// 內政部實價登錄 → 塭仔圳與指定社區的新成交通知（房屋、預售、土地）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Z = require('./zones.js');
const STATE = 'deals.json';
const HOOK = process.env.DISCORD_DEAL_WEBHOOK_URL || process.env.DISCORD_WEBHOOK_URL;
const PING = 3.305785; // 1 坪 = 3.305785 平方公尺
const n = Z.norm;
const wan = (x) => Math.round(x / 1e4).toLocaleString('en-US');
const ymd = (s) => String(s || '').replace(/^(\d{2,3})(\d{2})(\d{2})$/, '$1/$2/$3');

function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const head = lines[0].split(',');
  return lines.slice(2).map((l) => { // 第 2 行是英文欄名
    const c = []; let cur = '', q = false;
    const quoted = (l.match(/"/g) || []).length % 2 === 0;
    for (const ch of l) { if (ch === '"' && quoted) q = !q; else if (ch === ',' && !q) { c.push(cur); cur = ''; } else cur += ch; }
    c.push(cur);
    return Object.fromEntries(head.map((h, i) => [h.trim(), c[i] || '']));
  });
}
function pick(r, presale) {
  const d = r['鄉鎮市區'];
  if (d !== '新莊區' && d !== '泰山區') return null;
  const addr = n(r['土地位置建物門牌']).replace(/^新北市/, '');
  const total = +r['總價元'] || 0, note = n(r['備註']);
  const base = { id: r['編號'], date: ymd(r['交易年月日']), total, note, district: d, addr };
  if (!presale && r['交易標的'] === '土地') {
    const sec = Z.landSection(addr);
    if (!sec) return null;
    const area = (+r['土地移轉總面積平方公尺'] || 0) / PING;
    return { ...base, kind: 'land', group: `${d} ${sec}`, area, unit: area ? total / area : 0, zoning: n(r['都市土地使用分區']) };
  }
  if (r['交易標的'] === '車位') return null;
  let group;
  if (presale) {
    const name = n(r['建案名稱']);
    if (!Z.PRESALE_NAMES.test(name) && !Z.ZONE_ROADS.test(addr) && !Z.landSection(addr)) return null;
    group = name || addr;
  } else {
    group = Z.community(d, addr, r['建築完成年月']);
    if (!group && Z.ZONE_ROADS.test(addr)) group = '塭仔圳 其他門牌';
    if (!group) return null;
  }
  const park = +r['車位總價元'] || 0, parkM = +r['車位移轉總面積平方公尺'] || 0, allM = +r['建物移轉總面積平方公尺'] || 0;
  const hasPark = /車位[1-9]/.test(n(r['交易筆棟數']));
  const split = !hasPark || (park > 0 && parkM > 0); // 車位有拆價才能算「不含車位」單價
  const area = (split ? allM - (hasPark ? parkM : 0) : allM) / PING;
  return { ...base, kind: presale ? 'pre' : 'house', group, area, unit: area ? (split ? total - park : total) / area : 0, split, hasPark, park,
    rooms: +r['建物現況格局-房'] || 0, floor: n(r['移轉層次']), unitNo: n(r['棟及號']), cancelled: n(r['解約情形']) };
}
function line(x) {
  if (x.kind === 'land') return `• ${x.addr.replace(x.district, '')}｜${x.area.toFixed(1)}坪｜**${wan(x.total)}萬**｜每坪 ${(x.unit / 1e4).toFixed(1)}萬｜${x.date}${x.note ? `\n　⚠️ ${x.note.slice(0, 60)}` : ''}`;
  const where = x.kind === 'pre' ? x.unitNo || x.floor : x.addr.replace(x.district, '');
  return `• ${where}${x.rooms ? `｜${x.rooms}房` : ''}｜${x.area.toFixed(1)}坪${x.hasPark ? (x.split ? '' : '（含車位坪數）') : ''}｜**${wan(x.total)}萬**${x.hasPark ? (x.park ? `（含車位 ${wan(x.park)}萬）` : '（含車位）') : ''}｜每坪 ${(x.unit / 1e4).toFixed(1)}萬${x.hasPark && !x.split ? '（車位沒拆價）' : ''}｜${x.date}${x.cancelled ? `\n　❌ 已解約 ${x.cancelled.slice(0, 40)}` : ''}${x.note ? `\n　⚠️ ${x.note.slice(0, 60)}` : ''}`;
}
const KIND = { house: ['🏢 成屋成交', 0x1c6dd0], pre: ['🏗️ 預售成交', 0xe0a100], land: ['🌱 土地成交', 0x8d6e63] };
function embeds(items, kind) {
  const g = new Map();
  for (const x of items) { if (!g.has(x.group)) g.set(x.group, []); g.get(x.group).push(x); }
  const out = [];
  for (const [name, list] of g) {
    let buf = '';
    list.sort((a, b) => (a.date < b.date ? 1 : -1));
    const flush = () => { if (buf) out.push({ title: `${name}（${list.length} 筆）`.slice(0, 250), description: buf.trim(), color: KIND[kind][1] }); buf = ''; };
    for (const x of list) { const t = line(x); if (buf.length + t.length > 1800) flush(); buf += `${t}\n`; }
    flush();
  }
  return out;
}
async function post(body) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(HOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) return;
    if (r.status !== 429) throw new Error(`Discord HTTP ${r.status}`);
    await new Promise((s) => setTimeout(s, 3000));
  }
  throw new Error('Discord 限速');
}
async function send(items, period) {
  for (const kind of ['house', 'pre', 'land']) {
    const part = items.filter((x) => x.kind === kind);
    if (!part.length) continue;
    const es = embeds(part, kind);
    for (let i = 0; i < es.length; i += 3) {
      await post({ ...(i ? {} : { content: `**${KIND[kind][0]}** ${part.length} 筆｜實價登錄 ${period}` }), embeds: es.slice(i, i + 3) });
      await new Promise((s) => setTimeout(s, 1200));
    }
  }
}
async function main() {
  let st = {}; try { st = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) {}
  st.seen = st.seen || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lvr-')), zip = path.join(dir, 'a.zip');
  const res = await fetch('https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip');
  if (!res.ok) throw new Error(`內政部下載失敗 HTTP ${res.status}`);
  fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  execFileSync('unzip', ['-qo', zip, 'f_lvr_land_a.csv', 'f_lvr_land_b.csv', 'build_time.xml', '-d', dir]);
  const time = (fs.readFileSync(path.join(dir, 'build_time.xml'), 'utf8').match(/登記日期\s*(.+?)之買賣/) || [])[1] || '';
  const period = `登記 ${time.replace(/\s/g, '').replace(/年|月/g, '/').replace(/日/g, '')}`;
  const rows = [['a', false], ['b', true]].flatMap(([f, pre]) => parseCsv(fs.readFileSync(path.join(dir, `f_lvr_land_${f}.csv`), 'utf8')).map((r) => pick(r, pre)).filter(Boolean));
  const fresh = rows.filter((x) => x.id && !st.seen[x.id]);
  console.log(period, '符合', rows.length, '新', fresh.length, JSON.stringify(fresh.reduce((a, x) => { a[x.kind] = (a[x.kind] || 0) + 1; return a; }, {})));
  if (fresh.length) {
    await send(fresh, period);
    const today = Math.floor(Date.now() / 864e5);
    for (const x of fresh) st.seen[x.id] = today;
    for (const k of Object.keys(st.seen)) if (today - st.seen[k] > 200) delete st.seen[k];
  }
  st.period = period;
  fs.writeFileSync(STATE, JSON.stringify(st));
}
module.exports = { parseCsv, pick, line, embeds };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
