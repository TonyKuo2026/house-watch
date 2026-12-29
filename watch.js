// 591＋永慶＋信義 新莊/泰山 新物件 → Discord 通知（GitHub Actions 版）
const fs = require('fs');
const { execSync } = require('child_process');
const Land = require('./land.js');
const STATE_FILE = 'state.json';
// ================== 設定區（只需要改這裡） ==================
const CONFIG = {
  DISCORD_WEBHOOK_URL: process.env.DISCORD_WEBHOOK_URL, // 從 GitHub Secrets 讀取，不要寫在這裡

  // 屋主自售要發到另一個 Discord 頻道時才設定；沒設定就發在原頻道，但一定是獨立的訊息
  DISCORD_OWNER_WEBHOOK_URL: process.env.DISCORD_OWNER_WEBHOOK_URL,
  OWNER_SCAN_MIN: 60,         // 每幾分鐘完整掃一次屋主自售清單（抓降價）
  OWNER_MAX_PAGES: 5,

  // 塭仔圳在售土地（範圍設定在 zones.js）
  DISCORD_LAND_WEBHOOK_URL: process.env.DISCORD_LAND_WEBHOOK_URL, // 選填：另開土地頻道
  LAND_SCAN_MIN: 60,          // 每幾分鐘掃一次
  LAND_MAX_PAGES: 5,

  // LINE：兩個都有設定才會發送，沒設定就只發 Discord
  LINE_TOKEN: process.env.LINE_TOKEN, // Channel access token，從 GitHub Secrets 讀取
  LINE_TO: process.env.LINE_TO,       // 收件的使用者 ID（U 開頭）或群組 ID（C 開頭）
  LINE_HOURS: [12, 20],               // 台灣時間幾點彙整發送（免費方案每月 200 則，群組照人數計）

  // 591 行政區代碼（新北市 regionid=3）：新莊區=44、泰山區=45
  SOURCES_591: [
    { name: '新莊區', section: 44 },
    { name: '泰山區', section: 45 },
  ],
  // 永慶列表頁
  SOURCES_YC: [
    { name: '新莊區', url: 'https://buy.yungching.com.tw/list/新北市-新莊區_c/' },
    { name: '泰山區', url: 'https://buy.yungching.com.tw/list/新北市-泰山區_c/' },
  ],
  // 信義房屋（郵遞區號）：新莊區=242、泰山區=243
  SOURCES_SY: [
    { name: '新莊區', zip: 242 },
    { name: '泰山區', zip: 243 },
  ],

  // 不要通知的路段，例如 ['中正路', '新北大道七段']；只想排除某一區就寫 '泰山區中正路'
  EXCLUDE_ROADS: ['民安西路', '民安路', '建安街', '天祥街', '雙鳳路', '新建巷', '新生巷', '西盛街', '民本街'],
  NOTIFY_SINYI_NEW: false,    // 信義新上架要不要通知（false＝只用來比對重複，不另外通知）

  CHECK_EVERY_MIN: 10,        // 每幾分鐘檢查一次
  LOOP_MINUTES: 110,          // 每次 GitHub 執行持續循環多久（下一次排程會接手）
  MAX_WAIT_MIN: 300,          // 清晨啟動時，最多等幾分鐘到 8 點
  SKIP_HOURS: [0, 8],         // 台灣時間 0:00~8:00 不檢查

  P591_MAX_PAGES: 5,          // 591 最多往後翻幾頁（補齊漏掉的新物件）
  SY_NEW_PAGES: 5,            // 信義平常最多往後翻幾頁
  SY_MAX_PAGES: 80,           // 信義每天一次完整掃描的頁數上限

  YC_MAX_PAGES: 30,           // 永慶每區最多翻幾頁
  YC_OK_INTERVAL_MIN: [175, 185], // 永慶成功後，約 3 小時抓一次（分鐘，隨機）
  YC_FAIL_RETRY_MIN: [175, 185], // 永慶失敗（被擋）後，也隔約 3 小時才再試
  YC_WARN_HOURS: 6,               // 永慶超過幾小時都沒成功就傳警告

  // 判定「同一間房子」：同一區、樓層／總樓層相同、坪數差距、總價差距都在範圍內
  DUP_AREA_TOLERANCE: 0.2,    // 坪
  DUP_PRICE_TOLERANCE: 0.03,  // 3%

  TEST_LINE: process.env.TEST_LINE === 'true', // 只發一則 LINE 測試訊息，不抓資料
  TEST_SEND: process.env.TEST_SEND === 'true', // 在 GitHub 手動執行時勾選「測試」即可
};
// ============================================================

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const BROWSER_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7',
  'Cache-Control': 'no-cache',
  'Upgrade-Insecure-Requests': '1',
};
const rand = (a, b) => a + Math.random() * (b - a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const twHour = (t) => new Date(t + 8 * 3600e3).getUTCHours();
const isSkipHour = (t) => CONFIG.SKIP_HOURS && twHour(t) >= CONFIG.SKIP_HOURS[0] && twHour(t) < CONFIG.SKIP_HOURS[1];

let store = {};
try { store = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) {}
store.seen = store.seen || {};
store.seeded = store.seeded || {};
store.pending = store.pending || [];
store.fp = store.fp || {};
store.linePending = store.linePending || [];
store.ownerPending = store.ownerPending || []; // 屋主自售待送清單，和仲介物件分開
store.land = store.land || {};                 // 塭仔圳在售土地：{ 價格, 坪數, 區, 最後看到日期 }
store.landPending = store.landPending || [];
store.ownerPrice = store.ownerPrice || {};     // 屋主自售物件的最近開價，用來判斷降價

async function httpRequest({ method = 'GET', url, headers = {}, body, json }) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) { const e = new Error(`HTTP ${res.status} ${url.slice(0, 80)}`); e.httpCode = res.status; throw e; }
  if (json === false) return text;
  try { return JSON.parse(text); } catch (e) { return text; }
}

