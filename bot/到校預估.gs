/**
 * 到校預估：幾點到 557 站牌（捷運到站牌.gs 算的）→ 幾點到東吳。11/29 改成「有效班次模型」（說明在 有效班次模型.md）：
 *   有效時間 V＝到捷運士林站＋5 分（走到士林國中、捷運士林站站牌都約 5 分）。V 以前到站的車搭不到
 *   V 之後第一台幾點來：
 *     B 上一班推算：即時資料知道上一台幾點過站牌，就用這個時段的班距（預測表557.gs 的 P557_HW）一台一台往後抽 200 次
 *     A 歷史同時段：不知道上一台（出發時間規劃、即時資料抓不到）就用前幾天同時段「第一台要等幾分」（P557_WAIT）
 *     範圍取中間 80%（P557_LEVEL）；到東吳＝車到站牌＋這個時段的車程（P557_RIDE，一起抽）
 *   排隊：不再「尖峰一律等一班」，改給這個時段「第一台會留人」的機率（P557_SKIP，用車上人數推估：塞滿、而且下一台也塞滿）
 *   出發時間規劃（要保證趕上）：第一台會留人 ≥15% 就用「下一台」的最晚時間
 */

const P557_STOPS = ['捷運士林站', '士林國中'];
const P557_CODE = { 捷運士林站: '171189', 士林國中: '171188' };  // 去程站牌代號（到站紀錄.gs 的 DYNA_STOPS）
const P557_NEXT = { 捷運士林站: '171190', 士林國中: '171189' };  // 下一站：車剛開到這裡，大約 1 分鐘前過站
const P557_SIMS = 200;
const P557_HW_WINDOW = 30;    // 班距用前後 30 分鐘的樣本
const P557_RIDE_WINDOW = 15;  // 車程用前後 15 分鐘的樣本
const P557_MAX_WAIT = 45;     // 中位數要等超過 45 分：當作沒有預測
const P557_LAST_MIN = 60;     // 上一台超過 60 分鐘前過站就不用（多半是資料斷了）
const P557_SKIP_NEXT = 15;    // 第一台會留人 ≥15%：出發時間規劃改用下一台的最晚時間

/** 「下一台比這台晚幾分」的範圍：[下限, 中位數, 上限] → 「4–11 分」（一樣就「約 6 分」） */
function p557GapSpan_(g) {
  const a = Math.max(1, Math.floor(g[0])), b = Math.max(1, Math.ceil(g[2]));
  return a === b ? a + ' 分' : a + '–' + b + ' 分';
}

/** 固定種子的亂數（同一分鐘查，結果一樣） */
function p557Rand_(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 樣本 [[時刻, 值]]：時刻前後 w 分鐘的值；少於 min 筆就用全部 */
function p557Near_(rows, td, w, min) {
  const near = rows.filter(r => Math.abs(r[0] - td) <= w).map(r => r[1]);
  return near.length >= min ? near : rows.map(r => r[1]);
}

function p557Quantile_(xs, q) {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

/** 這個時段的排隊機率：{ pct：第一台會留人 %, back：排在後面上不去 %（人平均陸續來時，比較低的估計） } */
function p557Skip_(stop, minute) {
  // 每 1 分鐘一個點（前後 7 分鐘的滑動平均），取那一分鐘
  const row = (P557_SKIP[stop] || []).filter(r => Math.abs(r[0] - Math.floor(minute)) < 0.5)[0];
  return row ? { pct: row[1], back: row[2] } : { pct: 0, back: 0 };
}

/**
 * 核心：stop 站牌，atStop（有效時間 V）之後第一台、下一台幾點來，搭上各自幾點到東吳。
 * now、last：查的時刻、上一台過站牌的時刻（兩個都有就用上一班推算，不然用歷史同時段）。
 * 回傳 { first, school, next, nextSchool }（各是 [下限, 中位數, 上限]，從 atStop 算起幾分鐘）、last（有用到的上一台）；沒有預測回 null
 */
function p557Predict_(stop, atStop, now, last) {
  if (Number(Utilities.formatDate(atStop, TZ, 'u')) >= 6) return null;
  const minute = mrtMinuteOfDay_(atStop); // 捷運到站牌.gs
  let wait = null;
  (P557_WAIT[stop] || []).forEach(r => { if (Math.abs(r[0] - minute) <= 5 && (!wait || Math.abs(r[0] - minute) < Math.abs(wait[0] - minute))) wait = r; });
  if (!wait) return null; // 07:00–18:30 以外沒有資料
  const hw = td => p557Near_(P557_HW[stop], td, P557_HW_WINDOW, 8);
  const ride = td => p557Near_(P557_RIDE[stop], td, P557_RIDE_WINDOW, 5);
  const rnd = p557Rand_(Math.round(atStop.getTime() / 60000) * 2 + (stop === '士林國中' ? 1 : 0));
  const pick = a => a[Math.floor(rnd() * a.length)];
  const ahead = now ? (atStop.getTime() - now.getTime()) / 60000 : 0;
  const useLast = !!(now && last && last <= now && now - last <= P557_LAST_MIN * 60000 && ahead >= 0);
  const out = { first: [], school: [], next: [], nextSchool: [] };
  for (let i = 0; i < P557_SIMS; i++) {
    let t;
    if (useLast) {
      // 上一台 el 分鐘前過站，到現在都沒來車：第一個班距只抽比 el 長的
      const el = (now.getTime() - last.getTime()) / 60000;
      const clock = mrtMinuteOfDay_(now);
      const pool = hw(clock).filter(h => h > el);
      let a = (pool.length ? pick(pool) : el + pick(hw(clock)) * 0.5) - el; // 從現在算起幾分鐘
      for (let k = 0; a < ahead && k < 50; k++) a += pick(hw(clock + a));
      t = a - ahead;
    } else {
      t = pick(wait.slice(1));
    }
    const t2 = t + pick(hw(minute + t));
    out.first.push(t);
    out.next.push(t2);
    out.school.push(t + pick(ride(minute + t)));
    out.nextSchool.push(t2 + pick(ride(minute + t2)));
  }
  const lo = (1 - P557_LEVEL) / 2;
  const span = xs => [p557Quantile_(xs, lo), p557Quantile_(xs, 0.5), p557Quantile_(xs, 1 - lo)];
  const r = { stop, first: span(out.first), school: span(out.school), next: span(out.next), nextSchool: span(out.nextSchool), last: useLast ? last : null,
    gap: span(out.next.map((t2, i) => t2 - out.first[i])) }; // 下一台比這台晚幾分（同一次模擬裡相減，不會跟第一台的範圍重疊）
  return r.first[1] > P557_MAX_WAIT ? null : r;
}

/**
 * 上一台幾點過這個站牌（往東吳）：先看「557動態紀錄」（每分鐘記一次，到站紀錄.gs），沒有就直接抓公車動態網站
 * （車在這站 → 那個時間；車剛到下一站 → 往前推 1 分鐘）。60 分鐘內都沒有就回 null。結果快取 30 秒
 */
function p557LastPass_(stop, now) {
  const cache = CacheService.getScriptCache();
  const key = 'p557_last_' + P557_CODE[stop] + '_' + Math.floor(now.getTime() / 30000);
  const hit = cache.get(key);
  if (hit) return hit === 'none' ? null : new Date(Number(hit));
  const code = P557_CODE[stop];
  const from = now.getTime() - P557_LAST_MIN * 60000;
  let best = null;
  const take = t => { if (t && t.getTime() <= now.getTime() && t.getTime() >= from && (!best || t > best)) best = t; };
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('557動態紀錄');
    const n = sheet ? sheet.getLastRow() : 0;
    if (n > 1) {
      const rows = sheet.getRange(Math.max(2, n - 299), 1, Math.min(300, n - 1), 7).getValues();
      rows.forEach(r => { if (r[2] === '往東吳' && String(r[3]) === code) take(r[6] instanceof Date ? r[6] : new Date(r[6])); });
    }
  } catch (e) {
    console.error('557動態紀錄讀不到：' + e);
  }
  if (!best) {
    try {
      const res = UrlFetchApp.fetch(DYNA_URL, { muteHttpExceptions: true }); // 到站紀錄.gs
      if (res.getResponseCode() === 200) {
        dynaParse_(JSON.parse(res.getContentText()), now).events.forEach(e => {
          if (e.dir !== '往東吳') return;
          if (e.stop === code) take(e.at);
          else if (e.stop === P557_NEXT[stop]) take(new Date(e.at.getTime() - 60000));
        });
      }
    } catch (e) {
      console.error('557 動態抓不到：' + e);
    }
  }
  cache.put(key, best ? String(best.getTime()) : 'none', 30);
  return best;
}

// ===== 車上人數（機器學習，12/1）：預測「你要搭的那台」離開捷運士林站時車上幾人 =====
// 模型在 擁擠模型557.gs（tools/匯出Bot預測表557.py 產生），5 天輪流考試每天都比只看歷史準（平均差 5.7–7.2 人）。
// 只在認得出是哪一台時才給：
//   near ：有一台車已經開過士林國中、還沒到士林站，而且你到站牌時它還沒來 → 用它離開國中的人數
//   early：還沒有車開過國中，你 10 分鐘內就到站牌 → 你要搭的就是上一台之後的下一台
const P557_CROWD_CODE = { mrt: '171189', jhs: '171188', next: '171190' };
const P557_JHS_TO_MRT = 3;     // 國中 → 捷運士林站約 3 分（5 天中位數 3.1 分）
const P557_CROWD_AHEAD = 10;   // early 只在 10 分鐘內到站牌時給（再晚，中間可能還會先過一台）
const P557_FULL = 65;          // 實測 64–67 人就滿

/** 走樹：P557_CROWD[name] 對 x（陣列，null＝不知道）的預測 */
function p557CrowdModel_(name, x) {
  const m = P557_CROWD[name];
  let s = m.base;
  m.trees.forEach(nodes => {
    let i = 0;
    while (!nodes[i][5]) {
      const v = x[nodes[i][0]];
      i = v == null || v !== v ? (nodes[i][6] ? nodes[i][2] : nodes[i][3]) : (v <= nodes[i][1] ? nodes[i][2] : nodes[i][3]);
    }
    s += nodes[i][4];
  });
  return s;
}

/** 最近 60 分鐘往東吳的到站／離站紀錄 [{ bus, stop, arrived, at（毫秒）, riders（數字或 null） }]：先看 557動態紀錄，沒有就抓網站。快取 30 秒 */
function p557Recent_(now) {
  const cache = CacheService.getScriptCache();
  const key = 'p557_recent_' + Math.floor(now.getTime() / 30000);
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const from = now.getTime() - P557_LAST_MIN * 60000;
  const num = v => (v === '' || v == null || !isFinite(Number(v)) ? null : Number(v));
  let out = [];
  const keep = e => { if (e.at <= now.getTime() && e.at >= from) out.push(e); };
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('557動態紀錄');
    const n = sheet ? sheet.getLastRow() : 0;
    if (n > 1) {
      sheet.getRange(Math.max(2, n - 299), 1, Math.min(300, n - 1), 9).getValues().forEach(r => {
        if (r[2] !== '往東吳') return;
        const at = r[6] instanceof Date ? r[6] : new Date(r[6]);
        keep({ bus: String(r[1]), stop: String(r[3]), arrived: r[5] === '到站', at: at.getTime(), riders: num(r[8]) });
      });
    }
  } catch (e) {
    console.error('557動態紀錄讀不到：' + e);
  }
  if (!out.length) {
    try {
      const res = UrlFetchApp.fetch(DYNA_URL, { muteHttpExceptions: true }); // 到站紀錄.gs
      if (res.getResponseCode() === 200) {
        dynaParse_(JSON.parse(res.getContentText()), now).events.forEach(e => {
          if (e.dir === '往東吳') keep({ bus: e.bus, stop: e.stop, arrived: e.arrived, at: e.at.getTime(), riders: num(e.riders) });
        });
      }
    } catch (e) {
      console.error('557 動態抓不到：' + e);
    }
  }
  out.sort((a, b) => a.at - b.at);
  cache.put(key, JSON.stringify(out), 30);
  return out;
}

