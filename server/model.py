"""Regional sampling and terrestrial / air-ground radio budgets."""

import math

import numpy as np
import shapely as shp
from scipy.ndimage import map_coordinates, maximum_filter, minimum_filter
from scipy.spatial import cKDTree

from . import geo
from .physics import (
    EQUIPMENT,
    PROFILES,
    F,
    clearances,
    levels,
    medium,
    point_coords,
    threshold,
)


class Region:
    def __init__(self, ring):
        poly = shp.Polygon(ring)
        if not poly.is_valid or not poly.area:
            raise ValueError("边界有交叉或面积为零，请重新圈画。")
        self.center = np.array(poly.centroid.coords[0])
        self.scale = np.array([111.32 * np.cos(np.deg2rad(self.center[1])), 111.132])
        self.poly = shp.Polygon(self.xy(np.array(ring)))
        self.area = self.poly.area
        # Area/perimeter adapts to narrow polygons. This planning preference is
        # measured against the actual perimeter, including re-entrant corners.
        self.setback = min(1.8, 0.6 * self.area / self.poly.length)
        if self.area < 0.005:
            raise ValueError("区域太小，请至少圈画 5000 平方米。")
        if (
            self.area > 50000
            or max(np.ptp(np.array(self.poly.exterior.coords), axis=0)) > 400
        ):
            raise ValueError(
                "本机按区县和城市优化，单次请控制在 5 万平方公里、跨度 400 公里以内。可分区测算。"
            )
        x0, y0, x1, y1 = self.poly.bounds
        l, b, r, t = poly.bounds
        if not (72 <= l < r <= 136 and 2 <= b < t <= 55):
            raise ValueError("选区超出全国离线地形数据范围。")
        self.hstep = max(0.09, (x1 - x0 + 8) / 1400, (y1 - y0 + 8) / 1400)
        self.offset = np.array([x0 - 4, y0 - 4])
        self.missing = set()
        gx = np.arange(x0 - 4, x1 + 4 + self.hstep, self.hstep)
        gy = np.arange(y0 - 4, y1 + 4 + self.hstep, self.hstep)
        self.dem = (
            geo.terrain(
                gx[None, :] / self.scale[0] + self.center[0],
                gy[:, None] / self.scale[1] + self.center[1],
                self.missing,
            )
            / 1000.0
        )
        self.step = max(
            0.1,
            min(0.5, math.sqrt(self.area / 850)),
            math.sqrt(max(self.area, (x1 - x0) * (y1 - y0) / 3) / 1150),
        )
        self.step = math.ceil(self.step * 100) / 100
        xx, yy = np.meshgrid(np.arange(x0, x1, self.step), np.arange(y0, y1, self.step))
        self.x0 = x0
        self.y0 = y0
        self.gridshape = xx.shape
        cells = shp.intersection(
            shp.box(xx, yy, xx + self.step, yy + self.step), self.poly
        )
        areas = shp.area(cells)
        keep = areas > 1e-10
        self.ids = np.flatnonzero(keep)
        self.cells = cells[keep]
        self.weights = areas[keep] / self.area
        centers = shp.centroid(self.cells)
        outside = ~shp.covers(self.poly, centers)
        centers[outside] = shp.point_on_surface(self.cells[outside])
        self.p = shp.get_coordinates(centers)
        self.lonlat = self.ll(self.p)
        self.z = self.sample(*self.p.T)
        # Sample difficult cells more finely for site selection without assuming
        # that all receivers in the polygon stand at its average elevation.
        grad = np.hypot(*np.gradient(self.dem, self.hstep))
        self.refined = 0
        if 0.1 < self.step <= 1:
            edge = self.weights * self.area < self.step**2 * 0.999
            rough = self.sample(*self.p.T, field=grad) > 0.10
            idx = np.flatnonzero(edge | rough)
            if len(idx):
                xy = np.arange(0.05, self.step, 0.1)
                offsets = np.stack(np.meshgrid(xy, xy), -1).reshape(-1, 2)
                tiles = np.c_[xx[keep], yy[keep]][idx, None, :] + offsets[None, :, :]
                inside = shp.contains_xy(self.poly, tiles[:, :, 0], tiles[:, :, 1])
                heights = self.sample(tiles[:, :, 0], tiles[:, :, 1])
                self.refined = int(inside.sum())
                # Representative terminal in the lower quartile of local relief.
                valid = inside.any(1)
                ranked = np.argsort(np.where(inside, heights, np.inf), axis=1)
                point = ranked[np.arange(len(idx)), inside.sum(1) // 4]
                self.p[idx[valid]] = tiles[valid, point[valid]]
                self.lonlat = self.ll(self.p)
                self.z = self.sample(*self.p.T)
        self.origin = np.c_[self.p, self.z + 0.0015]
        self.probe_origins = [self.origin]
        if self.step > 1:
            corners = np.c_[xx[keep], yy[keep]]
            for dx, dy in ((0.22, 0.22), (0.78, 0.22), (0.22, 0.78), (0.78, 0.78)):
                xy = corners + self.step * np.array([dx, dy])
                inside = shp.contains_xy(self.poly, xy[:, 0], xy[:, 1])
                xy[~inside] = self.p[~inside]
                self.probe_origins.append(np.c_[xy, self.sample(*xy.T) + 0.0015])
        self.unit = point_coords(*self.lonlat.T)
        # Determine candidate accessibility using road vertices plus midpoints.
        roads = []
        road_samples = []
        water = []
        pad_x, pad_y = 5 / self.scale
        self.road_tree = None
        for kind, a in geo.lines(l - pad_x, b - pad_y, r + pad_x, t + pad_y, 13):
            local = self.xy(a)
            if kind < 2:
                area = geo.water_outline(kind, local)
                if area is not None:
                    water.append(area)
            elif kind >= 7:
                roads.append(shp.LineString(local))
                road_samples.extend((local, (local[:-1] + local[1:]) / 2))
        points = shp.points(self.p)
        self.roads = shp.STRtree(roads)
        if roads:
            matches, distances = self.roads.query_nearest(
                points, return_distance=True, all_matches=False
            )
            rd = np.full(len(points), np.inf)
            rd[matches[0]] = distances
            road_samples = np.concatenate(road_samples)
            tree = self.road_tree = cKDTree(road_samples)
            near = tree.query_ball_point(self.p, 1, return_length=True)
        else:
            rd = np.full(len(points), np.inf)
            near = np.zeros(len(points))
        self.dense = np.minimum(1, np.log1p(near) / 6)
        self.water = shp.STRtree(water)
        self.wet = self.over_water(self.p)
        known = self.has_terrain(self.p)
        self.slope = self.sample(*self.p.T, field=grad)
        self.shore = self.near_water(self.p) & ~self.wet
        self.grad = grad
        window = 2 * max(1, int(0.5 / self.hstep)) + 1
        summit = maximum_filter(self.dem, size=window)
        relief = summit - minimum_filter(self.dem, size=window)
        self.relief_field = relief
        self.relief = self.sample(*self.p.T, field=relief)
        self.access = rd
        land = ~self.wet & ~self.shore & known
        self.buildable = land & self.accessible(rd, self.slope, self.relief)
        self.launchable = land & self.pad_limits(rd, self.slope, self.relief, self.z)
        self.pad_xy, self.pad_access, self.pad_relief = self.p, rd, self.relief
        self.pad_ids = np.flatnonzero(self.launchable)
        self.siting = np.select(
            [self.wet, ~known, self.shore, self.buildable], [0, 3, 4, 1], default=2
        )
        self.site_pool(road_samples, grad, summit)

    @staticmethod
    def pad_limits(rd, slope, relief, height):
        return (
            (slope <= 0.08)
            & (relief <= 0.045)
            & (rd <= 0.40)
            & (rd >= 0.012)
            & (height < 3.5)
        )

    @staticmethod
    def accessible(rd, slope, relief):
        road_limit = np.select(
            [relief >= 0.16, relief >= 0.08], [0.20, 0.35], default=1.2
        )
        return (
            (slope <= np.where(relief >= 0.16, 0.12, 0.20))
            & (rd <= road_limit)
            & (rd >= 0.012)
            & (relief < 0.32)
        )

    def site_pool(self, roads, grad, summit):
        """Screen terrain and road samples independently of the terminal grid."""
        spacing = max(0.08, min(0.65, self.step * 0.45))
        road = np.empty((0, 2))
        if len(roads):
            # There can be millions of road vertices. Thin *before* geometric tests.
            road = roads[:: max(1, len(roads) // 100000)]
            road = road[shp.contains_xy(self.poly, *road.T)]
            _, ix = np.unique(np.floor(road / spacing), axis=0, return_index=True)
            road = road[ix]
        road = road[self.has_terrain(road) & ~self.near_water(road)]
        # A road vertex is only a starting point. Offset into adjacent land
        # and remeasure actual distance to every road, including intersections.
        shift = np.array([0.038, 0.033])
        xy = np.vstack((road + shift, road - shift, self.p[self.buildable] + shift))
        xy = xy[shp.contains_xy(self.poly, *xy.T)]
        xy = xy[self.has_terrain(xy) & ~self.near_water(xy)]
        matches, distances = self.roads.query_nearest(
            shp.points(xy), return_distance=True, all_matches=False
        )
        rd = np.full(len(xy), np.inf)
        rd[matches[0]] = distances
        slope = self.sample(*xy.T, field=grad)
        relief = self.sample(*xy.T, field=self.relief_field)
        ok = self.accessible(rd, slope, relief)
        xy, rd, slope, relief = xy[ok], rd[ok], slope[ok], relief[ok]
        z = self.sample(*xy.T)
        # On coarse grids the gap between neighbouring cell centres can
        # exceed the transit budget. Also test the screened road-side sites
        # before thinning the mast pool. Keep the grid indices unchanged.
        if self.step > 1:
            pads = self.pad_limits(rd, slope, relief, z)
            self.pad_xy = np.vstack((self.p, xy[pads]))
            self.pad_access = np.r_[self.access, rd[pads]]
            self.pad_relief = np.r_[self.relief, relief[pads]]
            self.pad_ids = np.r_[self.pad_ids, np.arange(len(self.p), len(self.pad_xy))]
        prominence = z - self.sample(*xy.T, field=summit)
        quality = (
            np.exp(-rd / 0.45)
            + 1.2 * np.exp(prominence / 0.035)
            - 1.8 * slope
            - np.minimum(relief / 0.2, 1)
        )
        # One terrain-ranked alternative per neighbourhood. Dense alternatives
        # remain available near roads and valleys even inside a large grid cell.
        size = max(0.12, np.sqrt(self.area / 2400))
        order = np.argsort(-quality, kind="stable")
        _, first = np.unique(np.floor(xy[order] / size), axis=0, return_index=True)
        ix = order[first]
        xy, quality = xy[ix], quality[ix]
        count = min(len(xy), min(1500, int(60 + 2 * self.area**0.7)))
        chosen = []
        dist = np.full(len(xy), np.inf)
        score = quality.copy()
        for _ in range(count):
            i = int(np.argmax(score))
            chosen.append(i)
            dist = np.minimum(dist, np.hypot(*(xy - xy[i]).T))
            score = (2.2 + quality) * np.sqrt(dist)
        ids = ix[np.asarray(chosen, dtype=int)]
        self.backbone = min(
            count, max(8, int(10 + self.area / 65)), max(1, int(np.ceil(count * 0.45)))
        )
        config = EQUIPMENT["fixed"]
        self.mast = np.where(
            np.arange(count) < self.backbone, config["height"], config["infillHeight"]
        )
        self.site_access, self.site_slope, self.site_relief = (
            rd[ids],
            slope[ids],
            relief[ids],
        )
        self.site_z = z[ids]
        self.candidates = np.c_[xy[chosen], self.site_z + self.mast / 1000]
        self.repair_count = 0
        self.trails = {}

    @property
    def station_cost(self):
        return np.select(
            [self.mast == 10, self.mast == EQUIPMENT["fixed"]["height"]],
            [500, 150],
            default=100,
        ) + np.rint(
            75 * np.minimum(self.site_access / 1.2, 1)
            + 85 * np.minimum(self.site_slope / 0.30, 1)
            + 65 * np.minimum(self.site_relief / 0.12, 1)
        ).astype(int)

    def fill_gaps(self, margins, refine=False):
        """Look for nearby, accessible terrain around uncovered probes.

        This only creates alternatives. A full path evaluation is still required.
        """
        if not self.backbone:
            return
        gaps = margins < 0
        # Prioritize cells where a small number of missing links prevent service.
        probe, cell = np.nonzero(gaps.any(1))
        if not len(cell):
            return
        priority = self.weights[cell] / gaps.sum((0, 1))[cell]
        order = np.argsort(-priority, kind="stable")[: 32 if refine else 1800]
        probe, cell = probe[order], cell[order]
        center = np.stack(self.probe_origins)[probe, cell, :2]
        scale = min(1.0, max(0.14, self.step * 0.32))
        angles = np.arange(12) * np.pi / 6
        if refine:
            # Check more bearings and ranges for individual remaining shadows.
            angles = (np.arange(72) + 0.5) * np.pi / 36
        radii = (
            (0.09, 0.17, 0.26, 0.32, 0.38, 0.44, 0.54, 0.75, 1.05, 1.45, 1.9, 2.5)
            if refine
            else scale * np.array([0.65, 1.5, 3.25])
        )
        offsets = np.vstack([r * np.c_[np.cos(angles), np.sin(angles)] for r in radii])
        trial = (center[:, None, :] + offsets).reshape(-1, 2)
        inside = shp.contains_xy(self.poly, *trial.T)
        trial = trial[inside]
        owner = np.repeat(np.arange(len(cell)), len(offsets))[inside]
        if not len(trial):
            return
        terrain = self.sample(*trial.T)
        slope = self.sample(*trial.T, field=self.grad)
        relief = self.sample(*trial.T, field=self.relief_field)
        indices, distance = self.roads.query_nearest(
            shp.points(trial), return_distance=True, all_matches=False
        )
        rd = np.full(len(trial), np.inf)
        rd[indices[0]] = distance
        sep = cKDTree(self.candidates[:, :2]).query(trial)[0]
        good = (
            self.accessible(rd, slope, relief)
            & self.has_terrain(trial)
            & ~self.near_water(trial)
            & (sep >= (0.065 if refine else 0.55 * scale))
        )
        # A lightweight, low mast is only considered after the conventional
        # search fails. Verify a short, dry access corridor back to a mapped road.
        remote = np.zeros(len(trial), bool)
        approaches = {}
        if refine:
            mask = (
                (relief >= 0.08)
                & (relief < 0.25)
                & (slope <= 0.10)
                & (rd <= 1.0)
                & (rd > 0.20)
                & ~good
                & (sep >= 0.09)
                & self.has_terrain(trial)
                & ~self.near_water(trial)
            )
            sel = np.flatnonzero(mask)
            if len(sel):
                nearest = self.roads.nearest(shp.points(trial[sel]))
                line = shp.shortest_line(
                    shp.points(trial[sel]), self.roads.geometries[nearest]
                )
                ends = shp.get_coordinates(shp.get_point(line, 1))
                route = np.linspace(trial[sel], ends, 26, axis=1)
                ground = self.sample(*route.transpose(2, 0, 1))
                accept = (
                    (np.abs(np.diff(ground, axis=1)).max(1) * 25 <= 0.30 * rd[sel])
                    & (np.abs(np.diff(ground, axis=1)).sum(1) <= 0.16)
                    & shp.covers(self.poly, line)
                )
                accept[
                    self.water.query(line, predicate="dwithin", distance=0.05)[0]
                ] = False
                segment = route[accept].reshape(-1, 2)
                dry = (
                    (self.has_terrain(segment) & ~self.near_water(segment))
                    .reshape(-1, 26)
                    .all(1)
                )
                for idx, end in zip(sel[accept][dry], ends[accept][dry]):
                    remote[idx] = True
                    approaches[idx] = end
                good |= remote
        if not good.any():
            return
        # Balance local prominence, proximity to the gap, access, and relief.
        score = (
            (terrain - self.z[cell[owner]]) / 0.06
            - rd
            - 3 * slope
            - 3 * relief
            - 0.4 * np.linalg.norm(trial - center[owner], axis=1) / scale
        )
        choices = np.full((len(cell), len(offsets)), -np.inf)
        choices.ravel()[inside] = np.where(good, score, -np.inf)
        ranked = np.argsort(-choices, axis=1, kind="stable")[:, : (96 if refine else 5)]
        ranked = (ranked + np.arange(len(cell))[:, None] * len(offsets)).T.ravel()
        ranked = ranked[np.isfinite(choices.ravel()[ranked])]
        trial_ids = (np.cumsum(inside) - 1)[ranked]
        _, unique = np.unique(
            np.floor(trial[trial_ids] / (0.090 if refine else scale)),
            axis=0,
            return_index=True,
        )
        take = trial_ids[np.sort(unique)[: (128 if refine else 384)]]
        mast = np.where(remote[take], 10, EQUIPMENT["fixed"]["infillHeight"])
        for j, idx in enumerate(take):
            if remote[idx]:
                self.trails[j + len(self.candidates)] = (
                    self.ll(approaches[idx]).round(7).tolist()
                )
        self.candidates = np.vstack(
            (self.candidates, np.c_[trial[take], terrain[take] + mast / 1000])
        )
        self.mast = np.r_[self.mast, mast]
        self.site_z = np.r_[self.site_z, terrain[take]]
        self.site_access = np.r_[self.site_access, rd[take]]
        self.site_slope = np.r_[self.site_slope, slope[take]]
        self.site_relief = np.r_[self.site_relief, relief[take]]
        self.repair_count += len(take)

    def shared_candidates(self, matrix, chosen):
        """Look for single accessible masts near the obligations of two sites."""
        if len(chosen) < 2:
            return
        ok = matrix[chosen] >= 0
        sole = ok & (ok.sum(0) == 1)
        # Weight by the probes served by only one of the initial sites.
        weight = sole.sum(2) * self.weights[None, None, :]
        ids = np.flatnonzero(weight.sum((1, 2)) > 0)
        if len(ids) < 2:
            return
        origins = np.stack(self.probe_origins)[:, :, :2]
        centers = (
            np.einsum("npi,pid->nd", weight[ids], origins)
            / weight[ids].sum((1, 2))[:, None]
        )
        _, index = cKDTree(centers).query(centers, k=min(4, len(ids)))
        pairs = np.column_stack(
            (np.repeat(np.arange(len(ids)), index.shape[1] - 1), index[:, 1:].ravel())
        )
        pairs = np.unique(np.sort(pairs, axis=1), axis=0)
        pairs = pairs[pairs[:, 0] != pairs[:, 1]]
        if not len(pairs):
            return
        left, right = centers[pairs[:, 0]], centers[pairs[:, 1]]
        sep = np.linalg.norm(left - right, axis=1)
        order = np.argsort(sep, kind="stable")[:320]
        mid = (left[order] + right[order]) / 2
        angle = np.arange(12) * np.pi / 6
        offsets = np.vstack(
            [np.zeros((1, 2))]
            + [r * np.c_[np.cos(angle), np.sin(angle)] for r in (0.12, 0.28, 0.55)]
        )
        trial = (mid[:, None] + offsets).reshape(-1, 2)
        slopes = self.sample(*trial.T, field=self.grad)
        relief = self.sample(*trial.T, field=self.relief_field)
        idx, distances = self.roads.query_nearest(
            shp.points(trial), return_distance=True, all_matches=False
        )
        rd = np.full(len(trial), np.inf)
        rd[idx[0]] = distances
        good = (
            self.accessible(rd, slopes, relief)
            & self.has_terrain(trial)
            & ~self.near_water(trial)
            & shp.contains_xy(self.poly, *trial.T)
            & (self.edge_distance(trial) >= self.setback)
            & (cKDTree(self.candidates[:, :2]).query(trial)[0] >= 0.09)
        )
        if not good.any():
            return
        score = (
            np.tile(np.linalg.norm(offsets, axis=1), len(mid))
            + rd
            + slopes * 2
            + relief * 2
        )
        score[~good] = np.inf
        best = np.argsort(score.reshape(len(mid), -1), axis=1, kind="stable")[:, :2]
        select = (best + np.arange(len(mid))[:, None] * len(offsets)).T.ravel()
        select = select[good[select]]
        _, first = np.unique(np.floor(trial[select] / 0.12), axis=0, return_index=True)
        take = select[np.sort(first)[: min(320, 2 * len(chosen))]]
        h = EQUIPMENT["fixed"]["infillHeight"]
        z = self.sample(*trial[take].T)
        self.candidates = np.vstack([self.candidates, np.c_[trial[take], z + h / 1000]])
        self.mast = np.r_[self.mast, np.full(len(take), h)]
        self.site_z = np.r_[self.site_z, z]
        self.site_access = np.r_[self.site_access, rd[take]]
        self.site_slope = np.r_[self.site_slope, slopes[take]]
        self.site_relief = np.r_[self.site_relief, relief[take]]

    def coverage_candidates(self):
        """Check road-accessible positions near demand, including grid junctions.

        On coarse grids one cell spans several km. Test both a local mast
        and a mast serving a block of four cells, still on real terrain.
        """
        coarse = self.step > 1
        centers = self.p
        if coarse:
            centers = np.vstack((centers, centers + self.step / 2))
        else:
            spacing = max(0.20, self.step * 1.5)
            _, ix = np.unique(np.floor(centers / spacing), axis=0, return_index=True)
            centers = centers[ix]
        angle = np.arange(6) * np.pi / 3
        reach = min(0.15, self.step * 0.55)
        offsets = np.vstack(([0, 0], reach * np.c_[np.cos(angle), np.sin(angle)]))
        trial = (centers[:, None] + offsets).reshape(-1, 2)
        idx, distances = self.roads.query_nearest(
            shp.points(trial), return_distance=True, all_matches=False
        )
        road = np.full(len(trial), np.inf)
        road[idx[0]] = distances
        slope = self.sample(*trial.T, field=self.grad)
        relief = self.sample(*trial.T, field=self.relief_field)
        ok = (
            shp.contains_xy(self.poly, *trial.T)
            & (self.edge_distance(trial) >= self.setback)
            & self.has_terrain(trial)
            & ~self.near_water(trial)
            & self.accessible(road, slope, relief)
        )
        if not coarse and len(self.candidates):
            ok &= cKDTree(self.candidates[:, :2]).query(trial)[0] >= 0.10
        group, ix = np.unique(np.flatnonzero(ok) // len(offsets), return_index=True)
        take = np.flatnonzero(ok)[ix]
        sites = trial[take]
        z = self.sample(*sites.T)
        h = EQUIPMENT["fixed"]["infillHeight"]
        self.candidates = np.vstack((self.candidates, np.c_[sites, z + h / 1000]))
        self.mast = np.r_[self.mast, np.full(len(take), h)]
        self.site_access = np.r_[self.site_access, road[take]]
        self.site_slope = np.r_[self.site_slope, slope[take]]
        self.site_relief = np.r_[self.site_relief, relief[take]]
        self.site_z = np.r_[self.site_z, z]
        return np.where(group < len(self.p), 1, 4)

    def edge_distance(self, points):
        return shp.distance(shp.points(points[:, :2]), self.poly.boundary)

    def has_terrain(self, points):
        tiles = np.floor(self.ll(points)).astype(int)
        return np.array(
            [f"{x}_{y}.tif" not in self.missing for x, y in tiles], dtype=bool
        )

    def over_water(self, points):
        wet = ~geo.land(*self.ll(points).T)
        wet[self.water.query(shp.points(points), predicate="intersects")[0]] = True
        return wet

    def near_water(self, points):
        # Include the bank setback both around vector water and at mask edges.
        wet = self.over_water(points)
        if len(points):
            wet[
                self.water.query(
                    shp.points(points), predicate="dwithin", distance=0.050
                )[0]
            ] = True
            xy = self.ll(points)
            for dx, dy in [
                (1, 0),
                (-1, 0),
                (0, 1),
                (0, -1),
                (0.71, 0.71),
                (-0.71, 0.71),
                (0.71, -0.71),
                (-0.71, -0.71),
            ]:
                wet |= ~geo.land(*(xy + np.array([dx, dy]) * 0.050 / self.scale).T)
        return wet

    def ll(self, p):
        return p / self.scale + self.center

    def xy(self, p):
        return (p - self.center) * self.scale

    def sample(self, x, y, field=None):
        return map_coordinates(
            self.dem if field is None else field,
            [(y - self.offset[1]) / self.hstep, (x - self.offset[0]) / self.hstep],
            order=1,
            mode="nearest",
        )

    def paths(
        self,
        stations,
        kind="fixed",
        fine=False,
        split=False,
        *,
        origins=None,
        density=None,
    ):
        """Four independent RF collection margins for each probe and receiver."""
        if origins is None:
            origins, density = self.probe_origins, self.dense
        eq = EQUIPMENT[kind]
        limit = threshold(kind)
        values = np.full(
            (len(stations), len(origins), len(PROFILES), len(origins[0])),
            -300,
            dtype="f4",
        )
        if not len(stations):
            return values if split else values.min(1)
        for q, origin in enumerate(origins):
            d, _, el, v = clearances(self, origin, stations, fine)
            clutter = (
                (2 + 10 * density)
                * np.minimum(d / 0.35, 1)
                * np.clip(1 - np.maximum(el, 0) / 80, 0.25, 1)
            )
            for k in range(4):
                loss = medium(F[k], d, v, clutter)
                receive = levels(0, eq["gain"][k], loss, eq["feed"])
                values[:, q, k] = receive + PROFILES[k]["tx"] - limit[k]
        return values if split else values.min(1)
