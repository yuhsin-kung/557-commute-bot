# /// script
# dependencies = ["openpyxl", "scikit-learn", "numpy"]
# ///
"""實驗（12/1）：車已經開過士林國中時，用機器學習預測「這一台」在捷運士林站會不會塞滿、會不會留人，
跟 Bot 現在的「這個時段的比例」比。只考 07:00–10:30 捷運士林站（其他時段 5 天都沒有留人的車）。

  塞滿、留人的定義跟 有效班次557.py 一樣（離開士林站 ≥60 人＝塞滿；塞滿而且下一台也塞滿、或下一台多上 20 人以上＝留人）
  A 時段比例：訓練那幾天、前後 15 分鐘內的車，有幾成塞滿／留人（Bot 現在的做法，以車為單位）
  D 國中人數＋時段淨上車：離開國中幾人＋訓練那幾天這個時段在士林站通常淨上幾人（不用機器學習的公平對照），同樣換成機率
  B 機器學習：擁擠模型（幾點、跟前一台隔幾分、前一台幾人、離開國中幾人）預測離開士林站幾人，
    再用訓練那幾天「沒看過那天」的預測學一條邏輯迴歸，換成機率
  每天輪流當考卷。Brier 分數越小越好；對照組是「每次都猜訓練那幾天的整體比例」。

  在專案根目錄執行：uv run tools/實驗/這台會不會留人557.py
"""
import csv
import importlib.util
import os
import sys

import numpy as np
from sklearn.linear_model import LogisticRegression

sys.stdout.reconfigure(encoding="utf-8")
spec = importlib.util.spec_from_file_location("V", "tools/有效班次557.py")
V = importlib.util.module_from_spec(spec)
spec.loader.exec_module(V)
spec = importlib.util.spec_from_file_location("LEARN", "tools/學習557.py")
LEARN = importlib.util.module_from_spec(spec)
spec.loader.exec_module(LEARN)

STOP = "捷運士林站"
EVAL = (420, 630)
WINDOW = 15


def rows_of(day):
    """每台車：特徵、離開士林站幾人、塞滿、留人。人數不知道（被清掉、卡住）的車不用"""
    out, prev = [], None
    for x in day.qseq[STOP]:
        t = x["row"].get("trip")
        jhs = int(t["國中人數"]["車上人數"]) if t and t.get("國中人數") and not t["人數不可信"] else None
        if x["end"] is None or x.get("stuck"):
            prev = None
            continue
        out.append({"day": day.day, "tod": V.L.tod(x["at"]), "head": x["h"] if x["h"] is not None else np.nan,
                    "prev": prev if prev is not None else np.nan, "jhs": jhs if jhs is not None else np.nan,
                    "y": x["end"], "full": bool(x["full"]), "left": x["left"] > 0})
        prev = x["end"]
    return out


COLS = ["tod", "head", "prev", "jhs"]


def fit(rows):
    return LEARN.gbr().fit([[r[c] for c in COLS] for r in rows], [r["y"] for r in rows])


def oof(rows_by_day, days):
    """days 裡每天輪流：用其他天訓練、預測那天 → 每台車「沒看過那天」的預測人數"""
    out = []
    for d in days:
        tr = [r for k in days if k != d for r in rows_by_day[k]]
        te = rows_by_day[d]
        if not te or not tr:
            continue
        for r, yhat in zip(te, fit(tr).predict([[r[c] for c in COLS] for r in te])):
            out.append((r, float(yhat)))
    return out


def fair(r, pool):
    """離開國中幾人＋pool 裡前後 15 分鐘的車在士林站淨上幾人（中位數）"""
    near = [q["y"] - q["jhs"] for q in pool if q["jhs"] == q["jhs"] and abs(q["tod"] - r["tod"]) <= WINDOW]
    return r["jhs"] + (float(np.median(near)) if near else 0.0)


def brier(p, y):
    return float(np.mean((np.array(p) - np.array(y, dtype=float)) ** 2))


