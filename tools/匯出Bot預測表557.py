# /// script
# dependencies = ["openpyxl", "scikit-learn", "numpy"]
# ///
"""把監測資料整理成 Bot 用的 557 預測表（bot/預測表557.gs）。11/29 改成「有效班次模型」用的表（說明在 有效班次模型.md）。

Bot（bot/到校預估.gs）的算法：
  有效時間 V = 到捷運士林站 + 5 分。要預測的是「V 之後第一台」幾點到站牌
  B 上一班推算：知道上一台幾點過站牌（即時資料），就用這個時段的班距一台一台往後抽，抽 200 次
  A 歷史同時段：不知道上一台（在家先規劃、即時資料抓不到）就用前幾天同時段「第一台要等幾分」
  範圍取中間 80%；到東吳＝車到站牌＋這個時段的車程（一起抽）
  排隊機率：第一台會留人的比例（塞滿、下一台也塞滿；每 15 分鐘）

表：
  P557_HW    每個站牌的班距樣本 [到站時刻（分）, 班距（分）]（監測斷掉的不算）
  P557_WAIT  每 5 分鐘：前後 10 分鐘每分鐘到站牌「第一台要等幾分」的第 5、10、…、95 百分位
  P557_RIDE  車程樣本 [到站牌時刻（分）, 到東吳幾分]
  P557_SKIP  每 1 分鐘、前後 7 分鐘的滑動平均：[時刻（分）, 第一台會留人 %, 排在後面上不去 %（人平均陸續來時）]（07:00–10:30，其他時段都是 0）

  uv run tools/匯出Bot預測表557.py
"""
import argparse
import importlib.util
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("valid557", os.path.join(HERE, "有效班次557.py"))
V = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(V)
L, p = V.L, V.p

START, END, STEP = 7 * 60, 18 * 60 + 30, 5
SKIP_FROM, SKIP_TO, SKIP_HALF = 7 * 60, 10 * 60 + 31, 7   # 排隊：07:00–10:30 每 1 分鐘，前後 7 分鐘
PCTS = list(range(5, 100, 5))


def tables(days):
    hw, wait, ride, skip = {}, {}, {}, {}
    for stop in V.STOPS:
        pools = V.Pools(days, stop)
        hw[stop] = [[round(float(a), 1), round(float(b), 1)] for a, b in pools.hw]
        ride[stop] = [[round(float(a), 1), round(float(b), 1)] for a, b in pools.ride]
        rows = []
        for m in range(START, END + 1, STEP):
            ws = pools.hist_waits(p.on_day(V.hm(m), days[-1].day))
            if len(ws) >= 5:
                rows.append([m] + [round(float(x), 1) for x in np.percentile(ws, PCTS)])
        wait[stop] = rows
        skip[stop] = []
    # 每 1 分鐘一個點（11/30：原本每 5 分鐘一點，會在點跟點中間一次跳好幾個百分點）、用前後 7 分鐘的滑動平均（11/29：每 15 分一格會在交界突然跳，例如國中 09:29 2% → 09:30 36%）
    for r in V.skip_slots(days, start=SKIP_FROM, end=SKIP_TO, step=1, half=SKIP_HALF):
        a = r["_m"]
        skip[r["上車站"]].append([a, r["第一台會留人%"], r["要等 1 台%"] + r["要等 2 台以上%"]])
        if r["上車站"] == "捷運士林站":
            skip.setdefault("同一台在國中", []).append([a, r["同一台在國中留人%"], 0])
    return hw, wait, ride, skip


_lspec = importlib.util.spec_from_file_location("learn557", os.path.join(HERE, "學習557.py"))
LEARN = importlib.util.module_from_spec(_lspec)
_lspec.loader.exec_module(LEARN)

# 車上人數（機器學習，12/1）：學習557.py 的擁擠模型，5 天輪流考試每天都比歷史準。
#   early：不知道這台在國中上了幾人（幾點、跟前一台隔幾分、前一台離開士林站幾人）
#   near ：車已經開過士林國中（再加上離開國中時的人數）
CROWD_COLS = {"early": ["tod", "head", "prev"], "near": ["tod", "head", "prev", "jhs"]}
CROWD_ERR = {"early": 7.2, "near": 5.7}   # 5 天輪流考試的平均差（人），557機器學習成績_2026-11-30.csv


def tree_nodes(predictor):
    """一棵樹 → [[特徵, 門檻, 左, 右, 葉子的值, 是不是葉子, 缺值走左邊], …]（第 0 個是樹根）"""
    out = []
    for n in predictor.nodes:
        leaf = bool(n["is_leaf"])
        out.append([int(n["feature_idx"]), round(float(n["num_threshold"]), 4) if not leaf else 0,
                    int(n["left"]), int(n["right"]), round(float(n["value"]), 5) if leaf else 0, 1 if leaf else 0,
                    1 if n["missing_go_to_left"] else 0])
    return out


def tree_predict(model, x):
    """跟 Bot（到校預估.gs 的 p557CrowdModel_）同一套走樹的方法，用來確認匯出的樹跟 sklearn 算的一樣"""
    s = model["base"]
    for nodes in model["trees"]:
        i = 0
        while not nodes[i][5]:
            f, thr, left, right, _, _, miss = nodes[i]
            v = x[f]
            i = (left if miss else right) if v is None or v != v else (left if v <= thr else right)
        s += nodes[i][4]
    return s


