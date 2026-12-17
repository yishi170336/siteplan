import { useMemo } from "react";
import { fromLonLat } from "ol/proj";
import { getDistance } from "ol/sphere";
import {
  Plan,
  Site,
  XY,
  pct,
  position,
  getFrame,
  satelliteRows,
} from "./types";

const width = 236,
  height = 136;
const world = 2 * Math.PI * 6378137;
const mercator = (p: XY) => {
  const [x, y] = fromLonLat(p);
  return [0.5 + x / world, 0.5 - y / world];
};

// The sub-satellite point can travel tens of kilometres in one time step.
// Fit the entire pass in a separate, fixed map frame. Never rescale the
// station map to follow the spacecraft or pin a satellite to a false position.
function projection(center: XY, sites: Site[], key: string) {
  const [x, y] = mercator(center);
  const relative = (p: XY) => {
    const [u, v] = mercator(p);
    return [u - x - Math.round(u - x), v - y];
  };
  const tracks = key.split(",").map((entry) => {
    const [index, start, end] = entry.split("/").map(Number);
    const node = sites[index];
    const line = Array.from({ length: end - start }, (_, j) =>
      relative(position(node, start + j)),
    );
    return { node, start, line };
  });
  const fit = tracks
    .flatMap((r) => r.line)
    .reduce(
      (s, [dx, dy]) =>
        Math.max(
          s,
          Math.abs(dx) / (width / 2 - 21),
          Math.abs(dy) / (height / 2 - 18),
        ),
      1 / 20000,
    );
  const scale = 1 / fit;
  const point = ([u, v]: XY) => [width / 2 + u * scale, height / 2 + v * scale];
  const z = Math.min(10, Math.max(1, Math.ceil(Math.log2(scale / 256))));
  const n = 2 ** z,
    size = scale / n;
  const tiles = [];
  for (
    let i = Math.floor((x - width / (2 * scale)) * n);
    i < (x + width / (2 * scale)) * n;
    i++
  ) {
    for (
      let j = Math.floor((y - height / (2 * scale)) * n);
      j < (y + height / (2 * scale)) * n;
      j++
    ) {
      if (j < 0 || j >= n) continue;
      const [left, top] = point([i / n - x, j / n - y]);
      tiles.push({
        src: `/map/${z}/${((i % n) + n) % n}/${j}.png?style=3`,
        left,
        top,
        size,
      });
    }
  }
  return {
    tiles,
    tracks: tracks.map((r) => ({ ...r, line: r.line.map(point) })),
  };
}

export function OrbitInset({
  plan,
  tick,
  active,
}: {
  plan: Plan;
  tick: number;
  active?: Site;
}) {
  const key = plan.nodes
    .flatMap((n, index) => {
      if (
        n.kind !== "sat" ||
        (active && n.id !== active.id) ||
        !n.ticks.includes(tick)
      )
        return [];
      const w = n.windows.find(([lo, hi]) => lo <= tick * 10 && tick * 10 < hi);
      return w ? [index + "/" + w[0] / 10 + "/" + w[1] / 10] : [];
    })
    .join(",");
  const frame = useMemo(
    () => (key ? projection(plan.center, plan.nodes, key) : null),
    [key, plan],
  );
  if (!frame) return null;
  const { tracks, tiles } = frame;
  const bits = active ? null : satelliteRows(plan).get(tick);
  const samples = active ? getFrame(plan, tick, active) : null;
  const share = plan.weights.reduce(
    (v, w, i) =>
      v +
      ((samples ? samples[i] & 1 : ((bits?.[i >> 3] ?? 0) >> (i % 8)) & 1)
        ? w
        : 0),
    0,
  );
  const ids = tracks.map((r) => r.node.id).join("、");
  const distance =
    getDistance(plan.center, position(tracks[0].node, tick)) / 1000;
  return (
    <section className="orbit-inset floating" aria-label="卫星过境模拟">
      <div className="orbit-title">
        <strong>
          {tracks.length > 1 ? tracks.length + " 星" : ids} 过境中
        </strong>
        <span>1995 MHz</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ids + " 星下点轨迹"}
      >
        {tiles.map(({ left, top, src, size }) => (
          <image
            key={src + left}
            href={src}
            x={left}
            y={top}
            width={size + 0.4}
            height={size + 0.4}
            preserveAspectRatio="none"
          />
        ))}
        {tracks.map(({ node, start, line }) => {
          const path = line.map((p) => p.join(","));
          return (
            <g key={node.id} fill="none" stroke="#68449d">
              <polyline
                points={path.join(" ")}
                strokeDasharray="4 4"
                strokeWidth="1.6"
              />
              <polyline
                points={path.slice(0, tick - start + 1).join(" ")}
                strokeWidth="2"
              />
            </g>
          );
        })}
        <circle
          cx={width / 2}
          cy={height / 2}
          r="4.7"
          fill="#134d43"
          stroke="white"
          strokeWidth="2"
        />
        {tracks.map(({ node, start, line }) => {
          const [cx, cy] = line[tick - start];
          return (
            <image
              key={node.id}
              data-station={node.id}
              x={cx - 21}
              y={cy - 21}
              href="/stations/sat.png"
              width="42"
              height="42"
            />
          );
        })}
      </svg>
      <div className="orbit-caption">
        <span>
          卫星覆盖 <strong>{pct(share * 100)}</strong>
        </span>
        {tracks.length === 1 && (
          <span title="星下点到选区中心的地表距离">
            距中心 {distance.toFixed(distance < 10 ? 1 : 0)} km
          </span>
        )}
      </div>
    </section>
  );
}