// ---------- 591 ----------
function parse591(h, src) {
  if (!h || !h.houseid || h.is_newhouse || String(h.type) !== '2') return null;
  const sec = h.section_name || src.name;
  if (sec !== src.name) return null;
  const fl = String(h.floor || '').match(/B?(\d+)F?(?:~\d+F?)?\/(\d+)F/);
  return {
    key: `591-${h.houseid}`, source: '591', district: sec,
    owner: /^屋主/.test(String(h.nick_name || '')), // 591 的刊登身分：屋主／仲介／代理人
    title: h.title || '',
    priceNum: num(h.price), areaNum: num(h.area),
    floorNum: fl ? +fl[1] : null, totalFloorNum: fl ? +fl[2] : null,
    info: [h.room, h.area ? `${h.area}坪` : '', h.floor, h.showhouseage].filter(Boolean).join('｜'),
    address: `${sec}${h.address || ''}`,
    url: `https://sale.591.com.tw/home/house/detail/2/${h.houseid}.html`,
  };
}

// 591「屋主刊登」清單，數量少，整份看完才抓得到降價
async function fetch591Owner(src) {
  const out = new Map();
  for (let page = 0; page < CONFIG.OWNER_MAX_PAGES; page++) {
    const url = `https://bff-house.591.com.tw/v1/web/sale/list?type=2&category=1&shType=host&regionid=3&section=${src.section}&order=posttime_desc&firstRow=${page * 30}`;
    const res = await httpRequest({ url, headers: { 'User-Agent': UA, Accept: 'application/json' } });
    const data = res && res.data;
    if (!data || !Array.isArray(data.house_list)) throw new Error('591 屋主清單格式改變');
    for (const h of data.house_list) { const it = parse591(h, src); if (it && it.owner) out.set(it.key, it); }
    if ((page + 1) * 30 >= (num(data.total) || 0) || !data.house_list.length) break;
    await sleep(rand(1000, 2000));
  }
  return [...out.values()];
}

async function fetch591(src, firstTime) {
  const out = [];
  const maxPages = firstTime ? 1 : CONFIG.P591_MAX_PAGES;
  for (let page = 0; page < maxPages; page++) {
    const url = `https://bff-house.591.com.tw/v1/web/sale/list?type=2&category=1&shType=list&regionid=3&section=${src.section}&order=posttime_desc&firstRow=${page * 30}`;
    let res = await httpRequest({ url, headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (typeof res === 'string') res = JSON.parse(res);
    const list = (res && res.data && res.data.house_list) || [];
    let hitSeen = false;
    for (const h of list) {
      const it = parse591(h, src);
      if (!it) continue;
      if (store.seen[it.key]) hitSeen = true;
      out.push(it);
    }
    if (hitSeen || list.length < 20) break; // 已經接到看過的物件，就不用再往後翻
    await sleep(rand(800, 1500));
  }
  return out;
}

// ---------- 永慶 ----------
function parseYC(html, district) {
  const out = [];
  // 永慶的連結格式：href="house/7506076"（可能有或沒有開頭斜線、網域）
  const re = /href="(?:https:\/\/buy\.yungching\.com\.tw)?\/?house\/(\d+)[^"]*"/g;
  const hits = [];
  let m;
  while ((m = re.exec(html)) !== null) hits.push({ id: m[1], pos: m.index });
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].pos : Math.min(html.length, hits[i].pos + 6000);
    const text = html.slice(hits[i].pos, end)
      .replace(/<[^>]*$/, '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/^[^>]*>/, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const addr = (text.match(/[一-鿿]{2}[市縣][一-鿿]{1,3}?[區鄉鎮市][^\s]*/) || [''])[0];
    if (!addr.includes(district)) continue; // 排除其他區域的廣告物件
    const title = text.split(' ')[0].slice(0, 60);
    const price = (text.match(/([\d,]+)\s*$/) || [])[1]; // 卡片最後一個數字＝目前售價（萬）
    const layout = (text.match(/\d+房[^\s]*/) || [''])[0];
    const area = (text.match(/建坪\s*([\d.]+)/) || [])[1];
    const fl = text.match(/B?(\d+)(?:[-~]\d+)?\s*樓?\s*\/\s*(\d+)\s*樓/);
    out.push({
      key: `YC-${hits[i].id}`, source: '永慶', district, title,
      priceNum: num(price), areaNum: num(area),
      floorNum: fl ? +fl[1] : null, totalFloorNum: fl ? +fl[2] : null,
      info: [layout, area ? `${area}坪` : '', fl ? `${fl[1]}/${fl[2]}樓` : ''].filter(Boolean).join('｜'),
      address: addr,
      url: `https://buy.yungching.com.tw/house/${hits[i].id}`,
    });
  }
  return out;
}

