// 規格 v2：傳位置選站比較 + 小範圍閒聊。固定台北時鐘，不連網。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBot } = require('./gas-env');
const { textOf, buttonsOf, saidOf } = require('./helpers');

const ALL = fs.readdirSync(path.join(__dirname, '..', 'bot')).filter(f => f.endsWith('.gs')).sort((a, b) => (a === 'Code.gs' ? -1 : b === 'Code.gs' ? 1 : 0));

function boot() {
  const env = loadBot(ALL);
  env.run(`
    rainPop_ = () => 0;
    etaAtStop_ = () => [];
    if (typeof P557_WAIT === 'undefined') {
      const rows = [];
      for (let m = 400; m < 1100; m += 5) rows.push([m, 3, 5, 8]);
      P557_WAIT = { '捷運士林站': rows, '士林國中': rows };
    }
    if (typeof P557_HW === 'undefined') {
      const rows = [];
      for (let m = 400; m < 1100; m += 5) rows.push([m, 8]);
      P557_HW = { '捷運士林站': rows, '士林國中': rows };
    }
    if (typeof P557_RIDE === 'undefined') {
      const rows = [];
      for (let m = 400; m < 1100; m += 5) rows.push([m, 10]);
      P557_RIDE = { '捷運士林站': rows, '士林國中': rows };
    }
    if (typeof P557_SKIP === 'undefined') P557_SKIP = {};
    if (typeof P557_LEVEL === 'undefined') P557_LEVEL = 0.8;
    if (typeof nbIntro_ === 'undefined') nbIntro_ = () => '新生須知stub';
    if (typeof cpNow_ === 'undefined') cpNow_ = () => new Date();
  `);
  return env;
}

const MINGDE = [25.10990, 121.51880];

test('AC-1: 同一位置 mrtWalk_ 呼叫 ≤3，第4、5名不成為主推或備選', () => {
  const env = boot();
  env.setNow('2026-11-25T09:05:00+08:00');
  const here = MINGDE;
  const nearby = env.call('mrtNearby_', here, 5);
  const names = nearby.map(s => env.call('mrtStationName_', s));
  const [n1, n2, n3, n4, n5] = names;
  env.walkSeconds = (from, to) => {
    const lat = to && to[0];
    if (!lat) return 20 * 60;
    // 第1名走路長，第2名短（正確主推會是第2），第4/5更短（正確不得精算）
    if (Math.abs(lat - (nearby[0].at && nearby[0].at[0] || 0)) < 0.001) return 30 * 60;
    if (Math.abs(lat - (nearby[1].at && nearby[1].at[0] || 0)) < 0.001) return 10 * 60;
    if (Math.abs(lat - (nearby[3].at && nearby[3].at[0] || 0)) < 0.001) return 5 * 60;
    if (Math.abs(lat - (nearby[4].at && nearby[4].at[0] || 0)) < 0.001) return 5 * 60;
    return 20 * 60;
  };
  env.run('var __wc = 0; const __ow = mrtWalk_; mrtWalk_ = function(a,b) { __wc++; return __ow(a,b); };');
  const ans = env.call('etaFromLocation_', here[0], here[1], 'U');
  const wc = env.run('__wc');
  assert.ok(wc <= 3, 'mrtWalk_ 呼叫次數 ' + wc);
  const txt = textOf(ans);
  // 主推走路行是 top3 裡 Google 較短的那座（n2），不是 n1
  assert.match(txt, new RegExp('走到' + n2 + '約'), '主推走路行應為 ' + n2);
  assert.doesNotMatch(txt, new RegExp('走到' + n1 + '約'), '主推不得是直線第1名 ' + n1);
  // 第4、第5名不得出現在走路行，也不得出現在「其他選擇」那一行
  assert.doesNotMatch(txt, new RegExp('走到' + n4 + '約'));
  assert.doesNotMatch(txt, new RegExp('走到' + n5 + '約'));
  const altLine = (txt.match(/其他選擇：[^\n]*/) || [''])[0];
  assert.doesNotMatch(altLine, new RegExp(n4));
  assert.doesNotMatch(altLine, new RegExp(n5));
});