/**
 * 你在 atStop 走到捷運士林站站牌，要搭的那台離開士林站時大約幾人。r 是 p557Predict_ 的結果（early 用第一台的中位數當到站時間）。
 * 回傳 { n, mode: 'near'|'early', err }；認不出是哪一台、或沒有模型就回 null
 */
function p557Crowd_(atStop, now, r) {
  // 12/1 團隊決定先不用：指令碼屬性 P557_CROWD_ON 設成 1 才開（也要貼上 擁擠模型557.gs）
  if (PROPS.getProperty('P557_CROWD_ON') !== '1') return null;
  if (!now || typeof P557_CROWD === 'undefined' || !r) return null;
  const C = P557_CROWD_CODE;
  const ev = p557Recent_(now);
  const min = ms => mrtMinuteOfDay_(new Date(ms)); // 捷運到站牌.gs
  // 上一台：最後一台過士林站（或剛到下一站，往前推 1 分）的車；人數用它離開士林站時的人數，沒有就用下一站的
  let last = null;
  ev.forEach(e => {
    if (e.stop !== C.mrt && e.stop !== C.next) return;
    const t = e.stop === C.next ? e.at - 60000 : e.at;
    if (!last || t > last.t) last = { bus: e.bus, t };
  });
  let prev = null;
  if (last) {
    const mine = ev.filter(e => e.bus === last.bus && e.riders != null && e.at >= last.t - 5 * 60000);
    const left = mine.filter(e => e.stop === C.mrt && !e.arrived).pop() || mine.filter(e => e.stop === C.next).pop();
    prev = left ? left.riders : null;
  }
  // 10 分鐘內離開國中、之後還沒到士林站的車（最早離開國中的那台會先到）
  const reached = (bus, after) => ev.some(e => e.bus === bus && (e.stop === C.mrt || e.stop === C.next) && e.at >= after);
  let coming = null;
  ev.forEach(e => {
    if (e.stop !== C.jhs || e.arrived || e.riders == null || e.at < now.getTime() - 10 * 60000 || reached(e.bus, e.at)) return;
    if (!coming || e.at < coming.at) coming = e;
  });
  let x, mode;
  if (coming) {
    const arrive = coming.at + P557_JHS_TO_MRT * 60000;
    if (atStop.getTime() > arrive + 60000) return null; // 這台你趕不上，要搭的是後面還沒開過國中的車
    const tod = min(arrive);
    x = [tod, last ? Math.max(0, (arrive - last.t) / 60000) : null, prev, coming.riders];
    mode = 'near';
  } else {
    if ((atStop.getTime() - now.getTime()) / 60000 > P557_CROWD_AHEAD || !last) return null;
    const tod = mrtMinuteOfDay_(atStop) + r.first[1];
    x = [tod, tod - min(last.t), prev];
    mode = 'early';
  }
  const n = Math.max(0, Math.min(75, Math.round(p557CrowdModel_(mode, x))));
  return { n, mode, err: P557_CROWD[mode].err };
}

/** 卡片上的字：「約 46 人」，60 人以上加「接近滿車」 */
function p557CrowdText_(c) {
  return '約 ' + c.n + ' 人' + (c.n >= 60 ? '（接近滿車）' : '');
}

/**
 * 從這個站牌、atStop 這一刻開始等車，幾點到東吳（出發時間規劃、網頁用；不看即時資料）。
 * 回傳 { stop, peak, early, late, queuePct, text }：early＝搭上第一台的下限；late＝上限，第一台會留人 ≥15% 就用下一台的上限。查不到回 null
 */
