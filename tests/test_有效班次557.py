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

    def _seq(self, rows):
        """rows: (到站, 到站時車上, 離站)"""
        return [{"at": at(t), "in": a, "out": b, "b": b - a, "row": None} for t, a, b in rows]

    def test_red_but_next_bus_not_full_means_no_queue(self):
        """團隊的例子 11/25：07:31 離站 61 人（紅），下一台 07:41 只有 58 人 → 07:31 沒留下人"""
        seq = V.infer_queue(self._seq([("07:24", 21, 59), ("07:31", 37, 61), ("07:41", 6, 58), ("07:53", 33, 64), ("07:58", 22, 44)]))
        by = {x["at"].strftime("%H:%M"): x for x in seq}
        self.assertFalse(by["07:24"]["full"], "59 人：車上還有空間，站牌的人都上了")
        self.assertLess(by["07:31"]["left"], V.LEFT_MIN)
        self.assertEqual(V.skips_at(seq, at("07:30")), 0)

    def test_full_chain_then_big_pickup(self):
        """連續塞滿、最後一台一次載走很多人：中間到站的人要等一台"""
        seq = V.infer_queue(self._seq([("09:00", 10, 30), ("09:10", 58, 64), ("09:20", 59, 64), ("09:30", 10, 59)]))
        self.assertTrue(all(x["full"] for x in seq[1:3]))
        self.assertGreaterEqual(seq[2]["left"], V.LEFT_MIN)
        self.assertGreaterEqual(V.skips_at(seq, at("09:19")), 1, "09:19 到：09:20 那台塞滿，排在最後面的上不去")
        self.assertEqual(V.skips_at(seq, at("09:01")), 0, "前一台沒塞滿、隊伍清空後最早來的人排最前面")

    def test_slot_rate_shrinks_to_overall(self):
        qd = np.array([(450, 8, 1.0), (455, 8, 1.0), (700, 8, 0.0), (705, 8, 0.0)])
        r = V.slot_rate(qd, 452)
        self.assertTrue(0.5 < r < 1.0, "同時段 2/2 要排，但只有兩筆：往整體 50% 拉")


if __name__ == "__main__":
    unittest.main()
