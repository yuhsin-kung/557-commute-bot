# /// script
# dependencies = ["openpyxl", "scikit-learn", "numpy"]
# ///
"""557 有效班次模型（11/29 重做）：學生幾點到捷運士林站，走 5 分鐘到站牌，「之後」第一台 557 幾點來、幾點到東吳

要給學生的數字（團隊 11/29 定的）：
  1. 有效時間 V = 到捷運士林站 + 5 分鐘（走到士林國中、捷運士林站站牌都抓 5 分）。V 以前到站的車搭不到
  2. V 之後第一台車幾點到站牌：給一個範圍（例如 09:36–09:41），範圍由模型決定
  3. 這台車要排隊的機率（尖峰第一台可能上不去；但還是給第一台，附機率）
  4. 這台車從站牌開到東吳要幾分：依時段不同

預測方法（都輸出 200 次模擬，範圍取中間某個百分比）：
  A 歷史同時段：訓練那幾天，V 前後 10 分鐘每一分鐘「第一台要等幾分」
  B 上一班推算：只用「上一台幾點過站牌」＋各時段的班距分布，一台一台往後抽，直到過了 V
                （學生問的例子：25 分剛過一台，推下一台約 37 分來）
  C 車輛位置：零件模型（路上每台車在哪、分段車程、總站停多久、今天路況）；
              路上的車都在 V 以前到，就接著用 B 的班距往後抽
範圍寬度：在訓練那幾天先考一次（考卷那天完全沒看），找「八成說中」最窄的百分比

另外：班距分析（多久算異常、黏車從哪裡來、跟長空檔有沒有關係、什麼時候最常發生）

  uv run tools/有效班次557.py              班距分析＋四天輪流考試
  uv run tools/有效班次557.py --only 分析   只跑班距分析
"""
import argparse
import csv
import importlib.util
import os
import sys
from datetime import timedelta

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


Z = _load("parts557", "零件模型557.py")
Q = _load("queue557", "尖峰排隊預測557.py")
L, p, mon = Z.L, Z.p, Z.mon

WALK = 5                       # 捷運士林站出站走到兩個站牌都抓 5 分鐘（團隊 11/28）
LEADS = (5, 10, 20, 30)        # 查的時候離 V 還有幾分鐘（5 = 人剛到捷運士林站）
STOPS = {"捷運士林站": Z.MRT, "士林國中": Z.JHS_POS}
SIMS = 200
TARGET = 0.80                  # 範圍要八成說中
LEVELS = (0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95)   # 候選：中間百分之幾
HIST_WINDOW = 10               # 方法 A：V 前後幾分鐘
HW_WINDOW = 30                 # 方法 B：班距用前後幾分鐘的樣本
RIDE_WINDOW = 15               # 車程：前後幾分鐘的樣本
DAY_START, DAY_END = "07:00", "18:30"   # 跟 Bot 預測表同一段
BUNCH = 2.0                    # 跟前一台差 2 分鐘以內＝黏車（兩台幾乎同時到，停站約 1 分鐘）
# 班距分析的時段（依四天每小時的班距中位數切：差不多的放一起）
BANDS = ((420, 540), (540, 600), (600, 720), (720, 900), (900, 960), (960, 1080), (1080, 1200))
QUEUE_HOURS = (420, 630)       # 排隊機率只在 07:00–10:30 評（其他時段四天都沒有要排的車）


def hm(m):
    m = int(round(m))
    return f"{m // 60:02d}:{m % 60:02d}"


def band_of(td):
    return next(((a, b) for a, b in BANDS if a <= td < b), None)


def band_name(b):
    return f"{hm(b[0])}–{hm(b[1])}"


# ---------- 資料 ----------

class Day:
    """一天：每台車在兩個站牌、東吳的時間，要不要排，車上人數；監測斷掉的時段"""

    def __init__(self, day, data_dir=p.DATA_DIR):
        self.day = day
        self.buses = p.load_day(day, data_dir)
        self.trips = L.load_trips(day, data_dir)
        self.rows = Q.stop_rows(self.trips, self.buses)
        by_mrt = {t["參考"]: t for t in self.trips if t["參考"]}
        for r in self.rows:
            r["trip"] = by_mrt.get(r["捷運士林站"])
        self.events = L.load_events(day, data_dir)
        self.vis = {v: Z.visits(xs) for v, xs in self.events.items()}
        self.segs = Z.segments(self.vis, self.buses)
        self.qseq = {s: infer_queue(count_seq(self, s), self.seen) for s in STOPS}
        # 同一台車：在國中就留人（開到士林站一定是滿的），士林站一定也留人
        jhs = {id(x["row"]): x for x in self.qseq["士林國中"]}
        for x in self.qseq["捷運士林站"]:
            j = jhs.get(id(x["row"]))
            x["jhs_left"] = bool(j and j["left"] > 0)
            if x["jhs_left"] and x["left"] <= 0:
                x["left"], x["how"] = float(LEFT_MIN), "同一台在國中就留人"
        # 上面「同一台在國中就留人」用嚴格的國中規則（整台真的滿了）；國中自己的排隊再改成紅色就算（12/2 團隊）
        jhs_red_left(self.qseq["士林國中"])

    def skips(self, stop, go):
        return skips_at(self.qseq[stop], go)

    def seen(self, a, b):
        return p.seen(self.buses, a, b)

    def arrivals(self, stop):
        return sorted(r[stop] for r in self.rows if r[stop])


def headways(day, stop):
    """這一天在這個站牌的班距：[(第二台到站 tod, 班距分, 前一個班距, 後一個班距, 第二台的 row)]。監測斷掉的不算"""
    rs = sorted((r for r in day.rows if r[stop]), key=lambda r: r[stop])
    hs = []
    for a, b in zip(rs, rs[1:]):
        h = (b[stop] - a[stop]).total_seconds() / 60 if day.seen(a[stop], b[stop]) else None
        hs.append((b, h))
    out = []
    for i, (b, h) in enumerate(hs):
        if h is None:
            continue
        prev = hs[i - 1][1] if i > 0 else None
        nxt = hs[i + 1][1] if i + 1 < len(hs) else None
        out.append((L.tod(b[stop]), h, prev, nxt, b))
    return out


# ---------- 班距分析 ----------