async function fetchYC(src) {
  const all = new Map();
  const pagesSeen = {}; // 同一個 ID 出現在好幾頁 = 廣告版位
  for (let pg = 1; pg <= CONFIG.YC_MAX_PAGES; pg++) {
    const url = pg === 1 ? src.url : `${src.url}?pg=${pg}`;
    const html = await httpRequest({ url: encodeURI(url), headers: { ...BROWSER_HEADERS, Referer: pg === 1 ? 'https://buy.yungching.com.tw/' : encodeURI(src.url) }, json: false });
    const items = parseYC(String(html), src.name);
    if (!items.some((it) => !all.has(it.key))) break; // 沒有新的就代表翻到底了
    for (const it of items) {
      pagesSeen[it.key] = (pagesSeen[it.key] || 0) + 1;
      if (!all.has(it.key)) all.set(it.key, it);
    }
    await sleep(rand(2000, 4500)); // 放慢翻頁速度，像真人瀏覽
  }
  return [...all.values()].filter((it) => pagesSeen[it.key] === 1);
}

// ---------- 塭仔圳在售土地 ----------
async function fetchLand(log) {
  const items = [], ok = {};
  for (const s of CONFIG.SOURCES_591) {
    try {
      const all = new Map();
      for (let p = 1; p <= CONFIG.LAND_MAX_PAGES; p++) {
        const html = await httpRequest({ url: `https://land.591.com.tw/list?type=2&region=3&section=${s.section}&page=${p}`, headers: BROWSER_HEADERS, json: false });
        const list = Land.parse591Land(String(html));
        if (p === 1 && !list.length) throw new Error('讀不到資料');
        const before = all.size;
        for (const it of list) all.set(it.key, it);
        if (list.length < 30 || all.size === before) break;
        await sleep(rand(1500, 3000));
      }
      items.push(...all.values()); ok[`591-${s.name}`] = all.size;
    } catch (e) { log.push(`591 土地 ${s.name} 失敗：${e.message}`); }
    await sleep(rand(1500, 3000));
  }
  for (const s of CONFIG.SOURCES_SY) {
    try {
      const html = await httpRequest({ url: `https://www.sinyi.com.tw/buy/list/land-type/NewTaipei-city/${s.zip}-zip/publish-desc/1`, headers: BROWSER_HEADERS, json: false });
      const list = Land.parseSinyiLand(String(html), s.name);
      items.push(...list); ok[`信義-${s.name}`] = list.length;
    } catch (e) { log.push(`信義土地 ${s.name} 失敗：${e.message}`); }
    await sleep(rand(1500, 3000));
  }
  return { items: items.map((it) => ({ ...it, zone: Land.zoneOf(it) })).filter((it) => it.zone), ok };
}

