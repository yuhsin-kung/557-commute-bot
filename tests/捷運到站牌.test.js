// 捷運到站牌：定位 → 最近的捷運站 → Google 地圖走路時間（查不到用距離估）→ 捷運時刻表 → 到士林站 → 加 5 分鐘到 557 站牌。執行：npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBot } = require('./gas-env');
const { buttonsOf } = require('./helpers');

const ALL = fs.readdirSync(path.join(__dirname, '..', 'bot')).filter(f => f.endsWith('.gs')).sort((a, b) => (a === 'Code.gs' ? -1 : b === 'Code.gs' ? 1 : 0));
const plain = v => JSON.parse(JSON.stringify(v));
const ms = iso => new Date(iso).getTime();
const SHIPAI = [25.11440, 121.51540];   // 石牌站附近
const TAIPEI_MAIN = [25.04640, 121.51700]; // 台北車站附近

test('最近的捷運站：石牌附近 → 石牌站；到士林站 5 分鐘', () => {
  const env = loadBot(ALL);
  const st = plain(env.call('mrtNearest_', SHIPAI));
  assert.equal(st.name, '石牌');
  assert.equal(st.toShilin, 5);
});

test('走路時間：有 Google 地圖就用它，查不到就用距離 × 1.3 ÷ 每分鐘 75 公尺', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 6 * 60 + 10;
  let w = plain(env.call('mrtWalk_', SHIPAI, [25.11425, 121.51530]));
  assert.deepEqual(w, { min: 7, source: 'Google 地圖' });
  assert.equal(env.mapsCalls[0].mode, 'walking');
  env.walkSeconds = null; // 模擬額度用完
  w = plain(env.call('mrtWalk_', [25.0, 121.5], [25.0, 121.5 + 0.009]));
  assert.equal(w.source, '用距離估');
  assert.ok(w.min >= 15 && w.min <= 16, '約 900 公尺 × 1.3 ÷ 75 ≈ 16 分');
});

test('石牌 09:05 出發：走 6 分、進站 2 分 → 09:13 在月台 → 往南的車 09:18 前後到士林 → 加 5 分到站牌', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 6 * 60;
  const r = plain(env.call('mrtPlan_', SHIPAI[0], SHIPAI[1], ms('2026-11-25T09:05:00+08:00')));
  assert.equal(r.ok, true);
  assert.equal(r.station, '石牌');
  // 需要 09:13 + 5 分 = 09:18 以後的往南班次：時刻表 09:20
  assert.equal(r.trainAtShilin, '09:20');
  assert.equal(r.atStop, '09:25');
  assert.match(r.lines.join('\n'), /走到石牌站約 6 分鐘（Google 地圖）/);
});

test('台北車站：搭往北的車（12 分）', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 3 * 60;
  const r = plain(env.call('mrtPlan_', TAIPEI_MAIN[0], TAIPEI_MAIN[1], ms('2026-11-25T07:30:00+08:00')));
  // 07:35 在月台 + 12 分 = 07:47 以後的往北班次：時刻表 07:49
  assert.equal(r.station, '台北車站');
  assert.equal(r.trainAtShilin, '07:49');
  assert.equal(r.atStop, '07:54');
});

test('就在士林站附近：直接走去站牌；半夜查就搭早上第一班', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 4 * 60;
  let r = plain(env.call('mrtPlan_', 25.0955, 121.5270, ms('2026-11-25T08:00:00+08:00')));
  assert.equal(r.station, '士林');
  assert.equal(r.atStop, '08:04');
  r = plain(env.call('mrtPlan_', SHIPAI[0], SHIPAI[1], ms('2026-11-28T03:00:00+08:00')));
  assert.equal(r.trainAtShilin, '06:05', '週六往南第一班');
  r = plain(env.call('mrtPlan_', 'abc', 121.5));
  assert.equal(r.ok, false);
});

test('週六用週六的時刻表；557 預測只有平常日，會說還沒有', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 6 * 60;
  // 星期六 09:05 石牌：09:13 在月台 + 5 分 = 09:18 → 週六往南 09:20
  const r = plain(env.call('mrtPlan_', SHIPAI[0], SHIPAI[1], ms('2026-11-28T09:05:00+08:00')));
  assert.equal(r.ok, true);
  assert.equal(r.trainAtShilin, '09:20');
  assert.equal(r.school, null);
  assert.match(r.lines.join('\n'), /還沒有 557 的預測/);
  // 星期日 08:00 在石牌月台：08:00 + 5 分 = 08:05 以後 → 週日往南 08:06
  const hm = d => env.run('Utilities.formatDate')(d, 'Asia/Taipei', 'HH:mm');
  assert.equal(hm(env.call('mrtTrainToShilin_', 'R19', 5, new Date('2026-11-29T08:00:00+08:00'))), '08:06');
});