def band_stats(all_hw):
    """每個時段：班距分布和「異常長」門檻（該時段中位數的 2 倍；箱形圖上限當對照）"""
    out = []
    for b in BANDS:
        h = np.array([x[1] for x in all_hw if b[0] <= x[0] < b[1]])
        if len(h) < 5:
            continue
        q1, med, q3, p90 = np.percentile(h, [25, 50, 75, 90])
        fence = 2 * med                  # 超過平常的兩倍＝等於中間少了一班
        tukey = q3 + 1.5 * (q3 - q1)     # 對照：箱形圖上限
        out.append({"時段": band_name(b), "班距筆數": len(h), "中位數（分）": round(med, 1),
                    "P25（分）": round(q1, 1), "P75（分）": round(q3, 1), "P90（分）": round(p90, 1),
                    "異常長門檻＝2×中位數（分）": round(fence, 1), "異常長（班）": int((h > fence).sum()),
                    "對照：箱形圖上限（分）": round(tukey, 1), "超過箱形圖上限（班）": int((h > tukey).sum()),
                    f"黏車 ≤{BUNCH:g} 分（班）": int((h <= BUNCH).sum()), "最長（分）": round(h.max(), 1),
                    "_fence": fence})
    return out


def fence_of(stats, td):
    b = band_of(td)
    for s in stats:
        if b and s["時段"] == band_name(b):
            return s["_fence"]
    return None


def anomaly_analysis(days, stop="捷運士林站"):
    """班距異常、黏車、跟長空檔的關係、車上人數；回傳 (時段表, 事件表, 摘要文字)"""
    all_hw = [(*x, d.day) for d in days for x in headways(d, stop)]
    stats = band_stats(all_hw)
    lines = []
    ev = []
    for td, h, prev, nxt, row, day in all_hw:
        f = fence_of(stats, td)
        kind = "異常長" if f and h > f else ("黏車" if h <= BUNCH else "")
        if kind:
            t = row["trip"]
            n = int(t["士林站人數"]["車上人數"]) if t and t["士林站人數"] and not t["人數不可信"] else ""
            ev.append({"日期": day[5:], "後面那台到站": row[stop].strftime("%H:%M"), "種類": kind, "班距（分）": round(h, 1),
                       "前一個班距": "" if prev is None else round(prev, 1), "後一個班距": "" if nxt is None else round(nxt, 1),
                       "門檻（分）": round(f, 1) if f else "", "後面那台離開士林站人數": n})
    # 1. 什麼時候最常發生
    lines.append("【每小時：異常長、黏車占班距的比例】")
    for hr in range(7, 20):
        h = [x for x in all_hw if hr * 60 <= x[0] < hr * 60 + 60]
        if not h:
            continue
        lg = sum(1 for x in h if (fence_of(stats, x[0]) or 99) < x[1])
        bu = sum(1 for x in h if x[1] <= BUNCH)
        lines.append(f"  {hr:02d}:00  {len(h):3d} 個班距  異常長 {lg}（{lg / len(h):.0%}）  黏車 {bu}（{bu / len(h):.0%}）")
    # 2. 長空檔前後有沒有黏車（學生問的：A–B 隔半小時，B–C 會不會黏在一起）
    is_long = lambda x: (fence_of(stats, x[0]) or 99) < x[1]
    near = {}
    for d in days:
        seq = headways(d, stop)
        for i, x in enumerate(seq):
            ctx = [seq[j][1] for j in range(max(0, i - 2), min(len(seq), i + 3)) if j != i]
            key = "異常長" if is_long(x) else ("黏車" if x[1] <= BUNCH else "一般")
            near.setdefault(key, []).append(any(c <= BUNCH for c in ctx))
            if i + 1 < len(seq):
                near.setdefault(key + "→下一個", []).append(seq[i + 1][1] <= BUNCH)
    lines.append("【長空檔跟黏車：前後兩個班距內有黏車的比例】")
    for k in ("異常長", "一般"):
        if near.get(k):
            lines.append(f"  {k}的班距（{len(near[k])} 個）：前後兩個班距內有黏車 {np.mean(near[k]):.0%}；"
                         f"緊接著下一個就黏車 {np.mean(near[k + '→下一個']):.0%}")
    hs = np.array([(x[1], x[3]) for x in all_hw if x[3] is not None])
    lines.append(f"  相鄰兩個班距的相關係數 {np.corrcoef(hs[:, 0], hs[:, 1])[0, 1]:.2f}（0 表示前一個長，下一個不一定短）")
    pairs = [(x[2], x[1]) for x in all_hw if x[1] <= BUNCH and x[2] is not None]
    if pairs:
        tot = np.array([a + b for a, b in pairs])
        meds = np.array([np.median([y[1] for y in all_hw if band_of(y[0]) == band_of(x[0])]) for x in all_hw
                         if x[1] <= BUNCH and x[2] is not None])
        nx = np.array([x[3] / np.median([y[1] for y in all_hw if band_of(y[0]) == band_of(x[0])]) for x in all_hw
                       if x[1] <= BUNCH and x[3] is not None])
        lines.append(f"  黏車那兩台前面的空檔：中位數 {np.median([a for a, _ in pairs]):.1f} 分；"
                     f"前面空檔＋黏車 ÷ 該時段班距中位數 = {np.median(tot / meds):.1f} 倍，黏車後面的空檔 ÷ 中位數 = {np.median(nx):.1f} 倍"
                     f"（都約 1 倍：兩台一起出現在原本一台該來的時間，等於少了一班；約 2 倍才是前面先少一班）")
    # 3. 黏車從哪裡開始：一圈上每個點各自排序算班距
    lines.append("【黏車從哪裡開始：一圈上每個點，班距 ≤2 分的比例】")
    NR = len(mon.R_ROUTE)
    for name, pos in (("離開東吳（回程第一站）", 0), ("回程捷運士林站", L.POS[(1, mon.R_MRT)]), ("回到天文館", NR - 1),
                      ("天文館發車", NR), ("去程士林國中", Z.JHS_POS), ("去程捷運士林站", L.MRT_POS)):
        hs2 = []
        for d in days:
            ts = []
            for xs in d.events.values():
                tt = [t for t, q in xs if q == pos]
                ts += [t for i, t in enumerate(tt) if i == 0 or t - tt[i - 1] > timedelta(minutes=10)]
            ts.sort()
            hs2 += [(b - a).total_seconds() / 60 for a, b in zip(ts, ts[1:]) if d.seen(a, b) and b - a < timedelta(minutes=60)]
        hs2 = np.array(hs2)
        lines.append(f"  {name:<12} {len(hs2):3d} 個班距  ≤2 分 {np.mean(hs2 <= 2):.0%}  變異係數 {hs2.std() / hs2.mean():.2f}")
    # 天文館發車班距 vs 士林站班距
    dep = []
    for d in days:
        tr = sorted((t for t in d.trips if t["發車"] and t["參考"]), key=lambda t: t["發車"])
        for a, b in zip(tr, tr[1:]):
            if d.seen(a["發車"], b["發車"]):
                dep.append(((b["發車"] - a["發車"]).total_seconds() / 60, (b["參考"] - a["參考"]).total_seconds() / 60))
    dep = np.array(dep)
    both = int(((dep[:, 1] <= BUNCH) & (dep[:, 0] <= 3)).sum())
    lines.append(f"  天文館發車班距 vs 士林站班距 相關係數 {np.corrcoef(dep[:, 0], dep[:, 1])[0, 1]:.2f}；"
                 f"士林站黏車 {int((dep[:, 1] <= BUNCH).sum())} 次裡 {both} 次在天文館發車時就只差 3 分內")
    # 4. 車上人數 vs 前面空檔（黏車 → 後面那台空；長空檔 → 那台擠）
    lines.append("【前面空檔多久 vs 離開士林站車上人數】")
    cr = [(x[1], int(x[4]["trip"]["士林站人數"]["車上人數"]), Z.in_out_peak(x[4][stop]), bool(x[4]["mrt_q"])) for x in all_hw
          if x[4]["trip"] and x[4]["trip"]["士林站人數"] and not x[4]["trip"]["人數不可信"]]
    cr = np.array(cr, float)
    for lo, hi in ((0, BUNCH), (BUNCH, 6), (6, 10), (10, 15), (15, 99)):
        m = (cr[:, 0] > lo) & (cr[:, 0] <= hi) if lo else cr[:, 0] <= hi
        pk = m & (cr[:, 2] > 0)
        lines.append(f"  前面空 {lo:g}–{hi:g} 分：{m.sum():3d} 台，人數中位數 {np.median(cr[m, 1]):.0f}；"
                     f"尖峰 {pk.sum()} 台，人數中位數 {np.median(cr[pk, 1]) if pk.any() else float('nan'):.0f}，"
                     f"要排 {cr[pk, 3].mean() if pk.any() else float('nan'):.0%}")
    pk = cr[:, 2] > 0
    lines.append(f"  相關係數：全天 {np.corrcoef(cr[:, 0], cr[:, 1])[0, 1]:.2f}，尖峰 {np.corrcoef(cr[pk, 0], cr[pk, 1])[0, 1]:.2f}")
    return [{k: v for k, v in s.items() if not k.startswith("_")} for s in stats], ev, lines, stats


