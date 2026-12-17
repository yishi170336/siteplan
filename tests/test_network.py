"""Small exhaustive checks independent of the optimizer's reported status."""

import itertools
from types import SimpleNamespace

import numpy as np
import pytest
import shapely as shp

from server.boundary import MAX_OVERLAP, bounds, disc_conflicts, disc_pairs
from server.network import select, select_orbits
from server.physics import (
    EQUIPMENT,
    PROFILES,
    F,
    fspl,
    point_coords,
    sat_budget,
    satellite_swath,
    threshold,
)


def solve(matrix, weights, choices=(), air=None, centers=None):
    n, _p, _b, c = matrix.shape
    if centers is None:
        centers = np.empty((0, 2))
    return select(
        matrix,
        np.asarray(weights, dtype=float),
        np.ones(n),
        centers,
        choices,
        air,
        [1] * len(centers),
        np.ones(c, dtype=bool),
        0.0,
    )


def test_minimum_matches_all_subsets():
    rng = np.random.default_rng(192)
    for _ in range(8):
        a = rng.random((7, 2, 4, 9)) < 0.43
        w = rng.integers(1, 10, 9)
        expected = max(
            (int(a[list(ids)].any(0).all((0, 1)) @ w), -size)
            for size in range(8)
            for ids in itertools.combinations(range(7), size)
        )
        chosen, air, info = solve(a, w)
        assert (info["reachableArea"], -len(chosen)) == expected
        assert info["minimumProven"] and info["reachProven"]
        assert not air
        assert info["lowerBound"] == len(chosen)
        assert all(x > 0 for x in info["losses"])


def test_joint_choice_uses_one_aircraft_for_one_route():
    # Route 0 can fill either missing window, but cannot serve both at once.
    a = np.ones((2, 1, 4, 3), bool)
    a[:, :, 0, 0] = False
    a[:, :, 1, 1] = False
    air = np.zeros((2, 1, 4, 3))
    choices = [(0, 0, None, 0.0), (0, 1, None, 0.0), (1, 1, None, 0.0)]
    ground, flights, info = solve(
        a, [6, 3, 4], choices, air, np.array([[0.0, 0.0], [0.1, 0.0]])
    )
    assert len(ground) == len(flights) == 1 and flights[0][1] == 0
    assert info["reachableArea"] == 10 and info["units"] == 2
    ground, flights, info = solve(
        a, [6, 3, 4], choices, air, np.array([[0.0, 0.0], [0.7, 0.0]])
    )
    assert len(ground) == 1 and len(flights) == 2
    assert info["reachableArea"] == 13 and info["units"] == 3


def test_no_land_and_no_mandatory_station():
    ground, flights, info = solve(np.zeros((0, 1, 4, 1), bool), [1])
    assert not ground and not flights and info["units"] == 0
    assert info["reachableArea"] == 0


def test_orbit_selection_matches_full_search_and_deduplicates():
    rng = np.random.default_rng(28)
    for _ in range(12):
        keys = rng.integers(0, 256, size=80, dtype=np.uint64)
        w = rng.integers(1, 80, size=80)
        ids, proof, benefit = select_orbits(keys, w, 3)
        best = max(
            (w[(keys & m) > 0].sum(), -m.bit_count())
            for m in range(256)
            if m.bit_count() <= 3
        )
        assert proof and (benefit, -len(ids)) == best
    assert len(select_orbits(np.array([3, 3], dtype=np.uint64), np.ones(2), 2)[0]) == 1


def test_orbit_reference_and_all_probes():
    probes = np.array(
        [
            point_coords(np.array([116.0, 116.05]), np.array([39.0, 39.0])),
            point_coords(np.array([116.03, 116.08]), np.array([39.01, 39.01])),
        ]
    )
    paths = point_coords(np.array([116.0, 116.1, 117.0]), np.array([39.0, 39.1, 39.0]))
    actual = satellite_swath(probes, paths, 600)
    expected = np.minimum.reduce(
        [sat_budget(row, paths, 600, aim=probes[0]) for row in probes]
    )
    np.testing.assert_allclose(actual, expected, atol=1e-4)


