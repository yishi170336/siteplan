"""Generate a small nationwide overview and verify the offline COG set."""

from pathlib import Path
import json, numpy as np, rasterio
from rasterio.enums import Resampling

a = np.zeros((5400, 6600), np.int16)
paths = sorted(json.loads(Path("data/terrain.json").read_text()))
bad = []
for fn in paths:
    x, y = map(int, fn[:-4].split("_"))
    r, c = (54 - y) * 100, (x - 72) * 100
    try:
        with rasterio.open("data/elevation/" + fn) as ds:
            a[r : r + 100, c : c + 100] = ds.read(
                1, out_shape=(100, 100), resampling=Resampling.average
            )
            if not np.isfinite(ds.read(1)).all():
                bad.append(fn)
    except Exception as exc:
        print(exc)
        bad.append(fn)
print("total", len(paths), "unavailable", bad)
if bad:
    raise SystemExit("请移除 data/elevation 中上面列出的损坏图幅，再重新运行部署脚本。")
np.save("data/overview.npy", a)