def ride_table(days, step=30):
    """兩個站牌到東吳的車程：每 step 分鐘一格的中位數、P20、P80（四天全部）。
    11/29 試過 15、20 分一格（四天輪流考試）：都沒有比 30 分準。15 分每格只剩 3–4 班，範圍說中從 60% 掉到 53%；
    20 分的邊界（07:40、08:00、08:20）剛好切過塞車開始的時間，尖峰最差（捷運站差 2.88 分、國中 3.91 分）。所以用 30 分。
    模型抽樣用前後 15 分（RIDE_WINDOW），不受這張表影響"""
    out = []
    for stop in STOPS:
        r = np.array([(L.tod(x[stop]), (x["東吳"] - x[stop]).total_seconds() / 60) for d in days for x in d.rows if x[stop]])
        for s in range(420, 1140, step):
            m = (r[:, 0] >= s) & (r[:, 0] < s + step)
            if m.sum() < 2:
                continue
            q20, q50, q80 = np.percentile(r[m, 1], [20, 50, 80])
            out.append({"上車站": stop, "到站牌時段": f"{hm(s)}–{hm(s + step)}", "班數": int(m.sum()),
                        "車程中位數（分）": round(q50, 1), "P20（分）": round(q20, 1), "P80（分）": round(q80, 1),
                        "最長（分）": round(r[m, 1].max(), 1)})
    return out


# ---------- 用人數推估排隊（11/29 團隊要求：不要只看顏色、也不要固定「等一班」） ----------
#
# 紅色有兩種：(1) 塞滿、站牌還有人沒上；(2) 剛好把站牌的人全部載走才變紅。分辨的方法（團隊的推理）：
#   - 車沒塞滿 → 站牌的人都上了
#   - 車塞滿了，看下一台：下一台要載「上一台留下的人＋這段時間新來的人」。
#       下一台沒塞滿（例：11/25 07:31 61 人，下一台 07:41 只有 58 人）→ 上一台其實沒留下人
#       下一台也塞滿 → 上一台有留人（隊伍還在）；連續塞滿 k 台，前 k−1 台留人，最後一台把隊伍載完
# 「塞滿」：
#   捷運士林站：離開士林站 ≥ 60 人（實測 64–67 人就滿）
#   士林國中：離開國中是紅色，而且這台開到士林站時 ≥ 60 人（整台真的滿了）。國中的離站人數常常還沒算到最後上車的人，
#             顯示 50–56 人就已經擠不下（11/25 09:34–09:51 連 4 台，每台國中上 40–55 人；接著 09:58 只上 7 人＝隊伍載完）
#             第一版用「國中離站 ≥ 60 人」，四天沒有一台到，算出國中 0%，錯了（11/29 團隊指出）
#             12/2 團隊：國中的人不喜歡太擠，離開國中是紅色就算有人留下（jhs_red_left），不用等整台滿、也不看下一台
# 11/29 更正（團隊指出「下一台沒塞滿＝沒留人」太篤定）：下一台沒塞滿，只能證明留下的人＋新來的人下一台載得完。
#   改成：下一台上車人數 − 平常每分鐘來幾人 × 班距 ＝ 可能留下的人；超過誤差（NOISE）才算留人
# 留下幾人（決定誰上不去）：這組連續塞滿的車載走的人，都是這段時間陸續來的（前一台沒塞滿＝之前的隊伍已經清空，最後一台把隊伍載完），
#   每分鐘來幾人 λ = 這組上車總和 ÷ 這組的班距總和；一台一台往後推：留下 = 上一台留下 + λ × 班距 − 這台上車，至少 LEFT_MIN 人
#   （第一版改用「附近沒塞滿的車」的速度往回推，國中 11/25 09:31 推出留 105 人，但前一台 09:25 在國中只上 9 人，隊伍不可能那麼長，不採用）
# 學生在 s 分到站牌（先到先上）：第 k 台來的時候排在他後面的有 λ × (到站 − s) 人；這台留下的人比這個多，他就上不去
FULL = 60           # 離開士林站 ≥ 60 人＝塞滿
LEFT_MIN = 3        # 留人的車至少算留 3 人
NOISE = 20          # 塞滿、下一台沒塞滿：下一台比「平常速度 × 班距」多上超過這麼多人，才算這台有留人。
                    # 20 人＝確定沒留人時，這個猜法早上 07:00–10:30 誤差的 P90（四天 92 台，calm_noise）。
                    # 用 P80（約 10 人）的話，11/25 07:31、11/26 07:34、08:08、09:00 也會算留人，但都在誤差範圍內，不採用