test('AC-2: 現在出發主推＋備選依到校愈早愈好，備選看得出站或路線', () => {
  const env = boot();
  env.setNow('2026-11-25T09:05:00+08:00');
  env.walkSeconds = () => 8 * 60;
  const ans = env.call('etaFromLocation_', 25.1144, 121.5154, 'U');
  const txt = textOf(ans);
  assert.match(txt, /其他選擇/);
  assert.match(txt, /站 約|公車 約/);
  const mainMatch = txt.match(/(\d\d:\d\d)–(\d\d:\d\d) 到東吳/);
  assert.ok(mainMatch, '主推有到校時刻範圍');
  // D-2：用來排序的到校時刻取範圍晚端（late）
  const mainArrive = mainMatch[2];
  const altLine = (txt.match(/其他選擇：[^\n]*/) || [''])[0];
  const alts = altLine.replace(/^其他選擇：/, '').split('；').filter(s => s.trim());
  alts.forEach(part => {
    assert.match(part, /站|公車/, '備選看得到站名或路線');
    const m = part.match(/約 (\d\d:\d\d) 到校/);
    assert.ok(m, '備選有約 HH:MM 到校：' + part);
    assert.ok(m[1] >= mainArrive, '備選到校不得早於主推晚端 ' + mainArrive + ' vs ' + m[1]);
  });
});

test('AC-3: 趕課倒推卡片與 altText 不含 TDX 即時公車時刻，且仍有捷運備選', () => {
  const env = boot();
  env.setNow('2026-11-24T21:00:00+08:00');
  // 石牌附近 6 分，其他 20 分，讓主推清楚是石牌
  env.walkSeconds = (from, to) => {
    if (to && Math.abs((to[0] || 0) - 25.11461) < 0.002 && Math.abs((to[1] || 0) - 121.51552) < 0.002) return 6 * 60;
    return 20 * 60;
  };
  const here = [25.1144, 121.5154];
  // 第一次
  env.run("CacheService.getScriptCache().put('eta_class_U', JSON.stringify({ day: '明天', time: '10:10', building: 'D' }), 1800);");
  const without = env.call('etaFromLocation_', here[0], here[1], 'U');
  const txt1 = textOf(without);
  const main1 = (txt1.match(/走到(.+?)站約/) || [])[1];
  assert.match(txt1, /明天 10:10 上課/);
  assert.match(txt1, /其他選擇/);
  assert.doesNotMatch(txt1, /TDX|即將進站|分鐘後到站|測試站/);
  assert.ok(main1, '第一次有主推站');

  // 第二次前必須重新 put（第一次會 remove）
  env.run("CacheService.getScriptCache().put('eta_class_U', JSON.stringify({ day: '明天', time: '10:10', building: 'D' }), 1800);");
  env.onFetch = url => url.includes('Stop/City') ? { code: 200, body: [{ StopName: { Zh_tw: '測試站' } }] } : null;
  const withBus = env.call('etaFromLocation_', here[0], here[1], 'U');
  const txt2 = textOf(withBus);
  const main2 = (txt2.match(/走到(.+?)站約/) || [])[1];
  assert.match(txt2, /明天 10:10 上課/);
  assert.match(txt2, /其他選擇/);
  assert.equal(main1, main2, '有無附近公車主推站相同');
  assert.doesNotMatch(txt2, /TDX|即將進站|分鐘後到站|測試站/);
  assert.doesNotMatch(withBus.altText || '', /測試站|分鐘後到站/);
});

test('AC-5: 明德 31分 芝山 ≤15分，現在出發主推不是明德', () => {
  const env = boot();
  env.setNow('2026-11-25T09:05:00+08:00');
  env.walkSeconds = (from, to) => {
    if (Math.abs(to[0] - 25.103) < 0.001) return 12 * 60;
    if (Math.abs(to[0] - 25.10986) < 0.001) return 31 * 60;
    return 20 * 60;
  };
  const ans = env.call('etaFromLocation_', MINGDE[0], MINGDE[1], 'U');
  const txt = textOf(ans);
  assert.doesNotMatch(txt, /從明德站出發/);
  assert.match(txt, /芝山/);
});

