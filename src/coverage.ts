import {
  receiverArea,
  windowLabel,
  decoded,
  status,
  Layers,
  colors,
  Plan,
  position,
  Site,
  XY,
} from "./types";

export type Disc = {
  center: XY;
  radius: number;
  color: string;
  caption?: string;
};
export type Footprint = {
  sets: Disc[][];
  single: boolean;
};
export const kmPerDegree = (lat: number) =>
  111.32 * Math.cos((lat * Math.PI) / 180);
export const equivalentRadius = (area: number) => Math.sqrt(area / Math.PI);

// A disk preserves surveyed area, not the location of every received cell.
// The low-orbit payload points at the study area, not at its sub-satellite point.
function disc(a: Plan, n: Site, t: number, weight: number): Disc {
  return {
    center: n.kind === "sat" ? a.center : position(n, t),
    radius: equivalentRadius(weight * a.area),
    color: colors[n.kind],
  };
}

export function singleDisc(
  a: Plan,
  n: Site,
  t: number,
  k: number,
  mode: number,
) {
  return {
    ...disc(a, n, t, receiverArea(a, n, t, k, mode)),
    caption: n.id + " · " + windowLabel(a, k),
  };
}

// Equal-area discs and terrain contours are mutually exclusive views.
export function footprint(
  a: Plan,
  t: number,
  k: number,
  mode: number,
  daily: boolean,
  n?: Site,
  layers?: Layers,
): Footprint {
  if (n) return { single: true, sets: [[singleDisc(a, n, t, k, mode)]] };
  const steady = daily && mode === 0;
  const rings: Disc[] = [];
  for (const node of a.nodes) {
    if (layers && !layers[node.kind]) continue;
    // A one-window patrol has no four-window disc. Show its route here,
    // and the actual joint gain on the default coverage map.
    if (a.optimization?.packing && node.kind === "uav" && k === 4) continue;
    let service = k,
      band = mode;
    if (a.collection) {
      if (node.kind !== "ground") {
        if (node.kind === "sat" && steady) continue;
        const window = node.kind === "sat" ? 0 : node.window!;
        if (k !== 4 && k !== window && k !== 5 + (window % 2)) continue;
        service = window;
        band = 0;
      }
    } else if (node.kind === "ground") {
      if (a.task && k === 4) service = 5;
      if (!a.task && !mode) band = 1;
    } else if (node.kind === "sat") {
      if (steady || (k !== 4 && k !== 2) || mode === 2) continue;
      service = 2;
      band = 1;
    } else {
      const route = node.band ?? 0;
      if (k === 4 || (k === 5 && a.task)) service = route;
      band = node.window == null ? 1 : 1 + (node.window % 2);
      if (mode && mode !== band) continue;
    }
    if (steady && node.kind === "uav") {
      const probes = node.probeMasks ? (a.decision?.stages?.probes ?? 1) : 1;
      const stable = decoded(node.probeMasks ?? node.mask);
      const size = a.ids.length;
      let w = 0;
      for (let i = 0; i < size * probes; i++) {
        let mask = stable.charCodeAt(i);
        if (node.probeMasks)
          for (let phase = 1; phase < 12; phase++)
            mask &= stable.charCodeAt(phase * size * probes + i);
        if (status(mask, service, band, !!a.collection))
          w += a.weights[i % size] / probes;
      }
      if (w > 0)
        rings.push({ ...disc(a, node, t, w), center: [node.lon, node.lat] });
    } else {
      const ring = singleDisc(a, node, t, service, band);
      if (ring.radius > 0) rings.push(ring);
    }
  }
  return {
    single: false,
    sets: [rings],
  };
}

export function bounds(d: Disc) {
  const [x, y] = d.center,
    dx = d.radius / kmPerDegree(y),
    dy = d.radius / 111.132;
  return [
    [x - dx, y - dy],
    [x + dx, y + dy],
  ];
}

export function networkBounds(sets: Disc[][]) {
  return sets.flatMap((set) => set.flatMap(bounds));
}
export function paintDiscs(
  ctx: CanvasRenderingContext2D,
  shape: Footprint,
  project: (xy: XY) => XY,
  width: number,
  height: number,
  labels = true,
) {
  const full = shape.single ? shape.sets[0][0] : undefined;
  if (full && !full.radius) return;
  const projected = (d: Disc) => {
    const [x, y] = project(d.center);
    const r = Math.abs(
      project([
        d.center[0] + d.radius / kmPerDegree(d.center[1]),
        d.center[1],
      ])[0] - x,
    );
    return [x, y, r];
  };
  ctx.save();
  if (full) {
    const [x, y, r] = projected(full);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = full.color + "32";
    ctx.fill();
    ctx.strokeStyle = "#ffffffdb";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = full.color;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    if (labels && r > 1 && r < 2 * width) {
      const dir = x + r < width - 10 ? 1 : -1;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + dir * r, y);
      ctx.stroke();
      ctx.setLineDash([]);
      const label =
        full.radius < 1
          ? Math.round(1000 * full.radius) + " m"
          : full.radius.toFixed(2) + " km";
      ctx.font = '600 14px "Segoe UI",sans-serif';
      ctx.textAlign = "center";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4;
      const text = (full.caption ?? "") + "  ·  半径 " + label;
      const box = ctx.measureText(text).width + 18;
      const tx = Math.min(
        width - box / 2 - 5,
        Math.max(box / 2 + 5, x + dir * Math.min(r * 0.5, box * 0.7)),
      );
      const ty = Math.max(34, Math.min(height - 36, y - 38));
      ctx.beginPath();
      ctx.roundRect(tx - box / 2, ty - 15, box, 28, 6);
      ctx.fillStyle = "#fffffff5";
      ctx.fill();
      ctx.strokeStyle = full.color + "50";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = full.color;
      ctx.fillText(text, tx, ty + 4);
    }
  } else {
    // A single stroke for each colour retains every intersecting arc without
    // darkening the same pixel repeatedly in dense areas.
    const rings = shape.sets.flat();
    for (const color of new Set(rings.map((d) => d.color))) {
      ctx.beginPath();
      for (const d of rings) {
        if (d.color !== color) continue;
        const [x, y, r] = projected(d);
        if (!r || x + r < 0 || y + r < 0 || x - r > width || y - r > height)
          continue;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, 2 * Math.PI);
      }
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.085;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth =
        color === colors.ground ? (rings.length > 30 ? 1.1 : 1.7) : 2;
      ctx.globalAlpha =
        color === colors.ground ? (rings.length > 30 ? 0.54 : 0.8) : 0.9;
      ctx.stroke();
    }
  }
  ctx.restore();
}
