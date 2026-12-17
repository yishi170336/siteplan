"""Candidate search, resource optimization and seven-day sampled coverage."""

import base64

import numpy as np
import shapely as shp
from ortools.sat.python import cp_model
from scipy.sparse import csr_matrix

from .boundary import MAX_OVERLAP, Fringe, areas, disc_conflicts, disc_pairs, mask
from .model import Region
from .network import flight_links, select, select_orbits
from .operations import (
    DAYS,
    DT,
    PHASES,
    SECONDS,
    TICKS,
    weekly_stats,
)
from .physics import (
    EQUIPMENT,
    PROFILES,
    WINDOWS,
    R,
    orbit,
    point_coords,
    sat_budget,
    satellite_swath,
    threshold,
    to_ll,
)
from .utilization import ground_duties, practical_selection

TIME = np.arange(TICKS) * DT


def roundlist(a, n=5):
    return np.asarray(a, dtype=float).round(n).tolist()


def encode(a):
    return base64.b64encode(np.ascontiguousarray(a, dtype="u1").tobytes()).decode(
        "ascii"
    )


def bits(mask):
    return np.packbits(mask, axis=-2, bitorder="little").squeeze(axis=-2)


def progress(*args):
    pass


def fit_terrestrial(incidence, ng, weights, costs=None):
    """Cover feasible links and minimize the terrain-adjusted deployment cost."""
    n = len(incidence)
    if not n:
        return [], True
    req = incidence.transpose(1, 2, 0).reshape(-1, n)
    target = np.tile(weights, incidence.shape[1])
    model = cp_model.CpModel()
    active = [model.new_bool_var(f"a{i}") for i in range(n)]
    if costs is None:
        costs = [1] * ng + [4] * (n - ng)
    if ng:
        model.add(sum(active[:ng]) >= 1)
    model.minimize(sum(c * x for c, x in zip(costs, active)))
    packed = np.unique(np.packbits(req[req.any(1)], axis=1), axis=0)
    full = np.unpackbits(packed, axis=1)[:, :n].astype(bool)
    # Greedy feasible warm start and a safe fallback when branch and bound times out.
    remaining = req.any(1)
    chosen = []
    scores = (req * target[:, None]).sum(0)
    while remaining.any():
        j = int(np.argmax(scores / costs))
        if not np.any(remaining & req[:, j]):
            j = int(np.flatnonzero(req[remaining][0])[0])
        chosen.append(j)
        removed = remaining & req[:, j]
        scores -= (req[removed] * target[removed, None]).sum(0)
        scores[j] = -1
        remaining &= ~req[:, j]
    if ng and not any(j < ng for j in chosen):
        chosen.append(int(req[:, :ng].sum(0).argmax()))
    for i, x in enumerate(active):
        model.add_hint(x, int(i in chosen))
    for row in full:
        model.add_bool_or([active[i] for i in np.flatnonzero(row)])
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 1.3
    solver.parameters.num_workers = 1
    status = solver.solve(model)
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        chosen = [i for i in range(n) if solver.value(active[i])]
    return sorted(chosen), status == cp_model.OPTIMAL


def associated(margins):
    """Each capture window must be available at every probe in a cell."""
    return (margins >= 0).all(0)