function p557Estimate_(stop, atStop) {
  const r = p557Predict_(stop, atStop, null, null);
  if (!r) return null;
  const skip = p557Skip_(stop, mrtMinuteOfDay_(atStop));
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const early = new Date(atStop.getTime() + Math.floor(r.school[0]) * 60000);
  const peak = skip.pct >= P557_SKIP_NEXT;
  const late = new Date(atStop.getTime() + Math.ceil(peak ? r.nextSchool[2] : r.school[2]) * 60000);
  return { stop, peak, early, late, queuePct: skip.pct,
    text: `${hm(early)}–${hm(late)} 到東吳` + (skip.pct >= 10 ? `（第一台會留人約 ${skip.pct}%` + (peak ? '，已算進等下一台）' : '）') : '') };
}

/** 兩個站牌都算，推薦最晚時間比較早的（一樣就捷運站） */
function p557Both_(atStop) {
  const all = P557_STOPS.map(s => p557Estimate_(s, atStop)).filter(Boolean);
  if (!all.length) return null;
  const best = all.reduce((a, b) => (b.late < a.late ? b : a));
  return { best, all };
}

/**
 * 以車為主（11/28 團隊建議，11/29 換成有效班次模型）：「你到站牌之後第一台幾點來、上不上得去、搭上幾點到、下一台幾點來、錯過幾點到」。
 * 時間用捷運士林站當基準（同一台車在國中上車，到東吳時間一樣）。給 now 就抓即時資料「上一台幾點過站」用上一班推算。
 * 回傳 { lines, early, late, peak, qm, qj, tip, how, first, arrive, next, nextArrive }，沒有預測回 null
 */
function p557Bus_(atStop, now) {
  const stop = '捷運士林站';
  if (Number(Utilities.formatDate(atStop, TZ, 'u')) >= 6) return null;
  const last = now ? p557LastPass_(stop, now) : null;
  const r = p557Predict_(stop, atStop, now || null, last);
  if (!r) return null;
  const minute = mrtMinuteOfDay_(atStop);
  const at = m => new Date(atStop.getTime() + m * 60000);
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const span = x => { const a = hm(at(Math.floor(x[0]))), b = hm(at(Math.ceil(x[2]))); return a === b ? '約 ' + a : a + '–' + b; };
  const qm = p557Skip_(stop, minute).pct;
  const qj = p557Skip_('同一台在國中', minute).pct; // 同一台車在國中留人的比例（不能用國中自己那列：同一分鐘兩站等的常常不是同一台）
  const gapText = p557GapSpan_(r.gap);
  const how = r.last ? `上一台 ${hm(r.last)} 過站，用班距往後推` : '依前幾天同時段';
  const lines = [
    `🚌 ${span(r.first)} 之間會來一台 557（${hm(atStop)} 到站牌之後的第一台；${how}）`,
    '　' + (qm >= 10 ? `排隊：這個時段約 ${qm}% 的時候第一台會留人，排在後面可能上不去，就搭下一台`
      : qm > 0 ? `排隊：這個時段大多上得去（第一台會留人約 ${qm}%）` : '排隊：這個時段通常不用排'),
    `🏫 搭上這台：${span(r.school)} 到東吳`,
    `⏭️ 下一台在這台之後約 ${gapText}來；錯過這台，${span(r.nextSchool)} 到東吳`,
  ];
  // 尖峰一律建議走去國中（團隊 11/29 決定）：同一台車在國中先上車，不用跟捷運站一起排，到校時間一樣。
  // 尖峰＝這個時段捷運站第一台會留人 ≥10%（團隊對尖峰的定義：到站牌的第一台可能上不去）。
  // 卡片列出同一台車在國中留人的比例，跟捷運站並列。車先經過國中、約 3 分後才到捷運站，所以提醒要提早到
  let crowd = null;
  try { crowd = p557Crowd_(atStop, now || null, r); } catch (e) { console.error('車上人數算不出來：' + e); }
  if (crowd) lines.splice(2, 0, `　車上人數（AI 預測）：這台離開士林站時${p557CrowdText_(crowd)}（滿車約 ${P557_FULL} 人，誤差約 ±${Math.round(crowd.err)} 人）`);
  const peak = qm >= 10;
  const tip = peak;
  if (tip) lines.push(`💡 尖峰建議走去士林國中站牌排：同一台車在國中先上車（國中留人約 ${qj}%，捷運站約 ${qm}%）；車約早 3 分經過國中，要提早到`);
  return { lines, early: at(Math.floor(r.school[0])), late: at(Math.ceil(r.nextSchool[2])), peak, qm, qj, tip, how, crowd,
    first: span(r.first), arrive: span(r.school), next: span(r.next), nextArrive: span(r.nextSchool), nextWait: gapText };
}

// ===== 預估到達時間的卡片（11/28 團隊的設計稿：預計抵達、01 前往士林站、02 557 搭乘建議、03 更推薦的上車地點） =====

const ETA_UI = { // 跟卡片.gs 的 UI 同一套顏色：重點色磚紅（變數名稱沿用設計稿的 green）
  green: '#A63A2B', greenSoft: '#F7DCD5', greenBg: '#FBF1EE', greenInk: '#7A2A1F', ink: '#111827', muted: '#6B7280',
  line: '#E5E7EB', panel: '#EEF2F7', track: '#CBD5E1', orange: '#F59E0B', calm: '#64748B', amber: '#B45309' };

function etaTx_(text, size, color, extra) {
  return Object.assign({ type: 'text', text: String(text), size: size, color: color || ETA_UI.ink, wrap: true, lineSpacing: /^(xl|xxl|3xl)$/.test(size) ? undefined : '5px' }, extra || {});
}

/** 左邊標籤、右邊數值的一列 */
function etaRow_(label, value) {
  return { type: 'box', layout: 'horizontal', margin: 'md', contents: [
    etaTx_(label, 'sm', ETA_UI.muted, { flex: 1 }),
    etaTx_(value, 'md', ETA_UI.ink, { weight: 'bold', align: 'end', flex: 0 }),
  ] };
}

/**
 * 設計稿版型（白底、綠色大字、01／02／03 分段），所有新版卡片都用這個。spec：
 *   kicker    最上面的小字（例：今日通勤預測）
 *   heading   粗體標題（例：預計抵達東吳）
 *   big       綠色大字（例：09:35–09:40）
 *   subs      大字下面的小字（陣列）
 *   sections  [{ title, badge, big, bigNote, note, queue: { pct, busy }, rows: [[標籤, 值]], subTitle, subRows }]
 *   tip       { title, name, pct, pctLabel, text }（淺綠色框）
 *   warns     要注意的事（琥珀色字）
 *   footnote  最下面的小字
 *   buttons   [[按鈕上的字, 傳出的字]]，第一顆是綠色主要按鈕
 *   alt       純文字版（通知預覽、訊息紀錄）
 */
