"""Discrete coverage, equipment count and orbital selection."""

import numpy as np
from ortools.sat.python import cp_model
from scipy.spatial import cKDTree


def flight_links(m, ground, tracks, options, fringe, minimum):
    """Calibrate one receiver per route/window against the actual residual.

    options[route, phase, probe, window, cell] is updated in place. Keep all
    phases, since two routes can hand off a link during their patrols.
    """
    if not tracks:
        return [], np.empty((0, 4))
    missing = ~ground.all(0)
    gaps = missing.sum(0)
    possible = (ground | (options.max(1) >= 0).any(0)).all((0, 1))
    # A cell missing k windows has only one cell's worth of benefit to share.
    credit = m.area * m.weights * possible / np.maximum(1, gaps)
    rise = np.zeros((len(tracks), 4))
    links = []
    for i, (track, _) in enumerate(tracks):
        outside = None
        for k in range(4):
            levels = options[i, :, :, k]
            need = ~ground[:, k]
            useful = ((levels >= 0) & need).any((0, 1))
            if float(useful @ credit) < minimum:
                continue
            if outside is None:
                outside = m.paths(
                    track,
                    "uav",
                    fine=True,
                    origins=fringe.origins,
                    density=fringe.dense,
                )
            # Long-range S receivers can see much more exterior than interior.
            # Raise the same threshold everywhere along the track when needed.
            ext = outside[:, k]
            weak = ext.min(0)
            order = np.argsort(-weak, kind="stable")
            cumulative = np.cumsum(fringe.weights[order])
            # Allocate exterior budget against the guaranteed average
            # increment, not against overlapping potential gains.
            q = np.searchsorted(cumulative, 2 * minimum, side="right")
            delta = 0.0
            if q < len(order) and weak[order[q]] >= 0:
                delta = (np.floor(float(weak[order[q]]) * 10) + 1) / 10
            if float(((levels >= delta) & need).any((0, 1)) @ credit) < minimum:
                continue
            rise[i, k] = delta
            levels -= delta
            exterior = ((ext >= delta) & fringe.known).astype("u1") << k
            spill = float(exterior.all(0) @ fringe.weights)
            links.append((i, k, exterior, spill))
    return links, rise


def _requirements(ground, air, choices):
    """Minimal supports per cell. Stream by band to avoid a dense
    routes × phases × probes × bands × cells incidence tensor.
    """
    ng, p, bands, cells = ground.shape
    rows = [set() for _ in range(cells)]
    phases = air.shape[1] if choices and air.ndim == 5 else 1
    for k in range(bands):
        fixed = np.packbits(ground[:, :, k], axis=0, bitorder="little")
        ids = [(j, r) for j, (r, band, _, _) in enumerate(choices) if k == band]
        for phase in range(phases if ids else 1):
            if ids:
                links = np.zeros((len(choices), p, cells), dtype=bool)
                for j, r in ids:
                    track = air[r, phase] if air.ndim == 5 else air[r]
                    links[j] = track[:, k] >= 0
                packed = np.packbits(links, axis=0, bitorder="little")
            for probe in range(p):
                g = fixed[:, probe].T.copy()
                if ids:
                    u = packed[:, probe].T.copy()
                for i, row in enumerate(rows):
                    if 0 in row:
                        continue
                    support = int.from_bytes(g[i], "little")
                    if ids:
                        support |= int.from_bytes(u[i], "little") << ng
                    row.add(support)
    for row in rows:
        minimal = []
        if 0 not in row:
            for bits in sorted(row, key=lambda x: (x.bit_count(), x)):
                if not any(v & bits == v for v in minimal):
                    minimal.append(bits)
        yield minimal


def _ids(bits):
    while bits:
        bit = bits & -bits
        yield bit.bit_length() - 1
        bits ^= bit


