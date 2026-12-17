"""Offline preparation only. Download the public GLO-90 data for intersecting degree squares."""

from concurrent.futures import ThreadPoolExecutor, as_completed
import os, json, re, subprocess
from pathlib import Path
from shapely.geometry import box, shape
from shapely.prepared import prep

root = Path(__file__).resolve().parents[1]
tiles = root / "data" / "elevation"
tiles.mkdir(parents=True, exist_ok=True)
base = "https://copernicus-dem-90m.s3.amazonaws.com/"
curl = (
    os.environ.get("SystemRoot", "C:/Windows") + "/System32/curl.exe"
    if os.name == "nt"
    else "curl"
)


def fetch(url, path):
    if path.exists() and path.stat().st_size > 0:
        return True
    tmp = path.with_suffix(".part")
    ret = subprocess.run(
        [
            curl,
            "-fsSL",
            "--max-time",
            "100",
            "--retry",
            "2",
            "--connect-timeout",
            "10",
            url,
            "-o",
            str(tmp),
        ],
        capture_output=True,
    )
    if ret.returncode == 0 and tmp.stat().st_size > 0:
        if path.suffix == ".tif":
            with tmp.open("rb") as f:
                if f.read(4) not in (b"II*\0", b"MM\0*"):
                    return False
        tmp.replace(path)
        return True
    return False


def prepare():
    raw = root / "raw"
    raw.mkdir(exist_ok=True)
    assert fetch(base + "tileList.txt", raw / "tiles.txt")
    assert fetch(
        "https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json",
        raw / "china.json",
    )
    borders = [
        prep(shape(f["geometry"]).buffer(0.05))
        for f in json.loads((raw / "china.json").read_text("utf8"))["features"]
        if f["properties"]["name"]
    ]
    wanted = {}
    for row in (raw / "tiles.txt").read_text().splitlines():
        m = re.search("_N([0-9]+)_00_E([0-9]+)_00_DEM", row)
        if not m:
            continue
        y, x = map(int, m.groups())
        if not (72 <= x <= 136 and 2 <= y <= 54):
            continue
        if any(b.intersects(box(x, y, x + 1, y + 1)) for b in borders):
            wanted[f"{x}_{y}.tif"] = base + row + "/" + row + ".tif"
    (tiles.parent / "terrain.json").write_text(json.dumps(sorted(wanted)))
    items = sorted(
        wanted,
        key=lambda k: min(
            (int(k.split("_")[0]) - x) ** 2
            + (int(k.split("_")[1].split(".")[0]) - y) ** 2
            for x, y in [
                (116, 39),
                (104, 30),
                (120, 30),
                (113, 22),
                (114, 30),
                (118, 32),
            ]
        ),
    )
    print(len(items), "tiles", flush=True)
    failed = []
    with ThreadPoolExecutor(max_workers=12) as pool:
        tasks = {pool.submit(fetch, wanted[k], tiles / k): k for k in items}
        for i, t in enumerate(as_completed(tasks)):
            if not t.result():
                print("failed", tasks[t], flush=True)
                failed.append(tasks[t])
            if i % 50 == 0:
                print("done", i, flush=True)
    if failed:
        raise SystemExit(f"{len(failed)} 个图幅下载失败，请检查网络后重新运行。")


if __name__ == "__main__":
    prepare()
