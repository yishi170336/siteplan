"""Seven-day operations,  outage accounting."""

import numpy as np
from numba import njit

DAYS = 7
DT = 10
DAY = 86400 // DT
TICKS = DAYS * DAY
PHASES = 12
SECONDS = TICKS * DT


@njit(cache=True)
def scan(series, weights, code):
    """One pass over all ticks. A run crossing midnight stays a single gap."""
    ticks, cells = series.shape
    gap = np.zeros(cells, np.int32)
    start = np.full(cells, -1, np.int32)
    run = np.zeros(cells, np.int32)
    good = np.zeros(cells, np.int32)
    curve = np.zeros(ticks, np.float64)
    seen = np.zeros(cells, np.uint8)
    complete = 0
    for t in range(ticks):
        all_ok = True
        for i in range(cells):
            mask = series[t, i]
            seen[i] |= mask
            if mask & code == code:
                good[i] += 1
                run[i] = 0
                curve[t] += weights[i]
            else:
                all_ok = False
                run[i] += 1
                if run[i] > gap[i]:
                    gap[i] = run[i]
                    start[i] = t + 1 - gap[i]
        complete += all_ok
    return gap, start, good, curve * 100, seen, complete


def weekly_stats(series, weights, save):
    stats, gaps, always, starts, outages = [], [], [], [], []
    # Four independent windows, all four, S band, Ku band.
    for k, code in enumerate((1, 2, 4, 8, 15, 5, 10)):
        longest, start, good, curve, _, complete = scan(series, weights, code)
        fixed = longest == 0
        partial = good > 0

        def pct(v):
            return round(float(weights @ v) * 100, 5)

        stat = {
            "fixed": pct(fixed),
            "ever": pct(partial),
            "gap": int(longest.max()) * DT,
            "never": pct(~partial),
            "gapArea": pct(~fixed),
            "passed": bool(fixed.all()),
        }
        if save:
            stat.update(
                min=round(float(curve.min()), 4),
                max=round(float(curve.max()), 4),
                avg=round(float(curve.mean()), 4),
                worstTick=int(curve.argmin()),
                dayMin=curve.reshape(DAYS, DAY).min(1).round(4).tolist(),
                curve=curve.reshape(-1, 6).min(1).round(3).tolist(),
                fullSeconds=int(complete) * DT,
            )
            gaps.append((longest * DT).tolist())
            starts.append(start.tolist())
            outages.append(((TICKS - good) * DT).tolist())
            always.append(fixed.tolist())
        stats.append(stat)
    return stats, {"gaps": gaps, "starts": starts, "outages": outages, "always": always}
