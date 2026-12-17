import { OrbitInset } from "./OrbitInset";
import { lazy, Suspense, useEffect, useRef, useState, useMemo } from "react";
import { LivePanel, Breakdown, useLive } from "./Mission";
import { PassPanel, peakPass, PassSelection } from "./Pass";
import { footprint, bounds } from "./coverage";
import { createRoot } from "react-dom/client";
import {
  Radio,
  RadioTower,
  Box,
  SlidersHorizontal,
  Clock3,
  Satellite,
  Layers,
  MountainSnow,
  LocateFixed,
  Globe2,
  Map as MapIcon,
  Search,
  Plus,
  Minus,
  Download,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Play,
  Pause,
  X,
  Undo2,
  Trash2,
  Spline,
  SquareDashed,
  PenTool,
  Circle,
  Maximize2,
  FileText,
  FileJson,
  Table2,
  Image as Pic,
  Database,
  MapPinned,
  Waypoints,
  Eye,
  EyeOff,
} from "lucide-react";
import { MapView, MapProps, API } from "./MapView";
import { Globe } from "./Globe";
import { Basis, CellInfo, SiteInfo, TerrainInfo } from "./Info";
import {
  XY,
  Plan,
  Site,
  Summary,
  Layers as Flags,
  fmt,
  position,
  types,
  colors,
  sitingLabels,
  sitingColors,
  terrainScale,
  filteredPlan,
  cellCoverage,
  receiverArea,
  receiverFractions,
  primaryNames,
  windowLabel,
  windowNames,
  backbonePlan,
  labels,
  pct,
  areaText,
  addsCoverage,
  clock,
  stamp,
  download,
  enc,
} from "./types";
import { readCircle, selectionArea, radiusText } from "./selection";
import "./style.css";
const ModelPreview = lazy(() => import("./ModelPreview"));
// Keep the optional device panel and its polling off in the planning UI.
const showLiveStatus = false;
const kinds = ["ground", "sat", "uav"] as const;
const tools = [
  ["poly", "多边形", Waypoints],
  ["box", "矩形", SquareDashed],
  ["circle", "圆形", Circle],
  ["free", "自由绘制", PenTool],
] as const;
const initialFlags = {
  ground: true,
  sat: true,
  uav: true,
  names: true,
  cover: true,
  siting: false,
  terrain: false,
  fringe: false,
};
const blank: XY[] = [];
const delay = (t: number) => new Promise((resolve) => setTimeout(resolve, t));
function overhead(sat: Site | undefined, center: XY) {
  if (!sat) return 3600;
  const score = (t: number) => {
    const [x, y] = position(sat, t);
    return Math.hypot(
      (x - center[0]) * Math.cos((center[1] * Math.PI) / 180),
      y - center[1],
    );
  };
  const firstDay = sat.ticks.filter((t) => t < 8640);
  return (firstDay.length ? firstDay : sat.ticks).reduce(
    (best, t) => (score(t) < score(best) ? t : best),
    sat.ticks[0],
  );
}
function Timeline({
  plan,
  orbit,
  selected,
  t,
  set,
  playing,
  setPlaying,
}: {
  plan: Plan;
  orbit: boolean;
  selected?: Site;
  t: number;
  set: (t: number) => void;
  playing: boolean;
  setPlaying: (v: boolean) => void;
}) {
  const day = Math.floor(t / 8640),
    within = t % 8640,
    offset = day * 86400;
  const [speed, speedTo] = useState(100);
  useEffect(() => {
    if (!playing) return;
    let v = t * 100;
    const h = setInterval(() => {
      v = (v + speed) % ((plan.mission?.ticks ?? 8640) * 100);
      set(Math.floor(v / 100));
    }, 100);
    return () => clearInterval(h);
  }, [speed, playing, plan]);
  const sats = plan.nodes.filter(
    (n) =>
      n.kind === "sat" &&
      (!selected || n.id === selected.id) &&
      (orbit || !plan.collection),
  );
  const starts = sats
    .flatMap((n) => n.windows.map((w) => w[0] / 10))
    .sort((a, b) => a - b);
  const next = starts.find((start) => start > t) ?? starts[0];
  return (
    <section className="timeline floating" aria-label="模拟时间">
      <button
        className="play"
        title={playing ? "暂停" : "播放"}
        onClick={() => setPlaying(!playing)}
      >
        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
      </button>
      <div className="time">
        <b>{clock(within * 10)}</b>
        {plan.mission ? (
          <select
            aria-label="仿真日期"
            value={day}
            onChange={(e) => {
              setPlaying(false);
              set(+e.target.value * 8640 + within);
            }}
          >
            {Array.from({ length: plan.mission.days }, (_, j) => (
              <option key={j} value={j}>
                第 {j + 1} 天
              </option>
            ))}
          </select>
        ) : (
          <span>仿真时间 · 24 h</span>
        )}
      </div>
      <div className="track">
        <div className="track-line">
          <i style={{ width: (within / 8639) * 100 + "%" }} />
          {sats.flatMap((n) =>
            n.windows
              .filter(([start, end]) => end > offset && start < offset + 86400)
              .map(([start, end]) => [
                Math.max(0, start - offset),
                Math.min(86400, end - offset),
              ])
              .map(([start, end]) => (
                <span
                  title={n.id + " " + clock(start) + " – " + clock(end)}
                  key={n.id + start}
                  style={{
                    left: start / 864 + "%",
                    width: Math.max(0.38, (end - start) / 864) + "%",
                  }}
                />
              )),
          )}
          <b style={{ left: (within / 8639) * 100 + "%" }} />
        </div>
        <input
          type="range"
          min="0"
          max="8639"
          value={within}
          aria-label="仿真时间"
          onChange={(e) => {
            setPlaying(false);
            set(day * 8640 + +e.target.value);
          }}
        />
        <div className="ticks">
          {["00:00", "04:00", "08:00", "12:00", "16:00", "20:00", "24:00"].map(
            (s) => (
              <span key={s}>{s}</span>
            ),
          )}
        </div>
      </div>
      {orbit && next != null && (
        <button
          className="next-pass"
          aria-label="跳至下次过境"
          title={"下次过境 · " + stamp(next * 10)}
          onClick={() => {
            setPlaying(false);
            set(next);
          }}
        >
          <Satellite />
          <span>下次过境</span>
          <ChevronRight />
        </button>
      )}
      <select
        aria-label="播放速度"
        value={speed}
        onChange={(e) => speedTo(+e.target.value)}
      >
        {[30, 100, 300, 600, 1200, 3600].map((x) => (
          <option key={x} value={x}>
            {x}×
          </option>
        ))}
      </select>
    </section>
  );
}
function App() {
  const map = useRef<API>(null),
    seq = useRef(0);
  const [a, plan] = useState<Plan>(),
    [draft, edit] = useState<XY[] | null>(null),
    [tool, choose] = useState(""),
    [modal, show] = useState(""),
    [clockOpen, setTimeline] = useState(false),
    [filters, setFilters] = useState(false),
    [menu, open] = useState(""),
    [globe, view] = useState(false);
  const [regularTick, time] = useState(3600),
    [playing, play] = useState(false),
    [weekly, showDaily] = useState(true),
    [coreOnly, showCore] = useState(false),
    [networkBand, band] = useState(4),
    [networkMode, link] = useState(0),
    [siteBand, setSiteBand] = useState(4),
    [siteMode, setSiteMode] = useState(1),
    [equalArea, setRoundView] = useState(false),
    [chosenLayers, layers] = useState<Flags>(initialFlags);
  const [active, site] = useState<Site>(),
    [point, inspectTerrain] = useState<XY>(),
    [index, cell] = useState(-1),
    [jobs, history] = useState<Summary[]>([]),
    [busy, work] = useState<any>(),
    [error, fail] = useState(""),
    [mouse, coord] = useState<XY>([116.21, 39.99]),
    [info, data] = useState<any>({});
  const [query, search] = useState(""),
    [found, results] = useState<any[]>([]),
    [panel, collapse] = useState(window.innerWidth <= 820),
    [image, snapshot] = useState(""),
    [nodeTab, toggle] = useState(""),
    [full, maximize] = useState(false);
  const [previewModel, showModel] = useState(false);
  const [circlePreview, previewCircle] = useState<XY[]>();
  const [comparison, compare] = useState<PassSelection>();
  const timeline = !comparison && clockOpen,
    daily = !comparison && weekly,
    roundView = !comparison && equalArea,
    k = comparison ? 0 : active ? siteBand : networkBand,
    mode = comparison ? 0 : active ? siteMode : networkMode,
    tick = comparison?.tick ?? regularTick;
  const flags = useMemo(
    () =>
      comparison
        ? {
            ...initialFlags,
            names: chosenLayers.names,
            sat: comparison.included,
          }
        : chosenLayers,
    [chosenLayers, comparison?.included],
  );
  const hasPass =
    !!a?.collection && a.nodes.some((n) => n.kind === "sat" && n.ticks?.length);
  function openComparison(n?: Site) {
    if (!a || !hasPass) return;
    const at = peakPass(a, n, n || (timeline && !daily) ? tick : undefined);
    if (at < 0) return;
    reset();
    play(false);
    compare({ tick: at, included: true });
    if (window.innerWidth <= 820) collapse(true);
  }
  const ready = !!a && !draft && !tool,
    ring = draft ?? a?.ring ?? blank;
  const comparingAir =
    !comparison &&
    !active &&
    !coreOnly &&
    daily &&
    k === 4 &&
    mode === 0 &&
    !roundView &&
    flags.cover &&
    flags.ground &&
    flags.sat &&
    !flags.terrain &&
    !flags.siting;
  function compareAir(include: boolean) {
    reset();
    play(false);
    setTimeline(false);
    showDaily(true);
    setRoundView(false);
    band(4);
    link(0);
    layers({ ...initialFlags, names: flags.names, uav: include });
    if (window.innerWidth <= 820) collapse(true);
  }
  function reset() {
    showModel(false);
    compare(undefined);
    showCore(false);
    site(undefined);
    inspectTerrain(undefined);
    cell(-1);
    open("");
    toggle("");
  }
  function draw(v: string) {
    if (v && window.innerWidth <= 820) collapse(true);
    reset();
    play(false);
    view(false);
    previewCircle(undefined);
    choose(v);
    fail("");
  }
  function clear() {
    draw("");
    edit([]);
    band(4);
    link(0);
  }
  async function load(id: string, poly?: XY[]) {
    const token = ++seq.current;
    work({ pct: 0, message: "读取离线数据" });
    show("");
    reset();
    fail("");
    play(false);
    view(false);
    try {
      if (poly) {
        const res = await fetch("/api/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ring: poly }),
        });
        if (!res.ok) throw Error("未能提交选区，请检查边界。");
        id = (await res.json()).id;
      }
      for (;;) {
        const res = await fetch("/api/run/" + id);
        if (!res.ok) throw Error("无法读取测算结果");
        const result = await res.json();
        if (token !== seq.current) return;
        if (result.state === "error") throw Error(result.message);
        if (!result.state) {
          plan(result);
          setFilters(false);
          setTimeline(false);
          coord(result.center);
          edit(null);
          choose("");
          layers(initialFlags);
          setRoundView(false);
          band(4);
          link(0);
          showDaily(true);
          collapse(window.innerWidth <= 820);
          const n = result.nodes.find((n: Site) => n.kind === "sat");
          time(overhead(n, result.center));

          break;
        }
        work(result);
        await delay(380);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : "无法完成测算");
    } finally {
      if (token === seq.current) work(null);
    }
  }
  useEffect(() => {
    const run = new URLSearchParams(window.location.search).get("plan") ?? "";
    load(/^[a-f0-9]{12}$/.test(run) ? run : "demo");
    fetch("/api/info")
      .then((r) => r.json())
      .then(data);
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        show("");
        reset();
        choose("");
        maximize(false);
        setFilters(false);
      }
    }
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    const cancel = new AbortController();
    if (!query.trim()) {
      results([]);
      return;
    }
    const t = setTimeout(
      () =>
        fetch("/api/names?q=" + encodeURIComponent(query), {
          signal: cancel.signal,
        })
          .then((r) => r.json())
          .then(results)
          .catch(() => {}),
      200,
    );
    return () => {
      clearTimeout(t);
      cancel.abort();
    };
  }, [query]);
  const showFringe =
    flags.fringe &&
    flags.cover &&
    !flags.siting &&
    !flags.terrain &&
    (!roundView || mode === 3);
  function toggleFringe() {
    setRoundView(false);
    layers({
      ...flags,
      terrain: false,
      siting: false,
      cover: true,
      fringe: !showFringe,
    });
    if (!active) reset();
  }
  function popup(which: string) {
    open("");
    play(false);
    if (which === "测算记录")
      fetch("/api/runs")
        .then((r) => r.json())
        .then(history);
    if (which === "导出成果") snapshot(map.current!.capture());
    show(which);
  }
  const coreView =
    coreOnly &&
    daily &&
    mode === 0 &&
    !active &&
    !globe &&
    flags.cover &&
    !flags.siting &&
    !flags.terrain;
  const visible = useMemo(() => {
    if (!a) return a;
    const filtered = filteredPlan(a, flags);
    return coreView ? backbonePlan(filtered) : filtered;
  }, [coreView, a, flags.ground, flags.uav, flags.sat]);
  const orbitEnabled = !!(
    ready &&
    hasPass &&
    flags.sat &&
    !flags.siting &&
    !flags.terrain &&
    (!active || active.kind === "sat") &&
    (k === 0 || k === 4 || k === 5)
  );
  const showPass =
    orbitEnabled &&
    !!visible &&
    (comparison || (timeline && (!daily || !!active))) &&
    visible.nodes.some(
      (n) =>
        n.kind === "sat" &&
        (!active || active.id === n.id) &&
        n.ticks.includes(tick),
    );
  const hatch = !!(
    showPass &&
    !comparison &&
    !active &&
    mode === 0 &&
    !roundView &&
    flags.cover
  );
  const discsEnabled =
    roundView &&
    flags.cover &&
    mode !== 3 &&
    !flags.siting &&
    !flags.terrain &&
    ready;
  const discTick =
    active?.kind === "ground" || (!active && daily && mode === 0) ? 0 : tick;
  const circles = useMemo(
    () =>
      discsEnabled && visible
        ? footprint(visible, discTick, k, mode, daily, active, flags)
        : undefined,
    [discsEnabled, visible, discTick, k, mode, daily, active, flags],
  );
  useEffect(() => {
    if (globe || !a || !ready) return;
    if (
      showFringe &&
      a.boundary &&
      !circles &&
      !flags.siting &&
      !flags.terrain
    ) {
      map.current?.fit(a.boundary.rings.flat(), !!active);
      return;
    }
    if (!active) {
      if (index < 0) map.current?.fit(a.ring);
      return;
    }
    const d = circles?.sets[0][0];
    if (d?.radius) {
      const focus = bounds(d);
      if (active.accessEnd) focus.push(active.accessEnd);
      if (active.launch) focus.push(active.launch);
      map.current?.fit(focus, true);
    } else if (active.kind !== "sat" && a.optimization) {
      const fractions = receiverFractions(a, active, tick, k, mode);
      const focus: XY[] = [[active.lon, active.lat]];
      if (active.launch) focus.push(active.launch, ...active.track);
      a.points.forEach(([x, y], i) => {
        if (fractions[i] <= 0) return;
        focus.push(
          [x - a.spacing[0] * 0.72, y - a.spacing[1] * 0.72],
          [x + a.spacing[0] * 0.72, y + a.spacing[1] * 0.72],
        );
      });
      map.current?.fit(focus.length > 1 ? focus : a.ring, true);
    } else map.current?.fit(a.ring, true);
  }, [
    active,
    siteBand,
    siteMode,
    roundView,
    globe,
    a,
    ready,
    showFringe,
    flags.siting,
    flags.terrain,
    !!comparison,
    timeline,
  ]);
  const livePlan = showLiveStatus && ready && a?.collection ? a : undefined;
  const live = useLive(livePlan?.id);
  const props: MapProps = {
    compare: !!comparison,
    hatch,
    circles,
    timeline,
    ring,
    plan: ready ? visible : undefined,
    allNodes: a?.nodes,
    tick,
    k,
    mode,
    daily,
    tool,
    layers: flags,
    active,
    onCirclePreview: previewCircle,
    onRing: (p) => {
      previewCircle(undefined);
      edit(p);
      choose("");
      collapse(false);
    },
    onPick: (p, i, n) => {
      if (comparison && n) time(comparison.tick);
      if (n && !flags.terrain && !flags.siting) {
        pick(n);
        return;
      }
      reset();
      if (flags.terrain) inspectTerrain(p);
      cell(i);
      play(false);
    },
    onMouse: coord,
    onView: reset,
  };
  const current =
    visible &&
    (active
      ? receiverArea(visible, active, tick, k, mode) * 100
      : cellCoverage(visible, tick, k, mode, active, daily).reduce(
          (s, v, i) => s + (v ? visible.weights[i] * 100 : 0),
          0,
        ));
  const previewRing =
    tool === "circle"
      ? (circlePreview ?? blank)
      : tool === "edit" && circlePreview
        ? circlePreview
        : ring;
  const circularRegion = useMemo(() => readCircle(previewRing), [previewRing]);
  const itemArea =
    tool && circlePreview
      ? selectionArea(circlePreview)
      : draft?.length
        ? selectionArea(draft)
        : draft
          ? 0
          : a?.area || 0;
  const sizeError =
    draft?.length && circularRegion
      ? itemArea < 0.005
        ? "圆形选区过小，请将半径增至 40 米以上。"
        : itemArea > 50000
          ? "圆形选区超过 5 万平方公里，请将半径缩至约 126 公里以内。"
          : ""
      : "";
  const pick = (n: Site) => {
    compare(undefined);
    showCore(false);
    if (a?.collection) {
      setSiteBand(
        n.kind === "sat" ? 0 : n.kind === "uav" ? n.window! : networkBand,
      );
      setSiteMode(0);
    } else {
      setSiteBand(n.kind === "sat" ? 2 : (n.band ?? (a?.task ? 5 : 4)));
      setSiteMode(n.kind === "ground" && a?.task ? 0 : 1);
    }
    setRoundView(false);
    inspectTerrain(undefined);
    play(false);
    site(n);
    cell(-1);
    toggle("");
    layers({
      ...flags,
      [n.kind]: true,
      cover: true,
      terrain: false,
      siting: false,
    });
    if (n.kind === "sat") {
      setTimeline(true);
      time(n.ticks.includes(tick) ? tick : overhead(n, a!.center));
    }
    if (window.innerWidth <= 820) collapse(true);
  };
  const title = active
    ? (active.role ?? types[active.kind]) + " " + active.id
    : point
      ? "地形测点"
      : "测点 " +
        String(index + 1).padStart(3, "0") +
        (visible !== a ? " · 全网数据" : "");
  function save(kind: string) {
    if (!a) return;
    if (kind === "图像") {
      const tag = document.createElement("a");
      tag.href = image;
      tag.download = "部署地图.png";
      tag.click();
    } else if (kind === "清单") {
      const rows = a.nodes.map((n) =>
        [
          n.id,
          types[n.kind],
          ...position(n, tick),
          n.alt,
          n.orb?.inc,
          n.orb?.node,
          n.orb?.phase,
          n.kind === "uav" ? (n.fleet ?? 2) : 1,
          n.launch?.[0],
          n.launch?.[1],
          stamp(tick * 10, !!a.mission),
          n.role,
          n.kind === "ground" ? n.height : undefined,
          n.azimuth ?? "",
          n.boundaryDistance ?? "",
          n.radiusLimit ?? "",
          n.thresholdRise?.join(" / ") ?? "",
          n.lossArea ?? "",
          n.packingRadius ?? "",
          n.flightRise ?? "",
          n.groundLoss ?? "",
          n.baseId ?? "",
          Object.keys(n.gapReasons ?? {}).join(" / "),
          n.window != null
            ? windowNames[n.window]
            : n.band == null
              ? (primaryNames(n) ?? "")
              : labels[n.band],
        ].join(","),
      );
      download(
        "站点清单.csv",
        enc(
          [
            "编号,类型,经度,纬度,海拔米,倾角度,升交点度,初相位度,数量,起降点经度,起降点纬度,仿真时刻,地面站用途,天线挂高米,接收方位角度,距选区边界公里,接收半径上限公里,四窗门限增量dB（1995/14250/2185/11750）,撤除损失平方公里,地面站间距核验半径公里,机载门限增量dB,地面独立贡献平方公里,保障站,补缺原因,值守频窗",
            ...rows,
          ].join("\r\n"),
        ),
      );
    } else if (kind === "地理数据") {
      const feature = (type: string, coordinates: any, properties: any) => ({
        type: "Feature",
        geometry: { type, coordinates },
        properties,
      });
      const features = [
        feature("Polygon", [a.ring], { area: a.area }),
        ...a.nodes.flatMap((n) => [
          feature("Point", [...position(n, tick), n.alt], {
            id: n.id,
            type: n.kind,
            role: n.role,
            mast: n.kind === "ground" ? n.height : undefined,
            azimuth: n.azimuth,
            boundaryDistanceKm: n.boundaryDistance,
            radiusLimitKm: n.radiusLimit,
            packingRadiusKm: n.packingRadius,
            flightRiseDb: n.flightRise,
            groundLossKm2: n.groundLoss,
            baseId: n.baseId,
            gapReasonsKm2: n.gapReasons,
            thresholdRiseDb: n.thresholdRise,
            lossAreaKm2: n.lossArea,
            second: tick * 10,
            fleet: n.fleet,
            captureWindow:
              n.window != null
                ? windowNames[n.window]
                : n.band == null
                  ? primaryNames(n)
                  : labels[n.band],
            ...n.orb,
          }),
          ...(n.accessEnd
            ? [
                feature("LineString", [[n.lon, n.lat], n.accessEnd], {
                  id: n.id,
                  type: "potential-access",
                }),
              ]
            : []),
          ...(n.launch
            ? [feature("Point", n.launch, { id: n.id, type: "launch" })]
            : []),
          ...(n.track
            ? [
                feature(
                  "LineString",
                  n.track.map((v) => [...v, n.alt]),
                  { id: n.id },
                ),
              ]
            : []),
        ]),
        ...a.points.map((v, i) =>
          feature("Point", v, {
            cell: i + 1,
            continuous: a.frames.always[4][i],
            windows: a.collection
              ? a.frames.always.slice(0, 4).map((r) => r[i])
              : undefined,
            dualCheck: a.collection?.dual[i],
            requiredEirpDbm: a.collection?.requiredEirp[i],
            gap: a.frames.gaps[4][i],
            outageSeconds: a.frames.outages?.[4][i],
            longestStartTick: a.frames.starts?.[4][i],
            siting: a.siting?.cells[i],
            launchable: a.siting?.launches[i],
          }),
        ),
      ];
      download(
        "站点部署测算.geojson",
        new Blob([JSON.stringify({ type: "FeatureCollection", features })], {
          type: "application/geo+json",
        }),
      );
    } else window.print();
  }
  return (
    <>
      <main
        className={(panel ? "compact " : "") + (full ? "fullscreen" : "")}
        onClick={() => menu && open("")}
      >
        <header>
          <div className="brand">
            <RadioTower />
            <h1>站点部署测算</h1>
          </div>
          <nav>
            <button
              className="on"
              onClick={() => {
                show("");
                map.current?.fit(ring);
              }}
            >
              测算地图
            </button>
            <button onClick={() => popup("测算记录")}>测算记录</button>
            <button disabled={!a} onClick={() => popup("模型与依据")}>
              模型与依据
            </button>
          </nav>
          {livePlan && (
            <button
              className="live-open"
              title="采集状态"
              aria-label="采集状态"
              onClick={() => popup("采集状态")}
            >
              <span
                className={
                  "signal-dot " +
                  (live?.error
                    ? "err"
                    : live?.data?.stations.length
                      ? "online"
                      : "")
                }
              />
              <span>采集状态</span>
              <b aria-live="polite">
                {live?.error
                  ? "不可用"
                  : !live?.data
                    ? "检查中"
                    : live.data.stations.length
                      ? live.data.stations.length + " 站上报"
                      : live.data.last
                        ? "已中断"
                        : "未接入"}
              </b>
            </button>
          )}
          <button
            className="offline"
            title="本地数据"
            aria-label="本地数据"
            onClick={() => popup("本地数据")}
          >
            <Database />
            <span>本地数据</span>
          </button>
          <button
            className="export"
            aria-label="导出成果"
            title="导出成果"
            disabled={!ready || !!busy}
            onClick={() => popup("导出成果")}
          >
            <Download />
            <span>导出成果</span>
          </button>
        </header>
        <div className="workspace">
          <aside>
            <div className="sidebar-head">
              <h2>{ready && a?.id === "demo" ? "示例选区" : "采集区域"}</h2>
            </div>
            <div className="scroll">
              <div className="area">
                {previewRing.length > 0 && (
                  <div className="big">
                    {areaText(itemArea)} <span>km²</span>
                    {circularRegion && (
                      <span className="selection-radius">
                        半径 {radiusText(circularRegion.radius)}
                      </span>
                    )}
                  </div>
                )}
                <div className="area-tools">
                  <button
                    onClick={() => draw("poly")}
                    aria-label="多边形选区"
                    aria-pressed={tool === "poly"}
                  >
                    <Waypoints />
                    多边形
                  </button>
                  <button
                    onClick={() => draw("circle")}
                    aria-label="圆形选区"
                    aria-pressed={tool === "circle"}
                  >
                    <Circle />
                    圆形
                  </button>
                  <button disabled={!ring.length} onClick={() => draw("edit")}>
                    <PenTool />
                    编辑边界
                  </button>
                </div>
              </div>
              {ready && a ? (
                <>
                  <div className="block">
                    <div className="section-title">
                      <h3>站点部署</h3>
                      <button
                        className="action"
                        onClick={() => popup("方案分析")}
                      >
                        方案分析
                        <ChevronRight />
                      </button>
                    </div>
                    <div className="numbers" aria-label="部署清单">
                      {kinds.map((kind, i) => {
                        return (
                          <button
                            key={kind}
                            aria-expanded={nodeTab === kind}
                            className={nodeTab === kind ? "sel" : ""}
                            onClick={() => {
                              reset();
                              toggle(nodeTab === kind ? "" : kind);
                            }}
                          >
                            <img
                              className="station-icon"
                              src={"/stations/" + kind + ".png"}
                              alt=""
                            />
                            <span className="node-name">
                              {["地面站", "采集卫星", "无人机"][i]}
                              {a.optimization?.packing && (
                                <small>
                                  {["常驻覆盖", "过境补充", "机动补缺"][i]}
                                </small>
                              )}
                            </span>
                            <strong>
                              {kind === "uav" &&
                                a.mission?.rotation &&
                                a.mission.routes > 0 && (
                                  <span className="route-count">
                                    {a.mission.routes} 条航线 ·{" "}
                                  </span>
                                )}
                              {a.counts[i]}
                              <span>{["座", "颗", "架"][i]}</span>
                            </strong>
                            <ChevronDown size={15} />
                          </button>
                        );
                      })}
                    </div>
                    {nodeTab && (
                      <div className="list">
                        {nodeTab === "ground" && a.decision?.stages && (
                          <p>
                            骨干站 {a.decision.stages.backbone} 座　
                            {a.boundary?.setback ? "常规站" : "补盲站"}{" "}
                            {a.decision.stages.infill} 座
                            {a.boundary?.nearest != null && (
                              <>
                                <br />
                                最近一座距边界 {a.boundary.nearest.toFixed(
                                  2,
                                )}{" "}
                                km
                              </>
                            )}
                          </p>
                        )}
                        {a.practical && nodeTab === "uav" && !a.counts[2] && (
                          <p>
                            {!a.optimization?.packing
                              ? "没有符合补盲条件的航线。"
                              : !a.counts[0]
                                ? "没有可依托的地面站。"
                                : !a.siting?.flightCandidates
                                  ? "未找到可达缺口且满足起降和航路条件的航线。"
                                  : "候选航线未能在区外接收限制下带来足够的四窗持续覆盖。"}
                          </p>
                        )}
                        {nodeTab === "uav" &&
                          a.mission &&
                          a.mission.routes > 0 && (
                            <p>
                              {a.optimization?.packing?.locked != null
                                ? "保留全部地面站，每座保障站最多支持一条航线。点选可查看补缺原因和面积。"
                                : a.mission.singleAircraft
                                  ? "每条航线 1 架，按连续巡航测算。"
                                  : "历史方案按航线显示，重新测算可改为每条 1 架。"}
                            </p>
                          )}
                        {a.nodes
                          .filter((n) => n.kind === nodeTab)
                          .map((n) => (
                            <button
                              key={n.id}
                              className="line"
                              onClick={() => pick(n)}
                            >
                              <b>{n.id}</b>
                              {n.kind === "sat"
                                ? n.alt / 1000 +
                                  " km · " +
                                  n.windows.length +
                                  " 次过境"
                                : n.band != null
                                  ? (n.window != null
                                      ? windowNames[n.window]
                                      : labels[n.band]) +
                                    " · " +
                                    (n.baseId ?? (n.backup ? "备份" : "补盲"))
                                  : n.role
                                    ? n.role + " · " + n.height + " m"
                                    : fmt([n.lon, n.lat])}
                              <ChevronRight />
                            </button>
                          ))}
                        {a.practical &&
                          nodeTab === "sat" &&
                          (hasPass ? (
                            <button
                              className="line pass-entry"
                              onClick={() => openComparison()}
                            >
                              <Satellite />
                              查看过境对比
                              <ChevronRight />
                            </button>
                          ) : (
                            <p>
                              {a.counts[1]
                                ? "按共享过境资源估算。"
                                : "过境未增加采集时间。"}
                            </p>
                          ))}
                        {!a.practical &&
                          !a.nodes.some((n) => n.kind === nodeTab) && (
                            <p>该组合未选用此类节点。</p>
                          )}
                      </div>
                    )}
                    {a.siting && (
                      <button
                        className="action siting-toggle"
                        aria-pressed={flags.siting}
                        onClick={() => {
                          reset();
                          layers({
                            ...flags,
                            cover: true,
                            terrain: false,
                            siting: !flags.siting,
                          });
                        }}
                      >
                        <Layers size={16} />
                        {flags.siting ? "返回覆盖图" : "部署条件"}
                      </button>
                    )}
                    <button
                      className="action siting-toggle terrain-toggle"
                      aria-pressed={flags.terrain}
                      onClick={() => {
                        reset();
                        play(false);
                        view(false);
                        layers({
                          ...flags,
                          cover: true,
                          siting: false,
                          terrain: !flags.terrain,
                        });
                      }}
                    >
                      <MountainSnow size={16} />
                      地形与水系
                    </button>
                  </div>
                  {a.collection && a.optimization?.packing?.locked == null && (
                    <p className="legacy-note">
                      历史方案 · 重新测算可按地面、天基、机动顺序优化站距与补缺
                    </p>
                  )}
                  {!a.collection && (
                    <p className="legacy-note">
                      旧版结果 · 重新测算可使用当前模型
                    </p>
                  )}
                  <div className="block coverage">
                    <div className="overall">
                      <h3>
                        {a.optimization?.packing?.locked != null &&
                        a.counts[2] > 0
                          ? "巡航在位覆盖"
                          : a.mission
                            ? "全周持续覆盖"
                            : "全天持续覆盖"}
                      </h3>
                      <b>{pct(a.stats[4].fixed)}</b>
                    </div>
                    {a.optimization?.packing?.locked != null &&
                      a.counts[2] > 0 && (
                        <p className="patrol-note">
                          按全周连续巡航估算，未计换电与轮换。
                        </p>
                      )}
                    <div className="coverage-bar" aria-hidden="true">
                      <i
                        style={{
                          width:
                            (a.decision?.stages?.groundCoverage[4] ??
                              a.stats[4].fixed) + "%",
                        }}
                      />
                      {a.decision?.stages && (
                        <i
                          className="air-part"
                          style={{
                            width:
                              Math.max(
                                0,
                                a.stats[4].fixed -
                                  a.decision.stages.groundCoverage[4],
                              ) + "%",
                          }}
                        />
                      )}
                    </div>
                    {a.optimization?.packing &&
                      a.decision?.stages &&
                      !!a.boundary?.airGain && (
                        <div
                          className="air-compare"
                          role="group"
                          aria-label="机动补缺对比"
                        >
                          <button
                            aria-pressed={comparingAir && !flags.uav}
                            onClick={() => compareAir(false)}
                          >
                            地面 + 天基
                            <b>{pct(a.decision.stages.groundCoverage[4])}</b>
                          </button>
                          <button
                            aria-pressed={comparingAir && flags.uav}
                            onClick={() => compareAir(true)}
                          >
                            加入无人机
                            <b>
                              +
                              {(
                                a.stats[4].fixed -
                                a.decision.stages.groundCoverage[4]
                              ).toFixed(1)}{" "}
                              个百分点
                            </b>
                          </button>
                        </div>
                      )}
                    <div className="area-line">
                      <span>已覆盖</span>
                      <b>
                        {areaText(
                          a.practical?.areas[0] ??
                            (a.area * a.stats[4].fixed) / 100,
                        )}{" "}
                        km²
                      </b>
                    </div>
                    <div className="area-line">
                      <span>未覆盖</span>
                      <b>
                        {areaText(
                          a.practical
                            ? Math.max(0, a.area - a.practical.areas[0])
                            : a.area * (1 - a.stats[4].fixed / 100),
                        )}{" "}
                        km²
                      </b>
                    </div>
                    {a.boundary && (
                      <>
                        {a.boundary.airGain > 0 && (
                          <div className="area-line">
                            <span>其中无人机补盲</span>
                            <b>{areaText(a.boundary.airGain)} km²</b>
                          </div>
                        )}
                        <button
                          className="area-line fringe-toggle"
                          aria-pressed={showFringe}
                          title={
                            a.boundary.strict
                              ? "地面站各频窗分别核验。点击查看全网在边界外 4 km 的接收情况"
                              : "数字为全网四窗持续覆盖面积，点击查看当前图层的区外覆盖"
                          }
                          onClick={toggleFringe}
                        >
                          <span>
                            {showFringe ? (
                              <Eye size={15} />
                            ) : (
                              <EyeOff size={15} />
                            )}
                            {a.boundary.strict
                              ? "地面站区外覆盖"
                              : "区外覆盖 · " + a.boundary.width + " km 内"}
                          </span>
                          <b>
                            {areaText(
                              a.boundary.strict
                                ? Math.max(...a.boundary.after.slice(0, 4))
                                : a.boundary.network[4],
                            )}{" "}
                            km²
                          </b>
                        </button>
                      </>
                    )}
                    {a.mission && !a.mission.continuous && (
                      <button
                        className="target-gap"
                        onClick={() => {
                          const focus = 4;
                          const gaps = a.frames.gaps[focus],
                            i = gaps.indexOf(Math.max(...gaps));
                          reset();
                          setRoundView(false);
                          band(focus);
                          link(0);
                          showDaily(false);
                          play(false);
                          view(false);
                          layers(initialFlags);
                          setTimeline(true);
                          time(a.frames.starts![focus][i]);
                          cell(i);
                          map.current?.go(
                            a.points[i],
                            Math.min(14, 12 - Math.log2(a.step)),
                          );
                          if (window.innerWidth <= 820) collapse(true);
                        }}
                      >
                        定位未覆盖区域 <LocateFixed size={15} />
                      </button>
                    )}
                    {a.warnings.some((v) => v.includes("地形文件缺失")) && (
                      <p className="warn">高程数据不全，覆盖仅供参考</p>
                    )}
                  </div>
                </>
              ) : (
                <div className="howto">
                  <p>
                    {tool
                      ? "圈画完成后即可开始测算。"
                      : sizeError ||
                        (draft?.length
                          ? "选区已绘制，可开始测算。"
                          : "在地图上圈出采集范围。")}
                  </p>
                  {a && (
                    <button
                      onClick={() => {
                        draw("");
                        edit(null);
                        map.current?.fit(a.ring);
                      }}
                    >
                      恢复上次结果
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="run">
              <button
                className="primary"
                disabled={!ring.length || !!busy || !!tool || !!sizeError}
                onClick={() => load("", ring)}
              >
                {busy ? "测算中…" : ready ? "重新测算" : "开始部署测算"}
              </button>
            </div>
          </aside>
          <section className={"stage" + (timeline ? " time-open" : "")}>
            <MapView ref={map} {...props} />
            {globe && ready && <Globe {...props} />}
            {showPass && visible && (
              <OrbitInset plan={visible} tick={tick} active={active} />
            )}
            <button
              title={panel ? "展开部署面板" : "收起部署面板"}
              className="collapse"
              onClick={() => collapse(!panel)}
            >
              {panel ? <ChevronRight /> : <ChevronLeft />}
              {panel && <span>测算</span>}
            </button>
            <div className="bar" onClick={(e) => e.stopPropagation()}>
              {!globe && (
                <>
                  <div className="floating find">
                    <Search />
                    <input
                      placeholder="地名或坐标"
                      value={query}
                      onFocus={() => open("search")}
                      onChange={(e) => {
                        search(e.target.value);
                        open("search");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          const [x, y] = query.split(/[,，\s]+/).map(Number);
                          if (x && y) {
                            map.current?.go([x, y], 12);
                            open("");
                          } else if (found.length) {
                            map.current?.go(found[0].slice(1, 3), 12);
                            open("");
                          }
                        }
                      }}
                    />
                    {query && (
                      <button onClick={() => search("")}>
                        <X />
                      </button>
                    )}
                    {menu === "search" && query && (
                      <div className="pop search-results">
                        {found.map(([n, x, y], i) => (
                          <button
                            key={i}
                            onClick={() => {
                              map.current?.go([x, y], 12);
                              search(n);
                              open("");
                            }}
                          >
                            {n}
                            <small>
                              {x.toFixed(2)}° {y.toFixed(2)}°
                            </small>
                          </button>
                        ))}
                        {!found.length && <p>输入经纬度可回车定位</p>}
                      </div>
                    )}
                  </div>
                  <div className="floating draw-tools">
                    <button
                      className="draw-btn"
                      onClick={() => open(menu === "draw" ? "" : "draw")}
                    >
                      <Waypoints />
                      圈画区域
                      <ChevronDown size={14} />
                    </button>
                    <button
                      title="撤销上一点"
                      onClick={() => (tool ? map.current?.undo() : edit(null))}
                      disabled={tool === "edit" || (!tool && !draft)}
                    >
                      <Undo2 />
                    </button>
                    <button title="清空选区" onClick={clear}>
                      <Trash2 />
                    </button>
                    {menu === "draw" && (
                      <div className="pop">
                        {tools.map(([id, n, I]) => (
                          <button key={id} onClick={() => draw(id)}>
                            <I />
                            {n}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
              <div className="floating switch">
                <button
                  className={!globe ? "on" : ""}
                  onClick={() => view(false)}
                >
                  <MapIcon />
                  二维地图
                </button>
                <button
                  disabled={!ready}
                  className={globe ? "on" : ""}
                  onClick={() => {
                    if (flags.terrain) {
                      reset();
                      layers({ ...flags, terrain: false });
                    }
                    showCore(false);
                    view(true);
                    open("");
                  }}
                >
                  <Globe2 />
                  三维地球
                </button>
              </div>
            </div>
            {tool && (
              <div className="tip floating">
                {tool === "circle"
                  ? "点击圆心，再点击圆周确定半径"
                  : tool === "edit"
                    ? circularRegion
                      ? "拖动圆心移动选区，拖动圆周控制点调整半径"
                      : "拖动边界节点，松开完成编辑"
                    : tool === "poly"
                      ? "单击添加顶点，双击结束圈画"
                      : tool === "free"
                        ? "按住鼠标拖动绘制，松开完成"
                        : "依次点击起点和终点"}
                <button onClick={() => choose("")}>取消</button>
              </div>
            )}
            {ready && (
              <div className="tools" onClick={(e) => e.stopPropagation()}>
                <div className="floating">
                  {!comparison && (
                    <button
                      title="图层管理"
                      onClick={() => open(menu === "layers" ? "" : "layers")}
                    >
                      <Layers />
                    </button>
                  )}
                  {!comparison && menu === "layers" && (
                    <div className="pop layer-pop">
                      {a?.boundary && (
                        <button
                          aria-pressed={showFringe}
                          onClick={toggleFringe}
                        >
                          {showFringe ? <Eye className="teal" /> : <EyeOff />}
                          区外接收
                        </button>
                      )}
                      {(
                        [
                          "cover",
                          "siting",
                          "terrain",
                          "ground",
                          "sat",
                          "uav",
                          "names",
                        ] as const
                      ).map((v, i) => (
                        <button
                          key={v}
                          disabled={v === "siting" && !a?.siting}
                          aria-pressed={
                            flags[v] &&
                            (v !== "cover" || !(flags.siting || flags.terrain))
                          }
                          onClick={() => {
                            if (
                              v === "cover" ||
                              v === "siting" ||
                              v === "terrain"
                            ) {
                              reset();
                              layers({
                                ...flags,
                                siting: v === "siting" && !flags.siting,
                                terrain: v === "terrain" && !flags.terrain,
                                cover:
                                  v !== "cover" ||
                                  !flags.cover ||
                                  flags.siting ||
                                  flags.terrain,
                              });
                              if (v === "terrain") view(false);
                            } else {
                              if (v === active?.kind) reset();
                              layers({ ...flags, [v]: !flags[v] });
                            }
                          }}
                        >
                          {flags[v] &&
                          (v !== "cover" ||
                            !(flags.siting || flags.terrain)) ? (
                            <Eye className="teal" />
                          ) : (
                            <EyeOff />
                          )}
                          {
                            [
                              "覆盖轮廓",
                              "部署条件",
                              "地形与水系",
                              "地面站",
                              "采集卫星",
                              "无人机",
                              "地名",
                            ][i]
                          }
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {!globe && (
                  <>
                    <div className="floating">
                      <button
                        title="定位选区"
                        onClick={() => map.current?.fit(ring)}
                      >
                        <LocateFixed />
                      </button>
                      <button
                        title="全国范围"
                        onClick={() => map.current?.fit()}
                      >
                        <Globe2 />
                      </button>
                    </div>
                    <div className="floating">
                      <button title="放大" onClick={() => map.current?.zoom(1)}>
                        <Plus />
                      </button>
                      <button
                        title="缩小"
                        onClick={() => map.current?.zoom(-1)}
                      >
                        <Minus />
                      </button>
                    </div>
                  </>
                )}
                <div className="floating">
                  <button title="地图全屏" onClick={() => maximize(!full)}>
                    <Maximize2 />
                  </button>
                </div>
              </div>
            )}
            {ready && a && (
              <>
                {comparison ? (
                  <PassPanel
                    a={a}
                    value={comparison}
                    change={compare}
                    close={() => compare(undefined)}
                  />
                ) : flags.terrain ? (
                  <div className="legend floating" aria-label="地形与水系图例">
                    <div className="legend-head">
                      <b>地形与水系</b>
                      <button
                        aria-label="退出地形与水系"
                        onClick={() => {
                          reset();
                          layers({ ...flags, terrain: false });
                        }}
                      >
                        <X size={16} />
                      </button>
                    </div>
                    <div className="legend-row siting-key">
                      {terrainScale.map(([label, color]) => (
                        <span key={label}>
                          <i style={{ background: color }} />
                          {label}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : flags.siting && a.siting ? (
                  <div className="legend floating" aria-label="部署条件图例">
                    <div className="legend-head">
                      <b>部署条件</b>
                      <button
                        aria-label="返回覆盖图"
                        onClick={() =>
                          layers({ ...flags, siting: false, cover: true })
                        }
                      >
                        <X size={16} />
                      </button>
                    </div>
                    <div className="legend-row siting-key">
                      {sitingLabels.map(
                        (label, i) =>
                          (i !== 3 || a.siting!.unknown > 0) &&
                          (i !== 4 || !!a.mission?.shore) && (
                            <span key={label}>
                              <i style={{ background: sitingColors[i] }} />
                              {label}
                            </span>
                          ),
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="legend coverage-legend floating">
                    {filters && (
                      <div className="legend-head" aria-label="覆盖筛选">
                        {a.collection ? (
                          <>
                            <select
                              value={k}
                              aria-label="采集频窗"
                              disabled={!!active && active.kind !== "ground"}
                              onChange={(e) => {
                                (active ? setSiteBand : band)(+e.target.value);
                                cell(-1);
                              }}
                            >
                              {[4, 5, 6, 0, 2, 3, 1].map((i) => (
                                <option key={i} value={i}>
                                  {windowLabel(a, i)}
                                </option>
                              ))}
                            </select>
                            {!active && (
                              <button
                                type="button"
                                aria-pressed={mode === 3}
                                className="dual"
                                title="查看当前时刻至少两站同时接收的区域"
                                onClick={() => {
                                  link(mode === 3 ? 0 : 3);
                                  showCore(false);
                                  showDaily(false);
                                  setTimeline(true);
                                }}
                              >
                                双站覆盖
                              </button>
                            )}
                          </>
                        ) : (
                          <span>旧版覆盖</span>
                        )}

                        <select
                          className="period"
                          aria-label="覆盖时段"
                          disabled={mode !== 0 || !!active}
                          value={
                            coreView
                              ? "core"
                              : daily && mode === 0 && !active
                                ? "day"
                                : "now"
                          }
                          onChange={(e) => {
                            showCore(e.target.value === "core");
                            showDaily(e.target.value !== "now");
                            setTimeline(e.target.value === "now");
                            cell(-1);
                            play(false);
                          }}
                        >
                          <option value="day">
                            {a.mission ? "全周持续" : "全天持续"}
                          </option>
                          <option value="now">当前时刻</option>
                          {!globe && !!a.decision?.stages?.backbone && (
                            <option value="core">仅骨干站</option>
                          )}
                        </select>

                        <strong>{pct(current!)}</strong>
                      </div>
                    )}
                    <div className="legend-row controls-row">
                      {flags.cover && (
                        <>
                          {mode !== 3 && (
                            <div className="cover-switch" aria-label="覆盖显示">
                              <button
                                aria-pressed={!roundView}
                                onClick={() => setRoundView(false)}
                                title="按地形和各站接收结果绘制轮廓"
                              >
                                <Spline size={16} />
                                覆盖轮廓
                              </button>
                              <button
                                aria-pressed={roundView}
                                onClick={() => setRoundView(true)}
                                title="按区内面积换算的参考圆，不能表示实际边界"
                              >
                                <Circle size={15} />
                                等效圆
                              </button>
                            </div>
                          )}

                          {hasPass && (!active || active.kind === "sat") && (
                            <button
                              className="dock-button pass-entry"
                              aria-label="过境对比"
                              title="查看 1995 MHz 过境时的新增区域"
                              onClick={() => openComparison(active)}
                            >
                              <Satellite />
                              <span>过境对比</span>
                            </button>
                          )}
                          <button
                            className="dock-button"
                            aria-label="覆盖筛选"
                            aria-expanded={filters}
                            onClick={() => setFilters(!filters)}
                          >
                            <SlidersHorizontal />
                            <span>筛选</span>
                          </button>
                        </>
                      )}
                      <button
                        className="dock-button"
                        aria-label="时间轴"
                        aria-expanded={timeline}
                        onClick={() => {
                          if (timeline) {
                            play(false);
                            showDaily(true);
                            link(0);
                          } else {
                            showCore(false);
                            showDaily(false);
                          }
                          setTimeline(!timeline);
                        }}
                      >
                        <Clock3 />
                        <span>时间轴</span>
                      </button>
                    </div>
                    {flags.cover && (
                      <div className="legend-row map-key">
                        {circles ? (
                          <span className="disc-caption">
                            <i className="line-sample" />
                            选区
                            <i
                              className="ring-sample"
                              style={{
                                borderColor: active
                                  ? colors[active.kind]
                                  : colors.ground,
                              }}
                            />
                            {a.optimization?.packing && !active && k === 4
                              ? "地面四窗等效圆" +
                                (flags.uav && a.counts[2]
                                  ? " · 橙色虚线为巡航航线"
                                  : "")
                              : "等面积示意 · 接收边界见覆盖轮廓"}
                          </span>
                        ) : (
                          <>
                            {" "}
                            <span>
                              <i className={active ? "none" : "bad"} />
                              {active
                                ? "未接收"
                                : mode === 3
                                  ? "不足两站"
                                  : daily && mode === 0
                                    ? "未持续覆盖"
                                    : "当前盲区"}
                            </span>
                            <span>
                              <i
                                className="covered-key"
                                style={
                                  active
                                    ? { background: colors[active.kind] }
                                    : undefined
                                }
                              />{" "}
                              {active
                                ? "单站覆盖"
                                : coreView
                                  ? "骨干覆盖"
                                  : "已覆盖"}
                            </span>
                            {!active &&
                              !coreView &&
                              mode !== 3 &&
                              a.boundary &&
                              flags.uav &&
                              a.boundary.airGain > 0 &&
                              a.nodes.some(
                                (n) =>
                                  n.kind === "uav" &&
                                  (k === 4 ||
                                    n.window === k ||
                                    k === 5 + (n.window! % 2)),
                              ) && (
                                <span>
                                  <i className="air-key" />
                                  无人机补盲
                                </span>
                              )}
                            {hatch && (
                              <>
                                <span>
                                  <i className="sat-hatch" />
                                  卫星接收
                                </span>
                                {visible && addsCoverage(visible, tick, k) && (
                                  <span>
                                    <i className="sat-key" />
                                    过境补充
                                  </span>
                                )}
                              </>
                            )}
                            {flags.fringe && a.boundary && (
                              <span>
                                <i className="fringe-key" />
                                区外接收
                              </span>
                            )}
                          </>
                        )}

                        {!filters &&
                          (k !== 4 ||
                            !flags.ground ||
                            !flags.uav ||
                            !flags.sat ||
                            mode === 3 ||
                            coreView ||
                            !daily ||
                            !!active) && (
                            <strong className="current-rate">
                              {mode === 3
                                ? "双站"
                                : coreView
                                  ? "骨干"
                                  : k !== 4
                                    ? windowLabel(a, k)
                                    : a.collection &&
                                        timeline &&
                                        !active &&
                                        !daily
                                      ? "四窗同时"
                                      : "当前"}{" "}
                              {pct(current!)}
                            </strong>
                          )}
                      </div>
                    )}
                  </div>
                )}
                {timeline && (
                  <Timeline
                    plan={a}
                    orbit={orbitEnabled}
                    selected={active}
                    t={tick}
                    set={(value) => {
                      time(value);
                      showCore(false);
                      showDaily(false);
                    }}
                    playing={playing}
                    setPlaying={(on) => {
                      play(on);
                      if (on) {
                        showCore(false);
                        showDaily(false);
                      }
                    }}
                  />
                )}
                {(active || index >= 0 || point) && (
                  <div className="inspector floating">
                    <div className="section-title">
                      <h3 className="site-heading">
                        {active && (
                          <img
                            className="station-icon"
                            src={"/stations/" + active.kind + ".png"}
                            alt=""
                          />
                        )}
                        {title}
                      </h3>
                      {active && (
                        <button
                          className="model-open"
                          title="查看三维模型"
                          onClick={() => showModel(true)}
                        >
                          <Box />
                        </button>
                      )}
                      <button aria-label="关闭详情" onClick={reset}>
                        <X />
                      </button>
                    </div>
                    {active && previewModel && (
                      <Suspense fallback={null}>
                        <ModelPreview
                          site={active}
                          title={title}
                          close={() => showModel(false)}
                        />
                      </Suspense>
                    )}
                    {point ? (
                      <TerrainInfo p={point} />
                    ) : active ? (
                      <SiteInfo
                        a={a}
                        n={active}
                        selected={k}
                        circles={!!circles}
                        percent={current!}
                        onBack={reset}
                        compare={
                          active.kind === "sat" && hasPass
                            ? () => openComparison(active)
                            : undefined
                        }
                        onBand={(b) => {
                          setSiteBand(b);
                          setSiteMode(a.collection ? 0 : 1);
                        }}
                        t={tick}
                        jump={(v) => {
                          setTimeline(true);
                          time(v);
                          play(false);
                        }}
                      />
                    ) : (
                      <CellInfo
                        a={a}
                        k={k}
                        i={index}
                        t={tick}
                        jump={(t) => {
                          setTimeline(true);
                          time(t);
                          play(false);
                          showDaily(false);
                          link(0);
                          showCore(false);
                        }}
                      />
                    )}
                  </div>
                )}
              </>
            )}
            <div className="credits">
              <span>{!globe && fmt(mouse)}</span>
              <span>
                © OpenStreetMap contributors　·　Copernicus DEM　·　Natural
                Earth
              </span>
            </div>
            {busy && (
              <div className="loading">
                <div className="floating">
                  <Radio className="teal" />
                  <b>{busy.message}</b>
                  <span>{busy.pct}%</span>
                  <progress value={busy.pct} max="100" />
                </div>
              </div>
            )}
            {error && (
              <div className="tip err floating">
                {error}
                <button onClick={() => fail("")}>
                  <X />
                </button>
              </div>
            )}
          </section>
        </div>
        {modal && (
          <div className="scrim" onClick={() => show("")}>
            <div
              role="dialog"
              className={
                "modal " +
                (modal === "导出成果" || modal === "本地数据" ? "narrow" : "")
              }
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-title">
                <h2>{modal}</h2>
                <button onClick={() => show("")}>
                  <X />
                </button>
              </div>
              <div className="modal-content">
                {modal === "测算记录" && (
                  <>
                    <button className="record" onClick={() => load("demo")}>
                      <MapPinned />
                      查看示例区域
                      <ChevronRight />
                    </button>
                    {jobs.map((j) => (
                      <button
                        key={j.id}
                        className="record"
                        onClick={() => load(j.id)}
                      >
                        <span>
                          {j.created}
                          <small>
                            {fmt(j.center)}
                            {j.version ? " · v" + j.version : " · 旧模型"}
                          </small>
                        </span>
                        <b>{areaText(j.area)} km²</b>
                        <span>
                          地面 {j.counts[0]}　卫星 {j.counts[1]}　无人机{" "}
                          {j.counts[2]}
                        </span>
                        <ChevronRight />
                      </button>
                    ))}
                    {!jobs.length && (
                      <p>还没有本地测算记录。完成测算后会自动保存。</p>
                    )}
                  </>
                )}
                {livePlan && modal === "采集状态" && (
                  <LivePanel a={livePlan} state={live} />
                )}
                {a && modal === "模型与依据" && <Basis a={a} />}
                {a && modal === "方案分析" && <Breakdown a={a} />}
                {modal === "本地数据" && (
                  <>
                    <h3>
                      <Database />
                      全国离线数据
                    </h3>
                    <p>
                      GLO-90 高程图幅　{info.tiles} / {info.expected}
                      <br />
                      地名、道路及水系　{info.roads ? "已加载" : "暂不可用"}
                      <br />
                      系统版本　{info.version}
                    </p>
                    <p>
                      数据、项目和测算结果仅保存在本机。全国统一精度，未加载逐栋建筑信息。国内城市和区县单次建议不超过
                      5 万 km²。
                    </p>
                  </>
                )}
                {modal === "导出成果" &&
                  [FileText, Table2, FileJson, Pic].map((Icon, i) => (
                    <button
                      key={i}
                      className="record"
                      onClick={() =>
                        save(["报告", "清单", "地理数据", "图像"][i])
                      }
                    >
                      <Icon />
                      {
                        [
                          "测算报告 · 打印或另存 PDF",
                          "部署清单 · CSV",
                          "站点、航迹与网格 · GeoJSON",
                          "当前二维地图 · PNG",
                        ][i]
                      }
                      <Download />
                    </button>
                  ))}
              </div>
            </div>
          </div>
        )}
      </main>
      {a && modal === "导出成果" && (
        <div id="print">
          <h1>站点部署测算报告</h1>
          <p>
            {a.created}　·　{fmt(a.center)}　·　{areaText(a.area)} km²
          </p>
          <h2>
            {(a.collection ? "7×24 小时持续覆盖 " : "历史覆盖率 ") +
              pct(a.stats[4].fixed)}
            {"　·　"}地面站 {a.counts[0]} 座，卫星 {a.counts[1]} 颗，无人机{" "}
            {a.counts[2]} 架
          </h2>
          <img src={image} />
          <p>
            二维地图 ·{" "}
            {coreView
              ? "仅骨干站"
              : daily && !active && mode === 0
                ? a.mission
                  ? "全周持续"
                  : "全天持续"
                : stamp(tick * 10, !!a.mission)}{" "}
            ·{" "}
            {comparison
              ? comparison.included
                ? "1995 MHz，含卫星，紫色为过境新增"
                : "1995 MHz，仅地面与无人机"
              : flags.terrain
                ? "地形与水系"
                : flags.siting
                  ? "部署条件，蓝色为水域，绿色为可建站，棕色为地形或道路受限"
                  : windowLabel(a, k) +
                    (mode === 3 ? " · 双站覆盖" : "") +
                    (active ? " · " + active.id : "") +
                    (circles
                      ? " · 等效圆仅比较面积"
                      : flags.fringe
                        ? " · 灰蓝色为区外评估带内的覆盖"
                        : " · 覆盖轮廓为测点插值")}
          </p>
          <Breakdown a={a} printing />
          <Basis a={a} />
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
