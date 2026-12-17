"""Loopback receiver for calibrated RF summaries. No payloads or sample storage."""

from collections import deque
from threading import Lock
from time import time
from typing import Literal

from fastapi import HTTPException
from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    FiniteFloat,
    model_validator,
)

from .physics import PROFILES, WINDOWS

TTL = 15
KEEP = 1800


class Observation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    station: str = Field(pattern=r"^[GSU][0-9]{2,5}$")
    time: AwareDatetime
    kind: Literal["spectrum"] = "spectrum"
    frequencyMHz: FiniteFloat = Field(gt=0)
    bandwidthHz: FiniteFloat = Field(gt=0, le=1e6)
    powerDbm: FiniteFloat = Field(ge=-250, le=80)
    noiseDbm: FiniteFloat = Field(ge=-250, le=80)

    @property
    def window(self):
        return min(
            range(len(WINDOWS)), key=lambda i: abs(WINDOWS[i] - self.frequencyMHz)
        )

    @model_validator(mode="after")
    def in_band(self):
        if (
            abs(WINDOWS[self.window] - self.frequencyMHz) * 2e6 + self.bandwidthHz
            > PROFILES[self.window]["bw"] + 1e-4
        ):
            raise ValueError("测量带宽超出采集频窗")
        return self


class ReceiverFeed:
    """Latest sample per station and window, independent of the planning timeline."""

    def __init__(self):
        self.lock = Lock()
        self.runs = {}

    def ingest(self, key, stations, obs, now=None):
        now = time() if now is None else now
        ts = obs.time.timestamp()
        if not 0 <= now - ts <= TTL:
            raise HTTPException(422, "时间超出实时窗口")
        if obs.station not in stations:
            raise HTTPException(422, "当前方案无此站")
        kind, window, _ = stations[obs.station]
        if (kind == "sat" and obs.window != 0) or (
            kind == "uav" and obs.window != window
        ):
            raise HTTPException(422, "采集频窗与设备配置不匹配")
        row = obs.model_dump(mode="json")
        row.update(ts=ts, window=obs.window)
        with self.lock:
            log = self.runs.setdefault(key, deque(maxlen=12000))
            for old in reversed(log):
                if old["ts"] < now - 2 * TTL:
                    break
                if old["station"] == obs.station and old["window"] == obs.window:
                    if ts <= old["ts"]:
                        raise HTTPException(409, "重复或乱序数据")
                    break
            log.append(row)
            for stream in list(self.runs):
                if self.runs[stream][-1]["ts"] < now - KEEP:
                    del self.runs[stream]
        return {"accepted": True}

    def snapshot(self, key, now=None):
        now = time() if now is None else now
        with self.lock:
            rows = [r for r in self.runs.get(key, ()) if 0 <= now - r["ts"] <= KEEP]
        latest = {}
        for row in rows:
            latest[row["station"], row["window"]] = row
        data = sorted(latest.values(), key=lambda r: -r["ts"])
        fresh = [v for v in data if now - v["ts"] <= TTL]
        return {
            "now": now,
            "ttl": TTL,
            "last": data[0]["ts"] if data else None,
            "stations": sorted({r["station"] for r in fresh}),
            "windows": [
                sum(r["window"] == i for r in fresh) for i in range(len(WINDOWS))
            ],
            "samples": [dict(r, fresh=now - r["ts"] <= TTL) for r in data[:50]],
        }


feed = ReceiverFeed()
