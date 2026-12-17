"""Evaluate off-polygon spill with the same receivers and terrain as the plan."""

import numpy as np
import shapely as shp
from scipy.spatial.distance import pdist

from .physics import EQUIPMENT, PROFILES, F, fspl, threshold

WIDTH = 4.0
# Maximum penetration measured against the smaller circle, not its diameter.
MAX_OVERLAP = 0.30
FLAGS = np.array([1, 2, 4, 8, 15, 5, 10], dtype=np.uint8)


def mask(values):
    return np.packbits(values >= 0, axis=-2, bitorder="little").squeeze(-2)


def areas(bits, weights):
    return [round(float(((bits & f) == f) @ weights), 5) for f in FLAGS]


class Fringe:
    def __init__(self, m):
        outer = m.poly.buffer(WIDTH)
        belt = outer.difference(m.poly)
        self.step = max(0.10, np.sqrt(belt.area / 1650), m.step * 0.48)
        left, bottom, right, top = belt.bounds
        # Restrict geometry work to cells close to the boundary for long thin
        # polygons. Weights are exact polygon differences, including concavities.
        xy = np.stack(
            np.meshgrid(
                np.arange(left, right, self.step), np.arange(bottom, top, self.step)
            ),
            -1,
        ).reshape(-1, 2)
        shp.prepare(belt)
        boxes = shp.box(*xy.T, *(xy + self.step).T)
        cells = shp.intersection(boxes[shp.intersects(belt, boxes)], belt)
        cells = cells[shp.area(cells) > 1e-10]
        pts = shp.centroid(cells)
        outside = ~shp.covers(cells, pts)
        pts[outside] = shp.point_on_surface(cells[outside])
        self.xy = shp.get_coordinates(pts)
        self.known = m.has_terrain(self.xy)
        self.weights = shp.area(cells) * self.known
        self.origins = [np.c_[self.xy, m.sample(*self.xy.T) + 0.0015]]
        near = (
            m.road_tree.query_ball_point(self.xy, 1, return_length=True)
            if m.road_tree is not None
            else np.zeros(len(cells))
        )
        self.dense = np.minimum(1, np.log1p(near) / 6)
        self.distances = m.edge_distance(m.candidates)
        self.radius, self.adjustment = bounds(m, self.distances)
        self.m = m
        self.out = np.zeros((len(m.candidates), len(cells)), dtype="u1")
        self.report = {
            "width": WIDTH,
            "setback": round(m.setback, 5),
            "rejected": int((self.distances < m.setback).sum()),
            "step": round(self.step, 4),
            "evaluated": round(float(self.weights.sum()), 5),
            "unknown": round(float(belt.area - self.weights.sum()), 5),
            "points": m.ll(self.xy).round(7).tolist(),
            "rings": [
                m.ll(np.array(r.coords)).round(8).tolist()
                for r in [outer.exterior, *outer.interiors]
            ],
            "before": [0] * 7,
            "after": [0] * 7,
            "moved": 0,
            "removed": 0,
        }

    def reception(self, stations, kind="fixed"):
        values = self.m.paths(
            stations, kind, fine=True, origins=self.origins, density=self.dense
        )
        return mask(values) * self.known

    def union(self, chosen):
        return np.bitwise_or.reduce(self.out[chosen], axis=0, initial=0)

    def constrain(self, matrix, start=0):
        """Set receiver thresholds before the optimizer sees any coverage."""
        matrix -= self.adjustment[start:, None, :, None]
        matrix[
            (self.m.mast[start:] == 10) | (self.distances[start:] < self.m.setback)
        ] = -300
        # A coarse cell can represent more area than the entire admissible
        # disc. Reject the weakest ties by raising the same threshold at all
        # probes. This keeps every displayed equivalent circle conservative.
        m = self.m
        weights = np.broadcast_to(
            m.weights * m.area / matrix.shape[1], (matrix.shape[1], len(m.p))
        ).ravel()
        for i, levels in enumerate(matrix, start):
            best = levels.max(1).ravel()
            ok = np.flatnonzero(best >= 0)
            area = np.pi * self.radius[i] ** 2
            if weights[ok].sum() <= area:
                continue
            ix = ok[np.argsort(-best[ok], kind="stable")]
            q = min(
                len(ix) - 1, np.searchsorted(np.cumsum(weights[ix]), area, side="right")
            )
            extra = (np.floor(best[ix[q]] * 10) + 1) / 10
            self.adjustment[i] += extra
            levels -= extra

    def compact(self, matrix, targets, start):
        """Trim excess long-range reception at new coarse-grid sites.

        Keep at least the existing 3 dB reserve at the weakest probe of the
        target cells. Apply the threshold to every path, including the audit.
        """
        if not len(targets) or matrix.shape[1] == 1:
            return
        full = matrix.min((1, 2))
        for count in (1, 4):
            ids = np.flatnonzero(targets == count)
            if not len(ids) or count >= len(self.m.p):
                continue
            batch = matrix[ids]
            best = np.argsort(-full[ids], axis=1)[:, :count]
            levels = np.take_along_axis(batch, best[:, None, None, :], axis=3)
            room = levels.min((1, 3)) - 3
            flat = batch.transpose(0, 2, 1, 3).reshape(len(ids), 4, -1)
            k = matrix.shape[1] * count
            excess = -np.partition(-flat, k, axis=2)[:, :, k]
            rise = np.maximum(
                0, np.minimum(np.floor(10 * room), np.floor(10 * excess) + 1) / 10
            )
            self.adjustment[start + ids] += rise
            matrix[ids] -= rise[:, None, :, None]

    def audit(self, matrix, chosen, initial):
        """Recalculate actual exterior masks at the configured thresholds."""
        m = self.m
        raw = np.zeros(len(self.xy), dtype="u1")
        baseline = np.zeros(matrix.shape[1:], dtype=bool)
        for start in range(0, len(chosen), 64):
            ids = chosen[start : start + 64]
            path = m.paths(
                m.candidates[ids], fine=True, origins=self.origins, density=self.dense
            )
            raw |= np.bitwise_or.reduce(mask(path) * self.known, axis=0)
            self.out[ids] = mask(path - self.adjustment[ids, :, None]) * self.known
            baseline |= (matrix[ids] + self.adjustment[ids, None, :, None] >= 0).any(0)
        if self.out[chosen].any():
            raise ValueError("地面站通过边界外测点接收校验失败。")
        self.report.update(
            strict=True,
            before=areas(raw, self.weights),
            after=areas(self.union(chosen), self.weights),
            insideBefore=round(float(baseline.all((0, 1)) @ m.weights) * 100, 5),
            nearest=round(float(self.distances[chosen].min()), 5) if chosen else None,
            moved=len(set(chosen) - set(initial)),
            removed=len(set(initial) - set(chosen)),
            sectors=0,
        )