test('竹圍（復興崗～淡水）搭不到從北投發車的區間車', () => {
  const env = loadBot(ALL);
  const hm = d => env.run('Utilities.formatDate')(d, 'Asia/Taipei', 'HH:mm');
  // 平常日 10:00 在竹圍月台 + 21 分 = 10:21 以後：10:25 是區間車（底線）→ 竹圍要等 10:29
  assert.equal(hm(env.call('mrtTrainToShilin_', 'R26', 21, new Date('2026-11-25T10:00:00+08:00'))), '10:29');
  // 石牌（北投以南）搭得到區間車：10:00 + 5 = 10:05 → 10:07（區間車）
  assert.equal(hm(env.call('mrtTrainToShilin_', 'R19', 5, new Date('2026-11-25T10:00:00+08:00'))), '10:07');
});

test('被亂按：Google 地圖每分鐘最多 30 次，超過改用距離估（不會擋掉學生）', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 300;
  const sources = Array.from({ length: 32 }, () => env.call('mrtWalk_', SHIPAI, [25.11425, 121.51530]).source);
  assert.equal(sources.filter(s => s === 'Google 地圖').length, 30);
  assert.equal(sources[31], '用距離估');
  assert.equal(env.mapsCalls.length, 30);
});

test('有效班次模型：09:30 到站牌 → 範圍從 09:30 以後開始；國中、捷運站都算，推薦最晚比較早的', () => {
  const env = loadBot(ALL);
  const at = new Date('2026-11-25T09:30:00+08:00');
  const mrt = plain(env.call('p557Estimate_', '捷運士林站', at));
  const jhs = plain(env.call('p557Estimate_', '士林國中', at));
  assert.ok(mrt.late && jhs.late, '一律給範圍');
  assert.ok(new Date(mrt.late) > new Date(mrt.early));
  assert.ok(new Date(mrt.early) > at, '到東吳一定在到站牌之後');
  const both = plain(env.call('p557Both_', at));
  assert.equal(both.best.late, [mrt, jhs].map(e => e.late).sort()[0]);
});

test('上一班推算：上一台 09:25 過站、班距固定 12 分 → 下一台 09:37，在有效時間 09:35 之後；09:34 那台搭不到', () => {
  const env = loadBot(ALL);
  env.run('P557_HW')['捷運士林站'] = [[570, 12], [575, 12], [580, 12], [585, 12], [565, 12], [560, 12], [590, 12], [595, 12]];
  const now = new Date('2026-11-25T09:30:00+08:00');
  const atStop = new Date('2026-11-25T09:35:00+08:00');
  let r = plain(env.call('p557Predict_', '捷運士林站', atStop, now, new Date('2026-11-25T09:25:00+08:00')));
  assert.deepEqual(r.first, [2, 2, 2], '09:37 來（有效時間後 2 分）');
  assert.deepEqual(r.next, [14, 14, 14], '再下一台 09:49');
  r = plain(env.call('p557Predict_', '捷運士林站', atStop, now, new Date('2026-11-25T09:22:00+08:00')));
  assert.deepEqual(r.first, [11, 11, 11], '09:34 那台在 09:35 以前，搭不到；下一台 09:46');
  r = plain(env.call('p557Predict_', '捷運士林站', atStop, null, null));
  assert.equal(r.last, null, '不知道上一台：用歷史同時段');
});

test('即時資料：從 557動態紀錄 找上一台過士林站的時間；沒有紀錄就抓公車動態網站', () => {
  const env = loadBot(ALL);
  const now = new Date('2026-11-25T09:30:00+08:00');
  env.call('cpSheet_', '557動態紀錄', ['記錄時間', '車牌', '方向', '站代號', '站名', '到站/離站', '發生時間', '擁擠等級', '車上人數']);
  const sheet = env.sheets['557動態紀錄'];
  sheet.appendRow([now, 'EAA-001', '往東吳', '171189', '捷運士林站(中正)', '到站', new Date('2026-11-25T09:21:00+08:00'), '', '']);
  sheet.appendRow([now, 'EAA-002', '往東吳', '171189', '捷運士林站(中正)', '離站', new Date('2026-11-25T09:24:30+08:00'), '', '']);
  sheet.appendRow([now, 'EAA-003', '往天文館', '171189', '捷運士林站(中正)', '到站', new Date('2026-11-25T09:28:00+08:00'), '', '']);
  assert.equal(plain(env.call('p557LastPass_', '捷運士林站', now)), '2026-11-25T01:24:30.000Z');
  const b = plain(env.call('p557Bus_', new Date('2026-11-25T09:35:00+08:00'), now));
  assert.match(b.lines[0], /上一台 09:24 過站，用班距往後推/);

  const env2 = loadBot(ALL);
  env2.onFetch = url => (url.includes('pda5284') ? { body: { Bus: [
    { id: 1, num: 'EAA-009', a2: 'A2,x,1,0,0,0,0,171190,1,0,0,261125092800' }] } } : undefined);
  assert.equal(plain(env2.call('p557LastPass_', '捷運士林站', now)), '2026-11-25T01:27:00.000Z', '剛到下一站：往前推 1 分鐘');
  assert.equal(env2.call('p557LastPass_', '士林國中', now), null);
});

