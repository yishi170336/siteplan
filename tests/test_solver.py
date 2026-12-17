import base64
from itertools import combinations
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient

from server import geo
from server.app import DEMO, app
from server.model import Region
from server.operations import DAY, SECONDS, weekly_stats
from server.physics import R, fspl, knife, orbit, threshold, to_ll
from server.solve import (
    TICKS,
    analyse,
    choose_deployment,
    fit_terrestrial,
    ground_lower_bound,
    metrics,
    uav_options,
)


def test_rf():
    assert fspl(1000, 1) == pytest.approx(92.45)
    assert fspl(1000, 10) == pytest.approx(112.45)
    assert 5.9 < knife(0) < 6.1
    assert knife(-1) == 0
    assert threshold("ground")[2] == pytest.approx(-97.0, abs=0.01)


def test_orbit():
    o = {"h": 550, "inc": 53, "phase": 0, "node": 0}
    period = 2 * np.pi * np.sqrt((R + 550) ** 3 / 398600.4418)
    xyz = orbit(np.array([0, period / 4, period]), o)
    assert np.allclose(np.linalg.norm(xyz, axis=1), 1)
    ll = to_ll(xyz)
    assert ll[1, 1] == pytest.approx(53)
    assert ll[2, 0] == pytest.approx(-360 * period / 86164.09)


def test_mixed_cover_small_exhaustive():
    # A site covers the UL, a different site covers the DL. The two together beat a two-UAV cycle.
    covers = np.array(
        [[[1, 1], [0, 0]], [[0, 0], [1, 1]], [[1, 0], [0, 1]], [[1, 1], [1, 1]]], bool
    )
    weights = np.array([0.4, 0.6])
    chosen, exact = fit_terrestrial(covers, 3, weights)
    fees = np.array([1, 1, 1, 4])
    best = min(
        fees[list(s)].sum()
        for l in range(1, 5)
        for s in combinations(range(4), l)
        if min(s) < 3 and covers[list(s)].any(0).all()
    )
    assert exact and fees[chosen].sum() == best == 2


def test_preserve_single_band_evidence_at_the_last_probe():
    reach = np.zeros((3, 8, 2), dtype=bool)
    reach[0, :2, 0] = True
    reach[1, 2::2, :] = True
    reach[2, :2, 1] = True
    chosen, optimal, full = choose_deployment(
        reach, 3, np.array([0.999, 0.001]), [100] * 3
    )
    # Even a tiny permanent blind spot breaks the revisit requirement.
    assert chosen == [0, 1, 2]
    assert optimal and not full


def test_multiple_sites_can_cover_different_probes_but_none_can_be_skipped():
    incidence = np.zeros((3, 5, 8, 2), dtype=bool)
    incidence[0, :2, ::2] = True
    incidence[1, 2:, ::2] = True
    incidence[2, :, 1::2] = True
    assert not incidence.all(1)[:, ::2].any()
    chosen, _, full = choose_deployment(incidence, 3, np.array([0.9, 0.1]), [100] * 3)
    assert full and chosen == [0, 1, 2]
    incidence[1, 4, 6, 1] = False
    chosen, _, full = choose_deployment(incidence, 3, np.array([0.9, 0.1]), [100] * 3)
    assert not full and not incidence[chosen].any(0).all()


def test_terrain_profile_agrees_with_bilinear_dem():
    from server.physics import clearances

    m = Region(DEMO)
    origins = m.origin[:6]
    targets = m.candidates[:3]
    _, _, _, v = clearances(m, origins, targets, True)
    for i, b in enumerate(targets):
        for j, a in enumerate(origins):
            d = max(0.001, np.linalg.norm((b - a)[:2]))
            n = min(150, max(8, int(np.ceil(d / 0.09))))
            f = np.arange(1, n) / n
            x, y, z = a[:, None] + (b - a)[:, None] * f
            expected = (
                m.sample(x, y) - z + d * d * f * (1 - f) / (2 * R * 4 / 3)
            ) * np.sqrt(2 / (d * f * (1 - f)))
            assert v[i, j] == pytest.approx(expected.max(), abs=2e-6)


