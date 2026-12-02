"""tools/有效班次557.py 的測試。執行：uv run --with openpyxl --with scikit-learn python -m unittest discover -s tests -p "test_*.py" """
import importlib.util
import os
import unittest
from datetime import datetime, timedelta

try:
    import numpy as np
    HERE = os.path.dirname(os.path.abspath(__file__))
    spec = importlib.util.spec_from_file_location("valid557", os.path.join(HERE, "..", "tools", "有效班次557.py"))
    V = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(V)
    HAS = True
except ImportError:
    HAS = False


def at(hm):
    return datetime.strptime(f"2026-11-25 {hm}", "%Y-%m-%d %H:%M")


class FakePools:
    """固定班距的假資料：每台都隔 hw 分"""

    def __init__(self, hw):
        self.hw = np.array(hw, float)

    def hw_pool(self, td, prev_bunched=None):
        return self.hw


class FakeDay:
    def __init__(self, times, gaps=()):
        self.day = "2026-11-25"
        self.rows = [{"捷運士林站": at(t), "士林國中": None, "東吳": at(t) + timedelta(minutes=9), "mrt_q": False, "trip": None}
                     for t in times]
        self.gaps = gaps

    def seen(self, a, b):
        return not any(x < b and y > a for x, y in self.gaps)

    def arrivals(self, stop):
        return sorted(r[stop] for r in self.rows if r[stop])


