export type XY = number[];
export type Site = {
  id: string;
  band?: number;
  window?: number;
  backup?: boolean;
  fleet?: number;
  accessEnd?: XY;
  role?: string;
  upgraded?: boolean;
  probeMasks?: string;
  outside?: string;
  azimuth?: number | null;
  boundaryDistance?: number;
  radiusLimit?: number;
  packingRadius?: number;
  flightRise?: number;
  groundLoss?: number;
  baseId?: string;
  gapReasons?: Record<string, number>;
  thresholdRise?: number[];
  lossArea?: number;
  unique?: number;
  primary?: boolean[];
  kind: "ground" | "uav" | "sat";
  lon: number;
  lat: number;
  alt: number;
  mask: string;
  pct: number;
  height: number;
  road: number;
  slope?: number;
  relief?: number;
  launch?: XY;
  launchDistance?: number;
  elev: number;
  reach: number[];
  track: XY[];
  orb?: { h: number; inc: number; node: number; phase: number };
  windows: number[][];
  duration: number;
  gap: number;
  frames: string;
  ticks: number[];
  extra: string;
};
export type Stat = {
  dayMin?: number[];
  fullSeconds?: number;
  worstTick?: number;
  fixed: number;
  min: number;
  max: number;
  avg: number;
  ever: number;
  gap: number;
  curve: number[];
  passed: boolean;
  never?: number;
  gapArea?: number;
  neverUp?: number;
  neverDown?: number;
  neverS?: number;
  neverKu?: number;
};
export type Summary = {
  id: string;
  area: number;
  created: string;
  center: XY;
  counts: number[];
  passed: boolean;
  version?: string;
};
export type Overlap = { copies: number[]; excess: number };
export type Plan = Summary & {
  filtered?: boolean;
  optimization?: {
    reachProven: boolean;
    minimumProven: boolean;
    lowerBound: number;
    units: number;
    groundPoolArea: number;
    reachableArea: number;
    alternatives: number;
    candidateCells: number;
    packing?: {
      conflicts: number;
      maxOverlap: number;
      overlap: number;
      pairs: number;
      removed?: number;
      locked?: number;
      launchBases?: number;
      extraSites?: number;
      area: number;
      robustArea: number;
      reachProven: boolean;
      minimumProven: boolean;
    };
    space?: {
      candidates: number;
      capacity: number;
      proven: boolean;
      areaHours: number;
    };
    options?: {
      ground: number;
      routes: number;
      area: number;
      units: number;
      percent: number;
      proven: boolean;
    }[];
  };
  boundary?: {
    strict?: boolean;
    width: number;
    retain?: number;
    setback?: number;
    rejected?: number;
    nearest?: number;
    edgeOnly?: number;
    step: number;
    evaluated: number;
    unknown: number;
    points: XY[];
    rings: XY[][];
    ground: string;
    before: number[];
    after: number[];
    network: number[];
    moved: number;
    removed: number;
    sectors?: number;
    insideBefore?: number;
    airGain: number;
  };
  practical?: {
    comparisons: {
      floor: number;
      ground: number;
      routes: number;
      cost: number;
      mean: number;
      joint: number;
    }[];
    reasons: number[];
    areas: number[];
    intermittent: number;
    remoteCandidates: number;
    cost: number;
  };
  task?: unknown; // v2 records use 8-bit reception masks.
  collection?: {
    windows: number[];
    referenceHeight: number;
    referenceEirp: number;
    crossCheck: number;
    dual: boolean[];
    levels: { eirp: number; fixed: number }[];
    requiredEirp: number[];
    realTimeVerified: false;
  };
  utilization?: {
    initial: number;
    moved: number;
    sharedCandidates?: number;
    sharedSelected: number;
    before: Overlap;
    after: Overlap;
    primary: Overlap;
    bands: number[];
  };
  mission?: {
    days: number;
    step: number;
    ticks: number;
    routes: number;
    continuous: boolean;
    allPlatforms: boolean;
    shore: number;
    singleAircraft?: boolean;
    rotation?: {
      loaded: number;
      transit: number;
      reserve: number;
      overlap: number;
      service: number;
      interval: number;
      swap: number;
      cool: number;
      charge: number;
      active: number;
      spare: number;
      fleet: number;
      batteryPairs: number;
      chargers: number;
      weekly: number;
      ready: boolean;
    };
  };
  ring: XY[];
  step: number;
  refined: number;
  shape: XY;
  ids: number[];
  origin: XY;
  spacing: XY;
  points: XY[];
  height: number[];
  weights: number[];
  stats: Stat[];
  details: number[][][];
  nodes: Site[];
  profiles: any[];
  equipment: any;
  limits: number[];
  candidate: number;
  bs: number;
  sensitivity: any[];
  warnings: string[];
  siting?: {
    cells: number[];
    launches: boolean[];
    water: number;
    restricted: number;
    unknown: number;
    groundCandidates: number;
    flightCandidates: number;
    launchCandidates?: number;
  };
  decision?: {
    fullPlan: boolean;
    candidateCoverage: number[];
    marginalFloor?: number;
    stages?: {
      backbone: number;
      infill: number;
      backboneCandidates: number;
      repairCandidates: number;
      repairSelected: number;
      raised: number;
      remote?: number;
      lowerBound: number;
      probes: number;
      retain?: number;
      backboneCoverage: number[];
      groundCoverage: number[];
      originalReceiver: number[];
      candidateJoint: number;
      gapsByTerrain: number[];
      uncoveredArea: number;
    };
    target: number | null;
    maxGap: number;
    singleProbe: boolean;
  };
  frames: {
    frames: string;
    ticks: number[];
    extra: string;
    always: boolean[][];
    gaps: number[][];
    starts?: number[][];
    outages?: number[][];
  };
  optimal: boolean;
};
export type Layers = {
  ground: boolean;
  sat: boolean;
  uav: boolean;
  cover: boolean;
  names: boolean;
  siting: boolean;
  terrain: boolean;
  fringe: boolean;
};
export const labels = [
  "频窗 1",
  "频窗 2",
  "频窗 3",
  "频窗 4",
  "综合覆盖",
  "综合覆盖",
];
export const windowNames = [
  "S · 1995 MHz",
  "Ku · 14250 MHz",
  "S · 2185 MHz",
  "Ku · 11750 MHz",
];
export const captureNames = [...windowNames, "全部频窗", "S 频段", "Ku 频段"];
export const windowLabel = (a: Plan, k: number) =>
  a.collection ? captureNames[k] : labels[k];