test('以車為主：第一台幾點來、上不去的機率、搭上幾點到、下一台幾點來、錯過幾點到；士林站上不去機率高就建議國中', () => {
  const env = loadBot(ALL);
  const lines = env.call('p557Lines_', new Date('2026-11-25T09:05:00+08:00'));
  assert.match(lines[0], /^🚌 09:\d\d–09:\d\d 之間會來一台 557（09:05 到站牌之後的第一台；依前幾天同時段）$/);
  assert.match(lines[1], /約 \d+% 的時候第一台會留人，排在後面可能上不去，就搭下一台/);
  assert.match(lines[2], /^🏫 搭上這台：09:\d\d–09:\d\d 到東吳$/);
  assert.match(lines[3], /^⏭️ 下一台在這台之後約 \d+–\d+ 分來；錯過這台，\d\d:\d\d–\d\d:\d\d 到東吳$/);
  assert.match(lines[4], /尖峰建議走去士林國中站牌排：同一台車在國中先上車（國中留人約 \d+%，捷運站約 \d+%）/);
  const off = env.call('p557Lines_', new Date('2026-11-25T11:10:00+08:00'));
  assert.match(off[1], /通常不用排/);
  assert.equal(off.length, 4, '不是尖峰：不用建議走去國中');
  const b = plain(env.call('p557Bus_', new Date('2026-11-25T09:05:00+08:00')));
  assert.ok(new Date(b.late) > new Date(b.early), '記錄用：最早（搭上）＜最晚（錯過）');
});

test('尖峰一律建議走去國中，列出國中和捷運站的留人比例（團隊 11/29）', () => {
  const env = loadBot(ALL);
  const at = t => new Date('2026-11-25T' + t + ':00+08:00');
  for (const t of ['09:00', '09:15', '09:25', '09:35', '10:05']) {
    const b = plain(env.call('p557Bus_', at(t)));
    assert.equal(b.tip, true, t + ' 是尖峰（捷運站第一台會留人 ≥10%）');
    assert.match(b.lines[b.lines.length - 1], /^💡 尖峰建議走去士林國中站牌排：同一台車在國中先上車（國中留人約 \d+%，捷運站約 \d+%）；車約早 3 分經過國中，要提早到$/);
    const card = JSON.stringify(env.call('etaTipOf_', b));
    assert.match(card, new RegExp('"pct":"' + b.qj + '%"'));
    assert.match(card, new RegExp('士林站排隊機率 ' + b.qm + '%，建議改至此站上車，預計抵達時間相近。'));
  }
  for (const t of ['07:10', '08:20', '11:10', '17:30']) assert.equal(plain(env.call('p557Bus_', at(t))).tip, false, t + ' 不是尖峰');
});

test('接到 557：週末、晚上沒有預測；不是尖峰也給範圍', () => {
  const env = loadBot(ALL);
  const r = plain(env.call('p557Estimate_', '捷運士林站', new Date('2026-11-25T11:00:00+08:00')));
  assert.equal(r.peak, false);
  assert.match(r.text, /^\d\d:\d\d–\d\d:\d\d 到東吳$/);
  assert.equal(env.call('p557Estimate_', '捷運士林站', new Date('2026-11-28T08:30:00+08:00')), null);
  assert.match(env.call('p557Lines_', new Date('2026-11-25T21:00:00+08:00'))[0], /還沒有 557 的預測/);
});

test('整個流程：石牌 09:05 出發 → 09:25 到站牌 → 範圍到東吳', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 6 * 60;
  const r = plain(env.call('mrtPlan_', SHIPAI[0], SHIPAI[1], ms('2026-11-25T09:05:00+08:00')));
  assert.equal(r.atStop, '09:25');
  assert.ok(r.school.late > r.school.early);
  assert.match(r.lines.join('\n'), /🏫 搭上這台：09:\d\d–\d\d:\d\d 到東吳/);
});

test('在 LINE 裡完成：傳「到校預估」→ 按鈕打開 LINE 的傳送位置畫面（不是外部網頁）→ 傳位置 → 直接回卡片', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-25T09:05:00+08:00');
  env.walkSeconds = (from, to) => {
      if (to && Math.abs((to[0] || 0) - 25.11425) < 0.002 && Math.abs((to[1] || 0) - 121.51530) < 0.002) return 6 * 60;
      return 20 * 60;
    };
  const card = JSON.stringify(env.call('etaButton_'));
  assert.match(card, /line\.me\/R\/nv\/location/);
  assert.doesNotMatch(card, /script\.google\.com|page=eta/);
  env.call('handleEvent_', { type: 'message', replyToken: 'r', source: { userId: 'A' }, message: { type: 'location', latitude: SHIPAI[0], longitude: SHIPAI[1] } });
  const msgs = env.fetches.filter(f => f.url.endsWith('/message/reply')).pop().body.messages;
  assert.equal(msgs.length, 1, '11/28：直接給結果，不再多推一張「最近的捷運站」');
  const reply = msgs[0];
  assert.match(JSON.stringify(reply.contents), /從石牌站出發/);
  assert.match(reply.altText, /幾點到東吳/);
  assert.match(reply.altText, /🚌 09:\d\d–\d\d:\d\d 之間會來一台 557/);
  assert.match(reply.altText, /⏭️ 下一台在這台之後約 .+分來；錯過這台，.+ 到東吳/);
  assert.match(reply.altText, /09:25 到站牌/);
  const logged = env.sheets['訊息紀錄'].rows.pop();
  assert.equal(logged[2], '（傳了位置）', '紀錄裡不寫經緯度');
  assert.doesNotMatch(JSON.stringify(logged), /25\.114|121\.515/);
});

