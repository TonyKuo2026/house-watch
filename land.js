// 在售土地：591 與信義，只留塭仔圳範圍
const Z = require('./zones.js');
const dec = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const num = (v) => { const x = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(x) ? x : null; };
function parse591Land(html) {
  const out = [];
  for (const x of html.slice(html.indexOf('<body')).split('class="item-info-title"').slice(1)) {
    const id = (x.match(/\/sale\/(\d+)/) || [])[1];
    if (!id) continue;
    const t = dec(x.slice(0, 7000).replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '\n')).split('\n').map((s) => s.trim()).filter(Boolean);
    const find = (re) => { for (const s of t) { const m = s.match(re); if (m) return m; } return null; };
    const sec = find(/^(新莊區|泰山區)-(.+)$/), w = t.findIndex((s, i) => s === '萬' && /^[\d,.]+$/.test(t[i - 1] || ''));
    if (!sec) continue;
    const ai = t.findIndex((s) => /^[\d,.]+坪$/.test(s));
    out.push({
      key: `L591-${id}`, source: '591', district: sec[1], place: sec[2],
      title: dec((x.match(/title="([^"]*)"/) || [])[1] || t[0]),
      priceNum: w > 0 ? num(t[w - 1]) : null, areaNum: ai >= 0 ? num(t[ai]) : null,
      info: [ai >= 0 ? t[ai + 1] : '', (find(/^(臨路寬.*|沒有臨路.*)$/) || [])[1] || ''].filter(Boolean).join('｜'),
      owner: Boolean(find(/^屋主/)), url: `https://land.591.com.tw/sale/${id}`,
    });
  }
  return out;
}
function parseSinyiLand(html, district) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('信義土地頁格式改變');
  return (JSON.parse(m[1]).props.initialReduxState.buyReducer.list || []).filter((x) => x && x.houseNo).map((x) => ({
    key: `LSY-${x.houseNo}`, source: '信義', district, place: String(x.address || '').replace(/^新北市(新莊區|泰山區)/, ''),
    title: x.name || '', priceNum: num(x.totalPrice), areaNum: num(x.areaLand), info: '', owner: false, url: `https://www.sinyi.com.tw/buy/house/${x.houseNo}`,
  }));
}
// sure：地段確定在塭仔圳；mention：只是標題提到，位置要再確認
function zoneOf(it) {
  if (Z.landSection(it.place) || Z.ZONE_ROADS.test(Z.norm(it.place))) return 'sure';
  return /[塭溫]仔圳/.test(it.title) ? 'mention' : null;
}
const sameLand = (a, b) => a.key !== b.key && a.district === b.district && a.areaNum && b.areaNum && Math.abs(a.areaNum - b.areaNum) <= Math.max(0.5, a.areaNum * 0.003);
module.exports = { parse591Land, parseSinyiLand, zoneOf, sameLand };