export const primaryNames = (n: Site) =>
  n.primary
    ?.flatMap((enabled, i) => (enabled ? [windowNames[i]] : []))
    .join(" / ") || (n.primary ? "备用接收" : undefined);
export const colors = { ground: "#2467a5", sat: "#6f50a4", uav: "#a95b12" };
export const sitingColors = [
  "#4e8ab5",
  "#41816a",
  "#bc8743",
  "#6d7778",
  "#85b8c9",
];
export const sitingLabels = [
  "水域",
  "可建站",
  "坡度或道路受限",
  "高程缺失",
  "岸线缓冲",
];
export const terrainScale = [
  ["低地", "#eceee0"],
  ["300 m", "#c8dab5"],
  ["800 m", "#99b68b"],
  ["1,500 m", "#c3b089"],
  ["3,000 m", "#a69079"],
  ["水域", "#c4dae3"],
];

export function cellCoverage(
  a: Plan,
  t: number,
  k: number,
  mode: number,
  active?: Site,
  daily = false,
) {
  if (daily && mode === 0 && !active) return a.frames.always[k];
  return visibleFrame(a, t, k, mode, active);
}
export const types = { ground: "地面采集站", sat: "天基采集星", uav: "无人机" };
export const pad = (x: number) => String(Math.floor(x)).padStart(2, "0");
export const clock = (s: number) =>
  pad(s / 3600) + ":" + pad((s % 3600) / 60) + ":" + pad(s % 60);