def _flight_seed(
    ng, requirements, centers, choices, units, scale, minimum, interior, hubs
):
    """Build feasible coordinated patrols even if SAT times out in presolve.

    A single patrol may receive only one of several missing windows. Score
    partial progress during construction, but retain only whole-cell gains
    that also pass the aggregate exterior and minimum-gain checks.
    """
    from scipy.sparse import csr_matrix

    base = (1 << ng) - 1
    owner, supports = [], []
    for i, req in enumerate(requirements):
        for bits in req:
            if not bits & base:
                owner.append(i)
                supports.append(bits >> ng)
    if not owner:
        return []
    owner = np.asarray(owner)
    size = np.bincount(owner, minlength=len(units))
    data = np.asarray(
        [list((bits).to_bytes((len(choices) + 7) // 8, "little")) for bits in supports],
        dtype="u1",
    )
    reach = csr_matrix(
        np.unpackbits(data, axis=1, bitorder="little")[:, : len(choices)].T
    )
    routes = [r for r, _, _, _ in choices]
    xy = centers[routes]
    conflict = np.linalg.norm(xy[:, None] - xy[None, :], axis=2) < 0.35 - 1e-9
    if hubs is not None:
        bases = np.asarray(hubs)[routes]
        conflict |= bases[:, None] == bases[None, :]
    spill = np.ceil(np.array([x[3] for x in choices]) * scale).astype("int64")
    floor = int(np.ceil(minimum * scale))
    winner, best = [], 0
    for factor in (0, 0.25, 1, 4):
        live = np.ones(len(choices), dtype=bool)
        pending = np.ones(len(owner), dtype=bool)
        left = size.copy()
        order, cost = [], 0
        while live.any():
            weights = units[owner] * pending / np.maximum(1, left[owner])
            gain = reach @ weights
            score = gain / (1 + factor * spill / max(1, floor))
            j = int((score * live).argmax())
            if not live[j] or gain[j] == 0:
                break
            order.append(ng + j)
            live[conflict[j]] = False
            cost += int(spill[j])
            pending[reach.indices[reach.indptr[j] : reach.indptr[j + 1]]] = False
            left = np.bincount(owner[pending], minlength=len(units))
            complete = (size > 0) & (left == 0)
            credit = int(units[complete & interior].sum())
            area = int(units[complete].sum())
            if credit >= floor * len(order) and cost <= 2 * credit and area > best:
                winner, best = order.copy(), area
    return winner


def _repack(seed, neighbors, requirements, units, robust):
    """Swap conflicting masts, then refill nearby vacancies on actual links."""
    affected = [set() for _ in neighbors]
    solo = np.zeros(len(neighbors))
    for cell, req in enumerate(requirements):
        if not req:
            continue
        union, common = 0, req[0]
        for support in req:
            union |= support
            common &= support
        for j in _ids(union):
            affected[j].add(cell)
        for j in _ids(common):
            solo[j] += units[cell]
    safe = list(_requirements(robust, None, [])) if robust is not None else None

    def score(active, cells, needs):
        return sum(
            int(units[i])
            for i in cells
            if needs[i] and all(bits & active for bits in needs[i])
        )

    chosen = set(seed)
    active = sum(1 << j for j in chosen)
    order = sorted(range(len(neighbors)), key=lambda j: -solo[j])
    for _ in range(4):
        improved = False
        for j in order:
            if j in chosen or not affected[j]:
                continue
            removed = neighbors[j] & chosen
            trial = (chosen - removed) | {j}
            if removed:
                freed = (
                    set().union(*(neighbors[k] for k in removed))
                    - neighbors[j]
                    - chosen
                )
                for k in sorted(freed, key=lambda k: (-solo[k], k)):
                    if solo[k] and trial.isdisjoint(neighbors[k]):
                        trial.add(k)
            change = chosen ^ trial
            cells = set().union(*(affected[k] for k in change))
            proposed = active ^ sum(1 << k for k in change)
            diff = score(proposed, cells, requirements) - score(
                active, cells, requirements
            )
            if diff == 0:
                diff = len(chosen) - len(trial)
                if diff == 0 and safe:
                    diff = score(proposed, cells, safe) - score(active, cells, safe)
            if diff > 0:
                active, chosen, improved = proposed, trial, True
        if not improved:
            break
    return sorted(chosen)


def select(
    ground,
    weights,
    costs,
    centers,
    choices,
    air,
    aircraft_cost,
    interior,
    minimum,
    *,
    conflicts=(),
    frozen=False,
    compare=True,
    robust=None,
    hubs=None,
):
    """Maximise persistent area, then minimise count within this stage.

    For patrols the supplied ground rows are the deployed sites. Keep them
    fixed and cover only the unsatisfied probe/window/phase requirements.
    """
    ng, probes = ground.shape[:2]
    n = ng + len(choices)
    model = cp_model.CpModel()
    use = [model.new_bool_var("") for _ in range(n)]
    incompatible = [set() for _ in range(ng)]
    for i, j in conflicts:
        model.add_at_most_one(use[i], use[j])
        incompatible[i].add(int(j))
        incompatible[j].add(int(i))
    by_track = {}
    for j, (r, _, _, _) in enumerate(choices, ng):
        by_track.setdefault(r, []).append(j)
    for ids in by_track.values():
        model.add_at_most_one(use[i] for i in ids)
    if hubs is not None:
        by_base = {}
        for r, ids in by_track.items():
            by_base.setdefault(hubs[r], []).extend(ids)
        for ids in by_base.values():
            model.add_at_most_one(use[i] for i in ids)
    if by_track:
        routes = list(by_track)
        for i, j in cKDTree(centers[routes]).query_pairs(0.35 - 1e-9):
            model.add_at_most_one(
                use[k] for k in by_track[routes[i]] + by_track[routes[j]]
            )
    scale = 1e9 / weights.sum()
    units = np.maximum(1, np.rint(weights * scale)).astype("int64")
    requirements = list(_requirements(ground, air, choices))
    fixed = ground.any(0).all((0, 1))
    # Group identical supports (including clipped edge cells).
    groups = {}
    for i, req in enumerate(requirements):
        if req:
            key = tuple(req)
            groups[key] = groups.get(key, 0) + int(units[i])
    links = {}
    terms = {}
    for key in groups:
        for bits in key:
            if bits in links:
                continue
            ids = list(_ids(bits))
            if len(ids) == 1:
                links[bits] = use[ids[0]]
            else:
                link = links[bits] = model.new_bool_var("")
                model.add_bool_or([~link] + [use[j] for j in ids])
        if len(key) == 1:
            terms[key] = links[key[0]]
        else:
            cell = terms[key] = model.new_bool_var("")
            for bits in key:
                model.add_implication(cell, links[bits])
    area = sum(int(v) * terms[key] for key, v in groups.items())
    count = sum(use)
    if choices:
        added = sum(
            int(units[i]) * terms[tuple(req)]
            for i, req in enumerate(requirements)
            if req and interior[i] and not fixed[i]
        )
        model.add(int(np.ceil(minimum * scale)) * sum(use[ng:]) <= added)
        model.add(
            sum(
                int(np.ceil(spill * scale)) * use[j]
                for j, (_, _, _, spill) in enumerate(choices, ng)
            )
            <= 2 * added
        )
    if frozen:
        for x in use[:ng]:
            model.add(x == 1)
    # The reduced alternatives obey the same ground priority as the main plan.
    frontier = model.clone() if compare else None

    def bitset(ids):
        return sum(1 << int(j) for j in ids)

    def footprint(ids):
        active = bitset(ids)
        return np.array(
            [bool(req) and all(bits & active for bits in req) for req in requirements]
        )

    def prune(ids, lock):
        active = bitset(ids)
        obligations = {
            bits
            for req in requirements
            if all(bits & active for bits in req)
            for bits in req
        }
        for j in sorted(ids, key=lambda i: (i < ng, -burden[i])):
            if lock and j < ng:
                continue
            trial = active ^ (1 << j)
            if all(bits & trial for bits in obligations):
                active = trial
        return list(_ids(active))

    load = ground.sum((1, 2)) @ (weights / weights.sum()) / probes
    expense = np.r_[costs, [aircraft_cost[r] for r, _, _, _ in choices]]
    exterior = np.r_[np.zeros(ng), [x[3] for x in choices]]
    burden = np.rint(
        1e5 * (np.r_[load, np.zeros(len(choices))] + exterior / weights.sum()) + expense
    ).astype("int64")
    current = list(range(ng))
    if frozen and choices:
        current += _flight_seed(
            ng, requirements, centers, choices, units, scale, minimum, interior, hubs
        )
    if len(conflicts):
        # The unconstrained union is not a feasible incumbent under packing.
        # Seed with several independent sets. Always keep a feasible timeout result.
        volume = ground.all(2).mean(1) @ weights
        degree = np.array([len(v) for v in incompatible])
        seeds = []
        for exponent in (0, 0.5, 1):
            skip, seed = set(), []
            score = (volume + 0.01 * load) / (1 + degree) ** exponent
            for j in np.argsort(-score, kind="stable"):
                if j not in skip and score[j] > 0:
                    seed.append(int(j))
                    skip.update(incompatible[j])
            seeds.append(seed)
        current = max(seeds, key=lambda ids: (int(units @ footprint(ids)), -len(ids)))
        current = _repack(current, incompatible, requirements, units, robust)
    current = prune(current, frozen)
    best_cells = footprint(current)

    def solve(seconds):
        model.clear_hints()
        active = bitset(current)
        for j, v in enumerate(use):
            model.add_hint(v, (active >> j) & 1)
        for bits, v in links.items():
            if bits.bit_count() > 1:
                model.add_hint(v, int(bool(bits & active)))
        for key, v in terms.items():
            if len(key) > 1:
                model.add_hint(v, int(all(bits & active for bits in key)))
        solver = cp_model.CpSolver()
        solver.parameters.num_workers = 4
        solver.parameters.max_presolve_iterations = 2
        solver.parameters.linearization_level = 2
        solver.parameters.max_time_in_seconds = seconds
        status = solver.solve(model)
        if status in (cp_model.INFEASIBLE, cp_model.MODEL_INVALID):
            raise RuntimeError("候选站约束不一致，无法核验部署方案。")
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            sol = [j for j, x in enumerate(use) if solver.value(x)]
            return (
                sol,
                footprint(sol),
                status == cp_model.OPTIMAL,
                solver.best_objective_bound,
            )
        return current, best_cells, False, 0

    maximum = sum(groups.values())
    proven_area = int(units @ best_cells) == maximum
    if not proven_area:
        model.add(area >= int(units @ best_cells))
        model.maximize(area)
        current, best_cells, proven_area, _ = solve(6)
    if len(conflicts) and not proven_area:
        current = _repack(current, incompatible, requirements, units, robust)
        best_cells = footprint(current)
    threshold = int(units @ best_cells)
    model.add(area >= threshold)
    if threshold == maximum:
        proven_area = True
        for bits in links:
            model.add_bool_or([use[i] for i in _ids(bits)])
    current = prune(current, frozen)
    model.add(count <= len(current))
    model.minimize(count)
    current, best_cells, proven_count, bound = solve(4)
    current = prune(current, frozen)
    model.add(count <= len(current))
    model.add(area >= int(units @ best_cells))
    if robust is not None:
        # Retain the nominal footprint and count. Prefer sites that also
        # hold all four windows after a further 3 dB loss at every probe.
        quality = []
        for i, req in enumerate(_requirements(robust, None, [])):
            if not req:
                continue
            safe = model.new_bool_var("")
            for bits in req:
                model.add_bool_or([~safe] + [use[j] for j in _ids(bits)])
            quality.append(int(units[i]) * safe)
        model.minimize((int(units.sum()) + 1) * count - sum(quality))
    else:
        model.minimize(
            (int(burden.sum()) + 1) * count
            + sum(int(burden[i]) * x for i, x in enumerate(use))
        )
    current, best_cells, exact, _ = solve(1.5)
    current = prune(current, frozen)
    if len(conflicts) and not proven_area:
        improved = _repack(current, incompatible, requirements, units, robust)
        # Finish with an explicit add-site check before moving on to aircraft.
        current = prune(improved, False)
        while True:
            free = set(range(ng)) - set(current)
            for i in current:
                free.difference_update(incompatible[i])
            base = ground[current].any(0)
            area_before = base.all((0, 1))
            for i in sorted(free):
                if i not in free:
                    continue
                updated = base | ground[i]
                if (updated.all((0, 1)) & ~base.all((0, 1))).any():
                    current.append(i)
                    free.difference_update(incompatible[i])
                    base = updated
            if not (base.all((0, 1)) & ~area_before).any():
                break
            current = prune(current, False)
        best_cells = footprint(current)
        exact = proven_count = False
    lower = max(ng if frozen else 0, int(np.ceil(bound - 1e-7)))
    if exact or proven_count or len(current) == lower:
        proven_count = True
        lower = len(current)
    active = bitset(current)
    losses = np.zeros(n)
    lost_cells = [[] for _ in range(n)]
    for i in np.flatnonzero(best_cells):
        sole = {bits & active for bits in requirements[i]}
        for bits in sole:
            if bits.bit_count() == 1:
                losses[bits.bit_length() - 1] += weights[i]
                lost_cells[bits.bit_length() - 1].append(int(i))
    options = []
    winner, covered = current, best_cells
    if compare and winner and (not frozen or len(winner) > ng):
        for percent in (95, 90):
            model = frontier.clone()
            model.add(area >= (int(units @ covered) * percent + 99) // 100)
            model.add(count <= len(current))
            model.minimize(count)
            current, best_cells, exact, lb = solve(1.8)
            current = prune(current, frozen)
            options.append(
                {
                    "percent": percent,
                    "ground": sum(j < ng for j in current),
                    "routes": sum(j >= ng for j in current),
                    "area": round(float(best_cells @ weights), 5),
                    "units": len(current),
                    "proven": exact or len(current) == int(np.ceil(lb - 1e-7)),
                }
            )
    info = {
        "reachProven": proven_area,
        "minimumProven": proven_count,
        "lowerBound": lower,
        "units": len(winner),
        "groundPoolArea": round(float(fixed @ weights), 5),
        "reachableArea": round(float(covered @ weights), 5),
        "losses": losses[winner].round(6).tolist(),
        "flightCells": [lost_cells[j] for j in winner if j >= ng],
        "options": options,
        "alternatives": len(choices),
        "candidateCells": sum(bool(req) for req in requirements),
    }
    return (
        [i for i in winner if i < ng],
        [choices[i - ng] for i in winner if i >= ng],
        info,
    )


def select_orbits(patterns, benefit, capacity):
    """Select orbit slots by the union of (cell, instant) coverage.

    Each nonzero pattern is a bitset of interchangeable spacecraft for a
    specific observation. Sum weights for identical patterns before solving.
    """
    keys, indices = np.unique(patterns.ravel(), return_inverse=True)
    values = np.bincount(indices.ravel(), weights=benefit.ravel())
    n = int(keys[-1]).bit_length() if len(keys) else 0
    if not n or capacity <= 0:
        return [], True, 0.0
    # Exact branch and bound on the small orbit catalogue. Unused slots are
    # allowed. Marginal gains can only decrease as more orbits are selected.
    bits = np.left_shift(np.uint64(1), np.arange(n, dtype=np.uint64))
    active = (keys[:, None] & bits) > 0
    # One time-area unit outweighs all possible tie-break penalties.
    scale = 1e10 / max(1e-12, float(values[keys > 0].sum()))
    gain = np.maximum(1, np.rint(values * scale)).astype("int64") * (capacity + 1)
    benefit_by_key = active * gain[:, None]
    rows = [np.flatnonzero(col) for col in active.T]
    best, selection = 0, 0

    def visit(mask, score, left, marginal):
        nonlocal best, selection
        if score > best:
            best, selection = score, mask
        if not left:
            return
        ranked = np.argsort(-marginal, kind="stable")
        # Each child excludes candidates already tried at this depth.
        marginal = marginal.copy()
        for pos, j in enumerate(ranked):
            inc = int(marginal[j])
            if (
                inc <= 0
                or score + int(marginal[ranked[pos : pos + left]].sum()) <= best
            ):
                break
            marginal[j] = 0
            ix = rows[j]
            newly = ix[(keys[ix] & mask) == 0]
            remain = marginal - benefit_by_key[newly].sum(0)
            visit(mask | (1 << int(j)), score + inc, left - 1, np.maximum(0, remain))

    visit(0, 0, min(n, capacity), np.maximum(0, benefit_by_key.sum(0) - 1))
    return list(_ids(selection)), True, float(values[(keys & selection) > 0].sum())