function designCard_(spec) {
  const body = [];
  if (spec.kicker) body.push(etaTx_(spec.kicker, 'xs', ETA_UI.muted));
  if (spec.heading) body.push(etaTx_(spec.heading, 'md', ETA_UI.ink, { weight: 'bold', margin: 'sm' }));
  if (spec.big) body.push(etaTx_(spec.big, 'xxl', ETA_UI.green, { weight: 'bold', margin: 'sm' }));
  (spec.subs || []).forEach(t => body.push(etaTx_(t, 'xs', ETA_UI.muted, { margin: 'sm' })));
  (spec.sections || []).forEach(sec => {
    body.push({ type: 'separator', margin: 'lg', color: ETA_UI.line });
    const head = [etaTx_(sec.title, 'md', ETA_UI.ink, { weight: 'bold', flex: 1 })];
    if (sec.badge) {
      head.push({ type: 'box', layout: 'vertical', flex: 0, backgroundColor: ETA_UI.greenSoft, cornerRadius: '12px', paddingAll: '4px', paddingStart: '8px', paddingEnd: '8px',
        contents: [etaTx_(sec.badge, 'xxs', ETA_UI.greenInk, { wrap: false })] });
    }
    body.push({ type: 'box', layout: 'horizontal', margin: 'lg', alignItems: 'center', contents: head });
    if (sec.note) body.push(etaTx_(sec.note, 'xs', ETA_UI.muted, { margin: 'xs' }));
    if (sec.big) body.push(etaTx_(sec.big, 'xl', ETA_UI.green, { weight: 'bold', margin: 'md' }));
    if (sec.bigNote) body.push(etaTx_(sec.bigNote, 'xs', ETA_UI.muted, { margin: 'xs' }));
    if (sec.queue) {
      const pct = Math.max(0, Math.min(100, Math.round(sec.queue.pct)));
      body.push({ type: 'box', layout: 'vertical', margin: 'md', backgroundColor: ETA_UI.panel, cornerRadius: '12px', paddingAll: '12px', contents: [
        { type: 'box', layout: 'horizontal', contents: [
          etaTx_('排隊機率', 'sm', ETA_UI.muted, { flex: 1 }),
          etaTx_(pct + '%', 'md', ETA_UI.ink, { weight: 'bold', align: 'end', flex: 0 }),
        ] },
        { type: 'box', layout: 'vertical', margin: 'sm', height: '8px', cornerRadius: '4px', backgroundColor: ETA_UI.track,
          contents: [{ type: 'box', layout: 'vertical', width: Math.max(pct, 1) + '%', height: '8px', cornerRadius: '4px',
            backgroundColor: sec.queue.busy ? ETA_UI.orange : ETA_UI.calm, contents: [{ type: 'filler' }] }] },
      ].concat(sec.queue.note ? [etaTx_(sec.queue.note, 'xs', ETA_UI.muted, { margin: 'sm' })] : []) });
    }
    (sec.rows || []).forEach(r => body.push(etaRow_(r[0], r[1])));
    if (sec.subTitle) body.push(etaTx_(sec.subTitle, 'md', ETA_UI.ink, { weight: 'bold', margin: 'lg' }));
    if (sec.subNote) body.push(etaTx_(sec.subNote, 'xxs', ETA_UI.muted, { margin: 'xs' }));
    (sec.subRows || []).forEach(r => body.push(etaRow_(r[0], r[1])));
  });
  if (spec.notice) {
    // 提醒面板（例：目前無法預測 557 班次）：淡磚紅底、磚紅粗體標題、說明
    body.push({ type: 'box', layout: 'vertical', margin: 'lg', backgroundColor: ETA_UI.greenBg, cornerRadius: '12px', paddingAll: '14px', contents: [
      etaTx_(spec.notice.title, 'md', ETA_UI.green, { weight: 'bold' }),
      etaTx_(spec.notice.text, 'sm', ETA_UI.ink, { margin: 'sm' }),
    ] });
  }
  if (spec.tip) {
    const t = spec.tip;
    body.push({ type: 'separator', margin: 'lg', color: ETA_UI.line });
    body.push({ type: 'box', layout: 'vertical', margin: 'lg', backgroundColor: ETA_UI.greenBg, cornerRadius: '12px', paddingAll: '14px', contents: [
      // 11/29 團隊設計稿：標題磚紅小字（不放燈泡）、站名粗體、磚紅大字 %、灰色說明
      etaTx_(t.title, 'sm', ETA_UI.green, { weight: 'bold' }),
      etaTx_(t.name, 'md', ETA_UI.ink, { weight: 'bold', margin: 'md' }),
      { type: 'box', layout: 'baseline', margin: 'sm', contents: [
        etaTx_(t.pct, 'xl', ETA_UI.green, { weight: 'bold', flex: 0 }),
        etaTx_(t.pctLabel, 'xs', ETA_UI.green, { margin: 'sm', flex: 0 }),
      ] },
      etaTx_(t.text, 'xs', ETA_UI.muted, { margin: 'sm' }),
    ].concat(t.extra ? [etaTx_(t.extra, 'xs', ETA_UI.muted, { margin: 'xs' })] : []) });
  }
  (spec.warns || []).forEach(w => body.push(etaTx_('⚠️ ' + w, 'sm', ETA_UI.amber, { margin: 'md' })));
  if (spec.footnote) body.push(etaTx_(spec.footnote, 'xxs', ETA_UI.muted, { margin: 'lg' }));
  const chip = (item, primary) => ({ type: 'box', layout: 'vertical', backgroundColor: primary ? ETA_UI.green : ETA_UI.panel, cornerRadius: '10px', paddingAll: '15px',
    action: { type: 'message', label: item[0].slice(0, 20), text: item[1] },
    contents: [etaTx_(item[0], 'sm', primary ? '#FFFFFF' : ETA_UI.ink, { weight: 'bold', align: 'center' })] });
  return {
    type: 'flex',
    altText: String(spec.alt || [spec.heading, spec.big].filter(Boolean).join(' ')).slice(0, 400),
    contents: {
      type: 'bubble',
      body: { type: 'box', layout: 'vertical', paddingAll: '20px', paddingBottom: '0px', backgroundColor: '#FFFFFF', contents: body }, // 底下的距離交給按鈕區的 12px，跟上面一樣
      footer: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '20px', paddingTop: '12px', backgroundColor: '#FFFFFF',
        contents: (spec.buttons || []).map((b, i) => chip(b, i === 0)).concat([menuLink_()]) }, // 卡片.gs
    },
  };
}

/** 02 557 搭乘建議那一段（p557Bus_ 的結果） */
function etaBusSection_(b, title, simple) {
  return {
    title: title || '02 557 搭乘建議', badge: '建議班次', big: b.first.replace(/^約 /, ''), bigNote: '預估進站時間', // 11/29 團隊設計稿：說明精簡（上一班推算或歷史，寫在純文字版）
    queue: { pct: b.qm, busy: b.qm >= 10, note: b.qm >= 10 ? '可能需要排隊，若沒搭上可搭下一班。' : '大多可以直接上車。' },
    // 車上人數（AI 預測，12/1）：認得出是哪一台才有
    rows: b.crowd ? [['車上人數（AI 預測）', p557CrowdText_(b.crowd)]] : [],
    // simple（預估到達時間，11/29 設計稿）：下一班只列預計抵達東吳
    subTitle: '下一班備選', subRows: simple ? [['預計抵達東吳', b.nextArrive.replace(/^約 /, '')]]
      : [['進站時間', '這台之後約 ' + b.nextWait], ['抵達東吳', b.nextArrive.replace(/^約 /, '')]],
  };
}

function etaTipOf_(b) {
  return b.tip ? { title: '03 替代上車地點', name: '士林國中站', pct: Math.round(b.qj) + '%', pctLabel: '預估排隊機率',
    text: '士林站排隊機率 ' + Math.round(b.qm) + '%，建議改至此站上車，預計抵達時間相近。' } : null;
}

/** 預估到達時間：spec：{ origin, leg: { title, note, rows }, bus, alt, simple }
 *  simple（11/29 設計稿，預估到達時間都用這個）：大字下面只有出發地、下一班只列到東吳；尖峰的替代上車地點（國中）照樣放 */
function etaCard_(spec) {
  const b = spec.bus;
  return designCard_({
    kicker: '預估到達時間', heading: '預計抵達東吳', big: b.arrive.replace(/^約 /, ''),
    // 大字是搭上第一台；第一台會留人 ≥10% 時，下面加一句沒搭上幾點到（11/29 團隊決定）
    subs: [spec.origin].concat(!spec.simple && b.qm >= 10 ? ['第一台約 ' + Math.round(b.qm) + '% 會留人', '沒搭上：' + b.nextArrive.replace(/^約 /, '') + ' 到東吳'] : []),
    sections: [{ title: spec.leg.title, note: spec.leg.note, rows: spec.leg.rows }, etaBusSection_(b, null, spec.simple)],
    tip: etaTipOf_(b), // 尖峰一律建議走去國中（團隊 11/29），精簡版也要有
    buttons: [['再查一次', '到校預估'], ['⏰ 出發時間規劃', '出門時間']],
    alt: spec.alt,
  });
}

