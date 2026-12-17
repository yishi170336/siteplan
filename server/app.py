"""Local-only application with a single bounded calculation worker and saved runs."""

import json, uuid, sys, threading, webbrowser, logging, zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Response, Query
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field, FiniteFloat, ConfigDict
import uvicorn, sqlite3
from .geo import ROOT, CACHE, DATA, xyz, names, roadsfile, manifest, terrain_point
from .solve import analyse
from .monitor import Observation, feed
from functools import lru_cache

VERSION = "3.5.0"
DEMO = [
    [116.19423, 39.98672],
    [116.20593, 40.00817],
    [116.22478, 40.02052],
    [116.25078, 40.01467],
    [116.26248, 39.99647],
    [116.25338, 39.97567],
    [116.22803, 39.97112],
    [116.21113, 39.97697],
    [116.19423, 39.98672],
]
storage = CACHE / "plans.sqlite"
executor = ThreadPoolExecutor(max_workers=1)
running = {}
lock = threading.Lock()


def connect():
    return sqlite3.connect(storage, timeout=20)


with connect() as db:
    db.execute(
        "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, created TEXT, summary TEXT, result BLOB)"
    )
db.close()


def calculate(key, ring):
    def update(n, message):
        running[key] = dict(state="working", pct=n, message=message)

    try:
        res = analyse(ring, update)
        res["created"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        res["id"] = key
        res["version"] = VERSION
        dump = lambda a: json.dumps(
            a,
            ensure_ascii=False,
            allow_nan=False,
            default=lambda x: x.item(),
            separators=(",", ":"),
        )
        summary = {
            k: res[k]
            for k in ["id", "created", "center", "counts", "area", "passed", "version"]
        }
        blob = zlib.compress(dump(res).encode("utf8"), 3)
        db = connect()
        with db:
            db.execute(
                "insert or replace into runs values (?,?,?,?)",
                (key, res["created"], dump(summary), blob),
            )
        db.close()
        running.pop(key, None)
    except Exception as e:
        logging.exception("Calculation failed")
        running[key] = dict(
            state="error",
            message=str(e)
            if isinstance(e, ValueError)
            else "本次计算未完成，请查看本地日志。",
        )


def submit(key, ring):
    with lock:
        if key in running and running[key]["state"] == "working":
            return
        if sum(v["state"] == "working" for v in running.values()) >= 4:
            raise HTTPException(429, "计算队列已满")
        running[key] = dict(state="working", pct=1, message="等待测算")
        executor.submit(calculate, key, ring)


@asynccontextmanager
async def lifespan(app):
    db = connect()
    previous = db.execute("select result from runs where id='demo'").fetchone()
    if (
        not previous
        or json.loads(zlib.decompress(previous[0])).get("version") != VERSION
    ):
        submit("demo", DEMO)
    db.close()
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"]
)
app.add_middleware(GZipMiddleware, minimum_size=1200)


@app.middleware("http")
async def local(request, call_next):
    if request.method == "POST" and request.headers.get("origin") not in (
        None,
        str(request.base_url).rstrip("/"),
    ):
        return Response(status_code=403)
    r = await call_next(request)
    r.headers["Content-Security-Policy"] = (
        "default-src 'self' blob: data:; connect-src 'self' blob: data:; script-src 'self' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'"
    )
    return r


class Area(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ring: list[tuple[FiniteFloat, FiniteFloat]] = Field(min_length=3, max_length=3000)


@app.post("/api/run")
def run(area: Area):
    key = uuid.uuid4().hex[:12]
    submit(key, area.ring)
    return {"id": key}


@app.get("/api/runs")
def history():
    db = connect()
    rows = [
        json.loads(i[0])
        for i in db.execute(
            "select summary from runs where id!='demo' order by created desc limit 100"
        )
    ]
    db.close()
    return rows


@app.get("/api/run/{key}")
def result(key: str):
    if key in running:
        return running[key]
    db = connect()
    i = db.execute("select result from runs where id=?", (key,)).fetchone()
    db.close()
    if not i:
        raise HTTPException(404, "未找到记录")
    return Response(zlib.decompress(i[0]), media_type="application/json")


@lru_cache(maxsize=16)
def configured(key):
    if key in running:
        raise HTTPException(409, "方案尚未就绪")
    db = connect()
    try:
        row = db.execute("select result from runs where id=?", (key,)).fetchone()
    finally:
        db.close()
    if not row:
        raise HTTPException(404, "方案不存在")
    plan = json.loads(zlib.decompress(row[0]))
    if not plan.get("collection"):
        raise HTTPException(409, "请按当前模型重新测算")
    return {n["id"]: (n["kind"], n.get("window"), n.get("role")) for n in plan["nodes"]}


@app.post("/api/monitor/{key}")
def observe(key: str, observation: Observation):
    return feed.ingest(key, configured(key), observation)


@app.get("/api/monitor/{key}")
def monitoring(key: str, response: Response):
    configured(key)
    response.headers["Cache-Control"] = "no-store"
    return feed.snapshot(key)


@app.get("/api/info")
def info():
    return dict(
        tiles=len(list((DATA / "elevation").glob("*.tif"))),
        expected=len(manifest),
        roads=roadsfile.exists(),
        version=VERSION,
    )


@app.get("/api/names")
def labels(
    l: float = 72,
    b: float = 2,
    r: float = 136,
    t: float = 55,
    z: int = 8,
    q: str = Query("", max_length=50),
):
    return names(l, b, r, t, z, q)


@app.get("/api/terrain-point")
def terrain_at(lon: float = Query(ge=72, le=136), lat: float = Query(ge=2, le=55)):
    return terrain_point(lon, lat)


@app.get("/map/{z}/{x}/{y}.png")
def maps(z: int, x: int, y: int, style: str = ""):
    if not (0 <= z <= 16 and 0 <= x < 2**z and 0 <= y < 2**z):
        raise HTTPException(404)
    return Response(
        xyz(z, x, y, topography=style == "terrain"),
        media_type="image/png",
        headers={"Cache-Control": "public,max-age=86400"},
    )


app.mount("/", StaticFiles(directory=ROOT / "dist", html=True, check_dir=False))
if __name__ == "__main__":
    if "--open" in sys.argv:
        threading.Timer(1.6, lambda: webbrowser.open("http://127.0.0.1:8731")).start()
    uvicorn.run(app, host="127.0.0.1", port=8731, access_log=False)