// ===== 合併「出門時間建議」 =====
const lastReply = env => env.fetches.filter(f => f.url.endsWith('/message/reply')).pop().body.messages.slice(-1)[0]; // 最後一張（測試模式會先有一張提示）
const sendText = (env, text) => { env.call('handleEvent_', { type: 'message', replyToken: 'r', source: { userId: 'A' }, message: { type: 'text', text } }); return lastReply(env); };
const sendLoc = (env, lat, lng) => { env.call('handleEvent_', { type: 'message', replyToken: 'r', source: { userId: 'A' }, message: { type: 'location', latitude: lat, longitude: lng } }); return lastReply(env); };

test('入口（11/28 團隊設計稿）：傳送我的位置、選擇捷運站、我已經在士林站、出發時間規劃；說明和位置隱私說明', () => {
  const env = loadBot(ALL);
  const card = env.call('etaButton_');
  assert.match(card.altText, /^通勤查詢與出發規劃\n📍 預估到達時間\n現在出發，幾點能到東吳？\n傳送目前位置，Bot 將幫你估算：\n🚉 走到哪個捷運站或公車站\n🚌 建議搭乘哪班公車\n🕘 幾點到達東吳大學\n如果已經在士林站，也可以直接選擇下方按鈕。\n🛡️ 位置隱私說明\n位置僅用於計算通勤時間，不會記錄。/);
  // 左上角放上一層的標題（通勤查詢與出發規劃）
  assert.deepEqual(buttonsOf(card), [['📍 傳送我的位置', 'https://line.me/R/nv/location/'], ['🚇 選擇捷運站', '選擇捷運站'], ['🚉 我已經在士林站', '我已經在士林站'], ['⏰ 出發時間規劃', '出發時間規劃']]);
  assert.match(sendText(env, '我已經在士林站').altText, /幾點到東吳|目前無法預測抵達東吳時間/); // 看測試跑的時間有沒有 557 預測
  assert.match(sendText(env, '出發時間規劃').altText, /出發時間規劃/);
});

test('選擇捷運站：先選路線、再選站，按了直接出預估（淡水信義線的士林站就是我已經在士林站）', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-25T09:05:00+08:00');
  const lines = sendText(env, '選擇捷運站');
  assert.deepEqual(buttonsOf(lines).map(b => b[0]), ['淡水信義線', '文湖線', '松山新店線', '中和新蘆線', '板南線', '環狀線']);
  const red = sendText(env, '選擇捷運站 淡水信義線');
  const b = buttonsOf(red);
  const names = b.map(x => x[0]);
  assert.ok(names.indexOf('劍潭站') + 1 === names.indexOf('士林站') && names.indexOf('士林站') + 1 === names.indexOf('芝山站'), names.join('、'));
  assert.deepEqual(b.find(x => x[0] === '士林站'), ['士林站', '我已經在士林站']);
  assert.deepEqual(b.find(x => x[0] === '石牌站'), ['石牌站', '從石牌站出發']);
  assert.deepEqual(b.slice(-1)[0], ['換一條路線', '選擇捷運站']);
  const r = sendText(env, '從石牌站出發');
  assert.match(r.altText, /人在石牌站/);
  const blue = buttonsOf(sendText(env, '選擇捷運站 板南線'));
  assert.ok(blue.some(x => x[1] === '從台北車站出發'), '台北車站不會變成「台北車站站」');
});

test('我已經在士林站：走 5 分鐘到站牌，再估幾點到東吳', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-25T09:20:00+08:00');
  const r = sendText(env, '到校預估 士林站');
  assert.match(r.altText, /約 09:25 到站牌/);
  assert.match(r.altText, /🏫 搭上這台：09:\d\d–\d\d:\d\d 到東吳/);
});