/** 給學生看的幾行字 */
function p557Lines_(atStop, now) {
  const b = p557Bus_(atStop, now);
  return b ? b.lines : ['這個時間還沒有 557 的預測（目前只有平常日 07:00–18:30）'];
}

// ===== 在 LINE 裡完成：按按鈕 → LINE 自己的「傳送位置」畫面 → Bot 收到位置訊息 → 直接回幾點到東吳（不開外部網頁） =====

/** 「預估到達時間」的入口：現在出發，幾點到東吳（11/28 團隊設計稿；趕課倒推是另一顆按鈕「⏰ 出發時間規劃」） */
function etaButton_() {
  return dsCard_({ // 卡片.gs
    kicker: '通勤查詢與出發規劃', // 左上角放上一層的標題
    title: '📍 預估到達時間',
    blocks: [
      { h: '現在出發，幾點能到東吳？', first: true },
      { text: '傳送目前位置，Bot 將幫你估算：', muted: true },
      { panel: { lines: ['🚉 走到哪個捷運站或公車站', '🚌 建議搭乘哪班公車', '🕘 幾點到達東吳大學'], margin: 'md' } },
      { text: '如果已經在士林站，也可以直接選擇下方按鈕。', muted: true },
    ],
    // 傳送我的位置：LINE 內建的傳位置畫面（不開外部網頁）；選擇捷運站：不傳位置，自己選站
    buttons: [{ label: '📍 傳送我的位置', uri: 'https://line.me/R/nv/location/' }, ['🚇 選擇捷運站', '選擇捷運站'], ['🚉 我已經在士林站', '我已經在士林站'], ['⏰ 出發時間規劃', '出發時間規劃']],
    after: [{ panel: { title: '🛡️ 位置隱私說明', lines: ['位置僅用於計算通勤時間，不會記錄。'], quiet: true, margin: 'sm' } }],
  });
}

// 「選擇捷運站」：先選路線、再選站（取代以前傳位置後多推一張「最近的捷運站」）
const ETA_LINES = [['淡水信義線', 'R'], ['文湖線', 'BR'], ['松山新店線', 'G'], ['中和新蘆線', 'O'], ['板南線', 'BL'], ['環狀線', 'Y']];

function etaPickStation_(text) {
  const lineName = String(text).replace(/^選擇捷運站\s*/, '');
  const line = ETA_LINES.filter(l => l[0] === lineName)[0];
  if (!line) {
    return dsCard_({
      kicker: '預估到達時間', title: '🚇 選擇捷運站',
      lead: '先選捷運路線，再選你要出發的車站。剛傳過位置的話，會從你的位置算走到那一站的時間。',
      blocks: [{ chips: ETA_LINES.map(l => ({ label: l[0], text: '選擇捷運站 ' + l[0] })) }],
    });
  }
  // 轉乘站的代碼像「BL12/R10」：拆開找這條線的那一段，用它的號碼排順序
  const onLine = s => s[0].split('/').filter(c => c.replace(/[0-9]+$/, '') === line[1])[0];
  const num = s => Number(onLine(s).replace(/^[A-Z]+/, ''));
  const stations = MRT_STATIONS.filter(onLine).sort((a, b) => num(a) - num(b)); // 捷運到站牌.gs
  const chips = stations.map(s => { const nm = /站$/.test(s[1]) ? s[1] : s[1] + '站'; return { label: nm, text: '從' + nm + '出發' }; });
  if (line[1] === 'R') chips.splice(stations.filter(s => num(s) < 16).length, 0, { label: '士林站', text: '我已經在士林站' });
  return dsCard_({
    kicker: '預估到達時間', title: '🚇 ' + line[0],
    lead: '選你要出發的車站。',
    blocks: [{ chips: chips }],
    buttons: [['換一條路線', '選擇捷運站']],
    primaryCount: 0,
  });
}

/**
 * 收到位置：先暫存，再算。有選課就倒推，不然現在出發。
 * 位置暫存 10 分鐘，讓學生換站時不用再傳一次。
 */
function etaFromLocation_(lat, lng, uid) {
  const pending = etaPendingClass_(uid);
  if (pending) CacheService.getScriptCache().remove('eta_class_' + uid);
  const ctx = { lat: Number(lat), lng: Number(lng), pending: pending || null };
  if (uid) CacheService.getScriptCache().put('eta_loc_' + uid, JSON.stringify(ctx), ETA_LOC_MIN * 60);
  const here = [ctx.lat, ctx.lng];
  if (!isFinite(here[0]) || !isFinite(here[1]) || Math.abs(here[0]) > 90 || Math.abs(here[1]) > 180) return textCard_('定位格式不對，請再傳一次位置。');
  const nearby5 = mrtNearby_(here, 5);
  const byDist = nearby5.map(st => ({
    st: st,
    distMin: Math.ceil(mrtDistanceM_(here, st.at) * WALK_DETOUR / WALK_M_PER_MIN),
  })).sort((a, b) => a.distMin - b.distMin || a.st.m - b.st.m);
  const top3 = byDist.slice(0, 3);
  const mrtCands = top3.map(item => {
    const walk = mrtWalk_(here, item.st.at);
    return {
      type: 'mrt',
      leg: { st: item.st, walk: walk, nm: mrtStationName_(item.st), atStation: false },
      name: item.st.name,
      code: item.st.code,
    };
  });
  const now = cpNow_();
  let scored = [];
  if (pending) {
    const base = pending.day === '明天' ? addMin_(now, 24 * 60) : now;
    const classAt = timeOn_(base, pending.time);
    const building = BUILDINGS[pending.building] ? pending.building : '';
    const extra = crowdExtra_(classAt);
    const walkIn = walkMin_(building, CAMPUS);
    const mustArrive = addMin_(classAt, -(BUFFER_MIN + walkIn + extra.min));
    mrtCands.forEach(c => {
      const res = etaLatestDepart_(mustArrive, d => mrtAtStop_(c.leg, d));
      if (res && res.depart && !res.noData) {
        scored.push(Object.assign({}, c, { sortKey: res.depart.getTime(), depart: res.depart, detail: res }));
      }
    });
    scored.sort((a, b) => b.sortKey - a.sortKey);
  } else {
    mrtCands.forEach(c => {
      const atStop = mrtAtStop_(c.leg, now);
      if (!atStop) return;
      const bus = p557Bus_(atStop, now);
      if (!bus) return;
      const arrive = bus.late || bus.early;
      if (!arrive) return;
      scored.push(Object.assign({}, c, { sortKey: arrive.getTime(), arrive: arrive, atStop: atStop, bus: bus }));
    });
    try {
      const buses = nearbyBusCandidates_(here, now);
      buses.forEach(b => scored.push(b));
    } catch (e) { console.error(e); }
    scored.sort((a, b) => a.sortKey - b.sortKey);
  }
  if (!scored.length) {
    // B-2：週末等 scored 空時，用已精算的 mrtCands[0].leg，不再呼叫 mrtLeg_/mrtWalk_
    const leg = mrtCands.length ? mrtCands[0].leg : null;
    return leg ? etaResult_(ctx, leg) : textCard_('定位格式不對，請再傳一次位置。');
  }
  const best = scored[0];
  const alts = scored.slice(1, 3);
  let main;
  if (best.type === 'mrt') {
    main = pending ? etaClassFromHere_(best.leg, pending, now) : etaResult_(ctx, best.leg);
  } else {
    main = busArrivalCard_(best, now);
  }
  if (alts.length && main && typeof main === 'object') appendAltsToCard_(main, alts, !!pending);
  return main;
}