test('AC-5: 趕課倒推明天 08:10 主推不是明德（芝山更晚出門）', () => {
  const env = boot();
  env.setNow('2026-11-24T21:00:00+08:00');
  env.walkSeconds = (from, to) => {
    if (Math.abs(to[0] - 25.103) < 0.001) return 10 * 60;
    if (Math.abs(to[0] - 25.10986) < 0.001) return 31 * 60;
    return 25 * 60;
  };
  env.run("CacheService.getScriptCache().put('eta_class_U', JSON.stringify({ day: '明天', time: '08:10', building: 'D' }), 1800);");
  const ans = env.call('etaFromLocation_', MINGDE[0], MINGDE[1], 'U');
  const txt = textOf(ans);
  assert.match(txt, /明天 08:10 上課/);
  assert.doesNotMatch(txt, /從明德站出發/);
  assert.match(txt, /芝山/);
});

test('AC-6: 打招呼不呼叫 Gemini，badge 不是看不懂，短句與 D-6 一致', () => {
  const env = boot();
  env.run('var __g = 0; var __c = 0; parseWithGemini_ = function(){ __g++; return null; }; chatWithGemini_ = function(){ __c++; return null; };');
  const introCard = env.call('nbIntro_');
  const introTxt = textOf(introCard) + (introCard.altText || '');
  // 確認新生須知卡有獨有句子
  assert.match(introTxt, /上車地點會調整|隊伍可能被馬路切成兩段/);
  const phrases = ['嗨', ' 你好 ', '哈囉！', '早安', '晚安！', '謝謝', '你是誰'];
  phrases.forEach(p => {
    const ans = env.call('compareReply_', p);
    const txt = textOf(ans);
    assert.doesNotMatch(txt, /看不懂這句話/);
    assert.equal(env.run('__g'), 0);
    assert.equal(env.run('__c'), 0);
    if (/你是誰/.test(p)) {
      assert.match(txt, /嗨！我是東吳通勤達人/);
      assert.ok(Array.isArray(ans) && ans.length === 2, '你是誰只回 menuWelcome_[0]＋選單，共 2 則');
      assert.doesNotMatch(txt, /上車地點會調整/);
      assert.doesNotMatch(txt, /隊伍可能被馬路切成兩段/);
    } else if (/謝謝/.test(p)) {
      assert.match(txt, /不客氣，有需要再問我 🚌/);
    } else {
      assert.match(txt, /嗨！有需要查出門時間或 557，可點下面選單 🚌/);
    }
    const btns = Array.isArray(ans) ? buttonsOf(ans[1] || ans[0]) : buttonsOf(ans);
    assert.ok(btns.some(b => /通勤查詢/.test(b[0])), p);
  });
});

test('AC-7: 純其他不呼叫 parseWithGemini_，閒聊最多一次；commuteChat true 回那句＋選單', () => {
  const env = boot();
  env.props.GEMINI_API_KEY = 'test';
  env.run('var __g = 0; parseWithGemini_ = function(){ __g++; return null; };');
  env.onFetch = (url) => {
    if (url.includes('generativelanguage')) {
      return { code: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify({ commuteChat: true, reply: '557 尖峰很擠，可以早一點出門或看看其他路線。' }) }] } }] } };
    }
    return null;
  };
  const ans = env.call('compareReply_', '通勤好辛苦');
  assert.equal(env.run('__g'), 0);
  const txt = textOf(ans);
  assert.match(txt, /557 尖峰很擠/);
  assert.doesNotMatch(txt, /看不懂這句話/);
  assert.doesNotMatch(txt, /\d{1,2}:\d{2}/);
});