test('趕課：選好明天第 3 節（10:10，尖峰前後）D 棟，接著傳位置 → 倒推最晚幾點出門，可以設出門提醒', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-24T21:00:00+08:00'); // 明天 11/25（三）
  env.walkSeconds = (from, to) => {
      if (to && Math.abs((to[0] || 0) - 25.11425) < 0.002 && Math.abs((to[1] || 0) - 121.51530) < 0.002) return 6 * 60;
      return 20 * 60;
    };
  const plan = sendText(env, '出門時間 明天 10:10 D');
  assert.match(plan.altText, /出門建議|上課/);
  assert.match(JSON.stringify(plan), /用我的位置算幾點出門/);
  const r = sendLoc(env, SHIPAI[0], SHIPAI[1]);
  assert.match(r.altText, /明天 10:10 上課/);
  const depart = r.altText.match(/從你這裡出發：(\d\d:\d\d) 前出門/);
  assert.ok(depart, r.altText);
  assert.match(r.altText, /走到石牌站約 6 分鐘/);
  assert.match(r.altText, /557 預計 \d\d:\d\d–\d\d:\d\d 到東吳/);
  assert.match(r.altText, /下車走到 D 棟約 \d+ 分鐘/);
  // 最晚到東吳 + 走到 D 棟 + 提早 5 分 ≤ 10:10
  const late = r.altText.match(/557 預計 \d\d:\d\d–(\d\d):(\d\d) 到東吳/);
  const walk = Number(r.altText.match(/走到 D 棟約 (\d+) 分鐘/)[1]);
  assert.ok(Number(late[1]) * 60 + Number(late[2]) + walk + 5 <= 10 * 60 + 10);
  // 出門提醒：到時間提醒「該出門了」
  const remind = JSON.parse(JSON.stringify(r)).contents.footer.contents.map(c => c.action && c.action.text).find(t => t && t.startsWith('出門提醒'));
  assert.match(remind, new RegExp('^出門提醒 明天 \\d\\d:\\d\\d 出門 ' + depart[1] + '$'));
  const set = sendText(env, remind);
  assert.match(set.altText, new RegExp('明天 ' + depart[1]));
  const row = env.sheets['發車提醒'].rows.pop();
  assert.equal(env.run('Utilities.formatDate')(new Date(row[2]), 'Asia/Taipei', 'HH:mm'), depart[1], '提醒時間就是出門時間');
  // 用過就清掉：再傳一次位置是「現在出發幾點到」
  assert.match(sendLoc(env, SHIPAI[0], SHIPAI[1]).altText, /🚇|目前無法預測抵達東吳時間/); // 晚上沒有 557 預測，但一樣是現在出發的結果
});

test('沒選課直接傳位置：現在出發幾點到（不會被當成趕課）', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-25T09:05:00+08:00');
  env.walkSeconds = () => 6 * 60;
  const r = sendLoc(env, SHIPAI[0], SHIPAI[1]);
  assert.match(r.altText, /幾點到東吳/);
  assert.doesNotMatch(r.altText, /前出門/);
});

test('口語問「明天第 3 節 D 棟」也一樣：回出門建議後，接著傳位置就倒推（不會被當成現在出發）', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-24T21:00:00+08:00');
  env.walkSeconds = () => 6 * 60;
  env.run('parseWithGemini_ = () => null; rainPop_ = () => 20;');
  sendText(env, '出門時間 明天 10:10 D 士林站'); // 從士林站出發的出門建議
  const r = sendLoc(env, SHIPAI[0], SHIPAI[1]);
  assert.match(r.altText, /明天 10:10 上課/);
  assert.match(r.altText, /從你這裡出發：\d\d:\d\d 前出門/);
});

// ===== 測試模式、預估紀錄 =====
const replyOf = (env, uid, message) => {
  env.call('handleEvent_', { type: 'message', replyToken: 'r', source: { userId: uid }, message });
  return env.fetches.filter(f => f.url.endsWith('/message/reply')).pop().body.messages;
};

test('測試模式：假裝週三 09:05 → 傳位置照週三算，回覆第一行標明；只影響自己；結束後恢復', () => {
  const env = loadBot(ALL);
  env.walkSeconds = (from, to) => {
      if (to && Math.abs((to[0] || 0) - 25.11425) < 0.002 && Math.abs((to[1] || 0) - 121.51530) < 0.002) return 6 * 60;
      return 20 * 60;
    };
  const start = replyOf(env, 'A', { type: 'text', text: '測試時間 週三 09:05' });
  assert.match(start[0].altText, /測試模式開始/);
  assert.match(start[0].altText, /週三 09:05/);
  const r = replyOf(env, 'A', { type: 'location', latitude: SHIPAI[0], longitude: SHIPAI[1] });
  assert.equal(r[0].altText, '🧪 測試模式：當成週三 09:05');
  assert.equal(r[0].type, 'flex', '提示也是卡片');
  assert.equal(r.length, 2, '提示＋結果（不再多一張最近的捷運站）');
  assert.match(r[1].altText, /搭捷運，09:20 到士林站/);
  assert.match(r[1].altText, /09:25 到站牌/);
  assert.match(r[1].altText, /09:\d\d–\d\d:\d\d 到東吳/);
  // 換回真的時間
  assert.ok(Math.abs(env.run('Date.now()') - Date.now()) < 5000, 'Date 已經換回來');
  // 別人不受影響
  const other = replyOf(env, 'B', { type: 'location', latitude: SHIPAI[0], longitude: SHIPAI[1] });
  assert.notEqual(other[0].altText, '🧪 測試模式：當成週三 09:05');
  // 預估紀錄：不記使用者和位置
  const rows = env.sheets['預估紀錄'].rows;
  assert.deepEqual(plain(rows[0]), ['記錄時間', '測試模式（假裝的時間）', '類型', '上課時間', '出發／到站牌', '推薦站牌', '預估到東吳（最早）', '預估到東吳（最晚）', '尖峰']);
  const row = rows[1];
  assert.equal(row[1], '週三 09:05');
  assert.equal(row[2], '現在出發');
  assert.match(row[4], /到站牌 \d{4}-\d\d-\d\d 09:25/);
  assert.match(row[6], / 09:\d\d$/);
  assert.equal(row[8], '是', '09:25 是尖峰');
  assert.doesNotMatch(JSON.stringify(rows), /25\.114|121\.515|"A"|"B"/);
  // 結束
  assert.match(replyOf(env, 'A', { type: 'text', text: '測試時間 結束' })[0].altText, /測試模式結束/);
  const after = replyOf(env, 'A', { type: 'text', text: '選單' });
  assert.notEqual(after[0].altText, '🧪 測試模式：當成週三 09:05');
});

