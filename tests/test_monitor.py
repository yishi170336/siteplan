from datetime import datetime, timezone

import numpy as np
import pytest
from fastapi.testclient import TestClient

import server.app as application
from server.monitor import TTL, ReceiverFeed
from server.operations import TICKS, weekly_stats
from server.utilization import practical_selection, refine_ground

STATIONS = {
    "G01": ("ground", None, "骨干站"),
    "G02": ("ground", None, "补盲站"),
    "U01": ("uav", 1, None),
    "S01": ("sat", None, None),
}
URL = "/api/monitor/isolated"
NOW = 1764538000


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(application, "configured", lambda key: STATIONS)
    monkeypatch.setattr(application, "feed", ReceiverFeed())
    monkeypatch.setattr("server.monitor.time", lambda: NOW)
    return TestClient(application.app)


def measurement(ts=NOW, **kw):
    base = dict(
        station="G01",
        kind="spectrum",
        time=datetime.fromtimestamp(ts, timezone.utc).isoformat(),
        frequencyMHz=1995,
        bandwidthHz=25000,
        powerDbm=-90,
        noiseDbm=-100,
    )
    return {**base, **kw}


def test_missing_stale_and_ordered(client):
    v = client.get(URL)
    assert v.json()["samples"] == [] and v.headers["cache-control"] == "no-store"
    for ts in (NOW - TTL - 1, NOW + 1):
        assert client.post(URL, json=measurement(ts)).status_code == 422
    assert client.post(URL, json=measurement(NOW - 1)).is_success
    assert client.post(URL, json=measurement(NOW - 1)).status_code == 409
    assert client.post(URL, json=measurement(NOW - 2)).status_code == 409
    assert client.post(URL, json=measurement(powerDbm=-108)).is_success
    data = client.get(URL).json()
    assert data["stations"] == ["G01"] and len(data["samples"]) == 1
    assert data["samples"][0]["powerDbm"] == -108
    assert "events" not in data and "pending" not in data
    assert application.feed.snapshot("isolated", NOW + 16)["stations"] == []
    assert application.feed.snapshot("isolated", NOW + 1801)["last"] is None


def test_aggregate_by_window_and_station(client):
    for sid, f in (("G01", 1995), ("G01", 14250), ("U01", 14250), ("S01", 1995)):
        assert client.post(
            URL, json=measurement(station=sid, frequencyMHz=f)
        ).is_success
    data = client.get(URL).json()
    assert data["windows"] == [2, 2, 0, 0] and len(data["stations"]) == 3
    assert client.get(URL + "2").json()["samples"] == []


@pytest.mark.parametrize(
    "fields",
    [
        {"station": "G20"},
        {"station": "S01", "frequencyMHz": 14250},
        {"kind": "terminal"},
        {"station": "U01"},
        {"kind": "beam", "frequencyMHz": 2185},
        {"cn0DropDb": 3},
        {"frequencyMHz": 1995.46},
        {"bandwidthHz": 25001},
        {"authorization": "unmatched"},
        {"time": "2026-10-11T01:12:13"},
        {"payload": "invalid"},
    ],
)
def test_reject_unusable_measurements(client, fields):
    assert client.post(URL, json=measurement(**fields)).status_code == 422


def test_capture_requires_every_window_at_every_tick():
    timeline = np.full((TICKS, 2), 15, np.uint8)
    timeline[5, 0] = 14
    timeline[:, 1] = 5
    s, _ = weekly_stats(timeline, np.array([0.4, 0.6]), False)
    assert s[5]["fixed"] == 60 and s[5]["gap"] == 10
    assert s[6]["fixed"] == 40 and s[4]["fixed"] == 0


def test_window_order_has_no_priority():
    reach = np.ones((3, 1, 4, 3), bool)
    reach[0, 0, 0, 0] = False
    reach[1, 0, 2, 1] = False
    reach[2, 0, 3, 2] = False
    args = ([0, 1, 2], 3, [100, 150, 180], np.array([1.0, 10.0, 60.0]))
    assert practical_selection(reach, *args) == practical_selection(
        reach[:, :, ::-1, :], *args
    )


def test_reduce_repeats_and_keep_all_margins():
    matrix = np.full((3, 2, 4, 2), -10, dtype="f4")
    matrix[0, :, :, 0] = 5
    matrix[1, :, :, 1] = 5
    matrix[2, :, :, :] = 5
    picks, duty, u = refine_ground(
        matrix,
        [0, 1, 2],
        np.array([0.5, 0.5]),
        np.array([100] * 3),
        np.array([False] * 3),
    )
    assert picks == [2] and duty.all()
    assert u["after"]["excess"] == 0 and u["before"]["excess"] > 0
    matrix[2, 1, 1, 0] = 1
    picks, duty, u = refine_ground(
        matrix,
        [0, 1, 2],
        np.array([0.5, 0.5]),
        np.array([100] * 3),
        np.array([False] * 3),
    )
    assert (matrix[picks].max(axis=0) >= 3).all()
    assert (matrix[picks][duty[:, 1], :, 1, :].max(axis=0) >= 3).all()


def test_cost_pruning_prices_only_unique_marginal_coverage():
    # Two sites can cover the same second cell. Removing one makes the other
    # indispensable. A remote, expensive orbit with a tiny benefit can wait.
    ok = np.zeros((4, 2, 4, 3), bool)
    ok[0, :, :, 0] = True
    ok[1:3, :, :, 1] = True
    ok[3, :, :, 2] = True
    keep, trade = practical_selection(
        ok, [0, 1, 2, 3], 3, [100, 100, 200, 750], np.array([50.0, 30.0, 0.02])
    )
    assert keep == [0, 1]
    assert trade[0]["routes"] == 1 and trade[2]["routes"] == 0
    assert trade[2]["joint"] < 100 and trade[2]["cost"] == 200


def test_air_route_with_material_benefit_can_be_selected():
    ok = np.ones((2, 1, 4, 2), bool)
    ok[0, 0, 0, 1] = False
    ok[1] = False
    ok[1, 0, 0, 1] = True
    keep, trade = practical_selection(ok, [0, 1], 1, [100, 600], np.array([36.0, 28.0]))
    assert keep == [0, 1] and trade[2]["joint"] == 100
