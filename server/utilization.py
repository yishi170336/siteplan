"""Ground-site overlap and primary assignments for four receiver windows."""

import numpy as np
from ortools.sat.python import cp_model


def _obligations(levels, seed, thresholds, siting=False):
    """Each required probe/link has at least one receiver. Drop supersets.

    Use Python bitsets for candidate sets. A constraint A contained in B
    already ensures B is met. This works even for very dense downlinks.
    """
    masks = set()
    peak = levels[seed].max(axis=0)
    for threshold in thresholds:
        protect = (peak >= threshold).all((0, 1)) if threshold != 0 and siting else True
        for link in range(levels.shape[2]):
            data = levels[:, :, link, :]
            present = (peak[:, link, :] >= threshold) & protect
            if not present.any():
                continue
            packed = np.packbits(
                data[:, present].T >= threshold, axis=1, bitorder="little"
            )
            masks.update(int.from_bytes(row, "little") for row in packed)
    mandatory = 0
    for mask in masks:
        if mask.bit_count() == 1:
            mandatory |= mask
    kept = []
    by_bit = {}
    for mask in sorted(
        (x for x in masks if not x & mandatory), key=lambda x: (x.bit_count(), x)
    ):
        rem = mask
        while rem:
            bit = rem & -rem
            if any(s & mask == s for s in by_bit.get(bit, ())):
                break
            rem ^= bit
        else:
            kept.append(mask)
            by_bit.setdefault(mask & -mask, []).append(mask)
    return mandatory, kept


def _indices(mask):
    while mask:
        bit = mask & -mask
        yield bit.bit_length() - 1
        mask ^= bit


def _choose(levels, seed, burdens, *, costs=None, remote=None, seconds=1.5):
    """Exact covering constraints. Retain a feasible incumbent on timeout."""
    siting = costs is not None
    seed = list(seed)
    if not seed:
        return []
    forced, rows = _obligations(levels, seed, (0, 3, -3), siting)
    if not forced and not rows:
        return seed[:1] if siting else []
    model = cp_model.CpModel()
    use = [model.new_bool_var(str(j)) for j in range(len(levels))]
    for j in _indices(forced):
        model.add(use[j] == 1)
    for row in rows:
        model.add_bool_or([use[j] for j in _indices(row)])
    load = np.rint(burdens * 1_000_000).astype(np.int64)
    total = sum(int(b) * x for b, x in zip(load, use))
    count = sum(use)
    if siting:
        model.add(sum(int(c) * x for c, x in zip(costs, use)) <= int(costs[seed].sum()))
        model.add(
            sum(use[j] for j in np.flatnonzero(remote)) <= int(remote[seed].sum())
        )
        model.add(count <= len(seed))
        budget = int(load[seed].sum())
        model.add(total <= budget)
        # One saved site outweighs any possible change of the secondary score.
        model.minimize(count * (budget + 1) + total)
    else:
        model.minimize(total * (len(use) + 1) + count)
    prior = set(seed)
    for j, x in enumerate(use):
        model.add_hint(x, int(j in prior))
    solver = cp_model.CpSolver()
    solver.parameters.num_workers = 1
    solver.parameters.max_time_in_seconds = seconds
    status = solver.solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return seed
    picked = [j for j, x in enumerate(use) if solver.value(x)]
    if burdens[picked].sum() > burdens[seed].sum() + 1e-9:
        return seed
    return picked


def _volumes(matrix, weights):
    """Area-weighted number of received copies, by station and interference window."""
    return np.column_stack(
        [
            ((matrix[:, :, k, :] >= 0).sum(axis=1) @ weights) / matrix.shape[1]
            for k in range(4)
        ]
    )


def refine_ground(matrix, seed, weights, costs, remote, adjust=None):
    if not seed:
        return [], None, None
    loads = _volumes(matrix, weights)
    # With fixed reach the sum of received copies differs from the excess
    # sum(max(N-1,0)) by the same constant for all feasible choices.
    picks = _choose(matrix, seed, loads.sum(1), costs=costs, remote=remote, seconds=2.5)
    if adjust is not None:
        picks = adjust(matrix, picks)
        loads[picks] = _volumes(matrix[picks], weights)
    primary, info = ground_duties(matrix, picks, weights, seed)
    return picks, primary, info