test('測試模式：格式不對就教用法', () => {
  const env = loadBot(ALL);
  assert.match(replyOf(env, 'A', { type: 'text', text: '測試時間' })[0].altText, /測試時間 週三 09:05/);
});

// ===== 最近的捷運站、換站、01 一列一列的時間（11/28） =====
const allReplies = env => env.fetches.filter(f => f.url.endsWith('/message/reply')).pop().body.messages;

test('01 前往士林站：出發、走到捷運站、搭幾點往哪個方向的捷運、抵達士林站、抵達站牌，一列一列', () => {
  const env = loadBot(ALL);
  env.walkSeconds = () => 6 * 60;
  const leg = env.call('mrtLeg_', SHIPAI);
  const rows = plain(env.call('mrtRows_', leg, new Date('2026-11-25T09:05:00+08:00'), new Date('2026-11-25T09:25:00+08:00')));
  assert.deepEqual(rows, [['出發', '09:05'], ['走到石牌站（約 6 分）', '09:11'], ['搭捷運（往大安／廣慈）', '09:15'], ['抵達士林捷運站', '09:20'], ['抵達 557 站牌', '09:25']]);
});

test('傳位置後換站：10 分鐘內按「選擇捷運站」選北投站（或打「從北投站出發」），從原本的位置走去北投站重算', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-25T09:05:00+08:00');
  env.walkSeconds = (from, to) => {
      if (to && Math.abs((to[0] || 0) - 25.11425) < 0.002 && Math.abs((to[1] || 0) - 121.51530) < 0.002) return 6 * 60;
      if (to && Math.abs((to[0] || 0) - 25.13193) < 0.002 && Math.abs((to[1] || 0) - 121.49859) < 0.002) return 6 * 60;
      return 20 * 60;
    };
  replyOf(env, 'A', { type: 'location', latitude: SHIPAI[0], longitude: SHIPAI[1] });
  assert.match(allReplies(env)[0].altText, /走到石牌站/, '最近的是石牌站');
  const r = allReplies(env, replyOf(env, 'A', { type: 'text', text: '從北投站出發' })).slice(-1)[0];
  assert.match(r.altText, /走到北投站約 6 分鐘/, '還是從剛剛的位置走過去');
  assert.match(r.altText, /搭捷運，09:\d\d 到士林站/);
});

test('沒傳位置直接打「從台北車站出發」：當成人已經在站；站名打不對就教怎麼打', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-25T07:30:00+08:00');
  const r = replyOf(env, 'B', { type: 'text', text: '從台北車站出發' }).slice(-1)[0];
  assert.match(r.altText, /人在台北車站/);
  assert.doesNotMatch(r.altText, /走到台北車站/);
  assert.match(replyOf(env, 'B', { type: 'text', text: '從火星站出發' })[0].altText, /找不到「火星站?」/);
  assert.match(replyOf(env, 'B', { type: 'text', text: '從士林站出發' }).slice(-1)[0].altText, /從捷運士林站出站走到 557 站牌約 5 分鐘/);
});

test('出發時間規劃也可以換站：選好課、傳位置，再按別的站，還是倒推同一堂課', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-24T21:00:00+08:00');
  env.walkSeconds = () => 6 * 60;
  sendText(env, '出門時間 明天 10:10 D');
  const first = allReplies(env, sendLoc(env, SHIPAI[0], SHIPAI[1]));
  assert.equal(first.length, 1);
  assert.match(first[0].altText, /明天 10:10 上課/);
  const again = replyOf(env, 'A', { type: 'text', text: '從北投站出發' }).slice(-1)[0];
  assert.match(again.altText, /明天 10:10 上課/);
  assert.match(again.altText, /走到北投站約 6 分鐘/);
});