// ---------- 信義 ----------
async function fetchSY(src, fullScan) {
  const out = [];
  const maxPages = fullScan ? CONFIG.SY_MAX_PAGES : CONFIG.SY_NEW_PAGES;
  for (let pg = 1; pg <= maxPages; pg++) {
    const url = `https://www.sinyi.com.tw/buy/list/NewTaipei-city/${src.zip}-zip/publish-desc/${pg === 1 ? '' : pg}`;
    const html = await httpRequest({ url, headers: { ...BROWSER_HEADERS, Referer: 'https://www.sinyi.com.tw/buy/list' }, json: false });
    const m = String(html).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new Error('信義頁面格式改變（找不到資料）');
    const reducer = JSON.parse(m[1]).props.initialReduxState.buyReducer;
    const list = reducer.list || [];
    let hitSeen = false;
    for (const x of list) {
      if (!x || !x.houseNo) continue;
      if (x.address && !String(x.address).includes(src.name)) continue;
      const key = `SY-${x.houseNo}`;
      if (store.seen[key]) hitSeen = true;
      const floorTxt = x.floor ? `${x.floor}/${x.totalfloor}樓` : '';
      out.push({
        key, source: '信義', district: src.name,
        title: x.name || '',
        priceNum: num(x.totalPrice), areaNum: num(x.areaBuilding),
        floorNum: num(String(x.floor || '').split('-')[0]), totalFloorNum: num(x.totalfloor),
        info: [x.layout, x.areaBuilding ? `${x.areaBuilding}坪` : '', floorTxt, x.age].filter(Boolean).join('｜'),
        address: x.address || src.name,
        url: `https://www.sinyi.com.tw/buy/house/${x.houseNo}`,
      });
    }
    if (list.length === 0 || (!fullScan && hitSeen)) break;
    await sleep(rand(1500, 3000));
  }
  return out;
}

// ---------- 排除路段 ----------
const normRoad = (t) => String(t || '').replace(/[\s\-－,，]/g, '').replace(/臺/g, '台')
  .replace(/([1-9])段/g, (_, d) => `${'一二三四五六七八九'[d - 1]}段`);
function isExcluded(it) {
  const addr = normRoad(it.address);
  return CONFIG.EXCLUDE_ROADS.some((x) => {
    const road = normRoad(x);
    return road && (addr.includes(road) || (road.startsWith(it.district) && addr.includes(it.district) && addr.includes(road.slice(it.district.length) || road)));
  });
}

// ---------- 判定同一間房子 ----------
const fpOf = (it) => [it.district, it.areaNum, it.floorNum, it.totalFloorNum, it.priceNum];
function sameHouse(a, b) {
  const [da, aa, fa, ta, pa] = a, [db, ab, fb, tb, pb] = b;
  if (da !== db || !aa || !ab || !pa || !pb) return false;
  if (Math.abs(aa - ab) > CONFIG.DUP_AREA_TOLERANCE) return false;
  if (Math.abs(pa - pb) / Math.max(pa, pb) > CONFIG.DUP_PRICE_TOLERANCE) return false;
  if (fa != null && fb != null && ta != null && tb != null) return fa === fb && ta === tb;
  // 有一邊沒有樓層資料：坪數、價格要更接近才算
  return Math.abs(aa - ab) <= 0.05 && Math.abs(pa - pb) / Math.max(pa, pb) <= 0.01;
}
// 信義有在賣同一間（屋主自售遇到這種情況就不通知）
function findSinyiDuplicate(it) {
  const f = fpOf(it);
  for (const [k, g] of Object.entries(store.fp)) if (k !== it.key && k.startsWith('SY-') && sameHouse(f, g)) return k;
  return null;
}
function findDuplicate(it) {
  const f = fpOf(it);
  for (const [k, g] of Object.entries(store.fp)) if (k !== it.key && sameHouse(f, g)) return k;
  return null;
}