def choose_deployment(incidence, ng, weights, costs):
    """Keep each feasible monitoring window, including single-band evidence."""
    if incidence.ndim == 3:
        incidence = incidence[:, None]
    n, probes, _links, cells = incidence.shape
    if not n:
        return [], False, False
    possible = incidence.any(0).all(0)
    full = bool(possible.all())
    if full and n <= 250 and probes == 1:
        chosen, exact = fit_terrestrial(incidence[:, 0], ng, weights, costs)
        return chosen, exact, True

    owners = np.broadcast_to(
        np.arange(possible.size).reshape(possible.shape), (probes, *possible.shape)
    ).ravel()
    valid = possible.ravel()[owners]
    owner = owners[valid]
    rows = csr_matrix(incidence.reshape(n, -1)[:, valid])
    columns = rows.T.tocsr()
    joint = possible.all(0)
    must = possible
    attainable = possible @ weights
    goals = attainable
    counts = np.zeros(len(owner), dtype=np.int32)
    weight = weights[owner % cells].copy()
    # Favour multi-profile service over isolated single-band gains.
    weight *= np.where(joint[owner % cells], 2, 1)
    costs = np.asarray(costs)
    scores = rows @ weight
    chosen = []
    done = np.zeros(len(possible), bool)
    while len(chosen) < n:
        score = scores / costs
        if not chosen and ng:
            score[ng:] = -1
        best = int(np.argmax(score))
        if score[best] <= 1.0e-12:
            if not chosen and ng:
                best = int(
                    np.argmax((incidence[:ng].any((1, 2)) @ weights) / costs[:ng])
                )
                chosen.append(best)
            break
        chosen.append(best)
        rid = rows.indices[rows.indptr[best] : rows.indptr[best + 1]]
        new = rid[(counts[rid] == 0) & (weight[rid] > 0)]
        counts[rid] += 1
        incomplete = (
            np.bincount(owner[counts == 0], minlength=possible.size) > 0
        ).reshape(possible.shape)
        covered = possible & ~incomplete
        reached = (covered @ weights >= goals - 1e-10) & ~(incomplete & must).any(1)
        if reached.all():
            break
        if (reached & ~done).any():
            remove = np.flatnonzero((weight > 0) & (reached & ~done)[owner // cells])
            new = np.union1d(new, remove)
            done = reached
        if len(new):
            scores -= columns[new].T @ weight[new]
            weight[new] = 0
        scores[best] = -1
    # Later sites sometimes supersede early ones. Remove redundant equipment.
    ground = sum(j < ng for j in chosen)
    for j in sorted(chosen, key=lambda j: -costs[j]):
        if j < ng and ground <= 1:
            continue
        rid = rows.indices[rows.indptr[j] : rows.indptr[j + 1]]
        counts[rid] -= 1
        missing = (
            np.bincount(owner[counts == 0], minlength=possible.size) > 0
        ).reshape(possible.shape)
        if (missing & must).any() or (
            (possible & ~missing) @ weights < goals - 1e-10
        ).any():
            counts[rid] += 1
        else:
            chosen.remove(j)
            ground -= int(j < ng)
    # Minimize the same cost after greedy pruning. Singleton constraints are
    # mandatory. A requirement containing any such site is already satisfied.
    # The sparse form also handles many probes without a dense SAT model.
    if len(owner):
        sizes = np.diff(columns.indptr)
        forced = columns.indices[columns.indptr[:-1][sizes == 1]]
        fixed = np.zeros(n, bool)
        fixed[forced] = True
        todo = np.flatnonzero(~(columns @ fixed))
        model = cp_model.CpModel()
        use = [model.new_bool_var(str(i)) for i in range(n)]
        if ng:
            model.add_bool_or(use[:ng])
        for j in np.flatnonzero(fixed):
            model.add(use[j] == 1)
        if columns[todo].nnz <= 600_000:
            unique = set()
            for r in todo:
                ids = columns.indices[columns.indptr[r] : columns.indptr[r + 1]]
                key = ids.tobytes()
                if key not in unique:
                    unique.add(key)
                    model.add_bool_or([use[i] for i in ids])
            model.minimize(sum(int(cost) * x for cost, x in zip(costs, use)))
            seed = set(chosen)
            for i, x in enumerate(use):
                model.add_hint(x, int(i in seed))
            solver = cp_model.CpSolver()
            solver.parameters.max_time_in_seconds = 1.5
            solver.parameters.num_workers = 1
            status = solver.solve(model)
            if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                picked = [i for i, x in enumerate(use) if solver.value(x)]
                if costs[picked].sum() <= costs[chosen].sum():
                    return picked, status == cp_model.OPTIMAL, full
    return sorted(chosen), False, full


def fixed_paths(m, report):
    """Evaluate the same detailed profiles during search and verification."""
    n = len(m.candidates)
    values = np.empty((n + 512, len(m.probe_origins), 4, len(m.p)), dtype="f4")
    for j in range(0, n, 64):
        report(18 + int(j / n * 21), "复核地面候选站的地形剖面")
        values[j : min(n, j + 64)] = m.paths(
            m.candidates[j : j + 64], fine=True, split=True
        )
    report(40, "沿未覆盖测点周边搜索可达的补盲位置")
    m.fill_gaps(values[:n].max(0, initial=-300))
    for attempt in range(2):
        end = len(m.candidates)
        for j in range(n, end, 64):
            values[j : min(end, j + 64)] = m.paths(
                m.candidates[j : j + 64], fine=True, split=True
            )
        if attempt or end == 0:
            break
        peak = values[:end].max(0)
        # Dense, localized search only for isolated blind spots.
        if not (peak < 0).any():
            break
        n = end
        m.fill_gaps(peak, refine=True)
    values = values[: len(m.candidates)]
    m.raised = set()
    if len(values):
        report(44, "对临界盲区复核可升高天线的站址")
        peak = values.max(0)
        missing = peak < 0
        if missing.any():
            # Upgrade a short mast only on accessible gentle land, only if it
            # closes an actual missing link and preserves all unique links.
            best = values.argmax(0)
            near = missing & (peak >= -15)
            need = np.bincount(best[near], minlength=len(values))
            eligible = (
                (need > 0)
                & (np.arange(len(values)) >= m.backbone)
                & (m.site_relief < 0.08)
                & (m.site_slope <= 0.12)
                & (m.site_access <= 0.35)
            )
            ids = np.flatnonzero(eligible)
            ids = ids[np.argsort(-need[ids], kind="stable")[:256]]
            count = (values >= 0).sum(0)
            height = EQUIPMENT["fixed"]["height"]
            for start in range(0, len(ids), 64):
                batch = ids[start : start + 64]
                sites = m.candidates[batch].copy()
                sites[:, 2] = m.site_z[batch] + height / 1000
                for j, site, path in zip(
                    batch, sites, m.paths(sites, fine=True, split=True)
                ):
                    improves = (count == 0) & (path >= 0)
                    loses = (count == 1) & (values[j] >= 0) & (path < 0)
                    if improves.any() and not loses.any():
                        count -= values[j] >= 0
                        count += path >= 0
                        values[j] = path
                        m.candidates[j] = site
                        m.mast[j] = height
                        m.raised.add(int(j))
    return values


def ground_lower_bound(matrix, air, joint):
    """Disjoint candidate supports prove a minimum for the attained footprint.

    Relax by granting all stable UAV links and ignoring the intermittent space
    S window. Each selected constraint has a disjoint set of usable ground stations.
    """
    if not joint.any():
        return 0
    required = np.zeros(matrix.shape[1:], dtype=bool)
    required[:, 1:] = joint
    required &= air.max(0, initial=-300) < 0
    covers = matrix[:, required] >= 0
    support = csr_matrix(covers.T)
    taken = np.zeros(len(matrix), bool)
    bound = 0
    for i in np.argsort(np.diff(support.indptr), kind="stable"):
        col = support.indices[support.indptr[i] : support.indptr[i + 1]]
        if col.size and not taken[col].any():
            bound += 1
            taken[col] = True
    return bound


def flight_targets(m, initial, split):
    """Prioritise interior gaps without letting grid order exclude distant ones."""
    best = initial.max(0)
    if not split:
        best = best[None]
    missing = best < 0
    count = missing.any(0).sum(0)
    # Nearby single-window patrols can cooperate in a completely blind cell.
    gaps = np.flatnonzero(count > 0)
    if not len(gaps):
        return np.empty((0, 2))
    from scipy.ndimage import convolve

    grid = np.zeros(m.gridshape)
    grid.flat[m.ids] = count == 0
    around = convolve(grid, np.ones((3, 3)), mode="constant").ravel()[m.ids]
    gaps = gaps[np.argsort(-around[gaps], kind="stable")]
    origins = np.stack(m.probe_origins)[: len(best), :, :2]
    anchors = []
    for j in gaps:
        for k in np.flatnonzero(missing[:, :, j].any(0)):
            probes = origins[missing[:, k, j], j]
            anchors.append(probes.mean(0))
    # Avoid rechecking identical neighbourhoods on the fine planning grid.
    anchors = np.asarray(anchors)
    _, indices = np.unique(np.floor(anchors / 0.35), axis=0, return_index=True)
    anchors = anchors[np.sort(indices)]
    if len(anchors) > 160:
        # Spread the bounded flight search across the whole polygon.
        order = [0]
        dist = np.full(len(anchors), np.inf)
        for _ in range(len(anchors) - 1):
            dist = np.minimum(dist, np.sum((anchors - anchors[order[-1]]) ** 2, axis=1))
            order.append(int(np.argmax(dist)))
            if len(order) >= 480:
                break
        anchors = anchors[order]
    return anchors


def assign_launch_sites(m, gi):
    """One serviceable launch site per fixed installation, at or near the mast."""
    from scipy.spatial import cKDTree

    direct = m.pad_limits(
        m.site_access[gi], m.site_slope[gi], m.site_relief[gi], m.site_z[gi]
    )
    eligible = np.asarray(gi, dtype=int)[direct]
    start = len(m.pad_xy)
    m.pad_xy = np.vstack((m.pad_xy, m.candidates[eligible, :2]))
    m.pad_access = np.r_[m.pad_access, m.site_access[eligible]]
    m.pad_relief = np.r_[m.pad_relief, m.site_relief[eligible]]
    bases = {start + i: int(j) for i, j in enumerate(np.flatnonzero(direct))}
    if len(m.pad_ids):
        tree = cKDTree(m.pad_xy[m.pad_ids])
        for j in np.flatnonzero(~direct):
            site = m.candidates[gi[j], :2]
            ids = tree.query_ball_point(site, 0.4)
            for candidate in sorted(
                ids, key=lambda k: np.linalg.norm(tree.data[k] - site)
            ):
                pad = int(m.pad_ids[candidate])
                if pad in bases:
                    continue
                segment = shp.LineString([site, m.pad_xy[pad]])
                if (
                    not m.poly.covers(segment)
                    or m.water.query(segment, predicate="dwithin", distance=0.05).size
                ):
                    continue
                bases[pad] = int(j)
                break
    m.pad_ids = np.asarray(list(bases), dtype=int)
    return bases


def uav_options(m, initial, split=False, *, phases=False):
    """Test alternative orbits near each unserved group of probes."""
    from scipy.spatial import cKDTree

    empty = np.empty(
        (0, len(m.probe_origins), 4, len(m.p)) if split else (0, 4, len(m.p)),
        dtype="f4",
    )
    if phases:
        empty = np.empty((0, PHASES, *empty.shape[1:]), dtype="f4")
    if not initial.size or not len(m.pad_ids):
        return [], empty
    targets = flight_targets(m, initial, split)
    if not len(targets):
        return [], empty
    angles = np.arange(PHASES) * 2 * np.pi / PHASES
    circle = 0.15 * np.stack((np.cos(angles), np.sin(angles)), 1)
    offsets = np.vstack(
        [np.zeros((1, 2))]
        + [circle[::2] * (delta / 0.15) for delta in (0.35, 0.70, 1.15)]
    )
    starts = (targets[:, None, :] + offsets).reshape(-1, 2)
    tree = cKDTree(m.pad_xy[m.pad_ids])
    distances, indices = tree.query(
        starts + circle[0], k=min(5, len(m.pad_ids)), distance_upper_bound=1.45
    )
    distances = distances.reshape(len(starts), -1)
    indices = indices.reshape(len(starts), -1)
    valid = np.isfinite(distances[:, 0]) & shp.contains_xy(m.poly, *starts.T)
    valid &= m.edge_distance(starts) >= 0.15 + min(0.4, m.setback / 2)
    valid &= m.sample(*starts.T, field=m.relief_field) <= 0.08

    opts = []
    tested = np.zeros(len(targets), dtype=int)
    # Spatial index for nearby alternatives. The 350 m separation between
    # simultaneously assigned tracks is enforced in the joint model.
    bins = {}
    for i in np.flatnonzero(valid.reshape(len(targets), -1).T.ravel()):
        i = (i % len(targets)) * len(offsets) + i // len(targets)
        if len(opts) >= 160:
            break
        group = i // len(offsets)
        if tested[group] >= 4:
            continue
        center = starts[i]
        u, v = np.floor(center / 0.32).astype(int)
        if any(
            np.linalg.norm(center - other) < 0.32
            for x in (u - 1, u, u + 1)
            for y in (v - 1, v, v + 1)
            for other in bins.get((x, y), ())
        ):
            continue
        track = center + circle
        if (m.sample(*track.T, field=m.relief_field) > 0.08).any():
            continue
        for j in indices[i]:
            if j >= len(m.pad_ids):
                break
            pad = m.pad_ids[j]
            route = np.vstack((m.pad_xy[pad], track, track[0]))
            route_line = shp.LineString(route)
            if (
                not m.poly.covers(route_line)
                or m.water.query(route_line, predicate="dwithin", distance=0.050).size
            ):
                continue
            samples = shp.get_coordinates(
                shp.line_interpolate_point(
                    route_line,
                    np.linspace(0, 1, max(24, int(route_line.length / 0.035))),
                    normalized=True,
                )
            )
            # Uniform spacing alone skips individual turns on a raster bank.
            samples = np.vstack((route, samples))
            if m.near_water(samples).any() or not m.has_terrain(samples).all():
                continue
            elevations = m.sample(*samples.T)
            if (
                np.ptp(elevations) > 0.055
                or elevations.max() >= 3.5
                or (m.sample(*samples.T, field=m.relief_field) > 0.08).any()
            ):
                continue
            altitude = elevations.max() + 0.065
            opts.append((np.c_[track, np.full(PHASES, altitude)], pad))
            tested[group] += 1
            bins.setdefault((u, v), []).append(center)
            break
    if not opts:
        return [], empty
    tracks = np.array([track for track, _ in opts])
    # Retain individual phases for handoffs in the deployment solver.
    val = np.empty((len(opts), *empty.shape[1:]), dtype="f4")
    for start in range(0, len(opts), 8):
        group = tracks[start : start + 8]
        profile = m.paths(group.reshape(-1, 3), "uav", fine=True, split=split)
        rows = profile.reshape(len(group), PHASES, *profile.shape[1:])
        val[start : start + 8] = rows if phases else rows.min(1)
    return opts, val


def orbit_catalogue(m):
    """Search height, inclination, ascending node and initial anomaly. Account for Earth rotation."""
    lat = m.center[1]
    lon = m.center[0]
    u = m.unit.mean(0)
    u /= np.linalg.norm(u)
    probes = np.array([point_coords(*m.ll(x[:, :2]).T) for x in m.probe_origins])
    # A necessary geometric cap, enlarged for the polygon's angular extent.
    horizon = np.deg2rad(EQUIPMENT["sat"]["minEl"])
    extent = np.arccos(np.clip(m.unit @ u, -1, 1)).max()

    def gate(h):
        return np.cos(np.arccos(R * np.cos(horizon) / (R + h)) - horizon + extent)

    for h in EQUIPMENT["sat"]["heights"]:
        for inc in (min(87, lat + 6), max(53, lat + 12), 97.5):
            for hour in (2, 6, 10, 14, 18, 22):
                t = hour * 3600
                phase = np.arcsin(np.sin(np.deg2rad(lat)) / np.sin(np.deg2rad(inc)))
                offset = np.arctan2(
                    np.sin(phase) * np.cos(np.deg2rad(inc)), np.cos(phase)
                )
                o = {
                    "h": h,
                    "inc": round(float(inc), 3),
                    "node": float(
                        (lon + 360 * t / 86164.09 - np.rad2deg(offset)) % 360
                    ),
                    "phase": float(
                        (np.rad2deg(phase - np.sqrt(398600.4418 / (R + h) ** 3) * t))
                        % 360
                    ),
                }
                xyz = orbit(TIME, o)
                seen = np.flatnonzero(xyz @ u > gate(h))
                if not seen.size:
                    continue
                margin = satellite_swath(probes, xyz[seen], h)
                ok = (margin >= -3).any(1)
                if ok.any():
                    yield o, seen[ok], margin[ok]


def space_options(m, base):
    """Score useful pass unions against the selected ground network."""
    need = base[:, 0, :] < 0
    capacity = EQUIPMENT["sat"]["capacity"]
    info = {"capacity": capacity, "candidates": 0, "areaHours": 0.0, "proven": True}
    if not need.any():
        return [], info
    candidates = []
    events = {}
    for o, seen, margin in orbit_catalogue(m):
        adds = (margin >= 0) & need[seen % PHASES]
        if not adds.any():
            continue
        flag = 1 << len(candidates)
        if flag >= 1 << 64:
            raise ValueError("候选轨道超出位集容量。")
        for j in np.flatnonzero(adds.any(1)):
            tick = int(seen[j])
            if tick not in events:
                events[tick] = np.zeros(len(m.p), dtype=np.uint64)
            events[tick][adds[j]] |= flag
        candidates.append((o, seen, margin))
    if not events:
        return [], info
    masks = np.stack(list(events.values()))
    weights = np.broadcast_to(m.weights * m.area * (DT / 3600), masks.shape)
    ids, proven, area_hours = select_orbits(masks, weights, capacity)
    info.update(
        candidates=len(candidates), proven=proven, areaHours=round(area_hours, 5)
    )
    return [candidates[i] for i in ids], info


def space_continuity(sats, cells):
    """Only count a window maintained by the orbit union at every tick."""
    covered = {}
    for _, times, levels in sats:
        for tick, row in zip(times, levels):
            covered.setdefault(tick, np.zeros(cells, dtype=bool))[:] |= row >= 0
    if len(covered) < TICKS:
        return np.zeros(cells, dtype=bool)
    return np.logical_and.reduce(list(covered.values()))


def metrics(m, base, sats, delta=0, save=False):
    frame = bits(base >= delta)
    series = frame[np.arange(TICKS) % PHASES]
    for _, idx, margins in sats:
        series[idx] |= (margins >= delta).astype("u1")
    stats, frames = weekly_stats(series, m.weights, save)
    if not save:
        return stats
    indices = (
        np.unique(np.concatenate([s[1] for s in sats]))
        if sats
        else np.empty(0, dtype=int)
    )
    # Pack only actual supplemental S uplinks. Ground and air retain 12 phases.
    extra = (series[indices] & 1) > 0
    valid = extra.any(1)
    frames.update(
        frames=encode(frame),
        ticks=indices[valid].tolist(),
        extra=encode(np.packbits(extra[valid], axis=1, bitorder="little")),
    )
    return stats, frames


def audit_ground(m, gi, ground, ground_base):
    """At the weakest network probe report its best receiver and margin."""
    if not gi:
        return []
    cells = np.arange(len(m.p))
    result = []
    for link in range(4):
        limiting = ground_base[:, link, :].argmin(0)
        chosen = ground[:, limiting, link, cells].argmax(0)
        margin = ground_base[limiting, link, cells]
        origins = np.stack(m.probe_origins)[limiting, cells, :2]
        xy = m.candidates[np.asarray(gi)[chosen], :2]
        distance = np.linalg.norm(origins - xy, axis=1)
        result.append(np.column_stack((chosen, margin, distance, limiting)))
    return roundlist(result, 3)


def analyse(ring, report=progress):
    report(5, "正在读取全国地形与道路")
    m = Region(ring)
    report(17, "筛选站址与采集频窗")
    matrix = fixed_paths(m, report)
    ng = len(matrix)
    # Keep theoretical alternatives for the gap report, but apply the strict
    # receiver settings before forming any site or route obligations.
    trail = m.mast == 10
    edge = m.edge_distance(m.candidates) < m.setback
    edge_max = matrix[edge & ~trail].max(0, initial=-300)
    remote_max = matrix[trail].max(0, initial=-300)
    first_count = ng
    report(46, "按每座地面站的边界距离校准四窗门限")
    fringe = Fringe(m)
    fringe.constrain(matrix)
    pool = matrix.max(0, initial=-300)
    incidence = matrix >= 0
    costs = m.station_cost
    seed, _, _ = (
        choose_deployment(incidence, ng, m.weights, costs.tolist())
        if incidence.any()
        else ([], False, False)
    )
    _, comparisons = practical_selection(incidence, seed, ng, costs, m.area * m.weights)
    # Search for sites that can replace pairs of nearby stations. Recheck
    # their entire inscribed discs before adding any links to the joint pool.
    report(48, "在相邻站点的独立覆盖区之间搜索可合并站址")
    m.shared_candidates(matrix, seed)
    shared_end = len(m.candidates)
    targets = m.coverage_candidates()
    ng = len(m.candidates)
    if ng > first_count:
        extra = np.empty((ng - first_count, *matrix.shape[1:]), dtype=matrix.dtype)
        for j in range(first_count, ng, 64):
            extra[j - first_count : j - first_count + 64] = m.paths(
                m.candidates[j : j + 64], fine=True, split=True
            )
        prior_adjustment = fringe.adjustment
        fringe = Fringe(m)
        # Prior calibrated rows are reused, including their rounding guard.
        fringe.adjustment[:first_count] = prior_adjustment
        fringe.constrain(extra, start=first_count)
        fringe.compact(extra[shared_end - first_count :], targets, shared_end)
        matrix = np.concatenate((matrix, extra))
        incidence = matrix >= 0
        costs = m.station_cost
        pool = matrix.max(0, initial=-300)
    report(49, "按等效圆间距求解地面站最大覆盖与最少站数")
    weights = m.weights * m.area
    # The union of the four single-window probe masks encloses every
    # equivalent circle offered by the band selector, including coarse cells.
    radii = np.sqrt(incidence.any(2).mean(1) @ weights / np.pi)
    conflicts = disc_conflicts(m, radii)
    gi, _, packing = select(
        incidence,
        weights,
        costs,
        None,
        [],
        None,
        [],
        None,
        0,
        conflicts=conflicts,
        compare=False,
        robust=matrix >= 3,
    )
    report(54, "复核地面站边界与交界处接收余量")
    # Before considering air support, independently audit every standalone
    # addition compatible with the fixed network. No gap may be handed to a
    # patrol if another admissible mast can still complete it.
    locked = np.zeros(ng, bool)
    locked[gi] = True
    blocked = locked.copy()
    for i, j in conflicts:
        if locked[i]:
            blocked[j] = True
        if locked[j]:
            blocked[i] = True
    fixed_mask = incidence[gi].any(0)
    for i in np.flatnonzero(~blocked):
        if ((fixed_mask | incidence[i]).all((0, 1)) & ~fixed_mask.all((0, 1))).any():
            raise ValueError("地面站增补核验未通过。")
    ground = matrix[gi]
    ground_base = ground.max(0, initial=-300)
    report(57, "根据已部署地面站的缺口选择天基过境组合")
    baseline = np.broadcast_to(ground_base.min(0), (PHASES, 4, len(m.p)))
    sats, space = space_options(m, baseline)
    # Intermittent passes cannot turn an outage into persistent service.
    persistent = space_continuity(sats, len(m.p))
    flight_base = ground_base.copy()
    flight_base[:, 0, persistent] = np.maximum(flight_base[:, 0, persistent], 0)
    report(62, "锁定地面站与过境方案，核验补缺区域和可用起降点")
    hubs = assign_launch_sites(m, gi)
    # Classify the remaining needs using the full terrestrial feasibility
    # envelope, not a drone's location or its unfiltered reception footprint.
    gap_reason = np.select(
        [~m.buildable, m.edge_distance(m.p) < m.setback, associated(pool).all(0)],
        ["站址或地形受限", "边界内退带", "站距或覆盖重复"],
        default="地面链路不足",
    )
    tracks, options = uav_options(
        m, flight_base[None] if gi else ground, split=True, phases=True
    )
    aircraft_cost = [
        200 + round(100 * m.pad_access[pad] / 0.40 + 100 * m.pad_relief[pad] / 0.05)
        for _, pad in tracks
    ]
    report(68, "按巡航位置核验补缺频窗与区外接收")
    minimum = min(0.35, 0.004 * m.area)
    choices, rise = flight_links(m, flight_base >= 0, tracks, options, fringe, minimum)
    report(71, "固定地面与天基方案，求解机动补缺与最少航线")
    centers = np.array([track[:, :2].mean(0) for track, _ in tracks])
    fixed_links = incidence[gi]
    fixed_links[:, :, 0, persistent] = True
    keep, selected, optimization = select(
        fixed_links,
        weights,
        costs[gi],
        centers,
        choices,
        options,
        aircraft_cost,
        np.ones(len(weights), bool),
        minimum,
        frozen=True,
        hubs=[hubs[pad] for _, pad in tracks],
    )
    if keep != list(range(len(gi))):
        raise ValueError("机动补缺不能变更已核定的地面站。")
    _, overlap = disc_pairs(m, radii * np.isin(np.arange(ng), gi))
    if (overlap > MAX_OVERLAP + 1e-10).any():
        raise ValueError("地面站等效圆间距复核失败。")
    fringe.audit(matrix, gi, seed)
    primary, utilization = ground_duties(matrix, gi, m.weights, seed)
    if utilization:
        utilization.update(
            sharedCandidates=shared_end - first_count,
            sharedSelected=sum(first_count <= i < shared_end for i in gi),
        )
    backbone = [i for i in gi if i < m.backbone or i in m.raised]
    optimization["space"] = space
    optimization["packing"] = {
        "conflicts": len(conflicts),
        "reachProven": packing["reachProven"],
        "minimumProven": packing["minimumProven"],
        "lowerBound": packing["lowerBound"],
        "area": packing["reachableArea"],
        "poolArea": packing["groundPoolArea"],
        "locked": len(gi),
        "checked": int((~blocked & incidence.any((1, 2, 3))).sum()),
        "extraSites": len(targets),
        "launchBases": len(hubs),
        "maxOverlap": MAX_OVERLAP,
        "overlap": round(float(overlap.max(initial=0)), 6),
        "pairs": int((overlap > 0).sum()),
        "robustArea": round(float((ground_base >= 3).all((0, 1)) @ weights), 5),
    }
    optimization["reachProven"] &= packing["reachProven"]
    optimization["minimumProven"] &= packing["minimumProven"]
    optimization["lowerBound"] += packing["lowerBound"] - len(gi)
    optimization["groundPoolArea"] = round(
        float((ground_base >= 0).all((0, 1)) @ weights), 5
    )
    del incidence
    ui = [r for r, _, _, _ in selected]
    bands = [k for _, k, _, _ in selected]
    outside_air = [outside for _, _, outside, _ in selected]
    flying = []
    phased = np.broadcast_to(ground_base, (PHASES, *ground_base.shape)).copy()
    for r, band in zip(ui, bands):
        path = options[r].copy()
        path[:, :, np.arange(4) != band, :] = -300
        flying.append(path)
        np.maximum(phased, path, out=phased)
    del options
    stable = (
        np.maximum.reduce(flying).min(0) if flying else np.full_like(ground_base, -300)
    )
    pool = np.maximum(pool, stable)
    lower_bound = ground_lower_bound(
        matrix, stable[None], associated(np.maximum(ground_base, stable)).all(0)
    )
    available = associated(pool)
    full_plan = bool(available.all())

    core = np.full_like(pool, -300)
    for j in backbone:
        np.maximum(core, matrix[j], out=core)
    del matrix
    # Best station at each probe first, then weakest probe. Never award
    # coverage to an entire large cell on the strength of its centre alone.
    base = phased.min(1)
    outside_ground = fringe.union(gi)
    outside_frames = np.broadcast_to(
        outside_ground, (PHASES, len(outside_ground))
    ).copy()
    for extra in outside_air:
        outside_frames |= extra
    fringe.report.update(
        network=areas(np.bitwise_and.reduce(outside_frames), fringe.weights),
        ground=encode(mask(ground_base.min(0))),
        airGain=round(
            float(
                (((base >= 0).all((0, 1))) & ~(ground_base >= 0).all((0, 1)))
                @ m.weights
            )
            * m.area,
            5,
        ),
    )
    report(75, "核对补盲收益与原接收配置")

    def footprint(ok):
        return roundlist(np.r_[ok @ m.weights, ok.all(0) @ m.weights] * 100, 5)

    def static(values):
        return footprint(associated(values))

    # Counterfactual: same geometry, antenna heights and sites, old receiver NF.
    penalty = threshold("fixed") - threshold("ground")
    shift = penalty
    reference = ground_base + shift[None, :, None]
    stages = {
        "backbone": len(backbone),
        "infill": len(gi) - len(backbone),
        "backboneCandidates": m.backbone + len(m.raised),
        "backboneCoverage": static(core),
        "raised": len(set(gi) & m.raised),
        "remote": len(set(gi) & m.trails.keys()),
        "lowerBound": lower_bound,
        "groundCoverage": static(ground_base),
        "originalReceiver": static(reference),
        "candidateJoint": footprint(available)[-1],
        "probes": len(m.probe_origins),
        "repairCandidates": m.repair_count,
        "repairSelected": sum(
            first_count - m.repair_count <= i < first_count for i in gi
        ),
    }
    ground_single = ground.min(1)
    report(77, "逐十秒核验七天覆盖与跨日中断")
    stats, frames = metrics(m, base, sats, save=True)
    missed = ~np.array(frames["always"][4])
    stages["gapsByTerrain"] = roundlist(
        np.bincount(m.siting[missed], weights=m.weights[missed] * m.area, minlength=5),
        2,
    )
    stages["uncoveredArea"] = round(float(m.weights[missed].sum() * m.area), 2)
    losses = optimization.pop("losses")
    flight_cells = optimization.pop("flightCells")
    nodes = []

    def node(id, kind, p, z, values, **kw):
        msk = bits(values >= 0)
        area = float(m.weights @ (msk > 0) * 100)
        return dict(
            id=id,
            kind=kind,
            lon=float(p[0]),
            lat=float(p[1]),
            alt=round(z * 1000),
            pct=round(area, 2),
            mask=encode(msk),
            **kw,
        )

    ground_count = (ground >= 0).sum(0)
    # A cross-check needs two independent receivers listening to the same
    # signal at the same instant. Count a duty orbit only once.
    dual = np.ones(len(m.p), bool)
    for phase in range(PHASES):
        copies = ground_count.copy()
        for path in flying:
            copies += path[phase] >= 0
        dual &= (copies >= 2).all((0, 1))
    # The weakest emitter that every probe in a cell can support using any
    # ground or airborne receiver at every phase, across the four RF windows.
    min_margin = base[:, :4, :].min((0, 1))
    test_levels = [
        {
            "eirp": power,
            "fixed": round(float(m.weights @ (min_margin >= 30 - power)) * 100, 5),
        }
        for power in (20, 30, 40)
    ]
    for k, j in enumerate(gi):
        loss = (ground[k] >= 0) & (ground_count == 1) & (ground_base.min(0) >= 0)[None]
        nodes.append(
            node(
                f"G{k + 1:02}",
                "ground",
                m.ll(m.candidates[j, :2]),
                m.candidates[j, 2],
                ground_single[k],
                outside=encode(fringe.out[j]),
                azimuth=None,
                lossArea=losses[k],
                groundLoss=packing["losses"][k],
                packingRadius=round(float(radii[j]), 8),
                radiusLimit=round(float(fringe.radius[j]), 6),
                thresholdRise=roundlist(fringe.adjustment[j], 2),
                boundaryDistance=round(float(fringe.distances[j]), 5),
                role="骨干站"
                if j in backbone
                else "山地轻型站"
                if j in m.trails
                else "常规站",
                accessEnd=m.trails.get(j),
                primary=primary[k].tolist(),
                upgraded=j in m.raised,
                probeMasks=encode(bits(ground[k] >= 0))
                if len(m.probe_origins) > 1
                else None,
                unique=round(float(m.weights @ loss.any((0, 1)) * 100), 2),
                road=round(float(m.site_access[j]), 2),
                slope=round(float(m.site_slope[j]) * 100, 1),
                relief=round(float(m.site_relief[j] * 1000), 1),
                height=int(m.mast[j]),
                elev=round(float(m.site_z[j] * 1000)),
                reach=roundlist((ground_single[k] >= 0) @ m.weights * 100, 2),
            )
        )
    for k, j in enumerate(ui):
        track, pad = tracks[j]
        lost = flight_cells[k]
        reasons_air = gap_reason[lost]
        reasons_by_area = {
            str(reason): round(float(weights[lost][reasons_air == reason].sum()), 5)
            for reason in np.unique(reasons_air)
        }
        nodes.append(
            node(
                f"U{k + 1:02}",
                "uav",
                m.ll(track[:, :2].mean(0)),
                track[0, 2],
                flying[k].min((0, 1)),
                outside=encode(outside_air[k]),
                lossArea=losses[len(gi) + k],
                track=roundlist(m.ll(track[:, :2]), 7),
                launch=roundlist(m.ll(m.pad_xy[pad]), 7),
                launchDistance=round(
                    float(np.linalg.norm(track[0, :2] - m.pad_xy[pad])), 2
                ),
                frames=encode(bits(flying[k].min(1) >= 0)),
                probeMasks=encode(bits(flying[k] >= 0))
                if len(m.probe_origins) > 1
                else None,
                height=65,
                band=bands[k],
                window=bands[k],
                fleet=1,
                baseId=f"G{hubs[pad] + 1:02}",
                gapReasons=reasons_by_area,
                flightRise=round(float(rise[j, bands[k]]), 1),
            )
        )
    for j, (o, ix, margin) in enumerate(sats):
        path = to_ll(orbit(TIME[::6], o))
        valid_ticks = (margin >= 0).any(1)
        ix, margin = ix[valid_ticks], margin[valid_ticks]
        starts = ix[np.r_[True, np.diff(ix) > 1]]
        ends = ix[np.r_[np.diff(ix) > 1, True]]
        windows = np.stack((starts * DT, (ends + 1) * DT), 1)
        sat_mask = np.full((4, len(m.p)), -300.0)
        sat_mask[0] = margin.max(0)

        ext_unit = point_coords(*m.ll(fringe.xy).T)
        ext_rows = []
        for q in range(0, len(ix), 96):
            xyz = orbit(TIME[ix[q : q + 96]], o)
            ext_margin = sat_budget(ext_unit, xyz, o["h"], aim=m.unit)
            ext_rows.append(np.packbits(ext_margin >= 0, axis=1, bitorder="little"))
        nodes.append(
            node(
                f"S{j + 1:02}",
                "sat",
                path[0],
                o["h"],
                sat_mask,
                outside=encode(np.concatenate(ext_rows)),
                orb=o,
                track=roundlist(path, 4),
                windows=windows.tolist(),
                duration=len(ix) * DT,
                gap=int(
                    np.max(np.r_[starts * DT, SECONDS] - np.r_[0, (ends + 1) * DT])
                ),
                ticks=ix.tolist(),
                extra=encode(np.packbits(margin >= 0, axis=1, bitorder="little")),
            )
        )
    report(87, "复算设备灵敏度与地面链路明细")
    wet = [f for f in m.missing if f in geo_manifest()]
    valid = bool(np.any(ground >= 0) and not wet)
    # Split residual areas into mutually exclusive, reproducible categories.
    ordinary = available.all(0)
    with_trails = associated(np.maximum(pool, remote_max)).all(0)
    edge_only = associated(np.maximum(pool, edge_max)).all(0) & ~ordinary & missed
    fringe.report["edgeOnly"] = round(float(m.weights @ edge_only) * m.area, 5)
    reasons = np.select(
        [~missed, ordinary, edge_only, with_trails], [0, 1, 4, 2], default=3
    )
    residual = np.bincount(reasons, weights=m.weights * m.area, minlength=5)
    practical = {
        "comparisons": comparisons,
        "remoteCandidates": int(trail.sum()),
        "reasons": reasons.tolist(),
        "areas": roundlist(residual, 4),
        "intermittent": round(
            float((stats[4]["ever"] - stats[4]["fixed"]) * m.area / 100), 4
        ),
        "groundCost": int(m.station_cost[gi].sum()),
        "cost": int(m.station_cost[gi].sum() + sum(aircraft_cost[j] for j in ui)),
    }
    sensitivity = []
    for delta in [-3, 0, 3]:
        if delta:
            # Every patrol phase recurs thousands of times. When each phase
            # has a tick without any satellite, orbit reception cannot change
            # its weekly minimum. Only fixed coverage is needed here.
            seen = np.zeros(TICKS, dtype=bool)
            for _, ticks, _ in sats:
                seen[ticks] = True
            if seen.reshape(-1, PHASES).all(0).any():
                other = metrics(m, base, sats, delta)
            else:
                ok = (base >= delta).all(0)
                other = [
                    {
                        "fixed": round(float(row @ m.weights) * 100, 5),
                        "passed": bool(row.all()),
                    }
                    for row in [*ok, ok.all(0)]
                ]
        else:
            other = stats
        sensitivity.append(
            {
                "delta": delta,
                "counts": [len(gi), len(sats), len(ui)],
                "fixed": other[4]["fixed"],
                "mean": round(float(np.mean([st["fixed"] for st in other[:4]])), 5),
                "passed": all(a["passed"] for a in other[:4]) and valid,
            }
        )
    details = audit_ground(m, gi, ground, ground_base)
    report(96, "生成地图及测算报告")
    available_area = (available @ m.weights) * 100
    siting = {
        "cells": m.siting.tolist(),
        "launches": m.launchable.tolist(),
        "water": round(float(m.weights @ m.wet * 100), 2),
        "restricted": round(float(m.weights @ (m.siting == 2) * 100), 2),
        "unknown": round(float(m.weights @ (m.siting == 3) * 100), 2),
        "groundCandidates": int(
            ((m.mast != 10) & (fringe.distances >= m.setback)).sum()
        ),
        "flightCandidates": len(tracks),
        "launchCandidates": len(m.pad_ids),
    }
    return {
        "boundary": fringe.report,
        "practical": practical,
        "utilization": utilization,
        "collection": {
            "windows": list(WINDOWS),
            "referenceEirp": 30,
            "referenceHeight": 1.5,
            "crossCheck": round(float(m.weights @ dual) * 100, 5),
            "dual": dual.tolist(),
            "levels": test_levels,
            "requiredEirp": roundlist(30 - min_margin, 2),
            "realTimeVerified": False,
        },
        "mission": {
            "days": DAYS,
            "step": DT,
            "ticks": TICKS,
            "singleAircraft": True,
            "continuous": stats[4]["passed"],
            "allPlatforms": bool(sats and gi and ui),
            "routes": len(ui),
            "shore": round(float(m.weights @ m.shore) * 100, 3),
        },
        "area": round(m.area, 4),
        "ring": roundlist(np.array(m.poly.exterior.coords) / m.scale + m.center, 8),
        "center": roundlist(m.center),
        "step": m.step,
        "refined": m.refined,
        "shape": list(m.gridshape),
        "ids": m.ids.tolist(),
        "origin": roundlist(m.ll(np.array([m.x0, m.y0])), 7),
        "spacing": roundlist(m.step / m.scale, 8),
        "points": roundlist(m.lonlat, 6),
        "height": roundlist(m.z * 1000, 1),
        "weights": roundlist(m.weights, 9),
        "stats": stats,
        "details": details,
        "siting": siting,
        "optimization": optimization,
        "decision": {
            "fullPlan": full_plan,
            "candidateCoverage": roundlist(available_area, 2),
            "stages": stages,
            "target": None,
            "maxGap": 0,
            "singleProbe": m.step <= 1,
        },
        "nodes": sorted(nodes, key=lambda n: ("ground", "sat", "uav").index(n["kind"])),
        "frames": frames,
        "counts": [len(gi), len(sats), len(ui)],
        "sensitivity": sensitivity,
        "bs": 0,
        "profiles": PROFILES,
        "equipment": {
            "ground": EQUIPMENT["fixed"],
            "reference": EQUIPMENT["ground"],
            "uav": EQUIPMENT["uav"],
            "sat": EQUIPMENT["sat"],
        },
        "limits": roundlist(threshold("fixed"), 2),
        "candidate": ng,
        "optimal": bool(
            optimization["minimumProven"]
            and optimization["reachProven"]
            and optimization["space"]["proven"]
        ),
        "passed": bool(valid and all(a["passed"] for a in stats[:4])),
        "warnings": (["部分地形文件缺失，结果仅供参考"] if wet else [])
        + (
            ["选区内没有符合坡度和通达条件的陆地站址。本次仅评估天基过境采集"]
            if not ng
            else []
        )
        + (["内侧无适宜地面站址，未在边界补建。"] if ng and not gi else [])
        + (["山地轻型站须核实步行通道、供电和回传"] if stages["remote"] else []),
    }


def geo_manifest():
    from .geo import manifest

    return manifest