test('預估結果卡（11/29 團隊設計稿，從家裡傳位置也是精簡版）：預估進站時間、排隊說明精簡、下一班只列到東吳、尖峰建議國中', () => {
  const card = require('./sample-cards').sampleCards().預估到達時間尖峰;
  const words = [];
  require('./helpers').walk(card.contents, n => { if (n.type === 'text') words.push(n.text); });
  const all = words.join('\n');
  assert.match(all, /預計抵達東吳\n09:\d\d–09:\d\d\n從石牌站出發\n01 前往士林站/, '大字下面只有出發地');
  assert.match(all, /02 557 搭乘建議\n建議班次\n09:\d\d–09:\d\d\n預估進站時間\n排隊機率\n\d+%\n可能需要排隊，若沒搭上可搭下一班。/);
  assert.match(all, /下一班備選\n預計抵達東吳\n09:\d\d–\d\d:\d\d/);
  assert.doesNotMatch(all, /會留人|沒搭上：|這台之後|💡|首選班次/);
  // 09:25 是尖峰：一定要有替代上車地點（國中），列出國中和士林站的比例
  const qm = all.match(/排隊機率\n(\d+)%/)[1];
  assert.ok(all.includes('03 替代上車地點\n士林國中站\n'), all);
  assert.ok(all.includes('預估排隊機率\n士林站排隊機率 ' + qm + '%，建議改至此站上車，預計抵達時間相近。'), all);
  // 純文字版（通知預覽、訊息紀錄）還是完整的：沒搭上幾點到、建議國中
  assert.match(card.altText, /⏭️ 下一台在這台之後約 .+分來；錯過這台，.+ 到東吳/);
  assert.match(card.altText, /尖峰建議走去士林國中站牌排/);
});

test('我已經在士林站（11/29 設計稿）：大字下面只有出發地、下一班只列預計抵達東吳、尖峰建議國中', () => {
  const env = loadBot(ALL);
  env.setNow('2026-11-25T09:30:00+08:00');
  const card = env.call('etaFromShilin_');
  const words = [];
  require('./helpers').walk(card.contents, n => { if (n.type === 'text') words.push(n.text); });
  const all = words.join('\n');
  assert.match(all, /預計抵達東吳\n09:\d\d–\d\d:\d\d\n從捷運士林站出發\n01 走到 557 站牌\n步行約 5 分鐘\n09:35/);
  assert.match(all, /下一班備選\n預計抵達東吳\n\d\d:\d\d–\d\d:\d\d/);
  assert.doesNotMatch(all, /會留人|沒搭上：|這台之後/);
  assert.match(all, /03 替代上車地點\n士林國中站\n\d+%/, '09:35 是尖峰，要建議國中');
  assert.match(all, /排隊機率\n\d+%/, '排隊機率條還在');
});

test('沒有 557 預測的時段（假日、07:00–18:30 以外）：捷運那段照算，557 說沒有預測（11/29 團隊設計稿）', () => {
  // 我已經在士林站（週三 21:50）
  const card = require('./sample-cards').sampleCards()['我已經在士林站：沒有預測'];
  // 人已經在士林站、沒有 557 預測：不用再走到站牌（11/29）
  assert.match(card.altText, /^目前無法預測抵達東吳時間\n目前在捷運士林站 21:50\n目前僅提供平日 07:00–18:30 的 557 班次預測/);
  assert.doesNotMatch(card.altText, /步行至站牌/);
  const json = JSON.stringify(card.contents);
  assert.match(json, /"text":"預估到達時間"/);
  assert.match(json, /"text":"21:50","size":"xxl","color":"#A63A2B"/);
  assert.match(json, /"text":"ⓘ 目前無法預測 557 班次","size":"md","color":"#A63A2B"/);
  assert.deepEqual(buttonsOf(card), [['再查一次', '我已經在士林站'], ['⏰ 出發時間規劃', '出發時間規劃']]);

  // 週六 14:40 從石牌傳位置：走路、搭捷運、走到站牌都照算（捷運假日也有時刻表），557 說假日沒有預測
  const env = loadBot(ALL);
  env.walkSeconds = () => 6 * 60;
  env.setNow('2026-11-28T14:40:00+08:00');
  const r = env.call('etaFromLocation_', SHIPAI[0], SHIPAI[1], 'A');
  // 沒有 557 預測：不用再走到站牌，算到士林站就好（11/29 設計稿）
  assert.match(r.altText, /^目前無法預測抵達東吳時間\n預計 (\d\d:\d\d) 抵達士林站\n步行至石牌站（約 6 分鐘） 14:46\n搭乘捷運抵達士林站 \1\n今天是假日，目前僅提供平日 07:00–18:30 的 557 班次預測/);
  assert.doesNotMatch(r.altText, /步行至站牌/);
  const words = [];
  require('./helpers').walk(r.contents, n => { if (n.type === 'text') words.push(n.text); });
  assert.ok(words.includes('01 前往士林站') && !words.includes('02 前往 557 站牌'), words.join('、'));
  assert.ok(words.includes('預計抵達士林站時間'), words.join('、'));
});