def ground_duties(matrix, picks, weights, seed):
    if not picks:
        return np.zeros((0, 4), dtype=bool), None
    before = matrix[seed]
    ground = matrix[picks]
    loads = _volumes(ground, weights)
    primary = np.zeros((len(picks), 4), dtype=bool)
    for k in range(4):
        channels = [k]
        duty = _choose(
            ground[:, :, channels], range(len(picks)), loads[:, k], seconds=0.45
        )
        primary[duty, k] = True

    def measure(values, duties=None):
        copies = []
        excess = []
        for k in range(4):
            ok = values[:, :, k] >= 0
            if duties is not None:
                ok &= duties[:, k, None, None]
            count = ok.sum(0)
            area = (count > 0).mean(0) @ weights
            extra = np.maximum(0, count - 1).mean(0) @ weights
            copies.append(round(float(1 + extra / area if area else 0), 3))
            excess.append(float(extra))
        return {"copies": copies, "excess": round(sum(excess), 6)}

    info = {
        "initial": len(seed),
        "moved": len(set(picks) - set(seed)),
        "before": measure(before),
        "after": measure(ground),
        "primary": measure(ground, primary),
        "bands": primary.sum(0).tolist(),
    }
    return primary, info


def practical_selection(incidence, seed, ground_count, costs, areas):
    """Reverse-delete low-value commitments, always recomputing joint losses.

    Coverage of all capture windows and the mean of the individual areas
    have equal weight. A receiver is charged only once per lost cell/window.
    """
    windows = incidence.shape[2]
    width = areas.size
    active = np.ones(len(seed), bool)
    costs = np.asarray(costs)[seed] / 100.0
    is_ground = np.asarray(seed) < ground_count
    count = np.zeros(incidence.shape[1:], np.int32)
    owner = np.zeros_like(count)
    for j, i in enumerate(seed):
        count += incidence[i]
        owner += j * incidence[i]
    # Area-equivalent hurdle per 100 relative cost points. Scaled down for
    # small polygons. A transparent planning preference, not an RF parameter.
    floor = min(float(areas.sum()) * 0.02, 1.0)
    options = []
    for multiplier in (0.0, 0.5, 1.0, 1.5):
        while True:
            links = (count > 0).all(0)
            complete = links.all(0)
            if not active.any() or not multiplier:
                break
            # At a last-receiver probe the sum of station indices is its owner.
            p, b, c = np.nonzero(count == 1)
            station = owner[p, b, c]
            ix = np.unique((station * windows + b) * width + c)
            sid, link, cell = ix // (windows * width), ix // width % windows, ix % width
            benefit = np.bincount(
                sid,
                weights=areas[cell] * links[link, cell] * (0.5 / windows),
                minlength=len(seed),
            )
            ix = np.unique(sid * width + cell)
            sid, cell = ix // width, ix % width
            benefit += np.bincount(
                sid, weights=areas[cell] * complete[cell] * 0.5, minlength=len(seed)
            )
            value = np.where(active, benefit / costs, np.inf)
            # When either duplicate can be removed, retain the cheaper one.
            drop = int(np.lexsort((-costs, value))[0])
            if value[drop] >= floor * multiplier:
                break
            active[drop] = False
            count -= incidence[seed[drop]]
            owner -= drop * incidence[seed[drop]]
        options.append(
            {
                "floor": round(floor * multiplier, 5),
                "ground": int((active & is_ground).sum()),
                "routes": int((active & ~is_ground).sum()),
                "cost": round(costs[active].sum() * 100),
                "mean": round(float(links.mean(0) @ areas / areas.sum() * 100), 5),
                "joint": round(float(complete @ areas / areas.sum() * 100), 5),
            }
        )
        if multiplier == 1.0:
            recommended = [j for j, keep in zip(seed, active) if keep]
    return recommended, options