/** 依出發點算結果：有選課就倒推，不然現在出發 */
function etaResult_(ctx, leg) {
  const now = cpNow_(); // 共乘.gs：時間用共乘的時鐘（測試可以調）
  if (ctx.pending) return etaClassFromHere_(leg, ctx.pending, now);
  const atStop = mrtAtStop_(leg, now); // 捷運到站牌.gs
  const again = [['再查一次', '到校預估'], ['⏰ 出發時間規劃', '出門時間']];
  if (!atStop) return choices_(`從${leg.nm}出發：這個時間查不到捷運班次（捷運營運時間外）`, again, { title: '🚇 算不出來', badge: '預估到達時間' });
  const bus = p557Bus_(atStop, now);
  if (!bus) return etaNoBusCard_(leg, now, atStop, again);
  etaLog_('現在出發', '', atStop, { stop: '捷運士林站（基準）', early: bus.early, late: bus.late, peak: bus.peak });
  return etaCard_({ origin: '從' + leg.nm + '出發', leg: { title: leg.st.code === 'R16' ? '01 走到 557 站牌' : '01 前往士林站', rows: mrtRows_(leg, now, atStop) }, bus, simple: true,
    alt: '🚇 幾點到東吳\n' + mrtSteps_(leg, now, atStop).map(l => '・' + l).join('\n') + '\n\n' + bus.lines.join('\n') });
}

/**
 * 「從○○站出發」：換站重算。剛傳過位置（10 分鐘內）就從那個位置走過去；沒有就當成人已經在那一站。
 * 剛選好課（還沒傳位置）也會用這一站倒推幾點出門
 */
function etaFromStationText_(uid, name) {
  const st = mrtStationByName_(name); // 捷運到站牌.gs
  if (!st) return textCard_('找不到「' + name + '」這個捷運站。\n\n請打完整的站名，例如「從石牌站出發」「從台北車站出發」。');
  const raw = uid && CacheService.getScriptCache().get('eta_loc_' + uid);
  let ctx = null;
  try { ctx = raw ? JSON.parse(raw) : null; } catch (e) { ctx = null; }
  if (!ctx) {
    const pending = etaPendingClass_(uid);
    if (pending) CacheService.getScriptCache().remove('eta_class_' + uid);
    ctx = { lat: null, lng: null, pending: pending || null };
  }
  const leg = mrtLeg_(ctx.lat == null ? null : [ctx.lat, ctx.lng], st.code);
  return etaResult_(ctx, leg);
}


// ===== 出發時間規劃：趕課 → 倒推最晚幾點出門（11/28：跟預估到達時間同一套算法，按鈕分開） =====

const ETA_CLASS_WAIT_MIN = 30; // 選好課以後，幾分鐘內傳位置都算這堂課
const ETA_LOC_MIN = 10;         // 位置暫存幾分鐘（讓學生換站，不寫進試算表）
let etaLastClass_ = null;      // 這次回覆的出門建議卡片是哪一堂課（比較器.gs 的 planReply_ 設定，Code.gs 回覆後記到這個人身上）
const ETA_SEARCH_MIN = 180;    // 最多往前找幾分鐘

/** 從東吳站牌下車的時間：有預測就回 { best, at }（一律用最晚時間，上不去機率高就算到下一台），沒有預測回 null */
function etaArriveSchool_(atStop) {
  const r = p557Both_(atStop);
  if (!r) return null;
  return { best: r.best, at: r.best.late };
}

/**
 * 倒推：最晚幾點出發，557 還能在 mustArrive 前到東吳。
 * atStopOf(出發時刻) → 幾點到 557 站牌（Date，搭不到捷運回 null）。
 * 回傳 { depart, atStop, school }；這段時間都沒有 557 預測回 { noData: true }；找不到回 null
 */
function etaLatestDepart_(mustArrive, atStopOf) {
  let sawNoData = false;
  for (let back = 0; back <= ETA_SEARCH_MIN; back++) {
    const depart = new Date(mustArrive.getTime() - back * 60000);
    const atStop = atStopOf(depart);
    if (!atStop) continue;
    const school = etaArriveSchool_(atStop);
    if (!school) { sawNoData = true; continue; }
    if (school.at <= mustArrive) return { depart, atStop, school };
  }
  return sawNoData ? { noData: true } : null;
}

/** 選好「哪天第幾節哪棟」：記下來，接著傳位置就倒推 */
function etaRememberClass_(uid, day, time, building) {
  if (!uid) return;
  CacheService.getScriptCache().put('eta_class_' + uid, JSON.stringify({ day, time, building }), ETA_CLASS_WAIT_MIN * 60);
}