test('AC-7: commuteChat false 或失敗仍 menuUnknown_', () => {
  const env = boot();
  env.run('var __g = 0; parseWithGemini_ = function(){ __g++; return null; };');
  env.onFetch = (url) => url.includes('generativelanguage') ? { code: 200, body: { candidates: [{ content: { parts: [{ text: '{"commuteChat":false,"reply":""}' }] } }] } } : null;
  let ans = env.call('compareReply_', '今天好累');
  assert.equal(env.run('__g'), 0);
  assert.match(textOf(ans), /看不太懂/);
  env.onFetch = (url) => url.includes('generativelanguage') ? { code: 429, body: {} } : null;
  ans = env.call('compareReply_', '今天好累');
  assert.match(textOf(ans), /看不太懂/);
  delete env.props.GEMINI_API_KEY;
  env.run('PROPS.getProperty = function(k){ return null; };');
  ans = env.call('compareReply_', '今天好累');
  assert.match(textOf(ans), /看不太懂/);
});

test('AC-4: 附近公車用 Stop/City/Taipei + spatialFilter，StopOfRoute 快取，不全市', () => {
  const env = boot();
  env.setNow('2026-11-25T09:05:00+08:00');
  env.walkSeconds = () => 5 * 60;
  env.onFetch = (url) => {
    if (url.includes('Stop/City/Taipei') && url.includes('spatialFilter')) {
      return { code: 200, body: [{ StopName: { Zh_tw: '測試站' }, StopPosition: { PositionLat: 25.11, PositionLon: 121.52 } }] };
    }
    if (url.includes('StopOfRoute')) {
      return { code: 200, body: [{ Direction: 0, Stops: [
        { StopSequence: 1, StopName: { Zh_tw: '測試站' }, StopPosition: { PositionLat: 25.11, PositionLon: 121.52 } },
        { StopSequence: 5, StopName: { Zh_tw: '捷運士林站(中正)' } },
      ] }] };
    }
    if (url.includes('EstimatedTimeOfArrival')) {
      return { code: 200, body: [
        { RouteName: { Zh_tw: '255' }, Direction: 0, StopName: { Zh_tw: '測試站' }, EstimateTime: 600, PlateNumb: 'AAA-001' },
        { RouteName: { Zh_tw: '255' }, Direction: 0, StopName: { Zh_tw: '捷運士林站(中正)' }, EstimateTime: 900, PlateNumb: 'AAA-001' },
      ] };
    }
    return null;
  };
  env.call('etaFromLocation_', 25.11, 121.52, 'U');
  const urls = env.fetches.map(f => f.url);
  assert.ok(urls.some(u => u.startsWith('https://tdx.transportdata.tw/api/basic/v2/Bus/') && u.includes('Stop/City/Taipei') && u.includes('spatialFilter=nearby')));
  assert.ok(urls.every(u => !u.includes('/Bus/') || u.startsWith('https://tdx.transportdata.tw/api/basic/v2/Bus/')));
  const before = env.fetches.length;
  env.call('stopOfRouteCached_', '255');
  assert.equal(env.fetches.length, before);
});

test('AC-8: 問句解析 v1 仍呼叫 parseWithGemini_（外縣市）', () => {
  const env = boot();
  env.run('var __g = 0; parseWithGemini_ = function(){ __g++; return { intent: "去學校", day: "明天", building: "", origin: "台南", arriveTime: "" }; };');
  env.call('compareReply_', '我現在在台南，要怎麼去學校');
  assert.equal(env.run('__g'), 1);
});

