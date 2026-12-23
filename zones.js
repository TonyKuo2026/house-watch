// 塭仔圳重劃區的範圍設定：地段、路名、社區門牌。要增減只改這個檔案
// 門牌對照自內政部實價登錄歷年成交與店長確認的清單；標「推定」的是依門牌連號推測
const LAND_SECTIONS = ['貴仁段', '新貴段', '興仁段', '同興段', '環漢段', '莊福段', '信華段'];

const seq = (a, b, step = 2) => { const r = []; for (let i = a; i <= b; i += step) r.push(i); return r; };
// [社區, 行政區(空白=都算), 路名, 門牌號碼, 最早完工年月(民國，選填)]
const COMMUNITIES = [
  ['明日城-初日', '', '信華一街', seq(5, 31)],
  ['明日城II 天青特區', '', '信華一街', seq(39, 55)],
  ['明日城雲開', '', '信華一街', [62]],
  ['明日城雲開', '', '信華六街', seq(10, 22)],
  ['明日城-御風', '', '信華六街', seq(1, 23)],
  ['明日城2勝華迎家', '', '信華五街', seq(110, 132)],
  ['新潤潤見築', '', '信華二街', seq(1, 29)],
  ['築億峰尚', '', '信華五街', seq(1, 9)],
  ['鴻承知青', '', '信華五街', seq(45, 67)],
  ['佳鋐運', '', '信華五街', seq(149, 159)],
  ['沐光', '', '信華五街', seq(161, 175)],
  ['荷築', '', '信華八街', seq(2, 16)],
  ['新莊海悅花園', '新莊區', '坡雅路', seq(51, 65)],
  ['幸福滿滿', '泰山區', '坡雅路', seq(139, 143)],
  ['閱讀台灣', '', '莊泰路', seq(968, 1006)],
  ['景賀', '', '莊泰路', seq(1086, 1108)],
  ['文華閱', '', '莊泰路', seq(1128, 1148)],
  ['新潤A5', '', '莊泰路', seq(1621, 1649)],
  ['新潤A5 II 大道鎏域', '泰山區', '幸福路', seq(1228, 1256)],
  ['新潤A5 II 大道鎏域', '泰山區', '新北大道五段', seq(115, 123)],
  ['華固一莊', '', '莊田路', seq(66, 80)],
  ['新泰美', '新莊區', '中環路二段', seq(453, 473)],
  // 塭仔圳外，店長另外指定
  ['力麒家家富富', '新莊區', '中環路二段', seq(220, 232)],
  ['瀚羽蒔光', '新莊區', '中正路', seq(374, 390), 11300],
  ['瀚羽蒔光', '新莊區', '中環路二段', seq(2, 20), 11300],
  ['翔譽天心', '新莊區', '中正路', seq(362, 372), 10000],
];
// 這些路上的成交一律算塭仔圳，對不到社區就只寫門牌
const ZONE_ROADS = /信華[一二三四五六七八九十]+街|莊泰路|莊田路|坡雅路|領航路|國營路|懋德路|環泰[一二三]路|新富[一二三四]路/;
// 預售屋：建案名稱或位置符合就算
const PRESALE_NAMES = /築.?滿滿|義泰華|義泰信|百達莊園|宏道豐|科達花園|國鉅興|勝輝凰邸|景賀|瀚羽蒔光|閱讀台灣|華固一莊|大道鎏域|新潤A5/;

const norm = (s) => String(s || '').normalize('NFKC').replace(/\s/g, '');
function community(district, addr, built) {
  const a = norm(addr);
  for (const [name, d, road, nums, minBuilt] of COMMUNITIES) {
    if (d && d !== district) continue;
    const m = a.match(new RegExp(`${road}(\\d+)號`));
    if (!m || !nums.includes(+m[1])) continue;
    if (minBuilt && !(Number(built) / 100 >= minBuilt)) continue;
    return name;
  }
  return null;
}
const landSection = (addr) => { const a = norm(addr); return LAND_SECTIONS.find((s) => a.includes(s)) || null; };
module.exports = { LAND_SECTIONS, COMMUNITIES, ZONE_ROADS, PRESALE_NAMES, norm, community, landSection };
