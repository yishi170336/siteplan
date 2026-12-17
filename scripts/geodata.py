"""Make the offline low-zoom land mask and province overlays."""

from pathlib import Path
import json, shapefile
from PIL import Image, ImageDraw
import subprocess

data = Path("data")
raw = Path("raw")
for layer in ("land", "lakes", "rivers_lake_centerlines"):
    archive = raw / f"{layer}.zip"
    if not archive.exists():
        tmp = archive.with_suffix(".zip.part")
        subprocess.run(
            [
                "curl.exe",
                "-fsSL",
                "--retry",
                "3",
                "-o",
                str(tmp),
                f"https://naturalearth.s3.amazonaws.com/10m_physical/ne_10m_{layer}.zip",
            ],
            check=True,
        )
        tmp.replace(archive)
img = Image.new("1", (360 * 100, 180 * 100), 0)
draw = ImageDraw.Draw(img)
for layer, fill in [("land", 1), ("lakes", 0)]:
    for geom in shapefile.Reader(str(raw / f"{layer}.zip")).iterShapes():
        if layer == "lakes" and (geom.bbox[2] - geom.bbox[0] < 0.008):
            continue
        geo = geom.__geo_interface__
        for p in (
            [geo["coordinates"]] if geo["type"] == "Polygon" else geo["coordinates"]
        ):
            for i, ring in enumerate(p):
                if len(ring) > 2:
                    draw.polygon(
                        [
                            (round((x + 180) * 100), round((90 - y) * 100))
                            for x, y in ring
                        ],
                        fill=fill if i == 0 else 1 - fill,
                    )
(data / "world.bin").write_bytes(img.tobytes())
del img, draw
regions = json.loads((raw / "china.json").read_text("utf-8"))["features"]
lines = []
places = []
for f in regions:
    p = f["properties"]
    if not p["name"]:
        continue
    if "center" in p:
        places.append([p["name"], *p["center"], 4])
    geo = f["geometry"]
    for part in (
        [geo["coordinates"]] if geo["type"] == "Polygon" else geo["coordinates"]
    ):
        lines.append(part[0])
rivers = []
for geom in shapefile.Reader(str(raw / "rivers_lake_centerlines.zip")).iterShapes():
    l, b, r, t = geom.bbox
    if r < 65 or l > 145 or t < 5 or b > 55:
        continue
    for i, j in zip(geom.parts, list(geom.parts[1:]) + [len(geom.points)]):
        rivers.append([(round(x, 5), round(y, 5)) for x, y in geom.points[i:j]])
(data / "geo.json").write_text(
    json.dumps([lines, rivers, places], ensure_ascii=False, separators=(",", ":")),
    "utf8",
)
print(len(lines), len(rivers))
