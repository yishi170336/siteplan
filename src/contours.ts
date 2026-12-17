import Delaunator from "delaunator";
import type { XY } from "./types";

type Mesh = {
  positions: XY[];
  owner: number[];
  triangles: Uint32Array;
  halfedges: Int32Array;
};
const meshes = new WeakMap<XY[], Mesh>();

// Triangulate in local kilometres at the actual sample positions. A short
// extension of the nearest sample covers cut cells. All rendering is clipped
// to the surveyed polygon. No extension contributes to the area statistics.
function triangulate(samples: XY[], spacing: XY) {
  const cached = meshes.get(samples);
  if (cached) return cached;
  const [x0, y0] = samples[0];
  const local = samples.map(([x, y]) => [
    (x - x0) / spacing[0],
    (y - y0) / spacing[1],
  ]);
  const owner = samples.map((_, i) => i);
  const near = new Map<
    number,
    { x: number; y: number; dist: number; i: number }
  >();
  local.forEach(([x, y], i) => {
    for (let u = Math.ceil(x - 2.25); u <= x + 2.25; u++)
      for (let v = Math.ceil(y - 2.25); v <= y + 2.25; v++) {
        const key = u * 100000 + v,
          dist = (x - u) ** 2 + (y - v) ** 2;
        if (dist < (near.get(key)?.dist ?? Infinity))
          near.set(key, { x: u, y: v, dist, i });
      }
  });
  for (const { x, y, dist, i } of near.values())
    if (dist > 1.05) {
      local.push([x, y]);
      owner.push(i);
    }
  const xs = local.map((p) => p[0]),
    ys = local.map((p) => p[1]);
  for (const x of [Math.min(...xs) - 6, Math.max(...xs) + 6])
    for (const y of [Math.min(...ys) - 6, Math.max(...ys) + 6]) {
      local.push([x, y]);
      owner.push(-1);
    }
  const { triangles, halfedges } = Delaunator.from(local);
  const positions = local.map(([x, y]) => [
    x0 + x * spacing[0],
    y0 + y * spacing[1],
  ]);
  const mesh = { positions, owner, triangles, halfedges };
  meshes.set(samples, mesh);
  return mesh;
}

const next = (edge: number) => (edge % 3 === 2 ? edge - 2 : edge + 1);
// March triangle edges, following each closed boundary individually. Holes
// and islands are independent rings, including isolated single samples.
export function contours(
  samples: XY[],
  spacing: XY,
  values: ArrayLike<number | boolean>,
  margins?: number[],
) {
  if (!samples.length) return [];
  const { positions, owner, triangles, halfedges } = triangulate(
    samples,
    spacing,
  );
  const high = owner.map((i) => i >= 0 && Number(values[i]) >= 0.5);
  const visited = new Uint8Array(triangles.length);
  const rings: XY[][] = [];
  for (let i = 0; i < triangles.length; i++) {
    if (visited[i] || !high[triangles[i]] || high[triangles[next(i)]]) continue;
    const line: XY[] = [];
    let edge = i;
    while (edge >= 0 && !visited[edge]) {
      visited[edge] = 1;
      const a = positions[triangles[edge]],
        b = positions[triangles[next(edge)]];
      const positive = margins?.[owner[triangles[edge]]];
      const negative = margins?.[owner[triangles[next(edge)]]];
      // Interpolate the 0 dB crossing only where both link estimates exist.
      // Discrete classifications and missing measurements retain the midpoint.
      const fraction =
        positive != null &&
        positive >= 0 &&
        negative != null &&
        negative < 0 &&
        negative > -299
          ? Math.min(0.9, Math.max(0.1, positive / (positive - negative)))
          : 0.5;
      line.push([
        a[0] + fraction * (b[0] - a[0]),
        a[1] + fraction * (b[1] - a[1]),
      ]);
      const e = next(edge);
      edge = halfedges[high[triangles[next(e)]] ? e : next(e)];
    }
    if (edge === i && line.length >= 3) rings.push(line);
  }
  return rings;
}

export function trace(
  ctx: CanvasRenderingContext2D,
  rings: XY[][],
  project: (p: XY) => XY,
  rounded = false,
) {
  ctx.beginPath();
  for (const ring of rings) {
    if (!ring.length) continue;
    const pts = ring.map(project);
    let [x, y] = pts[pts.length - 1];
    if (rounded) {
      ctx.moveTo((x + pts[0][0]) / 2, (y + pts[0][1]) / 2);
      for (let i = 0; i < pts.length; i++) {
        [x, y] = pts[i];
        const [u, v] = pts[(i + 1) % pts.length];
        ctx.quadraticCurveTo(x, y, (x + u) / 2, (y + v) / 2);
      }
    } else {
      ctx.moveTo(x, y);
      for (const [u, v] of pts) ctx.lineTo(u, v);
    }
    ctx.closePath();
  }
}