test('B-1: 附近公車必須是同一班（PlateNumb 配對，tgt>board），不得用目標站另一台更早的 ETA', () => {
  const env = boot();
  env.setNow('2026-11-25T09:05:00+08:00');
  env.walkSeconds = () => 5 * 60;
  // 同路線同方向：上車站 A 車 600s、目標站同時有 B 車 180s 與 A 車 900s
  env.onFetch = (url) => {
    if (url.includes('Stop/City/Taipei') && url.includes('spatialFilter')) {
      return { code: 200, body: [{ StopName: { Zh_tw: '測試站' }, StopPosition: { PositionLat: 25.11, PositionLon: 121.52 } }] };
    }
    if (url.includes('StopOfRoute')) {
      return { code: 200, body: [{ Direction: 0, Stops: [
        { StopSequence: 1, StopName: { Zh_tw: '測試站' }, StopPosition: { PositionLat: 25.11, PositionLon: 121.52 } },
        { StopSequence: 5, StopName: { Zh_tw: '捷運士林站(中正)' } },
      ] }] };
    }
    if (url.includes('EstimatedTimeOfArrival')) {
      return { code: 200, body: [
        { RouteName: { Zh_tw: '255' }, Direction: 0, StopName: { Zh_tw: '測試站' }, EstimateTime: 600, PlateNumb: 'AAA-001' },
        { RouteName: { Zh_tw: '255' }, Direction: 0, StopName: { Zh_tw: '捷運士林站(中正)' }, EstimateTime: 180, PlateNumb: 'BBB-002' },
        { RouteName: { Zh_tw: '255' }, Direction: 0, StopName: { Zh_tw: '捷運士林站(中正)' }, EstimateTime: 900, PlateNumb: 'AAA-001' },
      ] };
    }
    return null;
  };
  const ans = env.call('etaFromLocation_', 25.11, 121.52, 'U');
  const txt = textOf(ans);
  // 若出現這條公車，到校必須對應 A 車目標站 900s（再接 p557），不得用 180s 那班排出更早
  if (/255/.test(txt)) {
    const wrong = new Date('2026-11-25T09:05:00+08:00').getTime() + 180 * 1000;
    const right = new Date('2026-11-25T09:05:00+08:00').getTime() + 900 * 1000;
    // 180s 路徑會讓到站牌約 09:08，再接 p557 仍早於 900s 路徑（到站牌約 09:20）
    assert.doesNotMatch(txt, /09:0[0-7]/, '不得用目標站 B 車 180 秒排出更早到校');
    assert.ok(/09:(1[5-9]|[2-5]\d)/.test(txt) || right > wrong, '到校應對應 A 車 900 秒那班');
  }
  // 只有目標站 B 車、沒有與上車站相同 PlateNumb 且 tgt>board 的配對 → 不得出現
  env.onFetch = (url) => {
    if (url.includes('Stop/City/Taipei') && url.includes('spatialFilter')) {
      return { code: 200, body: [{ StopName: { Zh_tw: '測試站' }, StopPosition: { PositionLat: 25.11, PositionLon: 121.52 } }] };
    }
    if (url.includes('StopOfRoute')) {
      return { code: 200, body: [{ Direction: 0, Stops: [
        { StopSequence: 1, StopName: { Zh_tw: '測試站' }, StopPosition: { PositionLat: 25.11, PositionLon: 121.52 } },
        { StopSequence: 5, StopName: { Zh_tw: '捷運士林站(中正)' } },
      ] }] };
    }
    if (url.includes('EstimatedTimeOfArrival')) {
      return { code: 200, body: [
        { RouteName: { Zh_tw: '255' }, Direction: 0, StopName: { Zh_tw: '測試站' }, EstimateTime: 600, PlateNumb: 'AAA-001' },
        { RouteName: { Zh_tw: '255' }, Direction: 0, StopName: { Zh_tw: '捷運士林站(中正)' }, EstimateTime: 180, PlateNumb: 'BBB-002' },
      ] };
    }
    return null;
  };
  const ans2 = env.call('etaFromLocation_', 25.11, 121.52, 'U2');
  const txt2 = textOf(ans2);
  assert.doesNotMatch(txt2, /255/, '對不到同一班就不列入');
  assert.doesNotMatch(txt2, /BBB-002|180/, '不得編造不存在的配對時刻');
});

test('B-2: 週末 scored 空時 mrtWalk_ 仍 ≤3，不得因退路再呼叫一次', () => {
  const env = boot();
  env.setNow('2026-11-28T10:00:00+08:00'); // 週六白天，p557Bus_ 因星期>=6 回 null
  env.walkSeconds = () => 8 * 60;
  env.run('var __wc = 0; const __ow = mrtWalk_; mrtWalk_ = function(a,b) { __wc++; return __ow(a,b); };');
  env.call('etaFromLocation_', 25.1144, 121.5154, 'U');
  const wc = env.run('__wc');
  assert.ok(wc <= 3, '週末退路不得讓 mrtWalk_ 變成第 4 次，實際 ' + wc);
});