// ---------- Discord ----------
const COLORS = { '591': 0xff8000, '永慶': 0xc8102e, '信義': 0x00964b };
const OWNER_COLOR = 0x8e44ad;
function toOwnerEmbed(it) {
  const drop = it.oldPrice ? `📉 ${it.oldPrice.toLocaleString()}萬 → ${it.priceNum.toLocaleString()}萬（降 ${(it.oldPrice - it.priceNum).toLocaleString()}萬，${((1 - it.priceNum / it.oldPrice) * 100).toFixed(1)}%）` : '';
  return {
    title: `【屋主自售｜${it.district}】${it.oldPrice ? '降價 ' : ''}${it.title}`.slice(0, 250),
    url: it.url,
    description: [drop || (it.priceNum ? `💰 ${it.priceNum.toLocaleString()}萬` : ''), it.info, it.address ? `📍 ${it.address}` : '', it.alsoAgent ? '同一間也有仲介在賣' : ''].filter(Boolean).join('\n').slice(0, 1000),
    color: OWNER_COLOR,
  };
}
function toLandEmbed(it) {
  const unit = it.priceNum && it.areaNum ? `每坪 ${(it.priceNum / it.areaNum).toFixed(1)}萬` : '';
  return {
    title: `【塭仔圳土地｜${it.source}${it.owner ? '・地主自售' : ''}】${it.oldPrice ? '降價 ' : ''}${it.title}`.slice(0, 250),
    url: it.url,
    description: [
      it.oldPrice ? `📉 ${it.oldPrice.toLocaleString()}萬 → ${it.priceNum.toLocaleString()}萬（降 ${(it.oldPrice - it.priceNum).toLocaleString()}萬）` : (it.priceNum ? `💰 ${it.priceNum.toLocaleString()}萬` : ''),
      [it.areaNum ? `${it.areaNum.toLocaleString()}坪` : '', unit, it.info].filter(Boolean).join('｜'),
      `📍 ${it.district} ${it.place}`,
      it.zone === 'mention' ? '⚠️ 只有標題提到塭仔圳，位置要再確認' : '',
      it.dupOf ? `可能和這筆是同一塊：${it.dupOf}` : '',
    ].filter(Boolean).join('\n').slice(0, 1000),
    color: 0x8d6e63,
  };
}
function toEmbed(it) {
  return {
    title: `【${it.source}｜${it.district}】${it.title}`.slice(0, 250),
    url: it.url,
    description: [it.priceNum ? `💰 ${it.priceNum.toLocaleString()}萬` : '', it.info, it.address ? `📍 ${it.address}` : ''].filter(Boolean).join('\n').slice(0, 1000),
    color: COLORS[it.source] || 0x5865f2,
  };
}
async function postDiscord(body, url = CONFIG.DISCORD_WEBHOOK_URL) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { await httpRequest({ method: 'POST', url, body, json: true }); return; }
    catch (e) {
      if (String(e.httpCode) === '429') { await sleep(3000); continue; } // 被限速就等一下再送
      throw e;
    }
  }
  throw new Error('Discord 一直限速，下次再送');
}
async function pushDiscord(items, header, embed = toEmbed, url) {
  for (let i = 0; i < items.length; i += 10) { // 每則訊息最多 10 張卡片
    const body = { embeds: items.slice(i, i + 10).map(embed) };
    if (i === 0 && header) body.content = header;
    await postDiscord(body, url);
    await sleep(1200);
  }
}

// ---------- LINE ----------
const lineEnabled = () => Boolean(CONFIG.LINE_TOKEN && CONFIG.LINE_TO);
const lineText = (it) => [
  `【${it.owner ? '屋主自售' : it.source}｜${it.district}】${it.title}`,
  [it.priceNum ? `${it.oldPrice ? `降價 ${it.oldPrice.toLocaleString()} → ` : ''}${it.priceNum.toLocaleString()}萬` : '', it.info].filter(Boolean).join('｜'),
  it.address, it.url,
].filter(Boolean).join('\n').slice(0, 1000);
// 一次發送最多 5 個對話框、每個 5000 字；一次發送只算「收件人數」則。裝不下的留到下次
function buildLine(items) {
  const texts = [items[0].owner ? '🙋 屋主自售' : '🏠 新物件彙整'];
  let used = 0;
  for (const it of items) { // 屋主自售排在最前面，和仲介物件分成不同對話框
    let t = lineText(it);
    const last = texts.length - 1, change = used > 0 && Boolean(items[used - 1].owner) !== Boolean(it.owner);
    if (change) t = `🏠 新物件彙整\n\n${t}`;
    if (!change && texts[last].length + t.length + 2 <= 4500) texts[last] += `\n\n${t}`;
    else if (texts.length < 5) texts.push(t);
    else break;
    used++;
  }
  return { used, messages: texts.map((text) => ({ type: 'text', text })) };
}
async function postLine(messages) {
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CONFIG.LINE_TOKEN}` },
    body: JSON.stringify({ to: CONFIG.LINE_TO, messages }),
  });
  if (!res.ok) throw new Error(`LINE HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}
// 到了彙整時間才發；失敗不影響 Discord，物件留著下一輪再試
async function flushLine(now) {
  const slots = CONFIG.LINE_HOURS.filter((h) => twHour(now) >= h);
  if (!slots.length) return 0;
  const slot = `${new Date(now + 8 * 3600e3).toISOString().slice(0, 10)}-${Math.max(...slots)}`;
  if (store.lineSlot === slot) return 0;
  let used = 0;
  if (store.linePending.length) {
    store.linePending.sort((a, b) => Boolean(b.owner) - Boolean(a.owner));
    const b = buildLine(store.linePending);
    await postLine(b.messages);
    used = b.used;
    store.linePending = store.linePending.slice(used);
  }
  store.lineSlot = slot;
  return used;
}

async function pushOwners(items, header) {
  await pushDiscord(items, header, toOwnerEmbed, CONFIG.DISCORD_OWNER_WEBHOOK_URL || undefined);
}

