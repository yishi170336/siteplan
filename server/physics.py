"""Deterministic planning models. All distances in km, RF levels in dBm, f in MHz."""

import numpy as np
from numba import njit, prange

R = 6371.0
C = 299792458.0
# Each bit denotes one simultaneous air-interface capture window. A
# narrowband and three wideband references share the same in-band EIRP.
WINDOWS = (1995, 14250, 2185, 11750)
PROFILES = [
    dict(name=f"{'S' if f < 3000 else 'Ku'} · {f} MHz", freq=f, bw=bw, tx=30.0)
    for f, bw in zip(WINDOWS, (25000, 1000000, 1000000, 1000000))
]
F = np.array([p["freq"] for p in PROFILES])
B = np.array([p["bw"] for p in PROFILES])
# Interpolated engineering assumptions for virtual multichannel stations.
EQUIPMENT = {
    "ground": {
        "name": "原配置对照",
        "ref": "原地面接收链路",
        "nf": [6, 10, 6, 10],
        "gain": [8, 17, 8, 17],
        "feed": 2,
        "height": 30,
    },
    "fixed": {
        "name": "骨干站 / 补盲站",
        "ref": "ESMW 级 18 GHz 选件与分频低噪前端",
        "nf": [3, 4, 3, 4],
        "gain": [8, 17, 8, 17],
        "feed": 2,
        "height": 40,
        "infillHeight": 15,
    },
    "uav": {
        "name": "无人机",
        "ref": "SP145 单频窗 / M350 级单机",
        "nf": [8, 14, 8, 14],
        "gain": [3, 9, 3, 9],
        "feed": 1.5,
        "height": 65,
        "bandwidthMHz": 40,
    },
    "sat": {
        "name": "天基监测星",
        "ref": "假设 S 频段低轨载荷 · 3GPP TR 38.821 表 6.1.1.1-2 量级",
        "gt": -4.9,
        "minEl": 15,
        "heights": [600, 1200],
        "beamWidth": 8.832,
        "capacity": 6,
    },
}
SNR = 6
RESERVE = 5


def threshold(kind):
    return -174.0 + 10 * np.log10(B) + np.array(EQUIPMENT[kind]["nf"]) + SNR + RESERVE


def fspl(f, d):
    return 32.45 + 20 * np.log10(f) + 20 * np.log10(np.maximum(d, 0.001))


def knife(v):
    return np.where(v > -0.78, 6.9 + 20 * np.log10(np.hypot(v - 0.1, 1) + v - 0.1), 0.0)


@njit(cache=True, parallel=True)
def terrain_profile(dem, offset, step, origin, target, horizontal, refine):
    """Bilinear DEM profiles. Each ray has the same resolution in any batch."""
    out = np.empty_like(horizontal)
    for i in prange(len(target)):
        for j in range(len(origin)):
            length = horizontal[i, j]
            n = min(
                150 if refine else 43,
                max(8, int(np.ceil(length / (0.09 if refine else 0.25)))),
            )
            dx = (target[i, 0] - origin[j, 0]) / step
            dy = (target[i, 1] - origin[j, 1]) / step
            x0 = (origin[j, 0] - offset[0]) / step
            y0 = (origin[j, 1] - offset[1]) / step
            dz = target[i, 2] - origin[j, 2]
            curve = length * length / (2 * R * 4 / 3)
            v = -1.0e3
            for k in range(1, n):
                f = k / n
                x = max(0.0, min(dem.shape[1] - 1.0, x0 + f * dx))
                y = max(0.0, min(dem.shape[0] - 1.0, y0 + f * dy))
                a = min(int(x), dem.shape[1] - 2)
                b = min(int(y), dem.shape[0] - 2)
                u, w = x - a, y - b
                lower = (1 - u) * dem[b, a] + u * dem[b, a + 1]
                upper = (1 - u) * dem[b + 1, a] + u * dem[b + 1, a + 1]
                h = (1 - w) * lower + w * upper
                obstruction = h - origin[j, 2] - f * dz + curve * f * (1 - f)
                v = max(v, obstruction * np.sqrt(2 / (length * f * (1 - f))))
            out[i, j] = v
    return out


def clearances(model, origin, target, refine=False):
    """Pairwise terrain paths. Origin = transmitter; target = receiver. XYZ in km."""
    delta = target[:, None, :] - origin[None, :, :]
    d = np.maximum(np.linalg.norm(delta, axis=2), 0.001)
    horizontal = np.maximum(np.linalg.norm(delta[:, :, :2], axis=2), 0.001)
    el = np.rad2deg(np.arctan2(delta[:, :, 2] - horizontal**2 / (2 * R), horizontal))
    az = np.rad2deg(np.arctan2(delta[:, :, 0], delta[:, :, 1])) % 360
    v = terrain_profile(
        model.dem, model.offset, model.hstep, origin, target, horizontal, refine
    )
    return d, az, el, v


