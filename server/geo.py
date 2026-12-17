"""Offline geographic data and XYZ/MBTiles rendering. All geometry inputs are WGS84."""

from pathlib import Path
from functools import lru_cache
from threading import Semaphore
import json, io, math, sqlite3
import rasterio
import numpy as np
import shapely as shp
from PIL import Image, ImageDraw
from scipy.ndimage import map_coordinates, gaussian_filter

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
CACHE = ROOT / "cache"
CACHE.mkdir(exist_ok=True)
world = np.memmap(DATA / "world.bin", "uint8", mode="r", shape=(18000, 4500))
manifest = set(json.loads((DATA / "terrain.json").read_text()))
roadsfile = DATA / "osm.sqlite"


def osm():
    return sqlite3.connect(roadsfile.as_uri() + "?mode=ro&immutable=1", uri=True)


def land(x, y):
    xx = np.clip(np.rint((np.asarray(x) + 180) * 100).astype(int), 0, 35999)
    yy = np.clip(np.rint((90 - np.asarray(y)) * 100).astype(int), 0, 17999)
    return (world[yy, xx >> 3] & (128 >> (xx & 7))) != 0


@lru_cache(36)
def tile(x, y):
    f = DATA / "elevation" / f"{x}_{y}.tif"
    if not f.exists():
        return None
    with rasterio.open(f) as src:
        return src.read(1).astype(np.float32)


def terrain(x, y, missing=None):
    x, y = np.broadcast_arrays(x, y)
    sh = x.shape
    x = x.ravel()
    y = y.ravel()
    ids = np.floor(x).astype(int) * 1000 + np.floor(y).astype(int)
    heights = np.zeros(len(x), dtype=np.float32)
    for ind in np.unique(ids):
        lon, lat = divmod(int(ind), 1000)
        v = tile(lon, lat)
        if v is None:
            if missing is not None:
                missing.add(f"{lon}_{lat}.tif")
            continue
        ix = ids == ind
        heights[ix] = map_coordinates(
            v,
            [(lat + 1 - y[ix]) * v.shape[0], (x[ix] - lon) * v.shape[1]],
            order=1,
            mode="nearest",
        )
    return heights.reshape(sh)


def lines(l, b, r, t, z):
    if not roadsfile.exists():
        return
    db = osm()
    try:
        for k, a in db.execute(
            "select kind,xy from bounds cross join lines using(id) where l<=? and r>=? and b<=? and t>=? and lo<=?",
            (r, l, t, b, z),
        ):
            yield k, np.frombuffer(a, "<f4").reshape(-1, 2).astype(float)
    finally:
        db.close()


def water_outline(kind, local):
    """Water faces and a 20 m allowance on each side of mapped river centre lines."""
    if kind == 0 and len(local) >= 4:
        return shp.make_valid(shp.Polygon(local))
    if kind == 1 and len(local) >= 2:
        return shp.LineString(local).buffer(0.02, quad_segs=2)
    return None


def terrain_point(lon, lat):
    """Read the same sources used by the map and deployment filters at a clicked point."""
    scale = np.array([111.32 * np.cos(np.deg2rad(lat)), 111.132])
    origin = np.array([lon, lat])
    elevation = (
        float(terrain(lon, lat))
        if tile(math.floor(lon), math.floor(lat)) is not None
        else None
    )
    source = "海陆或湖泊掩膜" if not land(lon, lat) else None
    if source is None:
        dx, dy = 0.04 / scale
        for kind, line in lines(lon - dx, lat - dy, lon + dx, lat + dy, 13):
            area = water_outline(kind, (line - origin) * scale)
            if area is not None and shp.intersects_xy(area, 0.0, 0.0):
                source = "水域面" if kind == 0 else "河渠中心线缓冲区"
                break
    return {
        "elevation": round(elevation, 1) if elevation is not None else None,
        "waterSource": source,
    }


def features(paths):
    out = []
    for a in paths:
        a = np.array(a)
        if not a.size:
            continue
        out.append((*a.min(axis=0), *a.max(axis=0), a))
    return out


a, b, provinces = json.loads((DATA / "geo.json").read_text("utf8"))
borders = features(a)
rivers = features(b)
del a, b


def names(l, b, r, t, z, q=""):
    if q or z >= 5:
        if roadsfile.exists():
            db = osm()
            try:
                if q:
                    return db.execute(
                        "select * from cities where name like ? order by z,length(name) limit 12",
                        ("%" + q + "%",),
                    ).fetchall()
                items = db.execute(
                    "select * from cities where z<=? and x between ? and ? and y between ? and ? order by z limit 900",
                    (z, l, r, b, t),
                ).fetchall()
                if items:
                    return items
            finally:
                db.close()
    return [p for p in provinces if q in p[0]]


@lru_cache(1)
def overview():
    f = DATA / "overview.npy"
    if f.exists():
        return np.load(f, mmap_mode="r")
    return None


def relief(x, y, z):
    if z <= 5:
        return np.zeros((256, 256))
    if z <= 9 and overview() is not None:
        return map_coordinates(
            overview(),
            [(55 - y) * 100, (x - 72) * 100],
            order=1,
            mode="constant",
            output=np.float32,
        )
    if z < 9:
        return np.zeros((256, 256))
    return terrain(x, y)