// ---------- 存檔（每輪檢查完就推回 GitHub，中途停掉也不會遺失） ----------
function saveAndPush() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(store));
  if (!process.env.GITHUB_ACTIONS) return;
  try {
    execSync('git add state.json', { stdio: 'ignore' });
    try { execSync('git diff --cached --quiet'); return; } catch (e) { /* 有變化才提交 */ }
    execSync('git commit -q -m "更新物件紀錄"', { stdio: 'ignore' });
    execSync('git pull -q --rebase && git push -q', { stdio: 'ignore' });
  } catch (e) { console.log('推送紀錄失敗，下一輪再試：', e.message); }
}

// ---------- 一輪檢查 ----------
async function checkOnce() {
  const log = [];
  const now = Date.now();
  const today = Math.floor(now / 864e5);
  const results = []; // { srcKey, ok, items }

  for (const s of CONFIG.SOURCES_591) {
    const key = `591-${s.section}`;
    try { results.push({ srcKey: key, ok: true, items: await fetch591(s, !store.seeded[key]) }); }
    catch (e) { results.push({ srcKey: key, ok: false, items: [] }); log.push(`591 ${s.name} 失敗：${e.message}`); }
    await sleep(800);
  }

  // 信義：平常只看最新幾頁；每天第一次（或第一次使用）完整掃描一遍，建立比對資料
  const syFull = CONFIG.TEST_SEND ? false : store.syFullDay !== today;
  let syAllOk = true;
  for (const s of CONFIG.SOURCES_SY) {
    const key = `SY-${s.zip}`;
    try { results.push({ srcKey: key, ok: true, items: await fetchSY(s, !CONFIG.TEST_SEND && (syFull || !store.seeded[key])) }); }
    catch (e) { syAllOk = false; results.push({ srcKey: key, ok: false, items: [] }); log.push(`信義 ${s.name} 失敗：${e.message}`); }
    await sleep(rand(1500, 3000));
  }
  if (syFull && syAllOk && !CONFIG.TEST_SEND) store.syFullDay = today;

  // 永慶：成功後隔 1~2 小時；失敗時 10~20 分鐘就重試
  const ycDue = CONFIG.TEST_SEND || !store.ycNextAt || now >= store.ycNextAt;
  let ycTried = false, ycAllOk = true;
  if (ycDue) {
    ycTried = true;
    for (const s of CONFIG.SOURCES_YC) {
      try { results.push({ srcKey: `YC-${s.name}`, ok: true, items: await fetchYC(s) }); }
      catch (e) { ycAllOk = false; results.push({ srcKey: `YC-${s.name}`, ok: false, items: [] }); log.push(`永慶 ${s.name} 失敗：${e.message}`); if (e.httpCode === 403) break; }
      await sleep(rand(3000, 6000));
    }
    if (!CONFIG.TEST_SEND) {
      const [a, b] = ycAllOk ? CONFIG.YC_OK_INTERVAL_MIN : CONFIG.YC_FAIL_RETRY_MIN;
      store.ycNextAt = now + rand(a, b) * 60e3;
    }
  }

  // 永慶同一個 ID 同時出現在兩區 = 廣告版位，排除
  const ycCount = {};
  for (const r of results) if (r.srcKey.startsWith('YC-')) for (const it of r.items) ycCount[it.key] = (ycCount[it.key] || 0) + 1;
  for (const r of results) if (r.srcKey.startsWith('YC-')) r.items = r.items.filter((it) => ycCount[it.key] === 1);

  const counts = results.map((r) => ({ src: r.srcKey, ok: r.ok, n: r.items.length }));

  if (CONFIG.TEST_SEND) {
    const sample = results.filter((r) => CONFIG.NOTIFY_SINYI_NEW || !r.srcKey.startsWith('SY-')).flatMap((r) => r.items.slice(0, 2));
    const owners = [];
    for (const s of CONFIG.SOURCES_591) { try { owners.push(...(await fetch591Owner(s)).slice(0, 2)); } catch (e) { log.push(`屋主自售 ${s.name} 失敗：${e.message}`); } }
    if (owners.length) await pushOwners(owners, '🙋 屋主自售（測試）');
    await pushDiscord(sample, `✅ 測試成功！目前抓到：${counts.map((c) => `${c.src} ${c.ok ? c.n + '筆' : '失敗'}`).join('、')}`);
    return { test: true, log, counts };
  }

  // 舊格式（毫秒時間戳）轉成天數
  for (const k of Object.keys(store.seen)) if (store.seen[k] > 1e7) store.seen[k] = Math.floor(store.seen[k] / 864e5);

  const newItems = [], ownerItems = [], dups = [];
  let excluded = 0;
  for (const r of results) {
    if (!r.ok || r.items.length === 0) continue;
    const firstTime = !store.seeded[r.srcKey];
    for (const it of r.items) {
      const isNew = !store.seen[it.key] && !firstTime;
      if (isNew && isExcluded(it)) excluded++; // 只是不通知，仍會記錄
      else if (isNew && it.source === '信義' && !CONFIG.NOTIFY_SINYI_NEW) { /* 信義新上架不通知，只記錄下來比對重複 */ }
      else if (isNew) {
        const dupOf = findDuplicate(it);
        const syDup = it.owner ? findSinyiDuplicate(it) : null;
        if (syDup) dups.push(`${it.key}＝${syDup}（屋主自售，信義也在賣）`);
        else if (it.owner && !(dupOf && store.ownerPrice[dupOf])) ownerItems.push({ ...it, alsoAgent: Boolean(dupOf) }); // 其他仲介也有刊登時照樣通知
        else if (dupOf) dups.push(`${it.key}＝${dupOf}`); else newItems.push(it);
      }
      if (it.owner && it.priceNum && !store.ownerPrice[it.key]) store.ownerPrice[it.key] = it.priceNum;
      store.seen[it.key] = today; // 記錄「最後一次看到」的日期，掛賣再久也不會被重複通知
      if (it.areaNum && it.priceNum) store.fp[it.key] = fpOf(it);
    }
    store.seeded[r.srcKey] = true; // 第一次只記錄現有物件，不推播
  }

  // 屋主自售：完整清單比對新刊登與降價（第一次只記錄）
  let ownerCount = null, ownerDrops = 0;
  if (!store.ownerNextAt || now >= store.ownerNextAt) {
    ownerCount = 0;
    for (const s of CONFIG.SOURCES_591) {
      const seedKey = `OWNER-${s.section}`;
      try {
        const list = await fetch591Owner(s);
        ownerCount += list.length;
        for (const it of list) {
          const old = store.ownerPrice[it.key];
          if (!isExcluded(it) && !findSinyiDuplicate(it)) { // 信義也在賣的不通知（新刊登、降價都一樣）
            if (old && it.priceNum && it.priceNum < old) { ownerItems.push({ ...it, oldPrice: old }); ownerDrops++; }
            else if (!old && !store.seen[it.key] && store.seeded[seedKey]) ownerItems.push(it);
          }
          if (it.priceNum) store.ownerPrice[it.key] = it.priceNum;
          store.seen[it.key] = today;
          if (it.areaNum && it.priceNum) store.fp[it.key] = fpOf(it);
        }
        store.seeded[seedKey] = true;
      } catch (e) { log.push(`屋主自售 ${s.name} 失敗：${e.message}`); }
      await sleep(rand(800, 1500));
    }
    store.ownerNextAt = now + CONFIG.OWNER_SCAN_MIN * 60e3;
  }

  // 塭仔圳在售土地：新刊登與降價；第一次先把目前在售的整份發一次
  let landCount = null;
  if (!store.landNextAt || now >= store.landNextAt) {
    const { items, ok } = await fetchLand(log);
    landCount = { ...ok, 塭仔圳: items.length };
    const urlOf = (k) => (k.startsWith('L591-') ? `https://land.591.com.tw/sale/${k.slice(5)}` : `https://www.sinyi.com.tw/buy/house/${k.slice(4)}`);
    for (const it of items) {
      const old = store.land[it.key];
      if (!old) {
        const dup = Object.entries(store.land).find(([k, v]) => Land.sameLand(it, { key: k, district: v.d, areaNum: v.a }));
        store.landPending.push({ ...it, dupOf: dup ? urlOf(dup[0]) : null });
      } else if (old.p && it.priceNum && it.priceNum < old.p) store.landPending.push({ ...it, oldPrice: old.p });
      store.land[it.key] = { p: it.priceNum || (old && old.p) || null, a: it.areaNum, d: it.district, t: today };
    }
    for (const k of Object.keys(store.land)) if (today - store.land[k].t > 90) delete store.land[k];
    store.landNextAt = now + CONFIG.LAND_SCAN_MIN * 60e3;
  }

  // 下架超過 90 天的物件才刪掉紀錄
  for (const k of Object.keys(store.seen)) if (today - store.seen[k] > 90) { delete store.seen[k]; delete store.fp[k]; }
  for (const k of Object.keys(store.fp)) if (!store.seen[k]) delete store.fp[k];

  for (const k of Object.keys(store.ownerPrice)) if (!store.seen[k]) delete store.ownerPrice[k];

  store.ownerPending = [...store.ownerPending, ...ownerItems].slice(-300);
  store.pending.push(...newItems);
  if (store.pending.length > 300) store.pending = store.pending.slice(-300);

  if (lineEnabled()) store.linePending = [...store.linePending, ...ownerItems, ...newItems].slice(-300);

  // 永慶太久沒成功的警告／恢復通知
  const notices = [];
  if (!store.ycLastOk) store.ycLastOk = now;
  if (ycTried && ycAllOk) {
    if (store.ycWarned) notices.push('✅ 永慶已恢復正常，繼續幫你盯新物件。');
    store.ycLastOk = now; store.ycWarned = false;
  } else if (!store.ycWarned && now - store.ycLastOk > CONFIG.YC_WARN_HOURS * 3600e3) {
    notices.push(`⚠️ 永慶已經超過 ${CONFIG.YC_WARN_HOURS} 小時抓不到資料（可能被網站擋住），這段期間永慶的新物件不會通知。591、信義不受影響。`);
    store.ycWarned = true;
  }
  for (const text of notices) {
    try { await postDiscord({ content: text }); } catch (e) { log.push(`警告訊息傳送失敗：${e.message}`); }
  }

  let ownerPushed = 0;
  if (store.ownerPending.length) {
    try {
      const batch = store.ownerPending;
      await pushOwners(batch, `🙋 **屋主自售** ${batch.length} 筆`);
      ownerPushed = batch.length;
      store.ownerPending = [];
    } catch (e) { log.push(`屋主自售傳送失敗，下次再試：${e.message}`); }
  }

  let landPushed = 0;
  if (store.landPending.length) {
    try {
      const batch = store.landPending;
      await pushDiscord(batch, `🌱 **塭仔圳土地** ${batch.length} 筆`, toLandEmbed, CONFIG.DISCORD_LAND_WEBHOOK_URL || undefined);
      landPushed = batch.length;
      store.landPending = [];
    } catch (e) { log.push(`土地傳送失敗，下次再試：${e.message}`); }
  }

  let pushed = 0;
  if (store.pending.length) {
    const batch = store.pending;
    try {
      await pushDiscord(batch, `🏠 新物件 ${batch.length} 筆`);
      pushed = batch.length;
      store.pending = [];
    } catch (e) {
      log.push(`Discord 傳送失敗，下次再試：${e.message}`); // 物件留在待送清單，不會漏掉
    }
  }

  let linePushed = 0;
  if (lineEnabled()) {
    try { linePushed = await flushLine(now); } catch (e) { log.push(`LINE 傳送失敗，下次再試：${e.message}`); }
  }

  saveAndPush();
  return { newFound: newItems.length, pushed, ownerCount, ownerDrops, ownerPushed, landCount, landPushed, linePushed, excluded, duplicatesSkipped: dups, ycChecked: ycTried, ycOk: ycTried ? ycAllOk : null, syFull, log, counts };
}