STUCK_DWELL = 60    # 人數卡住：尖峰（07:00–10:30）在士林站停了 ≥60 秒，到站、離站人數卻一模一樣 → 當作「不知道」
                    # 例：11/30 09:34 EAL-0889 國中、士林站、福林都是 53 人，在士林站停 2 分鐘，算出 0 人上車（前後每台上 20–50 人）。
                    # 不知道的車：前一台、後一台都塞滿 → 當作塞滿（夾在一串塞滿中間）；否則當作沒塞滿。
                    # 不能當「沒塞滿」直接用：會把一串塞滿切斷（11/30 09:15–10:00 第一台擠不上 20% ↔ 當塞滿 56%）
MAX_SKIP = 4


def count_seq(day, stop):
    """這個站牌每台車：到站時間、到站時車上人數、離站人數、這站上車人數、離開士林站人數、這站離站顏色（沒有 → None）"""
    seq = []
    for r in sorted((r for r in day.rows if r[stop]), key=lambda r: r[stop]):
        t = r["trip"]
        n_in = n_out = end = level = None
        if t and not t["人數不可信"]:
            if stop == "捷運士林站":
                c_in, c_out = t["士林站到站人數"] or t["國中人數"], t["士林站人數"]
            else:
                c_in, c_out = t["國中到站人數"], t["國中人數"]
            n_in = int(c_in["車上人數"]) if c_in else None
            n_out = int(c_out["車上人數"]) if c_out else None
            level = int(c_out["擁擠等級"]) if c_out else None
            end = int(t["士林站人數"]["車上人數"]) if t["士林站人數"] else None
        stuck = is_stuck(t)
        if stuck:
            n_out = end = None
            level = level if stop == "士林國中" else None
        b = max(0, n_out - n_in) if n_in is not None and n_out is not None else None
        seq.append({"at": r[stop], "in": n_in, "out": n_out, "b": b, "end": end, "level": level, "stop": stop, "row": r,
                    "stuck": stuck})
    return seq


def is_stuck(t):
    """這一趟士林站的人數卡住了嗎（見 STUCK_DWELL）：尖峰、在士林站停 ≥60 秒、到站人數＝離站人數"""
    if not t or t["人數不可信"] or not t.get("士林站到站人數") or not t.get("士林站人數"):
        return False
    a, d = t.get("到站", {}).get(mon.MRT), t.get("離站", {}).get(mon.MRT)
    if not a or not d or (d - a).total_seconds() < STUCK_DWELL or not QUEUE_HOURS[0] <= L.tod(a) < QUEUE_HOURS[1]:
        return False
    return int(t["士林站到站人數"]["車上人數"]) == int(t["士林站人數"]["車上人數"])


def is_full(x):
    if x["end"] is None or x["end"] < FULL:
        return False
    return x["stop"] == "捷運士林站" or x["level"] == 3


def infer_queue(seq, seen=lambda a, b: True):
    """每台車加上 full（塞滿）、lam（λ0）、left（推估留下幾人）、how"""
    for i, x in enumerate(seq):
        x["h"] = (x["at"] - seq[i - 1]["at"]).total_seconds() / 60 if i and seen(seq[i - 1]["at"], x["at"]) else None
        x["full"] = is_full(x)
        x["left"], x["lam"], x["how"] = 0.0, None, "沒塞滿" if x["out"] is not None else "沒有人數"
    for i, x in enumerate(seq):
        if x.get("stuck"):
            prev, nxt = seq[i - 1] if i else None, seq[i + 1] if i + 1 < len(seq) else None
            x["full"] = bool(prev and nxt and prev["full"] and nxt["full"] and x["h"] is not None and nxt["h"] is not None)
            x["how"] = "人數卡住，前後都塞滿 → 當作塞滿" if x["full"] else "人數卡住 → 不知道，當作沒塞滿"
    i = 0
    while i < len(seq):
        if not seq[i]["full"]:
            i += 1
            continue
        j = i
        while j + 1 < len(seq) and seq[j + 1]["full"] and seq[j + 1]["h"] is not None:
            j += 1
        group = seq[i:j + 1]
        tot = [x for x in group if x["b"] is not None and x["h"]]
        lam = sum(x["b"] for x in tot) / sum(x["h"] for x in tot) if tot and sum(x["h"] for x in tot) else 0.0
        carry = 0.0
        for k, x in enumerate(group):
            x["lam"] = lam
            if k == len(group) - 1:
                x["left"], x["how"] = 0.0, "塞滿，下一台沒塞滿，多上的人在誤差以內 → 當作沒留人"
                break
            # 人數卡住的車不知道上了幾人：塞滿＝新來的都載走了，只留下原本就排著的
            est = carry if x.get("stuck") else carry + lam * (x["h"] or 0) - (x["b"] or 0)
            x["left"], x["how"] = max(float(LEFT_MIN), est), "塞滿，下一台也塞滿 → 有人留下"
            carry = x["left"]
        last = group[-1]
        nx = seq[j + 1] if j + 1 < len(seq) else None
        lam_b = calm_rate(seq, i)
        if nx is not None and nx["h"] is not None and nx["b"] is not None and lam_b is not None:
            last["resid"] = nx["b"] - lam_b * nx["h"]
            if last["resid"] > NOISE:
                last["left"], last["lam"] = last["resid"], lam_b
                last["how"] = f"塞滿，下一台沒塞滿，但下一台比平常多上 {last['resid']:.0f} 人（超過誤差 {NOISE:g} 人）→ 有人留下"
        i = j + 1
    for x in seq:
        if x.get("stuck") and x["full"]:
            x["how"] = "人數卡住，前後都塞滿 → 當作塞滿；" + x["how"]
    return seq