def render(z, x, y, topography=False):
    n = 2**z
    u = (np.arange(256) + 0.5) / 256
    ix = (x + u) / n * 360 - 180
    iy = np.rad2deg(np.arctan(np.sinh(math.pi * (1 - 2 * (y + u) / n))))
    X, Y = np.meshgrid(ix, iy)
    l, r, b, t = ix[0], ix[-1], iy[-1], iy[0]
    sea = ~land(X, Y)
    cell = 156543 * math.cos(math.radians((t + b) / 2)) / n
    # The 90 m DEM has no sub-pixel ridges. Smooth only the background
    # relief, over a consistent ground distance, including neighbouring
    # tile samples so neither the gradient nor its kernel stops at a seam.
    if z >= 12:
        sigma = np.clip(32 / max(0.1, cell), 1.05, 18.0)
        pad = math.ceil(3 * sigma) + 2
        uu = (np.arange(-pad, 256 + pad) + 0.5) / 256
        xx = (x + uu) / n * 360 - 180
        yy = np.rad2deg(np.arctan(np.sinh(math.pi * (1 - 2 * (y + uu) / n))))
        heights = terrain(xx[None, :], yy[:, None])
        light = gaussian_filter(heights, sigma, truncate=3)
        crop = np.s_[pad:-pad, pad:-pad]
        h = light[crop]
        dy, dx = (v[crop] for v in np.gradient(light))
    else:
        h = relief(X, Y, z)
        dy, dx = np.gradient(gaussian_filter(h, 1.05))
    shade = np.tanh((dx + dy) * 2.5 / cell)
    high = np.clip(h / 1600, 0, 1)
    rgb = (
        np.array([235, 235, 225])
        + high[:, :, None] * [-24, -16, -24]
        + shade[:, :, None] * [22, 25, 20]
    )
    if topography:
        levels = [0, 300, 800, 1500, 3000, 6000]
        palette = np.array(
            [
                [236, 238, 224],
                [200, 218, 181],
                [153, 182, 139],
                [195, 176, 137],
                [166, 144, 121],
                [242, 239, 230],
            ]
        )
        rgb = np.stack(
            [np.interp(h, levels, channel) for channel in palette.T], axis=-1
        )
        rgb += shade[:, :, None] * [24, 26, 23]
    rgb[sea] = [196, 218, 227]
    im = Image.fromarray(np.clip(rgb, 0, 255).astype("uint8")).resize((512, 512))
    draw = ImageDraw.Draw(im, "RGBA")
    scale = 512 * n

    def pixel(a):
        px = (a[:, 0] / 360 + 0.5) * scale - x * 512
        py = (
            0.5 - np.arcsinh(np.tan(np.deg2rad(a[:, 1]))) / (2 * np.pi)
        ) * scale - y * 512
        return np.stack((px, py), axis=-1).ravel().tolist()

    eps = 5 * (r - l) / 256
    for paths, color, w in [
        (rivers, (122, 165, 185, 165), 2 if z < 9 else 4),
        (borders, (123, 132, 122, 180), 2),
    ]:
        if paths is rivers and (z < 5 or z >= 10 and roadsfile.exists()):
            continue
        for ll, bb, rr, tt, a in paths:
            if rr >= l - eps and ll <= r + eps and tt >= b - eps and bb <= t + eps:
                draw.line(pixel(a), fill=color, width=w)
    if z >= 7:
        for k, a in sorted(
            lines(l - eps, b - eps, r + eps, t + eps, z), key=lambda o: -o[0]
        ):
            p = pixel(a)
            if k == 0:
                draw.polygon(p, fill=(180, 208, 221, 255))
            elif k == 1:
                draw.line(p, fill=(128, 174, 196, 210), width=max(2, z - 8))
            else:
                major = k <= 9
                if topography and not major and z < 13:
                    continue
                draw.line(
                    p,
                    fill=(171, 151, 110, 175) if major else (154, 155, 141, 115),
                    width=max(1, round((z - k + 1) * (0.72 if major else 0.55))),
                )
    out = io.BytesIO()
    im.resize((256, 256), Image.Resampling.LANCZOS).save(
        out, format="PNG", compress_level=2
    )
    return out.getvalue()


locks = Semaphore(4)
dbfile = CACHE / "base-light-v3.mbtiles"
topofile = CACHE / "base-terrain-v3.mbtiles"


def initialize_cache(file):
    with sqlite3.connect(file) as db:
        db.executescript(
            "pragma journal_mode=WAL; create table if not exists tiles(zoom_level int,tile_column int,tile_row int,tile_data blob,primary key(zoom_level,tile_column,tile_row)); create table if not exists metadata(name text primary key,value text);"
        )
        db.executemany(
            "insert or replace into metadata values (?,?)",
            [
                ("name", "Spectrum terrain"),
                ("format", "png"),
                (
                    "attribution",
                    "© OpenStreetMap contributors, Copernicus DEM, Natural Earth",
                ),
            ],
        )
    db.close()


initialize_cache(dbfile)
initialize_cache(topofile)


def xyz(z, x, y, topography=False):
    key = (z, x, 2**z - 1 - y)
    db = sqlite3.connect(topofile if topography else dbfile, timeout=15)
    try:
        result = db.execute(
            "select tile_data from tiles where zoom_level=? and tile_column=? and tile_row=?",
            key,
        ).fetchone()
        if result:
            return result[0]
        with locks:
            png = render(z, x, y, topography)
        if roadsfile.exists() and (DATA / "overview.npy").exists():
            db.execute("insert or ignore into tiles values (?,?,?,?)", (*key, png))
            db.commit()
        return png
    finally:
        db.close()
