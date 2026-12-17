"""Chunked and resumable Geofabrik download. Use only at build time."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import subprocess, shutil, os, time, hashlib

base = Path("raw")
url = "https://download.geofabrik.de/asia/china/china-261215.osm.pbf"
total = 1668555043
expected_md5 = "3da48b68063a1dded83b25a3deb1550e"
curl = os.environ.get("SystemRoot", "C:/Windows") + "/System32/curl.exe"
size = 5 * 1024 * 1024


def part(i):
    start = i * size
    last = min(start + size, total) - 1
    dest = base / f"china-261215.osm.pbf.part{i:04}"
    for trial in range(6):
        if dest.exists() and dest.stat().st_size == last - start + 1:
            return dest
        r = subprocess.run(
            [
                curl,
                "-fsSL",
                "--max-time",
                "100",
                "-r",
                f"{start}-{last}",
                url,
                "-o",
                str(dest),
            ],
            capture_output=True,
        )
        if r.returncode == 22 and b"404" in r.stderr:
            raise SystemExit("道路快照已不可用。请按 README 下载最新数据到 raw/cn.osm.pbf。")
        if r.returncode and trial >= 3:
            print(i, r.stderr, flush=True)
        time.sleep(0.1)
    if dest.exists() and dest.stat().st_size == last - start + 1:
        return dest
    raise IOError(i)


if __name__ == "__main__":
    base.mkdir(exist_ok=True)
    n = (total + size - 1) // size
    # Verify availability before scheduling the rest of a dated snapshot.
    part(0)
    with ThreadPoolExecutor(max_workers=10) as p:
        tasks = [p.submit(part, i) for i in range(n)]
        for k, t in enumerate(as_completed(tasks)):
            t.result()
            if k % 15 == 0:
                print(k, n, time.strftime("%H:%M:%S"), flush=True)
    tmp = base / "cn.osm.pbf.part"
    with tmp.open("wb") as out:
        for t in tasks:
            with t.result().open("rb") as f:
                shutil.copyfileobj(f, out)
    with tmp.open("rb") as f:
        if hashlib.file_digest(f, "md5").hexdigest() != expected_md5:
            raise SystemExit("OSM 校验失败，请清理 raw/china-261215.osm.pbf.part* 下载分片后重试。")
    tmp.replace(base / "cn.osm.pbf")
    for t in tasks:
        t.result().unlink()