def jhs_red_left(seq):
    """士林國中：離開國中是紅色就算有人留下（12/2 團隊：國中排隊的人不喜歡太擠，車還沒塞滿、變紅就不上了）。
    例：12/2 09:31 EAA-063 離開國中 48 人紅色，現場國中有人排隊。原本要「到士林站 ≥60 人＋下一台也塞滿」，7 天早上少算 10 台。
    留幾人看不出來，至少 LEFT_MIN；原本推估比較多的照用"""
    for x in seq:
        if x["level"] == 3 and x["left"] <= 0:
            x["left"], x["how"] = float(LEFT_MIN), "國中離站紅色 → 算有人留下（國中的人不喜歡太擠，紅色就不上）"
    return seq


def calm_rate(seq, i, win=30):
    """第 i 台以前 win 分鐘內、自己和前一台都沒塞滿的車（站牌沒有留下的人）：上車總和 ÷ 班距總和＝平常每分鐘來幾人"""
    rs = [(y["b"], y["h"]) for k, y in enumerate(seq[:i]) if k and y["h"] and y["b"] is not None and not y["full"]
          and not seq[k - 1]["full"] and 0 < (seq[i]["at"] - y["at"]).total_seconds() <= win * 60]
    return sum(b for b, _ in rs) / sum(h for _, h in rs) if rs and sum(h for _, h in rs) else None


def calm_noise(days, start=420, end=630):
    """「平常速度 × 班距」猜上車人數的誤差：只看自己和前一台都沒塞滿的車（確定沒有留下的人，上車的全是新來的）"""
    res = []
    for d in days:
        for stop in STOPS:
            seq = d.qseq[stop]
            for i, x in enumerate(seq):
                if i and not x["full"] and not seq[i - 1]["full"] and x["b"] is not None and x["h"] and start <= L.tod(x["at"]) < end:
                    lam = calm_rate(seq, i)
                    if lam is not None:
                        res.append(x["b"] - lam * x["h"])
    return np.array(res)


def skips_at(seq, s):
    """s 分到站牌的人要等掉幾台（0 = 第一台就上得去）。先到先上：留下的是最晚來的那些人。45 分鐘內沒車 → None"""
    k = next((i for i, x in enumerate(seq) if x["at"] >= s), None)
    if k is None or seq[k]["at"] - s > p.MAX_WAIT:
        return None
    n = 0
    while k < len(seq) and n < MAX_SKIP:
        x = seq[k]
        behind = (x["lam"] or 0) * (x["at"] - s).total_seconds() / 60
        if x["left"] > 0 and behind < x["left"]:
            n += 1
            k += 1
            continue
        return n
    return n if k < len(seq) else None


def queue_table(days):
    """每台塞滿的車：推估留下幾人；和舊的顏色規則比"""
    out = []
    for d in days:
        for stop in STOPS:
            for x in d.qseq[stop]:
                if not x["full"]:
                    continue
                r = x["row"]
                out.append({"日期": d.day[5:], "上車站": stop, "到站": x["at"].strftime("%H:%M"),
                            "班距（分）": round(x["h"], 1) if x["h"] else "", "到站時車上": x["in"], "離站": x["out"],
                            "這站上車": x["b"], "平常每分鐘來幾人": round(x["lam"], 1) if x["lam"] else "",
                            "離開士林站": x["end"], "下一台比平常多上幾人": round(x["resid"]) if x.get("resid") is not None else "",
                            "推估留下幾人": round(x["left"]), "有人要等下一台": "是" if x["left"] > 0 else "",
                            "舊規則（顏色）說要排": "是" if r[Q.label(stop)] else "", "怎麼算": x["how"]})
    return out


def skip_slots(days, start=420, end=630, step=15, half=None):
    """每 step 分鐘一格（四天每分鐘一筆）；給 half 就改成「這個時刻前後 half 分鐘」的滑動平均（Bot 用，格子交界不會突然跳）：
    第一台會留人%：到站牌後第一台是「塞滿、下一台也塞滿」的車（資料直接看得出來，不用假設人怎麼來）
    同一台在國中留人%（只有士林站那列）：同一台車在國中就留人的比例。要比「走去國中比較好上嗎」要用這個，
      不能拿國中那列比：車先過國中、約 3 分鐘後才到士林站，同一分鐘走到兩個站牌，等的常常不是同一台（11/29 團隊指出）
    要等 1 台、2 台以上%：再假設這段時間人是平均陸續來、先到先上，排在後面的人才上不去（比較低的估計）"""
    out = []
    for stop in STOPS:
        for s in range(start, end, step):
            ks, lefts, same = [], [], []
            minutes = range(s - half, s + half + 1) if half is not None else range(s, s + step)
            for d in days:
                seq = d.qseq[stop]
                for m in minutes:
                    g = p.on_day(hm(m), d.day)
                    if not seq or seq[0]["at"] > g:
                        continue
                    k = skips_at(seq, g)
                    first = next((x for x in seq if x["at"] >= g), None)
                    if k is not None and first and d.seen(g, first["at"]):
                        ks.append(k)
                        lefts.append(first["left"] > 0)
                        same.append(bool(first.get("jhs_left")))
            if ks:
                ks = np.array(ks)
                out.append({"上車站": stop, "到站牌時段": f"{hm(s)}（前後 {half} 分）" if half is not None else f"{hm(s)}–{hm(s + step)}",
                            "_m": s, "分鐘數": len(ks),
                            "第一台會留人%": round(100 * np.mean(lefts)),
                            "同一台在國中留人%": round(100 * np.mean(same)) if stop == "捷運士林站" else "",
                            "第一台就上得去%（排後面才上不去）": round(100 * np.mean(ks == 0)), "要等 1 台%": round(100 * np.mean(ks == 1)),
                            "要等 2 台以上%": round(100 * np.mean(ks >= 2)), "最多等幾台": int(ks.max())})
    return out