function etaPendingClass_(uid) {
  const raw = uid && CacheService.getScriptCache().get('eta_class_' + uid);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/** 收到位置、而且剛選好課：從這個位置倒推最晚幾點出門 */
function etaClassFromHere_(leg, pending, now) {
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const base = pending.day === '明天' ? addMin_(now, 24 * 60) : now; // 比較器.gs
  const classAt = timeOn_(base, pending.time);                        // 比較器.gs
  const building = BUILDINGS[pending.building] ? pending.building : '';
  const extra = crowdExtra_(classAt);
  const walkIn = walkMin_(building, CAMPUS);
  const mustArrive = addMin_(classAt, -(BUFFER_MIN + walkIn + extra.min));
  const classLine = pending.day + ' ' + pending.time + ' 上課' + (building ? '・' + building + ' 棟 ' + BUILDINGS[building][0] : '');
  const again = [['換一個時間', '出門時間'], ['🚇 預估到達時間', '預估到達時間']];
  const fail = text => designCard_({ kicker: '出發時間規劃', heading: classLine, sections: [{ title: '算不出來', note: text }], buttons: again, alt: '出發時間規劃\n' + text });

  if (!leg) return fail('定位格式不對，請再傳一次位置。');
  const res = etaLatestDepart_(mustArrive, d => mrtAtStop_(leg, d));
  if (!res || res.noData) return fail(res && res.noData ? '這個時間還沒有 557 的預測（目前只有平常日 07:00–18:30）。' : '往前找了 3 小時都趕不上，請確認上課時間。');
  const s = res.school.best;
  etaLog_('趕課（從位置倒推）', pending.day + ' ' + pending.time, res.atStop, s, res.depart);
  const steps = mrtSteps_(leg, res.depart, res.atStop);
  const bus = p557Bus_(res.atStop);
  const arriveText = s.late ? hm(s.early) + '–' + hm(s.late) : hm(s.early);
  const inClass = hm(addMin_(s.late || s.early, walkIn));
  const train = leg.st.code === 'R16' ? null : mrtTrain_(leg, res.depart); // 捷運到站牌.gs
  const sections = [
    { title: train ? '01 前往士林站' : '01 走到 557 站牌', rows: mrtRows_(leg, res.depart, res.atStop) }, // 捷運到站牌.gs
    bus ? etaBusSection_(bus) : { title: '02 557 搭乘建議', rows: [['預計抵達東吳', arriveText]] },
    { title: '03 到教室', note: s.peak ? '第一台常常會留人：最晚時間已經把等下一台算進去' : '',
      rows: [['預計抵達東吳（最晚）', hm(s.late || s.early)]].concat(building ? [['走到 ' + building + ' 棟', walkIn + ' 分鐘'], ['到教室', inClass + ' 前']] : []) },
  ];
  return designCard_({
    kicker: '出發時間規劃',
    heading: '最晚出門時間',
    big: hm(res.depart) + ' 前出門',
    subs: [classLine, '從' + leg.nm + '出發'],
    sections,
    tip: bus ? etaTipOf_(bus) && Object.assign(etaTipOf_(bus), { title: '04 替代上車地點' }) : null,
    warns: extra.reasons.length ? [extra.reasons.join('、') + '，已多算 ' + extra.min + ' 分鐘。'] : [],
    footnote: leg.atStation ? '' : '走路時間：' + leg.walk.source + '。位置只用來算時間，不會記錄',
    buttons: [['⏰ 到時間提醒我出門', '出門提醒 ' + pending.day + ' ' + hm(res.atStop) + ' 出門 ' + hm(res.depart)]].concat(again),
    alt: ['出發時間規劃', classLine, '★ 從你這裡出發：' + hm(res.depart) + ' 前出門'].concat(steps)
      .concat([`走去${s.stop}站牌，557 預計 ${arriveText} 到東吳` + (s.peak ? '（已把第一台留人、等下一台算進去）' : '')])
      .concat(building ? ['下車走到 ' + building + ' 棟約 ' + walkIn + ' 分鐘'] : []).join('\n'),
  });
}

/**
 * 這個時段沒有 557 預測（假日、07:00–18:30 以外）：捷運平日、假日都有時刻表，前面走路、搭捷運、走到站牌照算，
 * 557 那段直接說沒有預測（11/29 團隊設計稿）。leg 是 null 代表人已經在捷運士林站
 */
function etaNoBusCard_(leg, depart, atStop, buttons) {
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  let sections;
  let endAt = atStop, endLabel = '預計抵達 557 站牌時間';
  // 11/29 設計稿：沒有 557 預測，就不用再走到站牌，算到士林站就好
  if (!leg || leg.atStation && leg.st.code === 'R16') {
    sections = []; // 人已經在士林站
    endAt = depart;
    endLabel = '目前在捷運士林站';
  } else if (leg.st.code === 'R16') {
    const arrive = new Date(depart.getTime() + leg.walk.min * 60000);
    sections = [{ title: '01 前往士林站', rows: [['出發', hm(depart)], ['步行至士林站（約 ' + leg.walk.min + ' 分鐘）', hm(arrive)]] }];
    endAt = arrive;
    endLabel = '預計抵達士林站時間';
  } else {
    const train = mrtTrain_(leg, depart); // 捷運到站牌.gs
    const rows = leg.atStation ? [['人在' + leg.nm, hm(depart)]]
      : [['步行至' + leg.nm + '（約 ' + leg.walk.min + ' 分鐘）', hm(new Date(depart.getTime() + leg.walk.min * 60000))]];
    rows.push(['搭乘捷運抵達士林站', hm(train)]);
    sections = [{ title: '01 前往士林站', rows: rows }];
    endAt = train;
    endLabel = '預計抵達士林站時間';
  }
  const weekend = Number(Utilities.formatDate(atStop, TZ, 'u')) >= 6;
  const why = (weekend ? '今天是假日，' : '') + '目前僅提供平日 07:00–18:30 的 557 班次預測，這個時段沒有預測資料，因此無法估算公車進站及抵達東吳時間。';
  return designCard_({
    kicker: '預估到達時間',
    heading: '目前無法預測抵達東吳時間',
    big: hm(endAt),
    subs: [endLabel],
    sections: sections,
    notice: { title: 'ⓘ 目前無法預測 557 班次', text: why },
    buttons: buttons,
    alt: ['目前無法預測抵達東吳時間', (/^預計/.test(endLabel) ? '預計 ' + hm(endAt) + ' ' + endLabel.replace(/^預計|時間$/g, '') : endLabel + ' ' + hm(endAt))]
      .concat(sections.map(sec => sec.rows.map(r => r[0] + ' ' + r[1]).join('\n'))).concat([why]).join('\n'),
  });
}

/** 「到校預估 士林站」：人已經在捷運士林站，走 5 分鐘到站牌 */
function etaFromShilin_() {
  const atStop = new Date(cpNow_().getTime() + MRT_EXIT_TO_STOP_MIN * 60000); // 共乘.gs、捷運到站牌.gs
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const bus = p557Bus_(atStop, cpNow_());
  etaLog_('已經在士林站', '', atStop, bus && { stop: '捷運士林站（基準）', early: bus.early, late: bus.late, peak: bus.peak });
  const walk = `從捷運士林站走到 557 站牌約 ${MRT_EXIT_TO_STOP_MIN} 分鐘，約 ${hm(atStop)} 到站牌`;
  if (!bus) return etaNoBusCard_(null, cpNow_(), atStop, [['再查一次', '我已經在士林站'], ['⏰ 出發時間規劃', '出發時間規劃']]);
  return etaCard_({ origin: '從捷運士林站出發', leg: { title: '01 走到 557 站牌', rows: [[`步行約 ${MRT_EXIT_TO_STOP_MIN} 分鐘`, hm(atStop)]] }, bus, simple: true,
    alt: '🚇 幾點到東吳\n' + walk + '\n' + bus.lines.join('\n') });
}

// ===== 測試模式：假日也能試「預估到達時間」（只影響傳指令的那個人，10 分鐘後自動結束） =====
// 「測試時間 週三 09:05」→ 接下來 10 分鐘，這個人傳的訊息都當成「最近的週三 09:05」處理；「測試時間 結束」提早結束

const ETA_REAL_DATE = Date;   // 載入時的真正 Date（測試模式會暫時換掉 Date）
const ETA_TEST_MIN = 10;
const ETA_WEEKDAYS = { 週一: 1, 週二: 2, 週三: 3, 週四: 4, 週五: 5, 週六: 6, 週日: 7 };
let etaTestLabel_ = null;     // 這次訊息在測試模式的話：「週三 09:05」

/** 「測試時間 …」。不是這個開頭回傳 null */
function etaTestText_(uid, text) {
  if (!/^測試時間(\s|$)/.test(text)) return null;
  const cache = CacheService.getScriptCache();
  if (/結束$/.test(text)) {
    cache.remove('eta_test_' + uid);
    return '🧪 測試模式結束，回到現在的時間。';
  }
  const m = text.match(/^測試時間 (週[一二三四五六日]) (\d{1,2}):(\d{2})$/);
  if (!m) return '🧪 測試模式的用法：\n測試時間 週三 09:05\n\n接下來 ' + ETA_TEST_MIN + ' 分鐘，你查「預估到達時間」、趕課倒推，我都當成那個時間來算（只影響你自己）。傳「測試時間 結束」可以提早結束。';
  const now = new ETA_REAL_DATE();
  const today = Number(Utilities.formatDate(now, TZ, 'u'));
  const ahead = (ETA_WEEKDAYS[m[1]] - today + 7) % 7;
  const day = Utilities.formatDate(new ETA_REAL_DATE(now.getTime() + ahead * 86400000), TZ, 'yyyy-MM-dd');
  const fake = new ETA_REAL_DATE(day + 'T' + ('0' + m[2]).slice(-2) + ':' + m[3] + ':00+08:00');
  cache.put('eta_test_' + uid, JSON.stringify({ offset: fake.getTime() - now.getTime(), label: m[1] + ' ' + ('0' + m[2]).slice(-2) + ':' + m[3] }), ETA_TEST_MIN * 60);
  return choices_('🧪 測試模式開始\n\n接下來 ' + ETA_TEST_MIN + ' 分鐘，你查的都當成「' + m[1] + ' ' + ('0' + m[2]).slice(-2) + ':' + m[3] + '」（' + day + '）來算，只影響你自己。\n傳「測試時間 結束」可以提早結束。', // 卡片.gs
    [['🚇 預估到達時間', '預估到達時間'], ['⏰ 出發時間規劃', '出門時間']], { title: '🧪 測試模式', badge: '預估到達時間' });
}

/** 這個人在測試模式嗎：{ offset, label } 或 null */
function etaTestOf_(uid) {
  const raw = uid && CacheService.getScriptCache().get('eta_test_' + uid);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/** 在測試模式裡執行：這段期間 new Date()、Date.now() 都是假裝的時間，結束一定換回來 */
function etaWithTestTime_(test, fn) {
  const Real = ETA_REAL_DATE;
  class Fake extends Real {
    constructor(...a) { if (a.length) super(...a); else super(Real.now() + test.offset); }
    static now() { return Real.now() + test.offset; }
  }
  Date = Fake; // eslint-disable-line no-global-assign
  etaTestLabel_ = test.label;
  try { return fn(); } finally { Date = Real; etaTestLabel_ = null; } // eslint-disable-line no-global-assign
}

// ===== 預估紀錄：每次預估都記下來，平常日拿去跟 557 實際到站對答案（不記使用者、不記位置） =====

const ETA_LOG_HEAD = ['記錄時間', '測試模式（假裝的時間）', '類型', '上課時間', '出發／到站牌', '推薦站牌', '預估到東吳（最早）', '預估到東吳（最晚）', '尖峰'];

function etaLog_(kind, classTime, atStop, best, depart) {
  try {
    const hm = d => (d ? Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm') : '');
    cpSheet_('預估紀錄', ETA_LOG_HEAD).appendRow([new ETA_REAL_DATE(), etaTestLabel_ || '', kind, classTime || '',
      (depart ? '出門 ' + hm(depart) + '／' : '') + '到站牌 ' + hm(atStop), best ? best.stop : '', best ? hm(best.early) : '', best && best.late ? hm(best.late) : '', best && best.peak ? '是' : '']); // 共乘.gs
  } catch (e) {
    console.error('預估紀錄寫不進去：' + e);
  }
}

/** 把備選加到主推卡片末尾（不重寫版型） */
function appendAltsToCard_(card, alts, isClass) {
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const lines = alts.map(a => {
    if (a.type === 'mrt') {
      return isClass ? (a.name + '站 最晚 ' + hm(a.depart) + ' 出門') : (a.name + '站 約 ' + hm(a.arrive) + ' 到校');
    }
    return (a.route || '公車') + ' 約 ' + hm(a.arrive) + ' 到校';
  });
  const extra = '其他選擇：' + lines.join('；');
  if (card.altText) card.altText = (card.altText + '\n' + extra).slice(0, 400);
  try {
    const body = card.contents && card.contents.body && card.contents.body.contents;
    if (Array.isArray(body)) body.push(etaTx_(extra, 'xs', ETA_UI.muted, { margin: 'md' }));
  } catch (e) {}
}

/** 公車當主推時的簡易卡（現在出發才會） */
function busArrivalCard_(cand, now) {
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  return choices_('從附近公車站搭 ' + (cand.route || '') + '，約 ' + hm(cand.arrive) + ' 到校。',
    [['再查一次', '到校預估'], ['⏰ 出發時間規劃', '出門時間']],
    { title: '🚇 幾點到東吳', badge: '預估到達時間' });
}

/**
 * 附近公車候選（現在出發用）。只用既有 tdx_，台北市 Stop spatial 1000m，
 * StopOfRoute 只查附近出現的路線並快取。失敗或算不到就不列入。
 */
function nearbyBusCandidates_(here, now) {
  const lat = here[0], lng = here[1];
  let stops;
  try {
    stops = tdx_('Stop/City/Taipei?$format=JSON&$spatialFilter=nearby(StopPosition,' + lat + ',' + lng + ',1000)');
  } catch (e) { return []; }
  if (!Array.isArray(stops) || !stops.length) return [];
  const stopNames = stops.map(s => s.StopName && s.StopName.Zh_tw).filter(Boolean);
  // 用 ETA 找出附近站出現的路線（避免全市）
  let routeSet = {};
  try {
    const filter = stopNames.slice(0, 8).map(n => "StopName/Zh_tw eq '" + n.replace(/'/g, '') + "'").join(' or ');
    if (filter) {
      const etas = tdx_('EstimatedTimeOfArrival/City/Taipei?$format=JSON&$filter=' + encodeURIComponent(filter) + '&$select=RouteName,Direction,StopName,EstimateTime');
      (etas || []).forEach(e => { if (e.RouteName && e.RouteName.Zh_tw) routeSet[e.RouteName.Zh_tw] = true; });
    }
  } catch (e) {}
  const routes = Object.keys(routeSet).slice(0, 6); // 限制數量
  const TARGETS = ['捷運士林站(中正)', '捷運士林站', '士林國中', QIAN, CAMPUS];
  const cands = [];
  routes.forEach(route => {
    let sor;
    try { sor = stopOfRouteCached_(route); } catch (e) { return; }
    if (!Array.isArray(sor)) return;
    sor.forEach(dir => {
      const dirStops = dir.Stops || [];
      // 找上車站（附近）與目標站
      let board = null, target = null;
      dirStops.forEach(st => {
        const nm = st.StopName && st.StopName.Zh_tw;
        if (!nm) return;
        if (stopNames.indexOf(nm) >= 0 && (!board || st.StopSequence < board.StopSequence)) board = st;
        if (TARGETS.indexOf(nm) >= 0 && (!target || st.StopSequence < target.StopSequence)) target = st;
      });
      if (!board || !target || board.StopSequence >= target.StopSequence) return;
      // 走路用距離估
      const boardPos = board.StopPosition || {};
      const walkMin = Math.ceil(mrtDistanceM_(here, [boardPos.PositionLat || lat, boardPos.PositionLon || lng]) * WALK_DETOUR / WALK_M_PER_MIN);
      // B-1：同一路線同一方向，用 PlateNumb 配同一班；tgt > board 且走得到才列入
      let etas;
      try {
        const filter = "RouteName/Zh_tw eq '" + route + "' and Direction eq " + (dir.Direction || 0);
        const et = tdx_('EstimatedTimeOfArrival/City/Taipei?$format=JSON&$filter=' + encodeURIComponent(filter) + '&$select=RouteName,Direction,StopName,EstimateTime,PlateNumb');
        etas = et || [];
      } catch (e) { return; }
      const boardNm = board.StopName.Zh_tw || '';
      const tgtNm = target.StopName.Zh_tw || '';
      const boardEtas = etas.filter(x => x.StopName && x.StopName.Zh_tw === boardNm && x.EstimateTime != null && x.PlateNumb);
      const tgtEtas = etas.filter(x => x.StopName && x.StopName.Zh_tw === tgtNm && x.EstimateTime != null && x.PlateNumb);
      let paired = null;
      boardEtas.forEach(b => {
        if (b.EstimateTime / 60 < walkMin) return;
        const match = tgtEtas.find(t => t.PlateNumb === b.PlateNumb && t.EstimateTime > b.EstimateTime);
        if (match && (!paired || match.EstimateTime < paired.tgt.EstimateTime)) paired = { board: b, tgt: match };
      });
      if (!paired) return; // 對不到同一班、缺 PlateNumb、或走不到：不列入，不編時刻
      const arriveAtTarget = new Date(now.getTime() + paired.tgt.EstimateTime * 1000);
      let schoolArrive = arriveAtTarget;
      const tName = tgtNm;
      if (tName === '捷運士林站(中正)' || tName === '捷運士林站' || tName === '士林國中') {
        const p = p557Bus_(arriveAtTarget, now) || p557Estimate_(tName.indexOf('國中') >= 0 ? '士林國中' : '捷運士林站', arriveAtTarget);
        if (p && (p.early || p.late)) schoolArrive = p.late || p.early;
        else return;
      } else {
        // 錢穆或東吳，有大樓才加 walk，這裡位置傳通常無大樓
        schoolArrive = arriveAtTarget;
      }
      cands.push({ type: 'bus', route: route, arrive: schoolArrive, sortKey: schoolArrive.getTime(), stop: boardNm });
    });
  });
  return cands;
}

function stopOfRouteCached_(route) {
  const cache = CacheService.getScriptCache();
  const key = 'sor_' + route;
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const data = tdx_('StopOfRoute/City/Taipei/' + encodeURIComponent(route) + '?$format=JSON');
  try { cache.put(key, JSON.stringify(data), 600); } catch (e) {}
  return data;
}