def main():
    days = [V.Day(d) for d in V.L.DAYS]
    by_day = {d.day: rows_of(d) for d in days}
    names = list(by_day)
    res = {k: {"A": [], "B": [], "C": [], "D": [], "y": [], "pred": [], "n": []} for k in ("full", "left")}
    detail = []
    for test in names:
        train_days = [d for d in names if d != test]
        tr = [r for d in train_days for r in by_day[d]]
        te = [r for r in by_day[test] if EVAL[0] <= r["tod"] < EVAL[1] and r["jhs"] == r["jhs"]]
        if not te:
            continue
        model = fit(tr)
        yhat = model.predict([[r[c] for c in COLS] for r in te])
        inner = [(r, p) for r, p in oof(by_day, train_days) if EVAL[0] <= r["tod"] < EVAL[1] and r["jhs"] == r["jhs"]]
        tr_eval = [r for r in tr if EVAL[0] <= r["tod"] < EVAL[1]]
        for k in ("full", "left"):
            ys = np.array([r[k] for r, _ in inner], dtype=int)
            X = np.array([[p, r["tod"]] for r, p in inner])
            if ys.min() == ys.max():
                prob = np.full(len(te), ys.mean())
            else:
                lr = LogisticRegression(C=1.0, max_iter=1000).fit(X, ys)
                prob = lr.predict_proba(np.array([[p, r["tod"]] for r, p in zip(te, yhat)]))[:, 1]
            # D：訓練那幾天每台車的「國中人數＋淨上車」用其他訓練天算，學邏輯迴歸
            dtr = [(r, fair(r, [q for d in train_days if d != r["day"] for q in by_day[d]])) for r in tr_eval if r["jhs"] == r["jhs"]]
            dy = np.array([r[k] for r, _ in dtr], dtype=int)
            dte = np.array([[fair(r, tr), r["tod"]] for r in te])
            if dy.min() == dy.max():
                pd_ = np.full(len(te), dy.mean())
            else:
                pd_ = LogisticRegression(C=1.0, max_iter=1000).fit(np.array([[f, r["tod"]] for r, f in dtr]), dy).predict_proba(dte)[:, 1]
            res[k]["D"].extend(pd_)
            base = np.mean([r[k] for r in tr_eval])
            for r, pb, ph in zip(te, prob, yhat):
                near = [q[k] for q in tr_eval if abs(q["tod"] - r["tod"]) <= WINDOW]
                res[k]["A"].append(np.mean(near) if near else base)
                res[k]["B"].append(pb)
                res[k]["C"].append(base)
                res[k]["y"].append(r[k])
                res[k]["n"].append(test)
                if k == "left":
                    detail.append({"日期": test[5:], "到士林站": V.hm(round(r["tod"])), "離開國中": int(r["jhs"]),
                                   "預測離開士林站": round(float(ph)), "實際": r["y"], "實際塞滿": "是" if r["full"] else "",
                                   "實際留人": "是" if r["left"] else "", "時段比例%": round(100 * res[k]["A"][-1]),
                                   "機器學習機率%": round(100 * pb)})
    rows = []
    for k, label in (("full", "這台會塞滿（離開士林站 ≥60 人）"), ("left", "這台會留人")):
        R = res[k]
        y = np.array(R["y"], dtype=float)
        print(f"\n== {label}：{len(y)} 台，實際 {y.mean():.0%}")
        for m, name in (("C", "每次都猜同一個比例"), ("A", "時段比例（Bot 現在）"), ("D", "國中人數＋時段淨上車"), ("B", "機器學習（知道國中人數）")):
            p = np.array(R[m])
            per = {d[5:]: round(brier(p[np.array(R["n"]) == d], y[np.array(R["n"]) == d]), 3) for d in sorted(set(R["n"]))}
            hi = y[p >= 0.5].mean() if (p >= 0.5).any() else float("nan")
            lo = y[p < 0.5].mean() if (p < 0.5).any() else float("nan")
            print(f"  {name}：Brier {brier(p, y):.3f}  說≥50% 時真的發生 {hi:.0%}（{int((p >= 0.5).sum())} 台）、"
                  f"說<50% 時真的發生 {lo:.0%}  每天 {per}")
            rows.append({"預測什麼": label, "方法": name, "台數": len(y), "實際發生%": round(100 * y.mean()),
                         "Brier": round(brier(p, y), 3), "說≥50%的台數": int((p >= 0.5).sum()),
                         "說≥50%時真的發生%": "" if hi != hi else round(100 * hi),
                         "說<50%時真的發生%": "" if lo != lo else round(100 * lo),
                         **{f"Brier {d}": v for d, v in per.items()}})
    tag = names[-1]
    os.makedirs("預測紀錄", exist_ok=True)
    for path, data in ((f"預測紀錄/557這台會不會留人成績_{tag}.csv", rows), (f"預測紀錄/557這台會不會留人逐台_{tag}.csv", detail)):
        with open(path, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(data[0]))
            w.writeheader()
            w.writerows(data)
        print("→", path)


if __name__ == "__main__":
    main()