export const stamp = (s: number, weekly = true) =>
  weekly
    ? s === 604800
      ? "第7天 24:00:00"
      : "第" + (1 + Math.floor(s / 86400)) + "天 " + clock(s % 86400)
    : clock(s);
export const duration = (x: number) =>
  (x >= 3600 ? Math.floor(x / 3600) + " 小时 " : "") +
  (x % 3600 >= 60 ? Math.floor((x % 3600) / 60) + " 分 " : "") +
  (x % 60 || x === 0 ? (x % 60) + " 秒" : "");
export const pct = (x: number) =>
  x>0 && x<0.05 ? (x<0.005?"<0.01%":x.toFixed(2)+"%"):
  x > 99.94 && x < 99.9999
    ? x >= 99.995
      ? ">99.99%"
      : x.toFixed(2) + "%"
    : x.toFixed(1) + "%";
export const areaText = (x: number) =>
  x.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: x < 0.1 ? 4 : 2,
  });
export const fmt = (p: number[]) =>
  p[0].toFixed(4) + "° E  " + p[1].toFixed(4) + "° N";
export function position(n: Site, t: number) {
  if (n.kind === "ground") return [n.lon, n.lat];
  if (n.kind === "uav") return n.track[t % 12];
  const o = n.orb!,
    r = 6371 + o.h,
    i = (o.inc * Math.PI) / 180,
    v = (o.phase * Math.PI) / 180 + Math.sqrt(398600.4418 / r ** 3) * 10 * t,
    w = (o.node * Math.PI) / 180 - (2 * Math.PI * t * 10) / 86164.09;
  return [
    ((((w + Math.atan2(Math.sin(v) * Math.cos(i), Math.cos(v))) * 180) /
      Math.PI +
      540) %
      360) -
      180,
    (Math.asin(Math.sin(v) * Math.sin(i)) * 180) / Math.PI,
  ];
}
export const enc = (a: any) =>
  new Blob(["\uFEFF", a], { type: "text/csv;charset=utf-8" });