def mercator(m, xy):
    lon, lat = np.deg2rad(m.ll(xy)).T
    # Canvas draws each radius via a longitude offset of r/(111.32 cos φ).
    return np.rad2deg(np.column_stack([lon, np.arcsinh(np.tan(lat))])) * 111.32


def disc_pairs(m, radii):
    """Penetration depth divided by the smaller radius, in both planes."""
    valid = np.flatnonzero(radii > 0)
    xy = m.candidates[valid, :2]
    i, j = np.triu_indices(len(valid), 1)

    def depth(coords, r):
        return (r[i] + r[j] - pdist(coords)) / np.minimum(r[i], r[j])

    r = radii[valid]
    display = r / np.cos(np.deg2rad(m.ll(xy)[:, 1]))
    overlap = np.maximum(depth(xy, r), depth(mercator(m, xy), display))
    return np.column_stack((valid[i], valid[j])), overlap


def disc_conflicts(m, radii):
    pairs, overlap = disc_pairs(m, radii)
    return pairs[overlap > MAX_OVERLAP + 1e-10]


def bounds(m, distances):
    """Inscribed disc in both the planning plane and the map projection.

    An exterior reference emitter cannot meet the configured reception
    threshold even in free space. Terrain and clutter only reduce its level.
    """

    sites = m.candidates[:, :2]
    edge = shp.LineString(mercator(m, np.asarray(m.poly.exterior.coords)))
    display = shp.distance(shp.points(mercator(m, sites)), edge)
    display *= np.cos(np.deg2rad(m.ll(sites)[:, 1]))
    radius = np.maximum(0.001, np.minimum(distances, display) - 0.002)
    eq = EQUIPMENT["fixed"]
    tx = np.array([p["tx"] for p in PROFILES])
    upper = tx + eq["gain"] - eq["feed"] - fspl(F, radius[:, None])
    extra = np.maximum(0, np.ceil((upper - threshold("fixed") + 0.001) * 10) / 10)
    return radius, extra
