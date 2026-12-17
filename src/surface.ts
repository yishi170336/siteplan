import { contours, trace } from "./contours";
import {
  Plan,
  Site,
  XY,
  decoded,
  status,
  receiverFractions,
  cellCoverage,
  satelliteRows,
  sitingColors,
  colors,
} from "./types";

type Painter = CanvasRenderingContext2D;
type Project = (xy: XY) => XY;

export function paintField(
  c: Painter,
  a: Plan,
  project: Project,
  values: ArrayLike<number | boolean>,
  fill: string,
  stroke?: string,
  margins?: number[],
) {
  const paths = contours(a.points, a.spacing, values, margins);
  trace(c, paths, project, true);
  c.fillStyle = fill;
  c.fill("evenodd");
  if (stroke) {
    c.strokeStyle = stroke;
    c.lineWidth = 1.35;
    c.stroke();
  }
}

function exterior(
  a: Plan,
  t: number,
  k: number,
  mode: number,
  steady: boolean,
  active?: Site,
) {
  const count = a.boundary!.points.length;
  const seen = new Uint8Array(count),
    both = new Uint8Array(count);
  for (const n of active ? [active] : a.nodes) {
    if (!n.outside) continue;
    const data = decoded(n.outside);
    const ix = n.kind === "sat" ? n.ticks.indexOf(t) : -1;
    if (n.kind === "sat" && (steady || ix < 0)) continue;
    for (let i = 0; i < count; i++) {
      let bits = data.charCodeAt(i);
      if (n.kind === "uav") {
        if (steady) {
          for (let j = 1; j < 12; j++) bits &= data.charCodeAt(j * count + i);
        } else bits = data.charCodeAt((t % 12) * count + i);
      } else if (n.kind === "sat") {
        bits =
          (data.charCodeAt(ix * Math.ceil(count / 8) + (i >> 3)) >> (i % 8)) &
          1;
      }
      both[i] |= seen[i] & bits;
      seen[i] |= bits;
    }
  }
  return Array.from(mode === 3 ? both : seen, (b) => status(b, k, mode, true));
}

export function paintSurface(
  c: Painter,
  a: Plan,
  project: Project,
  t: number,
  k: number,
  mode: number,
  daily: boolean,
  active: Site | undefined,
  siting: boolean,
  fringe: boolean,
  hatch = false,
) {
  const steady = daily && mode === 0 && !active;
  c.save();
  if (fringe && !siting && a.boundary) {
    c.save();
    const b = a.boundary;
    trace(c, [...b.rings, a.ring], project);
    c.clip("evenodd");
    const values = exterior(a, t, k, mode, steady, active);
    trace(
      c,
      contours(
        b.points,
        a.spacing.map((v) => (v * b.step) / a.step),
        values,
      ),
      project,
      true,
    );
    c.fillStyle = "#6173882b";
    c.fill("evenodd");
    c.strokeStyle = "#52677d9b";
    c.setLineDash([4, 4]);
    c.lineWidth = 1.2;
    c.stroke();
    c.restore();
    trace(c, b.rings, project);
    c.setLineDash([2, 5]);
    c.strokeStyle = "#52677d77";
    c.lineWidth = 1;
    c.stroke();
    c.setLineDash([]);
  }
  trace(c, [a.ring], project);
  c.clip();
  if (siting && a.siting) {
    c.fillStyle = "#41816a16";
    c.fill();
    for (const j of [2, 3, 4, 0]) {
      paintField(
        c,
        a,
        project,
        a.siting.cells.map((v) => v === j),
        sitingColors[j] + "65",
      );
    }
  } else if (active) {
    const values = receiverFractions(a, active, t, k, mode);
    // A light rim indicates cells reached by just some probes.
    if (values.some((v) => v > 0 && v < 0.9999)) {
      paintField(
        c,
        a,
        project,
        values.map((v) => v > 0),
        colors[active.kind] + "25",
      );
    }
    paintField(
      c,
      a,
      project,
      values.map((v) => v > 0.9999),
      colors[active.kind] + "57",
      colors[active.kind],
    );
  } else {
    const cells = cellCoverage(a, t, k, mode, undefined, daily);
    c.fillStyle = "#c96b491c";
    c.fill();
    const margins =
      steady && k === 4 && !a.filtered && a.collection
        ? a.collection.requiredEirp.map((v) => a.collection!.referenceEirp - v)
        : undefined;
    const outline = contours(a.points, a.spacing, cells, margins);
    trace(c, outline, project, true);
    c.save();
    c.clip("evenodd");
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.fillStyle = "#17816b3d";
    c.fill("evenodd");
    if (
      a.collection &&
      mode !== 3 &&
      a.nodes.some((n) => n.kind !== "ground")
    ) {
      const ground = a.boundary && decoded(a.boundary.ground);
      const base = decoded(a.frames.frames);
      const sat = cells.map(
        (v, i) =>
          v &&
          !steady &&
          !status(base.charCodeAt((t % 12) * a.ids.length + i), k, mode, true),
      );
      const extra = cells.map(
        (v, i) =>
          v &&
          !sat[i] &&
          !!ground &&
          !status(ground.charCodeAt(i), k, mode, true),
      );
      if (extra.some(Boolean)) {
        paintField(c, a, project, extra, "#ea9b32ad", "#995913");
      }
      if (sat.some(Boolean))
        paintField(c, a, project, sat, "#9256e3ca", "#55308e");
    }
    c.restore();
    trace(c, outline, project, true);
    c.strokeStyle = "#267967bf";
    c.lineWidth = 1.2;
    c.stroke();
    // Show the satellite-only reception mask, including overlap, independently
    // of the selected network metric. The solid violet layer is the net gain.
    if (hatch) {
      const bits = satelliteRows(a).get(t);
      if (bits) {
        const values = a.ids.map((_, i) => (bits[i >> 3] >> (i % 8)) & 1);
        if (!values.every(Boolean)) {
          trace(c, contours(a.points, a.spacing, values), project, true);
          c.strokeStyle = "#7441a9";
          c.lineWidth = 1.6;
          c.stroke();
          c.clip("evenodd");
        }
        const scale = c.getTransform().a || 1;
        const width = c.canvas.width / scale,
          height = c.canvas.height / scale;
        const step = Math.max(18, Math.min(width, height) / 44);
        c.beginPath();
        for (let x = 0; x <= width + height; x += step) {
          c.moveTo(x, 0);
          c.lineTo(x - height, height);
        }
        c.lineWidth = step * 0.065;
        c.strokeStyle = "rgba(100,55,156,.38)";
        c.stroke();
      }
    }
  }
  c.restore();
}