@unittest.skipUnless(HAS, "沒裝 numpy／scikit-learn")
class ValidBusTest(unittest.TestCase):
    def test_renewal_first_after_valid_time(self):
        """學生的例子：上一台 5 分鐘前（25 分）過站，班距固定 12 分 → 下一台 37 分；有效時間 35 分（10 分後）→ 搭 37 分那台"""
        rng = np.random.default_rng(0)
        t, gap = V.renewal(FakePools([12]), -5, 600, 5, rng, sims=50)
        self.assertTrue(np.allclose(t, 7), "30 分查、25 分過一台：37 分（7 分後）來，在 35 分（5 分後）之後")
        self.assertTrue(np.allclose(gap, 12))

    def test_renewal_skips_bus_before_valid_time(self):
        """34 分來的那台搭不到：上一台 22 分過、班距 12 → 34 分（4 分後）來，有效時間 5 分後 → 下一台 46 分（16 分後）"""
        rng = np.random.default_rng(0)
        t, _ = V.renewal(FakePools([12]), -8, 600, 5, rng, sims=50)
        self.assertTrue(np.allclose(t, 16))

    def test_renewal_uses_only_longer_headways(self):
        """已經 10 分鐘沒車：第一個班距只能抽比 10 分長的（6 分的不可能）"""
        rng = np.random.default_rng(0)
        t, _ = V.renewal(FakePools([6, 14]), -10, 600, 0, rng, sims=200)
        self.assertTrue(np.allclose(t, 4), "只剩 14 分的班距：上一台 10 分鐘前過，4 分後來")

    def test_interval_and_level(self):
        qv = np.arange(1, 100, dtype=float)  # 第 k 個百分位 = k
        self.assertEqual(V.interval(qv, 0.8), (10.0, 90.0))
        self.assertEqual(V.interval(qv, 0.5), (25.0, 75.0))
        recs = [{"real": r, "m": {"x": {"q": qv}}} for r in (30, 40, 50, 60, 70, 80, 85, 11, 95, 5)]
        # 中間 75%（12–88）說中 7/10；中間 80%（10–90）說中 8/10 → 選 80%
        self.assertEqual(V.choose_level(recs, "x"), 0.8)

    def test_headways_skip_outage(self):
        d = FakeDay(["09:00", "09:08", "09:30", "09:36"], gaps=[(at("09:10"), at("09:25"))])
        hs = V.headways(d, "捷運士林站")
        self.assertEqual([round(h, 1) for _, h, *_ in hs], [8.0, 6.0], "監測斷掉中間的 22 分不算班距")

    def test_band_threshold_is_twice_median(self):
        hw = [(560, h, None, None, None, "d") for h in (5, 6, 6, 7, 30)]
        s = V.band_stats(hw)
        self.assertEqual(len(s), 1)
        self.assertEqual(s[0]["異常長門檻＝2×中位數（分）"], 12.0)
        self.assertEqual(s[0]["異常長（班）"], 1)

    def _seq(self, rows, stop="捷運士林站"):
        """rows: (到站, 到站時車上, 離站, 離開士林站, 離站顏色)"""
        return [{"at": at(t), "in": a, "out": o, "b": o - a, "end": e, "level": lv, "stop": stop, "row": None} for t, a, o, e, lv in rows]

    def test_red_but_next_bus_not_full_means_no_queue(self):
        """團隊的例子 11/25：07:31 離站 61 人（紅），下一台 07:41 只有 58 人 → 07:31 沒留下人"""
        seq = V.infer_queue(self._seq([("07:24", 21, 59, 59, 3), ("07:31", 37, 61, 61, 3), ("07:41", 6, 58, 58, 3),
                                       ("07:53", 33, 64, 64, 3), ("07:58", 22, 44, 44, 3)]))
        by = {x["at"].strftime("%H:%M"): x for x in seq}
        self.assertFalse(by["07:24"]["full"], "59 人：還沒塞滿")
        self.assertTrue(by["07:31"]["full"])
        self.assertEqual(by["07:31"]["left"], 0, "下一台沒塞滿：隊伍載完了")
        self.assertEqual(by["07:53"]["left"], 0)
        self.assertEqual(V.skips_at(seq, at("07:30")), 0)

    def test_consecutive_full_leaves_people(self):
        """連續塞滿：前面幾台留人，最後一台把隊伍載完；排在最後面的人要等一台"""
        seq = V.infer_queue(self._seq([("09:00", 10, 30, 30, 2), ("09:10", 30, 64, 64, 3), ("09:20", 40, 64, 64, 3), ("09:30", 10, 40, 40, 2)]))
        self.assertGreater(seq[1]["left"], 0, "09:10 塞滿、下一台也塞滿 → 有人留下")
        self.assertEqual(seq[2]["left"], 0, "09:20 塞滿，但下一台沒塞滿 → 載完了")
        self.assertGreaterEqual(V.skips_at(seq, at("09:09")), 1, "09:09 才到，排在最後面，09:10 那台上不去")
        self.assertEqual(V.skips_at(seq, at("09:01")), 0, "隊伍清空後最早來的人排最前面")

    def test_next_not_full_but_took_many_more_than_usual(self):
        """下一台沒塞滿不代表沒留人（團隊 11/29）：下一台 3 分鐘後到、卻比平常（每分鐘 3 人）多上 30 幾人 → 上一台有留人；
        多出來的在誤差（NOISE）以內就不算"""
        base = [("09:00", 10, 20, 20, 1), ("09:10", 20, 50, 50, 2), ("09:20", 30, 62, 62, 3)]
        seq = V.infer_queue(self._seq(base + [("09:23", 5, 48, 48, 2)]))
        self.assertAlmostEqual(seq[2]["resid"], 43 - 3 * 3, places=5)
        self.assertGreater(seq[2]["left"], V.NOISE)
        self.assertGreaterEqual(V.skips_at(seq, at("09:19")), 1)
        seq = V.infer_queue(self._seq(base + [("09:23", 5, 25, 25, 1)]))
        self.assertEqual(seq[2]["left"], 0, "只比平常多 11 人，在誤差以內")

    def test_stuck_counter_between_full_buses_counts_as_full(self):
        """11/30 09:34：人數卡在 53（停 2 分鐘 0 人上車）。夾在塞滿中間 → 當塞滿，不能把一串塞滿切斷"""
        rows = [("09:17", 37, 63, 63, 3), ("09:24", 44, 64, 64, 3), ("09:34", 53, 53, 53, 3), ("09:40", 57, 65, 65, 3), ("09:50", 10, 30, 30, 2)]
        seq = self._seq(rows)
        seq[2].update(out=None, end=None, b=None, level=None, stuck=True)
        seq = V.infer_queue(seq)
        self.assertTrue(seq[2]["full"])
        self.assertIn("人數卡住", seq[2]["how"])
        self.assertGreater(seq[1]["left"], 0, "09:24 下一台（卡住那台）算塞滿 → 09:24 有留人")
        self.assertGreaterEqual(seq[2]["left"], V.LEFT_MIN)
        # 前後不是都塞滿 → 不知道，當作沒塞滿
        seq = self._seq(rows[:2] + rows[2:3] + rows[4:])
        seq[2].update(out=None, end=None, b=None, level=None, stuck=True)
        seq = V.infer_queue(seq)
        self.assertFalse(seq[2]["full"])
        self.assertEqual(seq[1]["left"], 0)

    def test_is_stuck_needs_peak_long_stop_and_same_count(self):
        def trip(arr, dep, n_in, n_out):
            d = datetime(2026, 11, 30)
            return {"人數不可信": False, "到站": {V.mon.MRT: d.replace(hour=arr[0], minute=arr[1])},
                    "離站": {V.mon.MRT: d.replace(hour=dep[0], minute=dep[1])},
                    "士林站到站人數": {"車上人數": str(n_in)}, "士林站人數": {"車上人數": str(n_out)}}
        self.assertTrue(V.is_stuck(trip((9, 34), (9, 36), 53, 53)))
        self.assertFalse(V.is_stuck(trip((9, 34), (9, 36), 53, 60)), "人數有變")
        self.assertFalse(V.is_stuck(trip((9, 34), (9, 34), 53, 53)), "停不到 1 分鐘：可能真的沒人上")
        self.assertFalse(V.is_stuck(trip((14, 0), (14, 2), 20, 20)), "離峰沒人上很正常")
        self.assertFalse(V.is_stuck(None))

    def test_jhs_full_means_whole_bus_full(self):
        """國中：離開國中只顯示 50–56 人（人數常常還沒算到最後上車的人），但紅色、到士林站已經 ≥60 人 → 算塞滿
        （第一版用國中離站 ≥60，四天沒有一台到，國中永遠 0%，錯了）"""
        rows = [("09:25", 1, 10, 30, 1), ("09:31", 1, 56, 64, 3), ("09:37", 1, 50, 65, 3), ("09:43", 15, 53, 66, 3), ("09:49", 1, 8, 20, 1)]
        seq = V.infer_queue(self._seq(rows, "士林國中"))
        self.assertEqual([x["full"] for x in seq], [False, True, True, True, False])
        self.assertTrue(all(x["left"] > 0 for x in seq[1:3]))
        self.assertEqual(seq[3]["left"], 0)
        x = {**seq[1], "level": 2}
        self.assertFalse(V.is_full(x), "國中不是紅色：國中的人都上得去，是士林站才塞滿")

    def test_jhs_red_means_left(self):
        """12/2 團隊：國中的人不喜歡太擠，離開國中紅色就算有人留下（不用整台到士林站 ≥60、也不看下一台）"""
        rows = [("09:25", 1, 10, 30, 1), ("09:31", 2, 48, 55, 3), ("09:43", 15, 53, 66, 3), ("09:49", 1, 8, 20, 1)]
        seq = V.jhs_red_left(V.infer_queue(self._seq(rows, "士林國中")))
        self.assertEqual([x["left"] > 0 for x in seq], [False, True, True, False])
        self.assertEqual(seq[1]["left"], V.LEFT_MIN, "留幾人看不出來：至少 LEFT_MIN")
        self.assertIn("紅色", seq[2]["how"])

    def test_slot_rate_shrinks_to_overall(self):
        qd = np.array([(450, 8, 1.0), (455, 8, 1.0), (700, 8, 0.0), (705, 8, 0.0)])
        r = V.slot_rate(qd, 452)
        self.assertTrue(0.5 < r < 1.0, "同時段 2/2 要排，但只有兩筆：往整體 50% 拉")


if __name__ == "__main__":
    unittest.main()
