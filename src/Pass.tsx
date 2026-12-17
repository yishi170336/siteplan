import { ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  Plan,
  Site,
  areaText,
  pct,
  stamp,
  decoded,
  position,
  satelliteRows,
  clock,
} from "./types";

type Sample = { tick: number; base: number; gain: number; satellite: number };
type Window = { start: number; end: number; peak: number };
export type PassSelection = { tick: number; included: boolean };
type Schedule = { passes: Window[]; values: Map<number, Sample>; best: number };
const cache = new WeakMap<Plan, Schedule>();

// Compare exactly the same tick, receiver windows and probe requirements.
// In a tie prefer a close pass, so the satellite's real ground track is visible.
function schedule(a: Plan) {
  const cached = cache.get(a);
  if (cached) return cached;
  const rows = satelliteRows(a),
    base = decoded(a.frames.frames),
    N = a.ids.length;
  const satellites = a.nodes.filter((n) => n.kind === "sat");
  const scores = new Map<number, number>();
  for (const node of satellites)
    for (const t of node.ticks) {
      const pos = position(node, t);
      const distance = Math.hypot(
        (pos[0] - a.center[0]) * Math.cos((a.center[1] * Math.PI) / 180),
        pos[1] - a.center[1],
      );
      scores.set(t, Math.min(distance, scores.get(t) ?? Infinity));
    }
  const values = new Map<number, Sample>(),
    passes: Window[] = [];
  const better = (t: number, u: number) => {
    const d = values.get(t)!.gain - values.get(u)!.gain;
    return Math.abs(d) < 1e-10 ? scores.get(t)! < scores.get(u)! : d > 0;
  };
  let best = -1;
  for (const t of [...rows.keys()].sort((x, y) => x - y)) {
    const sat = rows.get(t)!,
      offset = (t % 12) * N;
    let groundAir = 0,
      gain = 0,
      satellite = 0;
    for (let i = 0; i < N; i++) {
      const has = base.charCodeAt(offset + i) & 1;
      if (has) groundAir += a.weights[i];
      if ((sat[i >> 3] >> (i % 8)) & 1) {
        satellite += a.weights[i];
        if (!has) gain += a.weights[i];
      }
    }
    if (!satellite) continue;
    values.set(t, { tick: t, base: groundAir, gain, satellite });
    const last = passes.at(-1);
    if (!last || t !== last.end + 1) passes.push({ start: t, end: t, peak: t });
    else {
      last.end = t;
      if (better(t, last.peak)) last.peak = t;
    }
    if (best < 0 || better(t, best)) best = t;
  }
  const result = { passes, values, best };
  cache.set(a, result);
  return result;
}

export function peakPass(a: Plan, site?: Site, at?: number) {
  const data = schedule(a);
  if (at != null && data.values.has(at) && (!site || site.ticks.includes(at)))
    return at;
  return data.best;
}

export function PassPanel({
  a,
  value,
  change,
  close,
}: {
  a: Plan;
  value: PassSelection;
  change: (p: PassSelection) => void;
  close: () => void;
}) {
  const { passes, values } = schedule(a);
  const { tick: t, included } = value;
  const sample = values.get(t)!;
  const index = passes.findIndex((p) => t >= p.start && t <= p.end);
  const pass = passes[index];
  const move = (d: number) =>
    change({
      ...value,
      tick: passes[(index + d + passes.length) % passes.length].peak,
    });
  const current = a.nodes
    .filter((n) => n.kind === "sat" && n.ticks.includes(t))
    .map((n) => n.id);
  const total = sample.base + sample.gain;
  return (
    <section className="legend floating pass-panel" aria-label="过境覆盖对比">
      <div className="pass-head">
        <img src="/stations/sat.png" alt="" />
        <h3>过境对比</h3>
        <span>1995 MHz</span>
        <button title="退出卫星对比" onClick={close}>
          <X />
        </button>
      </div>
      <div className="pass-switch" aria-label="同一时刻覆盖对比">
        <button
          aria-pressed={!included}
          onClick={() => change({ ...value, included: false })}
        >
          地面与无人机<b>{pct(100 * sample.base)}</b>
        </button>
        <button
          aria-pressed={included}
          onClick={() => change({ ...value, included: true })}
        >
          加入卫星<b>{pct(total * 100)}</b>
        </button>
      </div>
      <div className="pass-gain">
        <span>
          <i />
          过境新增 <b>{areaText(sample.gain * a.area)} km²</b>
        </span>
        <span>
          +
          {Number(
            (sample.gain * 100).toFixed(
              sample.gain > 0 && sample.gain < 0.001 ? 3 : 1,
            ),
          )}{" "}
          个百分点
        </span>
      </div>
      <div className="pass-time">
        <button
          title="上一次过境"
          disabled={passes.length < 2}
          onClick={() => move(-1)}
        >
          <ChevronLeft />
        </button>
        <span title={current.join("、")}>
          {current.length > 1 ? current.length + " 星" : current[0]}
        </span>
        <strong>{stamp(t * 10, true)}</strong>
        <span>
          {index + 1} / {passes.length}
        </span>
        <button
          title="下一次过境"
          disabled={passes.length < 2}
          onClick={() => move(1)}
        >
          <ChevronRight />
        </button>
      </div>
      <div className="pass-range">
        <span>{clock((pass.start % 8640) * 10)}</span>
        <input
          type="range"
          min={pass.start}
          max={pass.end}
          disabled={pass.start === pass.end}
          value={t}
          step={1}
          aria-label="本次过境时刻"
          onChange={(e) => change({ ...value, tick: +e.target.value })}
        />
        <span>{clock((pass.end % 8640) * 10)}</span>
      </div>
      <div className="pass-note">
        {included ? "紫色为卫星独立补足的区域" : "当前仅显示地面与无人机覆盖"} ·
        仅此时刻
      </div>
    </section>
  );
}