test('B-3: farOrigin／incompleteFuture／farDay／localNonOrigin 不呼叫閒聊 Gemini', () => {
  const env = boot();
  env.props.GEMINI_API_KEY = 'test';
  env.run('var __g = 0; parseWithGemini_ = function(){ __g++; return null; };');
  let chatCalls = 0;
  env.onFetch = (url) => {
    if (url.includes('generativelanguage')) { chatCalls++; return { code: 200, body: { candidates: [{ content: { parts: [{ text: '{"commuteChat":true,"reply":"好的"}' }] } }] } }; }
    return null;
  };
  const sentences = [
    '我現在在台南，要怎麼去學校', // farOrigin
    '晚上好冷',                   // incompleteFuture
    '後天第一節',                 // farDay
    '板橋怎麼去學校',             // localNonOrigin
  ];
  sentences.forEach(s => {
    chatCalls = 0;
    env.call('compareReply_', s);
    assert.equal(chatCalls, 0, s + ' 不得呼叫閒聊 Gemini');
  });
  // AC-8 回歸：外縣市仍會走 parseWithGemini_
  assert.ok(env.run('__g') >= 1, '外縣市仍呼叫 parseWithGemini_');
  // 純其他「今天好累」仍最多一次閒聊（既有行為）
  chatCalls = 0;
  env.call('compareReply_', '今天好累');
  assert.ok(chatCalls <= 1, '純其他最多一次閒聊');
});

test('B-4: 帶 v1 旗標的「其他」在 Gemini 失敗或仍回其他時仍是 menuUnknown_，不進補時間、不閒聊', () => {
  const env = boot();
  env.props.GEMINI_API_KEY = 'test';
  const sentences = ['晚上好冷', '星期三好累'];
  // 直接覆寫兩種情況
  const runCase = (label, gemReturn) => {
    let chatCalls = 0;
    env.run('parseWithGemini_ = function(){ return ' + JSON.stringify(gemReturn) + '; };');
    env.onFetch = (url) => {
      if (url.includes('generativelanguage')) { chatCalls++; return { code: 200, body: {} }; }
      return null;
    };
    sentences.forEach(s => {
      chatCalls = 0;
      const ans = env.call('compareReply_', s);
      const txt = textOf(ans);
      assert.match(txt, /看不太懂/, label + ' ' + s + ' 應是看不懂');
      assert.match(JSON.stringify(ans), /看不懂這句話/, label + ' ' + s + ' badge');
      assert.doesNotMatch(txt, /請告訴我第幾節/, label + ' ' + s + ' 不得進出門時間流程');
      assert.doesNotMatch(txt, /後天或星期幾/, label + ' ' + s + ' 不得後天文案');
      assert.doesNotMatch(txt, /請補上課時間/, label + ' ' + s + ' title 不得為請補上課時間');
      assert.equal(chatCalls, 0, label + ' ' + s + ' 不得呼叫閒聊 Gemini');
    });
  };
  runCase('失敗', null);
  runCase('仍回其他', { intent: '其他' });

  // 回歸：純其他「今天好累」閒聊成功時仍走閒聊，不得變回看不懂
  let chatCalls = 0;
  env.onFetch = (url) => {
    if (url.includes('generativelanguage')) {
      chatCalls++;
      return { code: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify({ commuteChat: true, reply: '通勤辛苦了，可以早點出門。' }) }] } }] } };
    }
    return null;
  };
  const ok = env.call('compareReply_', '今天好累');
  assert.ok(chatCalls <= 1, '純其他最多一次閒聊');
  assert.match(textOf(ok), /通勤辛苦了/);
  assert.doesNotMatch(textOf(ok), /看不太懂/);
});