export function download(name: string, b: Blob) {
  const url = URL.createObjectURL(b),
    el = document.createElement("a");
  el.download = name;
  el.href = url;
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
const cache = new Map<string, string>();
export function decoded(s: string) {
  if (!cache.has(s)) {
    if (cache.size > 4096) cache.clear();
    cache.set(s, atob(s));
  }
  return cache.get(s)!;
}
// Satellite windows may overlap. Use only the original payload masks. The
// aggregate weekly frame in some archived runs also contains ground reception.
const satCache = new WeakMap<Site[], Map<number, Uint8Array>>();
export function satelliteRows(p: Plan) {
  const cached = satCache.get(p.nodes);
  if (cached) return cached;
  const rows = new Map<number, Uint8Array>(),
    stride = Math.ceil(p.ids.length / 8);
  for (const n of p.nodes) {
    if (n.kind !== "sat" || !n.extra) continue;
    const raw = decoded(n.extra);
    n.ticks.forEach((tick, j) => {
      let row = rows.get(tick);
      if (!row) rows.set(tick, (row = new Uint8Array(stride)));
      for (let b = 0; b < stride; b++) row[b] |= raw.charCodeAt(j * stride + b);
    });
  }
  satCache.set(p.nodes, rows);
  return rows;
}
export function getFrame(p: Plan, t: number, n?: Site) {
  const N = p.ids.length,
    a = n || p.frames;
  const row =
    n?.kind === "ground"
      ? decoded(n.mask)
      : n?.kind === "sat"
        ? ""
        : decoded(a.frames).slice((t % 12) * N, ((t % 12) + 1) * N);
  if (!n && p.collection) {
    const sat = satelliteRows(p).get(t);
    return p.ids.map(
      (_, i) => row.charCodeAt(i) | (((sat?.[i >> 3] ?? 0) >> (i % 8)) & 1),
    );
  }
  const ix = a.ticks?.indexOf(t) ?? -1,
    extra = ix < 0 ? "" : decoded(a.extra);
  return p.ids.map(
    (_, j) =>
      (row.charCodeAt(j) || 0) |
      (((extra.charCodeAt(ix * Math.ceil(N / 8) + (j >> 3)) >> (j % 8)) & 1) <<
        (p.collection ? 0 : 4)),
  );
}
export function status(mask: number, k: number, mode: number, current = false) {
  if (current) {
    const required = [1, 2, 4, 8, 15, 5, 10][k];
    return (mask & required) === required;
  }
  const pair = [3, 1, 2, 3][mode];
  const b = k === 4 ? pair * 85 : k === 5 ? pair * 5 : pair << (2 * k);
  return (mask & b) === b;
}
// A visible pass can add a frequency without completing the whole selection.
export function addsCoverage(a: Plan, t: number, k: number) {
  const bits = satelliteRows(a).get(t);
  if (!bits) return false;
  const base = decoded(a.frames.frames),
    start = (t % 12) * a.ids.length;
  return a.ids.some((_, i) => {
    if (!((bits[i >> 3] >> (i % 8)) & 1)) return false;
    const mask = base.charCodeAt(start + i);
    return !status(mask, k, 0, true) && status(mask | 1, k, 0, true);
  });
}
// Count redundancy per link across nodes. For joint mode each direction may be
// supplied by a different receiver, so two independent copies of each are needed.
export function redundant(p: Plan, t: number) {
  const cells = p.ids.length,
    probes = p.decision?.stages?.probes ?? 1,
    seen = new Uint8Array(cells * probes),
    both = new Uint8Array(cells * probes);
  for (const n of p.nodes) {
    const row = n.probeMasks ? decoded(n.probeMasks) : null;
    const offset = n.kind === "uav" ? (t % 12) * cells * probes : 0;
    const frame = row ? [] : getFrame(p, t, n);
    for (let i = 0; i < seen.length; i++) {
      const mask = row ? row.charCodeAt(offset + i) : frame[i % cells];
      both[i] |= seen[i] & mask;
      seen[i] |= mask;
    }
  }
  for (let i = cells; i < both.length; i++) both[i % cells] &= both[i];
  return both.subarray(0, cells);
}
export function contribution(p: Plan, n: Site, t: number, i: number) {
  if (!n.probeMasks) return getFrame(p, t, n)[i];
  const probes = p.decision!.stages!.probes,
    data = decoded(n.probeMasks);
  const offset = n.kind === "uav" ? (t % 12) * probes : 0;
  let mask = 0;
  for (let j = 0; j < probes; j++)
    mask |= data.charCodeAt((offset + j) * p.ids.length + i);
  return mask;
}
// Rebuild the static backbone from the individual receiver masks. Combine
// sites before testing all probes, just as the solver does for the full plan.
export function backbonePlan(p: Plan): Plan {
  const nodes = p.nodes.filter((n) => n.role === "骨干站");
  const cells = p.ids.length,
    probes = p.decision?.stages?.probes ?? 1;
  const links = new Uint8Array(cells * probes);
  for (const n of nodes) {
    const masks = decoded(n.probeMasks ?? n.mask);
    for (let j = 0; j < links.length; j++) links[j] |= masks.charCodeAt(j);
  }
  for (let j = cells; j < links.length; j++) links[j % cells] &= links[j];
  const always = (p.collection ? captureNames : labels).map((_, k) =>
    p.ids.map((_, i) => status(links[i], k, 0, !!p.collection)),
  );
  return {
    ...p,
    filtered: true,
    nodes,
    counts: [nodes.length, 0, 0],
    frames: { ...p.frames, always },
  };
}
// A single receiver can contribute just part of a large cell. Its area
// estimate uses equal probe weights. Acceptance remains all-probe, all-link.
export function receiverFractions(
  a: Plan,
  n: Site,
  t: number,
  k: number,
  mode: number,
) {
  const samples = a.decision?.stages?.probes ?? 1;
  if (!n.probeMasks || samples === 1)
    return visibleFrame(a, t, k, mode, n).map(Number);
  const raw = decoded(n.probeMasks);
  const cells = a.ids.length;
  const start = n.kind === "uav" ? (t % 12) * samples * cells : 0;
  const counts = new Float64Array(cells);
  const matching = (a.collection ? captureTests : receiverTests)[k * 4 + mode];
  for (let j = 0; j < samples * cells; j++) {
    if (matching[raw.charCodeAt(start + j)]) counts[j % cells] += 1 / samples;
  }
  return Array.from(counts);
}
const compileMasks = (current: boolean) =>
  Array.from({ length: 28 }, (_, index) => {
    const k = Math.floor(index / 4),
      mode = index % 4;
    return Array.from({ length: 256 }, (_, mask) =>
      status(mask, k, mode, current),
    );
  });
const captureTests = compileMasks(true),
  receiverTests = compileMasks(false);
export function receiverArea(
  a: Plan,
  n: Site,
  t: number,
  k: number,
  mode: number,
) {
  return receiverFractions(a, n, t, k, mode).reduce(
    (sum, value, i) => sum + value * a.weights[i],
    0,
  );
}
export function visibleFrame(
  p: Plan,
  t: number,
  k: number,
  mode: number,
  n?: Site,
) {
  const mask = mode === 3 && !n ? redundant(p, t) : getFrame(p, t, n);
  return Array.from(mask, (m) => status(m, k, mode, !!p.collection));
}

// A hidden platform must not silently contribute to the displayed result.
// Reconstruct the union per phase and per probe before testing a complete cell.
export function filteredPlan(a: Plan, layers: Layers) {
  if (!a.collection || (layers.ground && layers.uav && layers.sat)) return a;
  const nodes = a.nodes.filter((n) => layers[n.kind]);
  const cells = a.ids.length,
    probes = a.decision?.stages?.probes ?? 1;
  const base = new Uint8Array(cells * probes);
  const add = (row: Uint8Array, n: Site, phase: number) => {
    const raw = decoded(
      n.probeMasks ?? (n.kind === "ground" ? n.mask : n.frames),
    );
    for (let j = 0; j < row.length; j++)
      row[j] |= raw.charCodeAt(phase * row.length + j);
  };
  const compress = (row: Uint8Array) => {
    const bits = row.slice(0, cells);
    for (let j = cells; j < row.length; j++) bits[j % cells] &= row[j];
    return bits;
  };
  for (const n of nodes) if (n.kind === "ground") add(base, n, 0);
  const aircraft = nodes.filter((n) => n.kind === "uav");
  const stable = new Uint8Array(cells).fill(15);
  let series = "";
  for (let t = 0; t < 12; t++) {
    const row = base.slice();
    for (const n of aircraft) add(row, n, t);
    const result = compress(row);
    for (let j = 0; j < cells; j++) stable[j] &= result[j];
    series += String.fromCharCode(...result);
  }
  const frames = {
    ...a.frames,
    frames: btoa(series),
    ticks: layers.sat ? a.frames.ticks : [],
    extra: layers.sat ? a.frames.extra : "",
    always: captureNames.map((_, k) =>
      Array.from(stable, (v) => status(v, k, 0, true)),
    ),
  };
  return {
    ...a,
    filtered: true,
    nodes,
    frames,
    boundary: a.boundary
      ? { ...a.boundary, ground: btoa(String.fromCharCode(...compress(base))) }
      : undefined,
  };
}
