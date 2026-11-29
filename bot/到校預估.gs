/**
 * 到校預估：幾點到 557 站牌（捷運到站牌.gs 算的）→ 幾點到東吳。
 * 用 預測表557.gs（監測資料整理的歷史統計，tools/匯出Bot預測表557.py 產生）：
 *   離峰：到站牌＋第一台到東吳的中位數，給一個時間
 *   尖峰（07:30–08:00、09:15–10:00）：一律給範圍，第一台中位數 ～ 照排隊規則最晚到東吳的 P80（團隊規定尖峰不准只推公車時間）
 * 兩個站牌（捷運士林站、士林國中）出捷運站都約走 5 分鐘，兩個都算，推薦比較早到的：
 *   尖峰比「最晚」，離峰比「第一台」。09:30–10:00 多半是國中（士林站排最兇）
 */

const P557_STOPS = ['捷運士林站', '士林國中'];

function p557InPeak_(minute) {
  return P557_PEAKS.some(p => p[0] <= minute && minute < p[1]);
}

/** 這個時刻最接近的那一格（前後 5 分鐘內），沒有就 null */
function p557Row_(stop, minute) {
  let best = null;
  (P557_TABLE[stop] || []).forEach(r => {
    if (Math.abs(r[0] - minute) <= 5 && (!best || Math.abs(r[0] - minute) < Math.abs(best[0] - minute))) best = r;
  });
  return best;
}

/**
 * 從這個站牌、atStop 這一刻開始等車，幾點到東吳。
 * 回傳 { stop, peak, early, late, queuePct, text }（early、late 是 Date；離峰 late＝null），查不到回 null
 */
function p557Estimate_(stop, atStop) {
  const wd = Number(Utilities.formatDate(atStop, TZ, 'u'));
  if (wd >= 6) return null;
  const minute = mrtMinuteOfDay_(atStop); // 捷運到站牌.gs
  const row = p557Row_(stop, minute);
  if (!row) return null;
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const early = new Date(atStop.getTime() + Math.round(row[1]) * 60000);
  const peak = p557InPeak_(minute);
  if (!peak) return { stop, peak, early, late: null, queuePct: row[3], text: `約 ${hm(early)} 到東吳` };
  const late = new Date(atStop.getTime() + Math.ceil(Math.max(row[4], row[2])) * 60000);
  return { stop, peak, early, late, queuePct: row[3],
    text: `${hm(early)}–${hm(late)} 到東吳（尖峰` + (row[3] >= 10 ? `，第一台要排隊的機率約 ${row[3]}%）` : '，這站通常不用排）') };
}

/** 兩個站牌都算，排出推薦的那個（尖峰比最晚、離峰比第一台；一樣就捷運站） */
function p557Both_(atStop) {
  const all = P557_STOPS.map(s => p557Estimate_(s, atStop)).filter(Boolean);
  if (!all.length) return null;
  const key = e => (e.peak ? e.late : e.early).getTime();
  const best = all.reduce((a, b) => (key(b) < key(a) ? b : a));
  return { best, all };
}

/**
 * 以車為主（11/28 團隊建議）：同一台車在國中或捷運站上車，到東吳的時間一樣，所以不列兩個站牌，改講
 * 「幾點會來一台、要不要排、搭上幾點到、下一台幾點來、錯過幾點到」。時間用捷運士林站當基準（P557_BUS，P20～P80）。
 * 回傳 { lines, early, late, peak }（early／late：搭上這台最早、錯過改搭下一台最晚，記錄用），沒有預測回 null
 */