def medium(f, d, v, clutter):
    w = 299.792458 / f / 1000
    dif = knife(v / np.sqrt(w))
    # Clear air plus an assumed light-rain case; Earth-space uses a separate slant factor.
    air = (0.007 if f < 6000 else 0.048) * d
    return fspl(f, d), dif, clutter, air


def levels(tx, gain, parts, feed):
    return tx + gain - sum(parts) - feed


def point_coords(lon, lat):
    a = np.deg2rad(lon)
    b = np.deg2rad(lat)
    return np.stack((np.cos(a) * np.cos(b), np.sin(a) * np.cos(b), np.sin(b)), axis=-1)


def orbit(t, orb):
    """Circular orbit propagated in a rotating Earth frame (relative epoch, no live TLE)."""
    r = R + orb["h"]
    i = np.deg2rad(orb["inc"])
    phase = np.deg2rad(orb["phase"]) + np.sqrt(398600.4418 / r**3) * t
    node = np.deg2rad(orb["node"]) - 2 * np.pi * t / 86164.09
    x = np.cos(phase)
    y = np.sin(phase) * np.cos(i)
    return np.stack(
        (
            x * np.cos(node) - y * np.sin(node),
            y * np.cos(node) + x * np.sin(node),
            np.sin(phase) * np.sin(i),
        ),
        axis=-1,
    )


def to_ll(p):
    return np.stack(
        [
            np.rad2deg(np.arctan2(p[..., 1], p[..., 0])),
            np.rad2deg(np.arcsin(np.clip(p[..., 2], -1, 1))),
        ],
        axis=-1,
    )


def sat_budget(unit, orbit_xyz, h, aim=None):
    """Narrow S reference, same calibrated source as the terrestrial evaluation."""
    dvec = orbit_xyz[:, None, :] * (R + h) - unit[None, :, :] * R
    d = np.linalg.norm(dvec, axis=2)
    el = np.rad2deg(np.arcsin(np.clip(np.sum(dvec * unit, axis=2) / d, -1, 1)))
    direction = dvec / d[:, :, None]
    if aim is None:
        axis = direction.mean(1, keepdims=True)
    else:
        a = orbit_xyz[:, None, :] * (R + h) - aim[None, :, :] * R
        axis = (a / np.linalg.norm(a, axis=2, keepdims=True)).mean(1, keepdims=True)
    axis /= np.linalg.norm(axis, axis=2, keepdims=True)
    squint = np.rad2deg(np.arccos(np.clip(np.sum(direction * axis, axis=2), -1, 1)))
    loss = np.minimum(30, 12 * (squint / EQUIPMENT["sat"]["beamWidth"]) ** 2)
    margin = (
        PROFILES[0]["tx"]
        - 30
        - loss
        + EQUIPMENT["sat"]["gt"]
        + 228.6
        - fspl(F[0], d)
        - 2
        - 10 * np.log10(B[0])
        - SNR
        - RESERVE
    )
    return np.where(el >= EQUIPMENT["sat"]["minEl"], margin, -300.0)


@njit(cache=True, parallel=True)
def _swath(probes, paths, h, cutoff, beam, budget):
    """Same link as sat_budget, aimed at cell centres, weakest probe per cell."""
    result = np.empty((len(paths), probes.shape[1]), dtype=np.float32)
    for i in prange(len(paths)):
        x, y, z = paths[i] * (R + h)
        a = b = c = 0.0
        for u, v, w in probes[0]:
            dx = x - u * R
            dy = y - v * R
            dz = z - w * R
            d = np.sqrt(dx * dx + dy * dy + dz * dz)
            a += dx / d
            b += dy / d
            c += dz / d
        norm = np.sqrt(a * a + b * b + c * c)
        for j in range(probes.shape[1]):
            margin = 1e3
            for q in range(probes.shape[0]):
                u, v, w = probes[q, j]
                dx = x - u * R
                dy = y - v * R
                dz = z - w * R
                d = np.sqrt(dx * dx + dy * dy + dz * dz)
                if dx * u + dy * v + dz * w < cutoff * d:
                    margin = -300.0
                    break
                cos_angle = (dx * a + dy * b + dz * c) / (d * norm)
                angle = np.rad2deg(np.arccos(min(1.0, max(-1.0, cos_angle))))
                margin = min(
                    margin,
                    budget - 20 * np.log10(d) - min(30.0, 12 * (angle / beam) ** 2),
                )
                if margin < -3:
                    # No retained sensitivity scenario can see this cell.
                    break
            result[i, j] = margin
    return result


def satellite_swath(probes, paths, h):
    eq = EQUIPMENT["sat"]
    budget = (
        PROFILES[0]["tx"]
        - 30
        + eq["gt"]
        + 228.6
        - fspl(F[0], 1.0)
        - 2
        - 10 * np.log10(B[0])
        - SNR
        - RESERVE
    )
    return _swath(
        probes, paths, h, np.sin(np.deg2rad(eq["minEl"])), eq["beamWidth"], budget
    )