def test_ground_bound_excludes_stable_air_and_shared_sites():
    matrix = np.full((3, 1, 8, 4), -1.0)
    for j, cells in enumerate(([0, 1], [2], [3])):
        matrix[j, :, :, cells] = 1
    flights = np.full((1, 1, 8, 4), -1.0)
    joint = np.ones(4, bool)
    assert ground_lower_bound(matrix, flights, joint) == 3
    flights[:, :, :, 3] = 1
    assert ground_lower_bound(matrix, flights, joint) == 2
    joint[:2] = False
    assert ground_lower_bound(matrix, flights, joint) == 1


def test_revisit_boundaries_and_both_directions():
    m = SimpleNamespace(weights=np.array([0.96, 0.04]))
    base = np.ones((12, 4, 2))
    base[:, 0, 1] = -5
    idx = np.arange(90, TICKS, 91)
    sat = [({}, idx, np.ones((len(idx), 2)))]
    stats, _frames = metrics(m, base, sat, save=True)
    assert stats[0]["fixed"] == 96 and stats[0]["ever"] == 100
    assert stats[0]["gap"] == 900 and not stats[0]["passed"]
    assert stats[2]["fixed"] == 100
    base[:, 1, 1] = -2
    stats = metrics(m, base, sat)
    assert stats[1]["gap"] == SECONDS and not stats[1]["passed"]
    assert stats[4]["ever"] == 96


def test_continuity_includes_overnight_gaps_and_single_ticks():
    frames = np.full((TICKS, 2), 255, dtype=np.uint8)
    frames[DAY - 1 : DAY + 2, 0] = 254
    frames[-1, 1] = 7
    stats, report = weekly_stats(frames, np.array([0.98, 0.02]), True)
    assert stats[4]["fullSeconds"] == SECONDS - 40
    assert report["gaps"][4] == [30, 10]
    assert report["starts"][4] == [DAY - 1, TICKS - 1]
    assert report["outages"][4] == [30, 10]
    assert stats[4]["dayMin"] == [2, 2, 100, 100, 100, 100, 98]
    assert stats[1]["passed"] and not stats[3]["passed"]
    assert stats[3]["fixed"] == 98 and not stats[4]["passed"]


def test_geo_integrity():
    assert len(geo.manifest) == 1151
    assert all((geo.DATA / "elevation" / n).exists() for n in geo.manifest)
    assert np.all(
        geo.terrain(np.array([116.2, 104, 113]), np.array([40.0, 30.0, 23.0])) >= 0
    )
    assert geo.xyz(6, 52, 24).startswith(b"\x89PNG")
    assert geo.names(0, 0, 0, 0, 0, "北京")
    with geo.osm() as db:
        assert db.execute("select max(id) from lines").fetchone()[0] > 6000000


def test_invalid_area():
    for a in (
        [[100, 30], [101, 31], [100, 31], [101, 30]],
        [[115, 20], [115, 40], [116, 30]],
        [[0, 0], [0.01, 0], [0.01, 0.01]],
    ):
        with pytest.raises(ValueError):
            Region(a)


def test_terrain_changes_propagation():
    r = Region(DEMO)
    assert abs(r.weights.sum() - 1) < 1.0e-5
    measured = r.paths(r.candidates[:3])
    r.dem *= 0
    assert np.any(measured[:, 0, :] + 3 < r.paths(r.candidates[:3])[:, 0, :])


