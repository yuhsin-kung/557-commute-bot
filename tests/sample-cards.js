// 用假資料做出每一種回覆的卡片。測試、送 LINE 驗證格式、電腦上預覽都用這一份。
const { loadBot } = require('./gas-env');

const fs = require('fs');
const path = require('path');
// 全部的 .gs 都載入（Code.gs 要排第一個）
const FILES = fs.readdirSync(path.join(__dirname, '..', 'bot')).filter(f => f.endsWith('.gs')).sort((a, b) => (a === 'Code.gs' ? -1 : b === 'Code.gs' ? 1 : 0));

function sampleCards() {
  const env = loadBot(FILES);
  const cards = {};
  const keep = (name, card) => { cards[name] = JSON.parse(JSON.stringify(card)); };
  const eta = (route, direction, seconds) => ({ RouteName: { Zh_tw: route }, Direction: direction, EstimateTime: seconds });

  env.context.__etas = [eta('557', 0, 540), eta('255', 1, 120), eta('304重慶', 1, 300), eta('紅30', 1, 60), eta('683', 0, 780), eta('111', 1, 30)];
  env.run('etaAtStop_ = () => __etas; rainPop_ = () => 20;');
  keep('即時比較', env.call('liveReply_', '士林站', 'B', null));
  keep('即時比較不指定大樓', env.call('liveReply_', '士林站', '', null));
  env.context.__etas = [];
  keep('即時比較沒車', env.call('liveReply_', '士林站', '', null));

  const tuesdayFirstPeriod = new Date('2026-10-13T08:10:00+08:00');
  keep('出門建議', env.call('planReply_', '士林站', 'H', tuesdayFirstPeriod, true));
  keep('出門建議劍南路', env.call('planReply_', '劍南路站', 'B', tuesdayFirstPeriod, true));

  env.context.__bus = [
    { StopName: { Zh_tw: '捷運士林站(中正)' }, EstimateTime: 240 },
    { StopName: { Zh_tw: '士林國中' }, StopStatus: 1 },
  ];
  env.run('tdx_ = () => __bus;');
  keep('557 到站', env.call('busReply_', 0, ['捷運士林站(中正)', '士林國中'], '557 士林 → 東吳'));
  keep('557 回家', env.call('busReply_', 1, ['東吳大學(錢穆故居)'], '557 東吳 → 士林'));
  env.context.__bus557 = [
    { Direction: 0, StopName: { Zh_tw: '捷運士林站(中正)' }, EstimateTime: 240 },
    { Direction: 0, StopName: { Zh_tw: '士林國中' }, EstimateTime: 360 },
    { Direction: 1, StopName: { Zh_tw: '東吳大學(錢穆故居)' }, StopStatus: 3 },
  ];
  env.run('tdx_ = () => __bus557;');
  keep('557 即時動態', env.call('bus557Reply_'));

  const weather = pop => {
    env.onFetch = url => (url.includes('opendata.cwa.gov.tw') ? { body: { records: { Locations: [{ Location: [{ WeatherElement: [{ Time: [
      { StartTime: '2026-10-13T06:00:00+08:00', EndTime: '2026-10-13T09:00:00+08:00', ElementValue: [{ ProbabilityOfPrecipitation: String(pop) }] },
    ] }] }] }] } } } : undefined);
    return env.call('rainReply_');
  };
  keep('天氣會下雨', weather(80));
  keep('天氣不會下雨', weather(10));
  env.onFetch = null;

  keep('上車地點', env.call('stationReply_'));
  // 新版摘要是 JSON（站位變更.gs 的 summarizeStation_）
  env.props.STATION_SUMMARY = JSON.stringify({ 士林站: '這是德育中心公告的摘要：557 在大成安心購（中正路 205 號）前上車。', 士林國中站: '富邦銀行（中正路 341 號）前，尖峰建議來這裡排。', 校內: '操場側站牌後，依藍線排隊。', 其他公車: ['300 公車：A 棟前面對階梯左側。'] });
  env.props.STATION_CHECKED_AT = '10/13 09:00';
  keep('上車地點有摘要', env.call('stationReply_'));

  // 訊息裡的按鈕（choices_）：選單、分類、一步一步點的流程
  keep('選單', env.call('menuCard_'));
  keep('分類：通勤查詢與出發規劃', env.call('menuCategory_', '通勤查詢與出發規劃'));
  keep('分類：多元通勤服務', env.call('menuCategory_', '多元通勤服務'));
  keep('出發時間規劃：選日期和節次', env.call('menuFlow_', '出門時間 明天'));
  keep('共乘：選方向', env.call('cpText_', 'A', '計程車共乘'));
  keep('共乘：現在走', env.call('cpText_', 'A', '士林站 → 東吳'));
  keep('共乘：選時間', env.call('cpText_', 'A', '共乘 去學校 預約'));
  keep('共乘：發起成功', env.call('cpText_', 'A', '發起共乘'));
  keep('共乘：有人在等', env.call('cpText_', 'B', '士林站 → 東吳'));
  keep('打卡：選哪一種', env.call('ptCheckinButton_', 'A', ''));
  keep('打卡：走路進學校', env.call('ptCheckinButton_', 'A', '進校'));
  keep('打卡：走路出學校', env.call('ptCheckinButton_', 'A', '出校'));
  keep('打卡：早到', env.call('ptCheckinButton_', 'A', '早到'));
  keep('回報排隊狀況', env.call('rpText_', 'A', '回報現場'));
  keep('回報排隊成功', env.call('rpText_', 'A', '回報現場 士林站'));
  keep('新生測驗', env.call('nbQuiz_', 'A', '新生測驗'));
  keep('新生教學', env.call('nbIntro_'));
  keep('排隊禮儀短片', env.call('nbEtiquette_'));
  keep('557 搭車資訊與排隊回報', env.call('nbStopQueue_'));
  keep('共享雨傘（Raingo）', env.call('umText_'));
  keep('學生包車', env.call('charterText_'));
  keep('出門提醒設好了', env.call('lvText_', 'A', '出門提醒 明天 07:40'));
  env.respond.youbike = [
    ['捷運士林站(1號出口)', 36, 23, 25.09643, 121.52519], ['福林公園', 10, 13, 25.09419, 121.52833], ['中山中正路口', 5, 14, 25.09651, 121.52753],
    ['東吳大學', 0, 22, 25.095, 121.54521], ['國立故宮博物院', 10, 15, 25.09833, 121.54788], ['至善臨溪路口', 1, 46, 25.09709, 121.54229],
  ].map(r => ({ sna: 'YouBike2.0_' + r[0], available_rent_bikes: r[1], available_return_bikes: r[2], latitude: r[3], longitude: r[4] }));
  keep('YouBike 通勤資訊', env.call('ybReply_'));
  // 學餐折價券：一張的卡片、兩張以上左右滑
  env.setNow('2026-10-26T08:00:00+08:00');
  const coupon = env.call('cpSheet_', '學餐折價券', ['時間', '使用者 ID', '券號', '面額', '狀態', '到期日']);
  coupon.appendRow([new Date('2026-10-26T08:00:00+08:00'), 'A', 'SC1026-0001', 30, '未使用', '2026/11/25']);
  keep('折價券', env.call('ptMyCoupons_', 'A'));
  coupon.appendRow([new Date('2026-10-26T08:00:00+08:00'), 'A', 'SC1026-0002', 30, '未使用', '2026/11/25']);
  keep('折價券兩張', env.call('ptMyCoupons_', 'A'));
  keep('兌換確認', env.call('ptRedeemAsk_', 'B'));
  keep('全校減碳', env.call('ptSchool_'));
  env.run('rainPop_ = () => 80');
  const reminder = env.call('buildReminder_', new Date('2026-10-13T12:00:00+08:00'));
  keep('推播：雨天提醒', env.call('choices_', reminder.message, reminder.buttons, { title: reminder.title, menu: false }));
  // 預估到達時間（團隊設計稿的樣子）：尖峰從石牌出發、離峰已經在士林站
  env.walkSeconds = (from, to) => {
      if (to && Math.abs((to[0] || 0) - 25.11425) < 0.002 && Math.abs((to[1] || 0) - 121.51530) < 0.002) return 6 * 60;
      if (to && Math.abs((to[0] || 0) - 25.13193) < 0.002 && Math.abs((to[1] || 0) - 121.49859) < 0.002) return 6 * 60;
      return 20 * 60;
    };
  env.setNow('2026-11-25T09:05:00+08:00');
  keep('預估到達時間：入口', env.call('etaButton_'));
  keep('選擇捷運站', env.call('etaPickStation_', '選擇捷運站'));
  keep('選擇捷運站：淡水信義線', env.call('etaPickStation_', '選擇捷運站 淡水信義線'));
  keep('預估到達時間尖峰', env.call('etaFromLocation_', 25.1144, 121.5154, 'sample'));
  env.setNow('2026-11-25T11:05:00+08:00');
  keep('預估到達時間離峰士林站', env.call('etaFromShilin_'));
  env.setNow('2026-11-25T21:50:00+08:00');
  keep('我已經在士林站：沒有預測', env.call('etaFromShilin_'));
  // 出發時間規劃（從位置倒推）：明天 13:10 B 棟從北投、明天 09:10 D 棟從石牌（尖峰）
  env.setNow('2026-11-24T21:00:00+08:00');
  env.run('rainPop_ = () => 20'); // 不下雨的一般情況
  env.call('etaRememberClass_', 'sample', '明天', '13:10', 'B');
  keep('出發時間規劃', env.call('etaFromLocation_', 25.1316, 121.4986, 'sample'));
  env.call('etaRememberClass_', 'sample', '明天', '10:10', 'D');
  keep('出發時間規劃尖峰', env.call('etaFromLocation_', 25.1144, 121.5154, 'sample'));
  // 雨天與考試週訂閱提醒：設定、訂閱成功、已取消
  keep('雨天與考試週提醒', env.call('remindSettings_', 'S'));
  keep('訂閱成功', env.call('subscribe_', 'S', true));
  keep('已取消提醒', env.call('subscribe_', 'S', false));
  // 純文字回覆也包成卡片（Code.gs 的 reply_ 用 textCard_）
  keep('純文字改卡片：有標題', env.call('textCard_', '✅ 訂閱成功！\n\n明天會下雨或遇到考試週，前一晚 9 點提醒你。'));
  keep('純文字改卡片：一行', env.call('textCard_', '已取消出門提醒。'));
  return cards;
}

module.exports = { sampleCards };