def crowd_models(days):
    """用全部天數訓練兩個擁擠模型，轉成 Bot 用的樹；附幾個檢查點（Bot 的測試拿來比對）"""
    rows = [r for d in days for r in LEARN.crowd_rows(LEARN.load_trips(d))]
    out = {}
    for name, cols in CROWD_COLS.items():
        X = [[r[c] for c in cols] for r in rows]
        m = LEARN.gbr().fit(X, [r["y"] for r in rows])
        model = {"cols": cols, "err": CROWD_ERR[name], "n": len(rows),
                 "base": round(float(np.ravel(m._baseline_prediction)[0]), 5),
                 "trees": [tree_nodes(it[0]) for it in m._predictors]}
        checks = [[570, 6, 50] + ([30] if name == "near" else []), [480, 10, 40] + ([20] if name == "near" else []),
                  [600, 4, None] + ([None] if name == "near" else [])]
        model["checks"] = []
        for x in checks:
            want = float(m.predict([[np.nan if v is None else v for v in x]])[0])
            got = tree_predict(model, x)
            assert abs(want - got) < 0.05, f"{name} 匯出的樹算出 {got}，sklearn 是 {want}"
            model["checks"].append([x, round(want, 2)])
        out[name] = model
    return out, len(rows)


def write_crowd_gs(path, days, models):
    gs = f"""/**
 * 557 車上人數（機器學習）：tools/匯出Bot預測表557.py 自動產生，不要手改（改了重跑程式）。
 * 資料：{'、'.join(days)} 的監測（平常日）。模型：學習557.py 的擁擠模型（梯度提升樹），預測這台「離開捷運士林站時車上幾人」。
 *   early：還不知道這台在國中上了幾人 → 用幾點（從 0 點算的分鐘）、跟前一台隔幾分、前一台離開士林站幾人
 *   near ：車已經開過士林國中 → 再加上離開國中時的人數
 * 每棵樹：[[特徵, 門檻, 左, 右, 葉子的值, 是不是葉子, 缺值走左邊], …]；預測＝base＋每棵樹葉子的值加總。
 * checks：sklearn 算的答案，Bot 的測試拿來確認走樹的方法沒寫錯。err：5 天輪流考試的平均差（人）。
 */
const P557_CROWD = {json.dumps(models, ensure_ascii=False, separators=(",", ":"))};
"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(gs)


def dump(obj):
    return json.dumps(obj, ensure_ascii=False).replace("], [", "],[").replace('"], "', '"],\n  "').replace('": [[', '": [\n    [')


def write_gs(path, days, hw, wait, ride, skip):
    gs = f"""/**
 * 557 預測表：tools/匯出Bot預測表557.py 自動產生，不要手改（改了重跑程式）。
 * 資料：{'、'.join(d.day[5:] for d in days)} 的監測（平常日）。算法說明在 有效班次模型.md，Bot 怎麼用在 到校預估.gs。
 */
const P557_LEVEL = 0.8; // 範圍取中間 80%（每天輪流考試，上一班推算約八成說中）

// 班距樣本：[到站時刻（從 0 點算的分鐘）, 跟前一台差幾分]
const P557_HW = {dump(hw)};

// 每 5 分鐘：[到站牌時刻（分）, 第一台要等幾分的第 5、10、…、95 百分位]（不知道上一台幾點過站時用）
const P557_WAIT = {dump(wait)};

// 車程樣本：[到站牌時刻（分）, 到東吳要幾分]
const P557_RIDE = {dump(ride)};

// 排隊（用車上人數推估，不是只看顏色）：每 1 分鐘、到站牌時刻前後 7 分鐘的滑動平均 [時刻（分）, 第一台會留人 %（塞滿、下一台也塞滿）, 排在後面上不去 %（人平均陸續來時，比較低的估計）]
// 「同一台在國中」：以捷運士林站的到站時間算，同一台車在國中就留人的比例（要不要建議走去國中，比這個；國中留人的車到士林站一定也留人）
const P557_SKIP = {dump(skip)};
"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(gs)


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", nargs="+", default=L.DAYS)
    ap.add_argument("--out", default=os.path.join(HERE, "..", "bot", "預測表557.gs"))
    a = ap.parse_args()
    days = [V.Day(d) for d in a.days]
    hw, wait, ride, skip = tables(days)
    write_gs(a.out, days, hw, wait, ride, skip)
    models, n = crowd_models(a.days)
    crowd_out = os.path.join(os.path.dirname(a.out), "擁擠模型557.gs")
    write_crowd_gs(crowd_out, [d[5:] for d in a.days], models)
    print("車上人數模型：", n, "班訓練，", {k: len(m["trees"]) for k, m in models.items()}, "棵樹 →", os.path.abspath(crowd_out))
    for stop in V.STOPS:
        print(stop, "班距", len(hw[stop]), "筆；等車表", len(wait[stop]), "格；車程", len(ride[stop]), "筆；上不去",
              [r for r in skip[stop] if r[1]])
    print("已寫入", os.path.abspath(a.out))


if __name__ == "__main__":
    main()
