"""Extract major roads, waterways and settlements; keep OSM in a separate index."""

from pathlib import Path
import time, osmium as osm, sqlite3, struct, sys

p = Path("raw/cn.osm.pbf")
if not p.exists():
    sys.exit("Missing raw/cn.osm.pbf")
tmp = Path("data/building.db")
if tmp.exists():
    sys.exit("Previous preparation incomplete. Check data/building.db.")
db = sqlite3.connect(tmp)
db.executescript("""
PRAGMA journal_mode=OFF;
PRAGMA synchronous=OFF;
PRAGMA cache_size=-300000;
create table cities(name text,x real,y real,z int);
create table lines(id integer primary key,kind int,xy blob);
create virtual table bounds using rtree(id,l,r,b,t,lo,hi);
""")
pop = {
    "city": 5,
    "town": 8,
    "county": 8,
    "suburb": 10,
    "district": 9,
    "village": 13,
    "neighbourhood": 14,
}
levels = {
    "motorway": 7,
    "trunk": 8,
    "primary": 9,
    "secondary": 10,
    "tertiary": 11,
    "residential": 13,
    "unclassified": 13,
}
filters = (
    [("place", x) for x in pop]
    + [("highway", x) for x in levels]
    + [
        ("waterway", "river"),
        ("waterway", "canal"),
        ("natural", "water"),
        ("landuse", "reservoir"),
    ]
)
places = []
count = 0
it = (
    osm.FileProcessor(str(p), osm.osm.NODE | osm.osm.WAY)
    .with_locations("sparse_mem_array")
    .with_filter(osm.filter.TagFilter(*filters))
)
for o in it:
    tags = o.tags
    if o.is_node():
        k = tags.get("place")
        if k in pop:
            n = tags.get("name:zh") or tags.get("name")
            if n:
                places.append((n, o.location.lon, o.location.lat, pop[k]))
        continue
    if places:
        print("labels", len(places), time.ctime(), flush=True)
        db.executemany("insert into cities values(?,?,?,?)", places)
        db.commit()
        places.clear()
    road = tags.get("highway")
    if road in levels:
        kind = levels[road]
    elif tags.get("waterway") in ("river", "canal"):
        kind = 1
    elif tags.get("natural") == "water" or tags.get("landuse") == "reservoir":
        kind = 0
    else:
        continue
    try:
        xy = [(v.lon, v.lat) for v in o.nodes]
    except osm.InvalidLocationError:
        continue
    if len(xy) < 2 or (kind == 0 and xy[0] != xy[-1]):
        continue
    x, y = zip(*xy)
    l, r, b, t = min(x), max(x), min(y), max(y)
    if kind == 0 and r - l + t - b < 0.001:
        continue
    z = kind if kind > 1 else (8 if kind == 1 or r - l + t - b > 0.03 else 12)
    count += 1
    db.execute(
        "insert into lines values(?,?,?)",
        (
            count,
            kind,
            struct.pack("<%df" % (2 * len(xy)), *(v for pair in xy for v in pair)),
        ),
    )
    db.execute("insert into bounds values(?,?,?,?,?,?,?)", (count, l, r, b, t, z, z))
    if count % 100000 == 0:
        print(count, time.ctime(), flush=True)
        db.commit()
db.executescript("create index idx_z on cities(z);create index idx_n on cities(name);")
db.commit()
db.close()
tmp.replace("data/osm.sqlite")
print("done", count, flush=True)