function p557Bus_(atStop) {
  const wd = Number(Utilities.formatDate(atStop, TZ, 'u'));
  if (wd >= 6) return null;
  const minute = mrtMinuteOfDay_(atStop); // 捷運到站牌.gs
  if (typeof P557_BUS === 'undefined') { // 預測表557.gs 還是舊版（沒有以車為主的表）：不要讓整則回覆壞掉
    console.error('預測表557.gs 是舊版，沒有 P557_BUS，請貼上最新的 bot/預測表557.gs');
    return null;
  }
  let row = null;
  P557_BUS.forEach(r => { if (Math.abs(r[0] - minute) <= 5 && (!row || Math.abs(r[0] - minute) < Math.abs(row[0] - minute))) row = r; });
  if (!row) return null;
  const at = m => new Date(atStop.getTime() + m * 60000);
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const span = (a, b) => { const x = hm(at(Math.floor(a))), y = hm(at(Math.ceil(b))); return x === y ? '約 ' + x : x + '–' + y; };
  const peak = p557InPeak_(minute);
  const qm = (p557Row_('捷運士林站', minute) || [])[3] || 0;
  const qj = (p557Row_('士林國中', minute) || [])[3] || 0;
  const lines = [
    `🚌 ${span(row[1], row[2])} 之間會來一台 557`,
    '　' + (peak && qm >= 10 ? `排隊：這個時段第一台常常要排（約 ${qm}%），排不上就搭下一台` : '排隊：這個時段通常不用排'),
    `🏫 搭上這台：${span(row[3], row[4])} 到東吳`,
    `⏭️ 下一台 ${span(row[5], row[6])} 來；錯過這台，${span(row[7], row[8])} 到東吳`,
  ];
  const tip = peak && qm - qj >= 15;
  if (tip) lines.push(`💡 建議走去士林國中站牌排：同一台車，國中先上車，比較不用排（國中約 ${qj}%）`);
  return { lines, early: at(Math.floor(row[3])), late: at(Math.ceil(row[8])), peak, qm, qj, tip,
    first: span(row[1], row[2]), arrive: span(row[3], row[4]), next: span(row[5], row[6]), nextArrive: span(row[7], row[8]) };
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
      etaTx_('💡 ' + t.title, 'md', ETA_UI.ink, { weight: 'bold' }),
      etaTx_(t.name, 'md', ETA_UI.ink, { weight: 'bold', margin: 'md' }),
      { type: 'box', layout: 'baseline', margin: 'sm', contents: [
        etaTx_(t.pct, 'xl', ETA_UI.greenInk, { weight: 'bold', flex: 0 }),
        etaTx_(t.pctLabel, 'xs', ETA_UI.greenInk, { margin: 'sm', flex: 0 }),
      ] },
      etaTx_(t.text, 'sm', ETA_UI.greenInk, { margin: 'sm' }),
    ].concat(t.extra ? [etaTx_(t.extra, 'xs', ETA_UI.greenInk, { margin: 'xs' })] : []) });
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
function etaBusSection_(b, title) {
  return {
    title: title || '02 557 搭乘建議', badge: '建議班次', big: b.first.replace(/^約 /, ''), bigNote: '預計公車進站時間',
    queue: { pct: b.qm, busy: b.peak && b.qm >= 10,
      note: '排隊機率約 ' + Math.round(b.qm) + '%，' + (b.qm >= 30 ? '建議預留候車時間。若未能上車，可改搭下一班。' : '大多可以直接上車。') },
    subTitle: '下一班備選', subNote: '若錯過目前班次，可參考下一班預估時間。', subRows: [['進站時間', b.next.replace(/^約 /, '')], ['抵達東吳', b.nextArrive.replace(/^約 /, '')]],
  };
}

function etaTipOf_(b) {
  return b.tip ? { title: '03 替代上車地點', name: '士林國中站', pct: Math.round(b.qj) + '%', pctLabel: '預估排隊機率',
    text: '同一班 557，建議改至士林國中站上車，排隊機率較低。', extra: '從捷運士林站走到士林國中站約 5 分鐘。' } : null;
}

/** 預估到達時間：spec：{ origin, leg: { title, note, rows }, bus, alt } */
function etaCard_(spec) {
  const b = spec.bus;
  return designCard_({
    kicker: '預估到達時間', heading: '預計抵達東吳', big: b.arrive.replace(/^約 /, ''), subs: [spec.origin],
    sections: [{ title: spec.leg.title, note: spec.leg.note, rows: spec.leg.rows }, etaBusSection_(b)],
    tip: etaTipOf_(b),
    buttons: [['再查一次', '到校預估'], ['⏰ 出發時間規劃', '出門時間']],
    alt: spec.alt,
  });
}