// ===== 車上人數（機器學習，12/1） =====
const DYNA_HEAD = ['記錄時間', '車牌', '方向', '站代號', '站名', '到站/離站', '發生時間', '擁擠等級', '車上人數'];
const t925 = s => new Date('2026-11-25T' + s + '+08:00');
function crowdEnv(rows, on = true) {
  const env = loadBot(ALL, on ? { P557_CROWD_ON: '1' } : {});
  env.call('cpSheet_', '557動態紀錄', DYNA_HEAD);
  rows.forEach(r => env.sheets['557動態紀錄'].appendRow([t925('09:30:00'), r[0], '往東吳', r[1], '', r[2], t925(r[3]), '', r[4]]));
  return env;
}
// 上一台 EAA-002 09:24:30 離開士林站 40 人；EAA-005 09:28 離開國中 30 人，還沒到士林站
const LAST = [['EAA-002', '171188', '離站', '09:21:30', 25], ['EAA-002', '171189', '到站', '09:23:30', 30], ['EAA-002', '171189', '離站', '09:24:30', 40]];
const COMING = [['EAA-005', '171188', '離站', '09:28:00', 30]];

test('車上人數：Bot 走樹算出來的，跟 sklearn 一樣（匯出時存的檢查點）', () => {
  const env = loadBot(ALL);
  const M = plain(env.run('P557_CROWD'));
  for (const name of ['early', 'near']) {
    assert.equal(M[name].trees.length, 200);
    for (const [x, want] of M[name].checks) {
      const got = env.call('p557CrowdModel_', name, x);
      assert.ok(Math.abs(got - want) < 0.05, `${name} ${JSON.stringify(x)}：Bot ${got}，sklearn ${want}`);
    }
  }
});

test('車上人數 near：車已經開過國中、你到站牌時還沒來 → 用離開國中的人數', () => {
  const env = crowdEnv(LAST.concat(COMING));
  const now = t925('09:30:00');
  const b = plain(env.call('p557Bus_', t925('09:30:00'), now));
  assert.equal(b.crowd.mode, 'near');
  // 09:28 離開國中 + 3 分 → 09:31 到士林站（571 分），跟上一台隔 6.5 分，上一台 40 人，國中 30 人
  assert.equal(b.crowd.n, Math.round(env.call('p557CrowdModel_', 'near', [571, 6.5, 40, 30])));
  assert.equal(b.crowd.err, 5.7);
  assert.ok(b.lines.some(l => l.includes('車上人數（AI 預測）：這台離開士林站時約 ' + b.crowd.n + ' 人')), b.lines.join('\n'));
  const sec = plain(env.call('etaBusSection_', b));
  assert.deepEqual(sec.rows, [['車上人數（AI 預測）', env.call('p557CrowdText_', b.crowd)]]);
});

test('車上人數 early：還沒有車開過國中、10 分鐘內到站牌 → 上一台之後的下一台', () => {
  const env = crowdEnv(LAST);
  const now = t925('09:30:00');
  const b = plain(env.call('p557Bus_', t925('09:35:00'), now));
  assert.equal(b.crowd.mode, 'early');
  assert.equal(b.crowd.err, 7.2);
  assert.ok(b.crowd.n >= 0 && b.crowd.n <= 75);
});

test('車上人數：認不出是哪一台就不給', () => {
  const now = t925('09:30:00');
  // 20 分鐘後才到站牌：中間可能先過別台
  assert.equal(plain(crowdEnv(LAST).call('p557Bus_', t925('09:50:00'), now)).crowd, null);
  // 開過國中那台 09:31 就到，你 09:40 才到站牌，趕不上
  assert.equal(plain(crowdEnv(LAST.concat(COMING)).call('p557Bus_', t925('09:40:00'), now)).crowd, null);
  // 沒有即時資料（出發時間規劃）
  const b = plain(crowdEnv(LAST).call('p557Bus_', t925('09:35:00')));
  assert.equal(b.crowd, null);
  assert.deepEqual(plain(crowdEnv(LAST).call('etaBusSection_', b)).rows, []);
  // 那台已經到士林站了：不算開過國中還沒到的車
  const env = crowdEnv(LAST.concat(COMING, [['EAA-005', '171189', '到站', '09:29:30', 45]]));
  const c = plain(env.call('p557Bus_', t925('09:30:00'), now)).crowd;
  assert.notEqual(c && c.mode, 'near');
});

test('車上人數：沒開（指令碼屬性 P557_CROWD_ON 不是 1）就不給，卡片跟以前一樣', () => {
  const env = crowdEnv(LAST.concat(COMING), false);
  const b = plain(env.call('p557Bus_', t925('09:30:00'), t925('09:30:00')));
  assert.equal(b.crowd, null);
  assert.ok(!b.lines.some(l => l.includes('車上人數')));
  assert.deepEqual(plain(env.call('etaBusSection_', b)).rows, []);
});

test('車上人數：60 人以上寫「接近滿車」', () => {
  const env = loadBot(ALL);
  assert.equal(env.call('p557CrowdText_', { n: 46 }), '約 46 人');
  assert.equal(env.call('p557CrowdText_', { n: 62 }), '約 62 人（接近滿車）');
});