// ---------- 主程式：在 LOOP_MINUTES 內，每 CHECK_EVERY_MIN 分鐘檢查一次 ----------
async function main() {
  const start = Date.now();
  if (CONFIG.TEST_LINE) {
    if (!lineEnabled()) throw new Error('還沒設定 LINE_TOKEN 或 LINE_TO（GitHub → Settings → Secrets and variables → Actions）');
    await postLine([{ type: 'text', text: '✅ 測試成功！之後新物件會彙整傳到這裡。' }]);
    console.log('LINE 測試訊息已送出');
    return;
  }
  if (CONFIG.TEST_SEND) { console.log(JSON.stringify(await checkOnce(), null, 2)); return; }
  // 清晨被排程叫醒：等到 8 點就結束，由接力啟動當天第一輪；離 8 點太久就直接結束
  if (isSkipHour(start)) {
    const tw = new Date(start + 8 * 3600e3);
    const waitMin = CONFIG.SKIP_HOURS[1] * 60 - (tw.getUTCHours() * 60 + tw.getUTCMinutes());
    if (waitMin <= CONFIG.MAX_WAIT_MIN) { console.log(`還沒到 8 點，等 ${waitMin} 分鐘`); await sleep(waitMin * 60e3); }
    else console.log('休息時段，結束');
    return;
  }
  while (Date.now() - start < CONFIG.LOOP_MINUTES * 60e3) {
    const t0 = Date.now();
    if (isSkipHour(t0)) { console.log(`台灣時間 ${twHour(t0)} 點，休息時段不檢查，結束`); break; }
    try {
      const r = await checkOnce();
      console.log(new Date(t0 + 8 * 3600e3).toISOString().slice(11, 16), JSON.stringify(r));
    } catch (e) { console.log('本輪發生錯誤：', e.message); }
    const wait = CONFIG.CHECK_EVERY_MIN * 60e3 - (Date.now() - t0);
    if (Date.now() - start + wait >= CONFIG.LOOP_MINUTES * 60e3) break;
    if (wait > 0) await sleep(wait);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