def test_reentrant_boundary_and_physical_link_ceiling():
    poly = shp.Polygon([(0, 0), (6, 0), (6, 6), (4, 6), (4, 2), (2, 2), (2, 6), (0, 6)])
    sites = np.array([[3.0, 1.8], [1.9, 1.9], [1.0, 4.0]])
    m = SimpleNamespace(
        poly=poly, candidates=sites, ll=lambda xy: xy / [85.0, 111.132] + [116.0, 40.0]
    )
    distance = shp.distance(shp.points(sites), poly.boundary)
    cap, rise = bounds(m, distance)
    assert distance[1] == pytest.approx(np.sqrt(0.02))
    assert np.all(cap < distance)
    eq = EQUIPMENT["fixed"]
    exterior = (
        np.array([p["tx"] for p in PROFILES])
        + eq["gain"]
        - eq["feed"]
        - fspl(F, distance[:, None])
    )
    assert (exterior < threshold("fixed") + rise).all()
    assert all(poly.covers(shp.Point(site).buffer(r)) for site, r in zip(sites, cap))


def test_shallow_overlap_and_containment_are_distinct_constraints():
    m = SimpleNamespace(
        candidates=np.array([[0.0, 0.0], [1.8, 0.0], [0.0, 1.4], [0.0, -2.0]]),
        ll=lambda xy: xy / [111.32, 111.132],
    )
    radii = np.array([1.0, 1.0, 0.5, 1.0])
    assert not len(disc_conflicts(m, radii))
    _pairs, depth = disc_pairs(m, radii)
    assert depth.max() == pytest.approx(0.20)
    assert depth.min() < 0
    m.candidates[1, 0] = 1.69
    m.candidates[2, 1] = 1.34
    assert disc_conflicts(m, radii).tolist() == [[0, 1], [0, 2]]
    assert MAX_OVERLAP == 0.30


def test_ground_spacing_matches_enumeration_and_uses_signal_margin():
    a = np.zeros((4, 1, 4, 5), bool)
    a[0, :, :, :3] = True
    a[1, :, :, 1:4] = True
    a[2:, :, :, 3:] = True
    robust = a.copy()
    robust[2] = False
    ids, _, info = select(
        a,
        np.ones(5),
        np.ones(4),
        None,
        [],
        None,
        [],
        None,
        0,
        conflicts=[(0, 1), (2, 3)],
        robust=robust,
        compare=False,
    )
    assert ids == [0, 3]
    assert info["reachProven"] and info["minimumProven"]
    assert info["reachableArea"] == 5


def test_mobile_handoffs_require_two_bases_and_never_replace_ground():
    # The second ground site contributes even with aircraft grounded.
    # Its nominal all-platform removal loss can be zero during a patrol.
    a = np.zeros((2, 1, 4, 3), bool)
    a[0, :, :, 0] = True
    a[0, :, :3, 1:] = True
    a[1, :, 3, 1] = True
    flights = np.full((2, 12, 1, 4, 3), -1.0)
    flights[0, :6, :, 3, 1:] = 1
    flights[1, 6:, :, 3, 1:] = 1

    def deploy(hubs=(0, 1)):
        return select(
            a,
            np.ones(3),
            np.ones(2),
            np.array([[0.0, 0.0], [1.0, 0.0]]),
            [(0, 3, None, 0.0), (1, 3, None, 0.0)],
            flights,
            [1, 1],
            np.ones(3, bool),
            0.1,
            frozen=True,
            hubs=hubs,
        )

    sites, selected, info = deploy()
    assert sites == [0, 1] and len(selected) == 2
    assert info["reachableArea"] == 3 and info["losses"] == [3, 0, 1, 1]
    assert all(row["ground"] == 2 for row in info["options"])
    assert not deploy((0, 0))[1]
    flights[1, 11] = -1
    sites, selected, info = deploy()
    assert sites == [0, 1] and not selected and info["reachableArea"] == 2