def test_complete_simulation():
    result = analyse(DEMO)
    counts = result["counts"]
    assert counts[2] > 0 and result["boundary"]["airGain"] > 0
    assert [s["kind"] for s in result["nodes"]] == (
        ["ground"] * counts[0] + ["sat"] * counts[1] + ["uav"] * counts[2]
    )
    assert counts[0] > 0 and counts[2] == result["mission"]["routes"]
    assert result["mission"]["singleAircraft"] and "rotation" not in result["mission"]
    assert counts[2] == sum(n["kind"] == "uav" for n in result["nodes"])
    proof = result["optimization"]
    assert proof["units"] == counts[0] + counts[2]
    assert proof["lowerBound"] <= proof["units"]
    assert proof["reachableArea"] == pytest.approx(
        result["stats"][4]["fixed"] * result["area"] / 100, abs=0.001
    )
    assert proof["space"]["capacity"] >= counts[1]
    assert proof["space"]["proven"]
    assert result["mission"]["ticks"] == 60480
    assert result["mission"]["allPlatforms"] == all(counts)
    assert result["stats"][4]["fullSeconds"] <= 604800
    for n in result["nodes"]:
        if n["kind"] == "uav":
            masks = np.frombuffer(base64.b64decode(n["frames"]), dtype=np.uint8)
            assert n["fleet"] == 1
            window = n["window"]
            allowed = 1 << window
            assert not np.any(masks & (255 ^ allowed))
            assert masks.any()
        if n["kind"] == "sat":
            assert n["ticks"][-1] > DAY and n["orb"]["h"] in (600, 1200)
            assert sum(y - x for x, y in n["windows"]) == n["duration"]
    assert result["stats"][4]["fixed"] <= min(s["fixed"] for s in result["stats"][:4])
    assert len(base64.b64decode(result["frames"]["frames"])) == 12 * len(result["ids"])
    assert all(n["duration"] > 0 for n in result["nodes"] if n["kind"] == "sat")
    assert len(result["details"][3]) == len(result["ids"])
    assert result["area"] == pytest.approx(21.8915, rel=0.01)
    assert len(result["profiles"]) == len(result["details"]) == 4
    assert result["collection"]["realTimeVerified"] is False
    assert result["collection"]["windows"] == [1995, 14250, 2185, 11750]
    assert len(result["collection"]["requiredEirp"]) == len(result["ids"])
    assert result["collection"]["levels"][1]["fixed"] == result["stats"][4]["fixed"]
    assert result["collection"]["levels"][0]["fixed"] <= result["stats"][4]["fixed"]
    assert result["collection"]["crossCheck"] <= result["stats"][4]["fixed"]
    assert (
        result["utilization"]["after"]["excess"]
        <= result["utilization"]["before"]["excess"]
    )
    assert result["refined"] > 0
    stages = result["decision"]["stages"]
    assert stages["backbone"] + stages["infill"] == counts[0]
    assert stages["lowerBound"] <= counts[0]
    practical = result["practical"]
    assert sum(practical["areas"]) == pytest.approx(result["area"], abs=0.001)
    assert practical["areas"][0] == pytest.approx(
        result["area"] * result["stats"][4]["fixed"] / 100, abs=0.001
    )
    assert 0 < result["stats"][4]["fixed"] < 100
    assert all(n.get("accessEnd") is None for n in result["nodes"])
    assert stages["remote"] == 0
    assert proof["packing"]["locked"] == counts[0]
    assert proof["packing"]["area"] == proof["groundPoolArea"]
    assert all(row["ground"] == counts[0] for row in proof["options"])
    planes = [n for n in result["nodes"] if n["kind"] == "uav"]
    assert len({n["baseId"] for n in planes}) == counts[2]
    assert all(n["lossArea"] > 0 for n in planes)
    for n in planes:
        assert n["launchDistance"] <= 1.45
        assert sum(n["gapReasons"].values()) == pytest.approx(n["lossArea"], abs=3e-5)
        assert any(
            g["id"] == n["baseId"] for g in result["nodes"] if g["kind"] == "ground"
        )
    for n in result["nodes"]:
        if n["kind"] == "ground":
            assert n["groundLoss"] > 0
            assert 0 <= n["lossArea"] <= n["groundLoss"] + 1e-6
    assert proof["options"][0]["area"] >= 0.95 * proof["reachableArea"] - 1e-5
    assert (
        proof["options"][1]["units"] <= proof["options"][0]["units"] <= proof["units"]
    )
    assert practical["cost"] >= practical["groundCost"] + counts[2] * 200
    boundary = result["boundary"]
    assert boundary["after"][4] < boundary["before"][4]
    assert "retain" not in boundary
    assert boundary["rejected"] > 0
    m = Region(DEMO)
    sites = np.array(
        [[n["lon"], n["lat"]] for n in result["nodes"] if n["kind"] == "ground"]
    )
    actual = m.edge_distance(m.xy(sites))
    ground = [n for n in result["nodes"] if n["kind"] == "ground"]
    radii = np.array([n["packingRadius"] for n in ground])
    for j, n in enumerate(ground):
        received = np.frombuffer(base64.b64decode(n["mask"]), dtype="u1")
        assert radii[j] == pytest.approx(
            np.sqrt(((received > 0) @ m.weights) * m.area / np.pi), abs=1e-7
        )
        assert radii[j] <= n["radiusLimit"] + 1e-6
    for i, j in combinations(range(len(sites)), 2):
        distance = np.linalg.norm((sites[i] - sites[j]) * m.scale)
        assert distance + 1e-7 >= radii[i] + radii[j] - 0.3 * min(radii[i], radii[j])
    assert 0 < proof["packing"]["overlap"] <= 0.30
    assert proof["packing"]["robustArea"] <= proof["groundPoolArea"]
    assert actual.min() >= m.setback
    assert boundary["nearest"] == pytest.approx(actual.min(), abs=1e-5)
    assert boundary["setback"] == pytest.approx(
        min(1.8, 0.6 * m.area / m.poly.length), abs=1e-5
    )
    assert boundary["edgeOnly"] == pytest.approx(practical["areas"][4], abs=0.0001)
    assert boundary["network"][4] < boundary["before"][4]
    assert boundary["strict"] and not any(boundary["after"])
    for n in result["nodes"]:
        if n["kind"] == "ground":
            assert not any(base64.b64decode(n["outside"]))
            assert n["radiusLimit"] < n["boundaryDistance"]
            assert all(r >= 0 for r in n["thresholdRise"])
    assert boundary["airGain"] == pytest.approx(
        (result["stats"][4]["fixed"] - stages["groundCoverage"][4])
        * result["area"]
        / 100,
        abs=0.001,
    )
    exterior_count = len(boundary["points"])
    assert exterior_count > 0
    for n in result["nodes"]:
        raw = base64.b64decode(n["outside"])
        if n["kind"] == "sat":
            assert len(raw) == len(n["ticks"]) * ((exterior_count + 7) // 8)
        else:
            assert len(raw) == exterior_count * (12 if n["kind"] == "uav" else 1)
    assert "task" not in result and len(result["stats"]) == 7
    assert all(p["tx"] == 30 for p in result["profiles"])
    assert result["sensitivity"][2]["fixed"] > 0
    assert stages["groundCoverage"][4] >= stages["originalReceiver"][4]
    assert stages["backboneCoverage"][4] <= stages["groundCoverage"][4]
    assert stages["candidateJoint"] + 0.001 >= result["stats"][4]["fixed"]
    assert all(
        s["height"] == (40 if s["role"] == "骨干站" else 10 if s["accessEnd"] else 15)
        for s in result["nodes"]
        if s["kind"] == "ground"
    )
    for rows in result["details"]:
        for row in rows:
            station, margin, distance, probe = row
            assert (
                0 <= station < counts[0]
                and np.isfinite(margin)
                and distance >= 0
                and probe == 0
            )


def test_urban_area_does_not_force_redundant_air_or_space():
    a = analyse([[104.04, 30.65], [104.05, 30.65], [104.05, 30.66], [104.04, 30.66]])
    assert a["ring"][0] == a["ring"][-1]
    assert a["counts"][2] == a["mission"]["routes"]
    assert all(n["lossArea"] > 0 for n in a["nodes"] if n["kind"] != "sat")
    assert a["optimization"]["minimumProven"]
    assert a["optimization"]["units"] == a["optimization"]["lowerBound"]
    b = a["boundary"]
    assert b["insideBefore"] == pytest.approx(100)
    assert 0 < a["stats"][4]["fixed"] < b["insideBefore"]
    assert b["network"][4] < b["before"][4]
    assert b["nearest"] >= b["setback"]
    assert not any(b["after"])
    assert not a["passed"] and not a["mission"]["continuous"]


def test_lake_still_has_coverage_grid_without_installations():
    # Qinghai Lake is well above sea level. Height alone does not imply land.
    a = analyse([[100.18, 36.86], [100.20, 36.86], [100.20, 36.88], [100.18, 36.88]])
    assert a["siting"]["water"] == 100
    assert a["counts"][0] == a["counts"][2] == 0
    assert len(a["frames"]["gaps"][4]) == len(a["ids"])
    assert a["stats"][4]["fixed"] == 0 and not a["passed"]


def test_mountain_restricts_ground_and_flight_options():
    a = analyse([[116, 39.95], [116.08, 39.95], [116.08, 40.04], [116, 40.04]])
    assert a["siting"]["restricted"] > 30
    assert a["counts"][2] == 0
    for site in a["nodes"]:
        if site["kind"] == "ground":
            assert site["slope"] <= 20
            if site["accessEnd"]:
                assert (
                    site["road"] <= 1 and site["slope"] <= 10 and site["relief"] <= 250
                )
                continue
            assert site["road"] <= (0.35 if site["relief"] >= 80 else 1.2)


def test_feasible_flight_has_a_land_launch_site():
    ring = [
        [118.1175, 24.575],
        [118.2425, 24.575],
        [118.2425, 24.665],
        [118.1175, 24.665],
    ]
    m = Region(ring)
    full = np.ones((1, 4, len(m.p)), dtype="f4")
    assert not uav_options(m, full)[0]
    full[0, 1, m.launchable] = -10
    flights, _ = uav_options(m, full)
    assert flights
    for track, pad in flights:
        assert m.launchable[pad]
        assert np.linalg.norm(track[0, :2] - m.p[pad]) <= 1.45
        assert not m.near_water(track[:, :2]).any()
    assert not m.near_water(m.candidates[:, :2]).any()
    assert not m.near_water(m.p[m.launchable]).any()


def test_terrain_query_matches_water_and_elevation_layers():
    session = TestClient(app)
    lake = session.get(
        "/api/terrain-point", params={"lon": 100.19, "lat": 36.87}
    ).json()
    assert lake["waterSource"] and lake["elevation"] > 3100
    mountain = session.get(
        "/api/terrain-point", params={"lon": 115.43, "lat": 40.03}
    ).json()
    assert mountain["waterSource"] is None and mountain["elevation"] > 1000
    normal = geo.xyz(9, 421, 193)
    relief = geo.xyz(9, 421, 193, topography=True)
    assert normal != relief and relief.startswith(b"\x89PNG")


def test_local_api():
    c = TestClient(app)
    assert c.get("/api/info").json()["roads"]
    assert c.get("/map/10/9999/1.png").status_code == 404
    assert (
        c.post(
            "/api/run",
            json={"ring": DEMO},
            headers={"Origin": "http://external.invalid"},
        ).status_code
        == 403
    )
    assert c.post("/api/run", json={"ring": [[0, 0]]}).status_code == 422
    assert c.get("/api/run/unknown").status_code == 404