/** 給學生看的幾行字 */
function p557Lines_(atStop) {
  const b = p557Bus_(atStop);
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
 * 收到 LINE 位置訊息：先一張「距離最近的捷運站是○○站」（可以換站），再一張結果。
 * 剛選好課就是出發時間規劃（倒推幾點出門），不然是預估到達時間（現在出發幾點到）。
 * 位置暫存 10 分鐘（只放在快取，不寫進試算表），讓學生換站時不用再傳一次。
 */
function etaFromLocation_(lat, lng, uid) {
  const pending = etaPendingClass_(uid);
  if (pending) CacheService.getScriptCache().remove('eta_class_' + uid);
  const ctx = { lat: Number(lat), lng: Number(lng), pending: pending || null };
  if (uid) CacheService.getScriptCache().put('eta_loc_' + uid, JSON.stringify(ctx), ETA_LOC_MIN * 60);
  const leg = mrtLeg_([ctx.lat, ctx.lng]); // 捷運到站牌.gs
  if (!leg) return textCard_('定位格式不對，請再傳一次位置。'); // 卡片.gs
  return etaResult_(ctx, leg); // 11/28：不再多推一張「最近的捷運站」，要換站按入口的「選擇捷運站」
}

/** 依出發點算結果：有選課就倒推，不然現在出發 */
function etaResult_(ctx, leg) {
  const now = cpNow_(); // 共乘.gs：時間用共乘的時鐘（測試可以調）
  if (ctx.pending) return etaClassFromHere_(leg, ctx.pending, now);
  const atStop = mrtAtStop_(leg, now); // 捷運到站牌.gs
  const again = [['再查一次', '到校預估'], ['⏰ 出發時間規劃', '出門時間']];
  if (!atStop) return choices_(`從${leg.nm}出發：這個時間查不到捷運班次（捷運營運時間外）`, again, { title: '🚇 算不出來', badge: '預估到達時間' });
  const bus = p557Bus_(atStop);
  if (!bus) return etaNoBusCard_(leg, now, atStop, again);
  etaLog_('現在出發', '', atStop, { stop: '捷運士林站（基準）', early: bus.early, late: bus.late, peak: bus.peak });
  return etaCard_({ origin: '從' + leg.nm + '出發', leg: { title: leg.st.code === 'R16' ? '01 走到 557 站牌' : '01 前往士林站', rows: mrtRows_(leg, now, atStop) }, bus,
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

/** 從東吳站牌下車的時間：有預測就回 { best, at }（尖峰用最晚、離峰用第一台），沒有預測回 null */
function etaArriveSchool_(atStop) {
  const r = p557Both_(atStop);
  if (!r) return null;
  return { best: r.best, at: r.best.peak ? r.best.late : r.best.early };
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
    { title: '03 到教室', note: s.peak ? '尖峰時段：最晚時間已經把排隊、等下一台算進去' : '',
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
      .concat([`走去${s.stop}站牌，557 預計 ${arriveText} 到東吳` + (s.peak ? '（尖峰，已把排隊、等下一台算進去）' : '')])
      .concat(building ? ['下車走到 ' + building + ' 棟約 ' + walkIn + ' 分鐘'] : []).join('\n'),
  });
}

/**
 * 這個時段沒有 557 預測（假日、07:00–18:30 以外）：捷運平日、假日都有時刻表，前面走路、搭捷運、走到站牌照算，
 * 557 那段直接說沒有預測（11/29 團隊設計稿）。leg 是 null 代表人已經在捷運士林站
 */
function etaNoBusCard_(leg, depart, atStop, buttons) {
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const walkStop = ['步行至站牌（約 ' + MRT_EXIT_TO_STOP_MIN + ' 分鐘）', hm(atStop)];
  let sections;
  if (!leg || leg.atStation && leg.st.code === 'R16') {
    sections = [{ title: '01 前往 557 站牌', rows: [['從捷運士林站出站', hm(depart)], walkStop] }];
  } else if (leg.st.code === 'R16') {
    sections = [{ title: '01 前往 557 站牌', rows: [['出發', hm(depart)], ['步行至站牌（約 ' + leg.walk.min + ' 分鐘）', hm(atStop)]] }];
  } else {
    const train = mrtTrain_(leg, depart); // 捷運到站牌.gs
    const rows = leg.atStation ? [['人在' + leg.nm, hm(depart)]]
      : [['步行至' + leg.nm + '（約 ' + leg.walk.min + ' 分鐘）', hm(new Date(depart.getTime() + leg.walk.min * 60000))]];
    rows.push(['搭乘捷運抵達士林站', hm(train)]);
    sections = [{ title: '01 前往士林站', rows: rows }, { title: '02 前往 557 站牌', rows: [walkStop] }];
  }
  const weekend = Number(Utilities.formatDate(atStop, TZ, 'u')) >= 6;
  const why = (weekend ? '今天是假日，' : '') + '目前僅提供平日 07:00–18:30 的 557 班次預測，這個時段沒有預測資料，因此無法估算公車進站及抵達東吳時間。';
  return designCard_({
    kicker: '預估到達時間',
    heading: '目前無法預測抵達東吳時間',
    big: hm(atStop),
    subs: ['預計抵達 557 站牌時間'],
    sections: sections,
    notice: { title: 'ⓘ 目前無法預測 557 班次', text: why },
    buttons: buttons,
    alt: '目前無法預測抵達東吳時間\n預計 ' + hm(atStop) + ' 抵達 557 站牌\n' + sections.map(sec => sec.rows.map(r => r[0] + ' ' + r[1]).join('\n')).join('\n') + '\n' + why,
  });
}

/** 「到校預估 士林站」：人已經在捷運士林站，走 5 分鐘到站牌 */
function etaFromShilin_() {
  const atStop = new Date(cpNow_().getTime() + MRT_EXIT_TO_STOP_MIN * 60000); // 共乘.gs、捷運到站牌.gs
  const hm = d => Utilities.formatDate(d, TZ, 'HH:mm');
  const bus = p557Bus_(atStop);
  etaLog_('已經在士林站', '', atStop, bus && { stop: '捷運士林站（基準）', early: bus.early, late: bus.late, peak: bus.peak });
  const walk = `從捷運士林站走到 557 站牌約 ${MRT_EXIT_TO_STOP_MIN} 分鐘，約 ${hm(atStop)} 到站牌`;
  if (!bus) return etaNoBusCard_(null, cpNow_(), atStop, [['再查一次', '我已經在士林站'], ['⏰ 出發時間規劃', '出發時間規劃']]);
  return etaCard_({ origin: '從捷運士林站出發', leg: { title: '01 走到 557 站牌', note: `出站走過去約 ${MRT_EXIT_TO_STOP_MIN} 分鐘`, rows: [['抵達 557 站牌', hm(atStop)]] }, bus,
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