def minute_rows(day, stop):
    """這一天 07:00–10:30 每一分鐘到站牌：(tod, 第一台跟前一台隔幾分, 第一台上不去, 要等幾台)"""
    seq = day.qseq[stop]
    out = []
    for m in range(*QUEUE_HOURS):
        g = p.on_day(hm(m), day.day)
        if not seq or seq[0]["at"] > g:
            continue
        k = skips_at(seq, g)
        first = next((x for x in seq if x["at"] >= g), None)
        if k is None or not first or not day.seen(g, first["at"]) or first["h"] is None:
            continue
        out.append((m, first["h"], float(k >= 1), k))
    return out


# ---------- 模型零件 ----------

class Pools:
    """訓練那幾天：每個站牌的班距、車程、第一台要等幾分（歷史），和要排隊的資料"""

    def __init__(self, train, stop):
        self.stop = stop
        hw = [(x[0], x[1], x[2]) for d in train for x in headways(d, stop)]
        self.hw = np.array([(a, b) for a, b, _ in hw]) if hw else np.zeros((0, 2))
        # 前一個班距也記著，給「接在黏車後面」的版本用
        self.hw_prev = np.array([(a, b, c) for a, b, c in hw if c is not None])
        ride = [(L.tod(x[stop]), (x["東吳"] - x[stop]).total_seconds() / 60) for d in train for x in d.rows if x[stop]]
        self.ride = np.array(ride)
        self.cache = {}
        self.train = train
        # 第一台上不去（用人數推估）：每一分鐘 (到站牌 tod, 第一台前面空檔, 上不去, 要等幾台)，只用 07:00–10:30
        self.queue = np.array([r for d in train for r in minute_rows(d, stop)] or np.zeros((0, 4)))

    def hw_pool(self, td, prev_bunched=None):
        key = (int(td // 5), prev_bunched)
        if key not in self.cache:
            if prev_bunched is not None and len(self.hw_prev):
                m = np.abs(self.hw_prev[:, 0] - td) <= HW_WINDOW
                m &= (self.hw_prev[:, 2] <= BUNCH) if prev_bunched else (self.hw_prev[:, 2] > BUNCH)
                pool = self.hw_prev[m, 1]
                if len(pool) < 8:
                    pool = self.hw_pool(td)
            else:
                m = np.abs(self.hw[:, 0] - td) <= HW_WINDOW
                pool = self.hw[m, 1] if m.sum() >= 8 else self.hw[:, 1]
            self.cache[key] = pool
        return self.cache[key]

    def ride_pool(self, td):
        key = ("ride", int(td // 5))
        if key not in self.cache:
            m = np.abs(self.ride[:, 0] - td) <= RIDE_WINDOW
            self.cache[key] = self.ride[m, 1] if m.sum() >= 5 else self.ride[:, 1]
        return self.cache[key]

    def hist_waits(self, go):
        """方法 A：訓練那幾天，go 前後 HIST_WINDOW 分鐘每一分鐘，第一台要等幾分"""
        key = ("hist", go.hour * 60 + go.minute)
        if key not in self.cache:
            ws = []
            for d in self.train:
                arr = d.arrivals(self.stop)
                for k in range(-HIST_WINDOW, HIST_WINDOW + 1):
                    g = p.on_day(go.strftime("%H:%M"), d.day) + timedelta(minutes=k)
                    nxt = next((a for a in arr if a >= g), None)
                    if nxt and nxt - g <= p.MAX_WAIT and d.seen(g, nxt) and arr[0] <= g:
                        ws.append((nxt - g).total_seconds() / 60)
            self.cache[key] = np.array(ws)
        return self.cache[key]


def renewal(pools, start, clock, n, rng, prev_gap=None, markov=False, sims=SIMS):
    """方法 B 的核心：從「上一台在 start 分（相對現在，≤0）到站」開始，一台一台抽班距，
    回傳每次模擬「n 分以後第一台」的 (到站分, 前面空檔)。現在已經過了 -start 分沒來車，所以第一個班距只抽比它長的"""
    start = np.broadcast_to(np.asarray(start, float), (sims,)).copy()
    el = np.maximum(0.0, -start)
    pool = pools.hw_pool(clock, (prev_gap <= BUNCH) if (markov and prev_gap is not None) else None)
    first = np.empty(sims)
    for e in np.unique(np.round(el, 1)):
        m = np.round(el, 1) == e
        longer = pool[pool > e]
        first[m] = rng.choice(longer, m.sum()) if len(longer) else e + rng.choice(pool, m.sum()) * 0.5
    t = start + first
    gap = first.copy()
    for _ in range(30):
        need = t < n
        if not need.any():
            break
        h = np.empty(need.sum())
        tds = clock + t[need]
        for b in np.unique((tds // 5).astype(int)):
            m = (tds // 5).astype(int) == b
            pl = pools.hw_pool(b * 5 + 2.5, None)
            h[m] = rng.choice(pl, m.sum())
        t[need] += h
        gap[need] = h
    return t, gap


def last_seen(day, stop, now):
    """now 以前最後兩台到這個站牌的時間（看得到的才算）"""
    arr = [a for a in day.arrivals(stop) if a <= now and day.seen(a, now)]
    return arr[-1] if arr else None, (arr[-1] - arr[-2]).total_seconds() / 60 if len(arr) >= 2 else None


# ---------- 排隊機率 ----------

def queue_model(pools):
    """要排的機率：同時段（前後 15 分）的比例，和「再看前面空檔多久」的邏輯迴歸"""
    from sklearn.linear_model import LogisticRegression
    qd = pools.queue
    if len(qd) < 10 or qd[:, 2].sum() < 2:
        return None
    base = np.array([slot_rate(qd, td) for td in qd[:, 0]])
    X = np.column_stack([np.log(np.clip(base, 0.02, 0.98) / (1 - np.clip(base, 0.02, 0.98))), np.minimum(qd[:, 1], 25)])
    return LogisticRegression(C=1.0).fit(X, qd[:, 2])


def slot_rate(qd, td, w=15):
    m = np.abs(qd[:, 0] - td) <= w
    k = m.sum()
    # 樣本少就往整體比例拉
    return float((qd[m, 2].sum() + 2 * qd[:, 2].mean()) / (k + 2)) if len(qd) else 0.0


def queue_prob(pools, model, td, gaps):
    base = slot_rate(pools.queue, td) if len(pools.queue) else 0.0
    if model is None or not np.isfinite(gaps).any():
        return base, base
    g = np.minimum(np.nan_to_num(gaps, nan=np.nanmedian(gaps) if np.isfinite(gaps).any() else 8.0), 25)
    lb = np.log(np.clip(base, 0.02, 0.98) / (1 - np.clip(base, 0.02, 0.98)))
    pr = model.predict_proba(np.column_stack([np.full(len(g), lb), g]))[:, 1]
    return base, float(pr.mean())


# ---------- 考試 ----------

QS = np.round(np.arange(0.01, 1.0, 0.01), 2)


def predict_day(train, test, rng, with_school=True):
    """train 那幾天學，test 那天每一分鐘、每個站牌、每個提早幾分鐘，各方法的百分位和實際。
    回傳 list of dict"""
    out = []
    table = Z.Table([s for d in train for s in d.segs])
    pools = {s: Pools(train, s) for s in STOPS}
    qmodel = {s: queue_model(pools[s]) for s in STOPS}
    t, end = p.on_day(DAY_START, test.day) - timedelta(minutes=max(LEADS)), p.on_day(DAY_END, test.day)
    while t <= end:
        factor = None
        for stop, pos in STOPS.items():
            arr = [r for r in sorted((r for r in test.rows if r[stop]), key=lambda r: r[stop])]
            last, last_gap = last_seen(test, stop, t)
            sims_c = None
            for n in LEADS:
                go = t + timedelta(minutes=n)
                if not p.on_day(DAY_START, test.day) <= go <= end:
                    continue
                act = next((r for r in arr if r[stop] >= go), None)
                if not act or act[stop] - go > p.MAX_WAIT or not test.seen(t, act[stop]) or not last:
                    continue
                if t - last > timedelta(minutes=60):
                    continue
                real = (act[stop] - t).total_seconds() / 60
                real_school = (act["東吳"] - t).total_seconds() / 60
                prev_real = max((r[stop] for r in arr if r[stop] < act[stop]), default=None)
                sk = test.skips(stop, go)
                rec = {"day": test.day, "stop": stop, "n": n, "go": go, "peak": Z.in_out_peak(go), "real": real,
                       "real_school": real_school, "queue": sk is not None and sk >= 1, "skips": sk,
                       "real_gap": (act[stop] - prev_real).total_seconds() / 60 if prev_real else None, "m": {}}
                # A 歷史
                ws = pools[stop].hist_waits(go)
                a = n + (rng.choice(ws, SIMS) if len(ws) else np.full(SIMS, 8.0))
                # B 上一班推算
                lm = (last - t).total_seconds() / 60
                b, bg = renewal(pools[stop], lm, L.tod(t), n, rng)
                bm, bmg = renewal(pools[stop], lm, L.tod(t), n, rng, prev_gap=last_gap, markov=True)
                # C 車輛位置
                if sims_c is None:
                    factor = Z.today_factor(test.segs, t, table) if factor is None else factor
                    sims_c = Z.simulate(test.vis, t, table, factor, rng, sims=SIMS, board=pos, alight=Z.SCHOOL)
                c, cg = parts_from(sims_c, pools[stop], t, n, rng, lm)
                half = np.arange(SIMS) % 2 == 0
                for k, (x, g) in {"A 歷史同時段": (a, None), "B 上一班推算": (b, bg), "B2 上一班推算（看是不是接在黏車後）": (bm, bmg),
                                  "C 車輛位置（零件模型）": (c, cg),
                                  "D 混合（B、C 各一半）": (np.where(half, b, c), np.where(half, bg, cg))}.items():
                    ride = rng.choice(pools[stop].ride_pool(L.tod(go) + float(np.median(x)) - n), SIMS)
                    base, qp = queue_prob(pools[stop], qmodel[stop], L.tod(go), g if g is not None else np.full(SIMS, np.nan))
                    rec["m"][k] = {"q": np.quantile(x, QS), "qs": np.quantile(x + ride, QS), "qbase": base, "qgap": qp}
                out.append(rec)
        t += timedelta(minutes=1)
    return out


def parts_from(sims, pools, now, n, rng, lastm):
    clock = L.tod(now)
    M = np.stack([m for m, _ in sims]) if sims else np.zeros((0, SIMS))
    first = np.where(M >= n, M, np.inf).min(axis=0) if len(M) else np.full(SIMS, np.inf)
    prev = np.where(M < n, M, -np.inf).max(axis=0) if len(M) else np.full(SIMS, -np.inf)
    prev = np.maximum(prev, lastm)
    gap = first - prev
    miss = ~np.isfinite(first) | (first - n > p.MAX_WAIT.total_seconds() / 60)
    if miss.any():
        t, g = renewal(pools, prev[miss], clock, n, rng, sims=int(miss.sum()))
        first[miss], gap[miss] = t, g
    return first, gap


def interval(qv, level):
    lo = (1 - level) / 2
    i, j = int(round(lo * 100)) - 1, int(round((1 - lo) * 100)) - 1
    i, j = max(i, 0), min(j, len(QS) - 1)
    return qv[i], qv[j]


def choose_level(recs, method, key="q", real="real"):
    """在訓練那幾天的預測裡，找八成說中的最窄百分比（都不到八成就用最寬的）"""
    for lv in LEVELS:
        cov = np.mean([interval(r["m"][method][key], lv)[0] - 0.5 <= r[real] <= interval(r["m"][method][key], lv)[1] + 0.5
                       for r in recs])
        if cov >= TARGET:
            return lv
    return LEVELS[-1]


def exam(days, seed=0):
    """四天輪流考試。範圍寬度：考卷以外的三天再輪流考一次（巢狀），選八成說中的最窄百分比"""
    rng = np.random.default_rng(seed)
    results = []
    by = {d.day: d for d in days}
    for test in days:
        train = [d for d in days if d is not test]
        inner = []
        for v in train:
            inner += predict_day([d for d in train if d is not v], v, rng)
        recs = predict_day(train, test, rng)
        methods = list(recs[0]["m"]) if recs else []
        for stop in STOPS:
            for n in LEADS:
                pool_in = [r for r in inner if r["stop"] == stop and r["n"] == n]
                for k in methods:
                    if not pool_in:
                        continue
                    lv = choose_level(pool_in, k)
                    lvs = choose_level(pool_in, k, "qs", "real_school")
                    for r in recs:
                        if r["stop"] == stop and r["n"] == n:
                            r["m"][k]["level"], r["m"][k]["level_s"] = lv, lvs
        results += recs
        print(f"{test.day} 考完（{len(recs)} 筆）", file=sys.stderr)
    return results


def summarize(results):
    rows = []
    methods = list(results[0]["m"]) if results else []
    for scope, keep in (("全天 07:00–18:30", lambda r: True), ("往東吳尖峰（07:30–08:00、09:15–10:00）", lambda r: r["peak"]),
                        ("離峰", lambda r: not r["peak"])):
        for stop in STOPS:
            for n in LEADS:
                for k in methods:
                    xs = [r for r in results if r["stop"] == stop and r["n"] == n and keep(r) and "level" in r["m"][k]]
                    if not xs:
                        continue
                    lo_hi = [interval(r["m"][k]["q"], r["m"][k]["level"]) for r in xs]
                    real = np.array([r["real"] for r in xs])
                    lo = np.array([a for a, _ in lo_hi])
                    hi = np.array([b for _, b in lo_hi])
                    med = np.array([r["m"][k]["q"][49] for r in xs])
                    sch = [interval(r["m"][k]["qs"], r["m"][k]["level_s"]) for r in xs]
                    rs = np.array([r["real_school"] for r in xs])
                    slo = np.array([a for a, _ in sch])
                    shi = np.array([b for _, b in sch])
                    rows.append({"範圍": scope, "上車站": stop, "查的時候離到站牌": f"{n} 分",
                                 "方法": k, "筆數": len(xs),
                                 "車到站牌：範圍說中%": round(100 * np.mean((lo - 0.5 <= real) & (real <= hi + 0.5))),
                                 "比範圍早來%": round(100 * np.mean(real < lo - 0.5)),
                                 "比範圍晚來%": round(100 * np.mean(real > hi + 0.5)),
                                 "範圍平均寬（分）": round(float(np.mean(hi - lo)), 1),
                                 "中位數差（分）": round(float(np.mean(np.abs(med - real))), 2),
                                 "到東吳：範圍說中%": round(100 * np.mean((slo - 0.5 <= rs) & (rs <= shi + 0.5))),
                                 "到東吳範圍寬（分）": round(float(np.mean(shi - slo)), 1),
                                 "到東吳中位數差（分）": round(float(np.mean(np.abs(np.array([r["m"][k]["qs"][49] for r in xs]) - rs))), 2),
                                 "用的百分比": "/".join(sorted({f"{int(r['m'][k]['level'] * 100)}%" for r in xs}))})
    return rows


def summarize_queue(results):
    """排隊機率：只看 07:00–10:30。Brier 分數（越小越好）"""
    rows = []
    for stop in STOPS:
        for k in list(results[0]["m"]) if results else []:
            xs = [r for r in results if r["stop"] == stop and QUEUE_HOURS[0] <= L.tod(r["go"]) < QUEUE_HOURS[1]]
            if not xs:
                continue
            y = np.array([float(r["queue"]) for r in xs])
            for name, key in (("同時段比例", "qbase"), ("同時段比例＋第一台前面空檔", "qgap")):
                pr = np.array([r["m"][k][key] for r in xs])
                rows.append({"上車站": stop, "方法（車幾點來）": k, "排隊機率算法": name, "筆數": len(xs),
                             "實際第一台上不去%": round(100 * y.mean()), "實際要等 2 台以上%": round(100 * np.mean([(r["skips"] or 0) >= 2 for r in xs])),
                             "對照：每次都猜同一個比例的 Brier": round(float(np.mean((y.mean() - y) ** 2)), 3), "Brier": round(float(np.mean((pr - y) ** 2)), 3),
                             "說≥30%時真的上不去%": round(100 * y[pr >= 0.3].mean()) if (pr >= 0.3).any() else "",
                             "說<30%時真的上不去%": round(100 * y[pr < 0.3].mean()) if (pr < 0.3).any() else ""})
    return rows


def write(path, rows, note=None):
    if not rows:
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        if note:
            f.write(note + "\n")
        keys = [k for k in rows[0] if not k.startswith("_")]
        w = csv.DictWriter(f, fieldnames=keys, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    print(f"→ {os.path.relpath(path)}")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", nargs="+", default=L.DAYS)
    ap.add_argument("--only", choices=["分析", "考試"])
    a = ap.parse_args()
    days = [Day(d) for d in a.days]
    tag = a.days[-1]
    if a.only != "考試":
        stats, ev, lines, _ = anomaly_analysis(days)
        print("\n".join(lines))
        write(os.path.join(p.OUT_DIR, f"557班距異常門檻_{tag}.csv"), stats, "捷運士林站（往東吳）各時段班距；異常長＝超過該時段中位數 2 倍（中間等於少一班）")
        write(os.path.join(p.OUT_DIR, f"557班距異常事件_{tag}.csv"), ev)
        write(os.path.join(p.OUT_DIR, f"557車程時段表_{tag}.csv"), ride_table(days), f"站牌到東吳的車程，{len(days)} 天全部資料")
        write(os.path.join(p.OUT_DIR, f"557人數推估排隊_{tag}.csv"), queue_table(days),
              f"塞滿的車（士林站：離開士林站 ≥{FULL} 人）：下一台也塞滿，或下一台比平常多上超過 {NOISE} 人，才算有人留下；國中：離開國中紅色就算有人留下")
        write(os.path.join(p.OUT_DIR, f"557要等幾台時段表_{tag}.csv"), skip_slots(days), f"用人數推估：到站牌的人要等掉幾台（{len(days)} 天每分鐘）")
    if a.only != "分析":
        res = exam(days)
        rows = summarize(res)
        write(os.path.join(p.OUT_DIR, f"557有效班次成績_{tag}.csv"), rows,
              "有效時間＝到捷運士林站＋5 分；範圍寬度在考卷以外三天選（八成說中最窄）")
        write(os.path.join(p.OUT_DIR, f"557有效班次排隊機率成績_{tag}.csv"), summarize_queue(res))
        for r in rows:
            if r["範圍"].startswith(("全天", "往東吳")):
                print(r["範圍"][:4], r["上車站"], r["查的時候離到站牌"], r["方法"][:14], "說中", r["車到站牌：範圍說中%"],
                      "寬", r["範圍平均寬（分）"], "差", r["中位數差（分）"], "| 東吳 說中", r["到東吳：範圍說中%"],
                      "寬", r["到東吳範圍寬（分）"], r["用的百分比"])


if __name__ == "__main__":
    main()
