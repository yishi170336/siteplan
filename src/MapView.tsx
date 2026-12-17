import { forwardRef, useRef, useImperativeHandle, useEffect } from "react";
import Map from "ol/Map";
import View from "ol/View";
import Tile from "ol/layer/Tile";
import Vector from "ol/layer/Vector";
import Source from "ol/source/Vector";
import XYZ from "ol/source/XYZ";
import Draw, { createBox } from "ol/interaction/Draw";
import Modify from "ol/interaction/Modify";
import Polygon from "ol/geom/Polygon";
import Point from "ol/geom/Point";
import Collection from "ol/Collection";
import { getDistance, offset } from "ol/sphere";
import { circleRing, readCircle, radiusText } from "./selection";
import Feature from "ol/Feature";
import {
  fromLonLat as ll,
  toLonLat as xy,
  transformExtent,
  getPointResolution,
} from "ol/proj";
import { Style, Fill, Stroke, Circle as Dot } from "ol/style";
import { Plan, Site, XY, colors, position, Layers } from "./types";
import { Footprint, paintDiscs, networkBounds, singleDisc } from "./coverage";
import "ol/ol.css";
import { paintSurface } from "./surface";
export interface API {
  fit: (p?: XY[], detail?: boolean) => void;
  go: (p: XY, z: number) => void;
  zoom: (v: number) => void;
  undo: () => void;
  capture: () => string;
}
export type MapProps = {
  plan?: Plan;
  allNodes?: Site[];
  ring: XY[];
  tool: string;
  tick: number;
  k: number;
  mode: number;
  daily: boolean;
  timeline: boolean;
  compare?: boolean;
  hatch: boolean;
  layers: Layers;
  active?: Site;
  circles?: Footprint;
  onRing: (p: XY[]) => void;
  onCirclePreview: (p?: XY[]) => void;
  onPick: (p: XY, i: number, n?: Site) => void;
  onMouse: (p: XY) => void;
  onView: () => void;
};
const outline = new Style({
  stroke: new Stroke({ color: "#235f51", width: 2, lineDash: [8, 5] }),
  fill: new Fill({ color: "#41816a2a" }),
  image: new Dot({
    radius: 4,
    fill: new Fill({ color: "#235f51" }),
    stroke: new Stroke({ color: "#fff", width: 1 }),
  }),
});
function path(c: CanvasRenderingContext2D, a: XY[]) {
  c.beginPath();
  a.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
}
// High-resolution renders of the same models used by Cesium. Use one
// silhouette halo for cartographic separation, without encircling the asset.
const symbols = new globalThis.Map<Site["kind"], HTMLCanvasElement>();
function loadSymbols(redraw: () => void) {
  for (const kind of ["ground", "sat", "uav"] as const) {
    if (symbols.has(kind)) continue;
    const img = new Image();
    img.onload = () => {
      const art = document.createElement("canvas");
      art.width = art.height = 256;
      const c = art.getContext("2d")!;
      for (let i = 0; i < 24; i++) {
        const angle = (i * Math.PI) / 12;
        c.drawImage(
          img,
          6 + Math.cos(angle) * 5,
          6 + Math.sin(angle) * 5,
          244,
          244,
        );
      }
      c.globalCompositeOperation = "source-in";
      c.fillStyle = "#fff";
      c.fillRect(0, 0, 256, 256);
      c.globalCompositeOperation = "source-over";
      c.drawImage(img, 6, 6, 244, 244);
      symbols.set(kind, art);
      redraw();
    };
    img.src = "/stations/" + kind + ".png";
  }
}
function marker(
  c: CanvasRenderingContext2D,
  n: Site,
  x: number,
  y: number,
  active: boolean,
  compact = false,
  small = false,
) {
  const art = symbols.get(n.kind);
  const size = active
    ? 68
    : compact
      ? 30
      : small
        ? 34
        : n.kind === "ground"
          ? 51
          : 54;
  c.save();
  c.translate(x, y);
  if (art) {
    c.shadowColor = "#17293b44";
    c.shadowBlur = 3;
    c.shadowOffsetY = 1.5;
    c.imageSmoothingQuality = "high";
    c.drawImage(art, -size / 2, -size / 2, size, size);
    c.shadowColor = "transparent";
  } else {
    c.fillStyle = colors[n.kind];
    c.beginPath();
    c.arc(0, 0, 6, 0, Math.PI * 2);
    c.fill();
  }
  if (!compact || active) {
    c.font = '700 12px "Segoe UI", sans-serif';
    c.textAlign = "center";
    c.lineJoin = "round";
    const dy =
      Math.round(size * (n.kind === "ground" ? 0.45 : 0.31)) +
      (small ? 10 : 12);
    c.strokeStyle = "#ffffffec";
    c.lineWidth = 3.8;
    c.strokeText(n.id, 0, dy);
    c.fillStyle =
      n.kind === "sat"
        ? "#462b81"
        : n.kind === "ground"
          ? "#123f68"
          : "#813f07";
    c.fillText(n.id, 0, dy);
  }
  c.restore();
}
export const MapView = forwardRef<API, MapProps>((p, ref) => {
  const root = useRef<HTMLDivElement>(null),
    overlay = useRef<HTMLCanvasElement>(null);
  const map = useRef<Map | null>(null),
    draw = useRef<Draw | null>(null),
    source = useRef(new Source()),
    props = useRef(p);
  props.current = p;
  const places = useRef<any[]>([]),
    pins = useRef<[Site, XY][]>([]),
    callouts = useRef<[Site, XY][]>([]);
  const tiles = useRef<XYZ | null>(null);
  const radiusLine = useRef<XY[]>([]);
  const fit = (points?: XY[], detail = false) => {
    const view = map.current!.getView();
    // When switching straight from an area comparison to playback the height
    // of the controls changes. Only the latest fit should set the viewport.
    view.cancelAnimations();
    if (!points?.length) {
      view.animate({ center: ll([104, 35.5]), zoom: 4.3, duration: 350 });
      return;
    }
    const circles = props.current.circles;
    if (
      !detail &&
      circles &&
      !circles.single &&
      points === props.current.plan?.ring
    )
      points = [...points, ...networkBounds(circles.sets)];
    const shape = new Polygon([points.map((v) => ll(v))]);
    view.fit(shape, {
      padding:
        detail && map.current!.getSize()![0] > 810
          ? [78, 422, 200, 52]
          : map.current!.getSize()![0] < 600
            ? [
                props.current.timeline || props.current.compare
                  ? Math.min(260, map.current!.getSize()![1] * 0.33)
                  : 128,
                60,
                props.current.compare
                  ? 290
                  : props.current.timeline
                    ? 244
                    : 208,
                28,
              ]
            : [
                76,
                74,
                props.current.compare
                  ? 251
                  : props.current.timeline
                    ? 228
                    : 136,
                props.current.compare && map.current!.getSize()![0] > 900
                  ? 200
                  : 54,
              ],
      maxZoom: 15.5,
      duration: 320,
    });
  };
  useImperativeHandle(ref, () => ({
    fit,
    go: (p, z) =>
      map.current?.getView().animate({ center: ll(p), zoom: z, duration: 480 }),
    zoom: (v) => {
      const view = map.current!.getView();
      view.animate({ zoom: view.getZoom()! + v, duration: 220 });
    },
    undo: () => draw.current?.removeLastPoint(),
    capture: () => {
      const c = document.createElement("canvas"),
        m = map.current!,
        s = m.getSize()!;
      c.width = s[0] * 2;
      c.height = s[1] * 2;
      const ctx = c.getContext("2d")!;
      ctx.scale(2, 2);
      ctx.fillStyle = "#e5e6dc";
      ctx.fillRect(0, 0, ...(s as [number, number]));
      root
        .current!.querySelectorAll<HTMLCanvasElement>(".ol-layer canvas")
        .forEach((e) => {
          if (!e.width) return;
          ctx.save();
          const mat = new DOMMatrix(e.style.transform);
          ctx.transform(mat.a, mat.b, mat.c, mat.d, mat.e, mat.f);
          ctx.drawImage(e, 0, 0);
          ctx.restore();
        });
      ctx.drawImage(overlay.current!, 0, 0, s[0], s[1]);
      return c.toDataURL("image/png");
    },
  }));
  useEffect(() => {
    const canvas = overlay.current!;
    tiles.current = new XYZ({
      url: "/map/{z}/{x}/{y}.png?style=3",
      maxZoom: 16,
      wrapX: false,
      transition: 100,
    });
    const m = new Map({
      target: root.current!,
      controls: [],
      layers: [
        new Tile({
          source: tiles.current,
        }),
        new Vector({ source: source.current, style: outline }),
      ],
      view: new View({
        center: ll([116.21, 39.99]),
        zoom: 12.5,
        maxZoom: 17,
        minZoom: 3,
        enableRotation: false,
      }),
    });
    map.current = m;
    loadSymbols(() => {
      if (map.current === m) m.render();
    });
    let controller: AbortController;
    function query() {
      controller?.abort();
      controller = new AbortController();
      const [l, b, r, t] = transformExtent(
        m.getView().calculateExtent(),
        "EPSG:3857",
        "EPSG:4326",
      );
      fetch(
        "/api/names?" +
          new URLSearchParams({
            l: String(l),
            b: String(b),
            r: String(r),
            t: String(t),
            z: String(Math.floor(m.getView().getZoom()!)),
          }),
        { signal: controller.signal },
      )
        .then((r) => r.json())
        .then((rows) => {
          places.current = rows;
          m.render();
        })
        .catch(() => {});
    }
    m.on("moveend", query);
    let preview: Site | undefined;
    const setPreview = (n?: Site) => {
      if (preview === n) return;
      preview = n;
      m.getViewport()!.style.cursor = n ? "pointer" : "";
      m.render();
    };
    m.on("pointermove", (e) => {
      props.current.onMouse(xy(e.coordinate));
      if (e.dragging || props.current.active || !props.current.circles) {
        setPreview();
        return;
      }
      setPreview(
        pins.current.find(
          ([n, [x, y]]) =>
            n.kind === "ground" &&
            Math.hypot(x - e.pixel[0], y - e.pixel[1]) < 18,
        )?.[0],
      );
    });
    const clearPreview = () => setPreview();
    m.getViewport()!.addEventListener("pointerleave", clearPreview);
    m.on("movestart", clearPreview);
    const pixel = (v: XY) => m.getPixelFromCoordinate(ll(v));
    m.on("singleclick", (e) => {
      const p = props.current;
      if (p.tool || !p.plan) return;
      const point = xy(e.coordinate);
      if (p.layers.terrain) {
        p.onPick(point, -1);
        return;
      }
      let nearest = 21;
      let site: [Site, XY] | undefined;
      for (const entry of [...callouts.current, ...pins.current]) {
        const dist = Math.hypot(
          entry[1][0] - e.pixel[0],
          entry[1][1] - e.pixel[1],
        );
        if (dist < nearest) {
          nearest = dist;
          site = entry;
        }
      }
      if (site) {
        p.onPick(point, -1, site[0]);
        return;
      }
      const a = p.plan;
      if (!new Polygon([a.ring]).intersectsCoordinate(point)) {
        p.onView();
        return;
      }
      const i = Math.floor((point[0] - a.origin[0]) / a.spacing[0]),
        j = Math.floor((point[1] - a.origin[1]) / a.spacing[1]);
      const index = a.ids.indexOf(j * a.shape[1] + i);
      if (index >= 0) p.onPick(point, index);
    });
    m.on("postrender", () => {
      const [w, h] = m.getSize()!,
        ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (
        canvas.width !== Math.round(w * ratio) ||
        canvas.height !== Math.round(h * ratio)
      ) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
      }
      const c = canvas.getContext("2d")!;
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, w, h);
      const p = props.current,
        a = p.plan,
        t = p.tick;
      const ring = p.ring.map(pixel);
      pins.current = [];
      callouts.current = [];

      if (
        a &&
        !p.tool &&
        ring.length &&
        !p.circles &&
        !p.layers.terrain &&
        (p.layers.cover || p.layers.siting)
      ) {
        paintSurface(
          c,
          a,
          pixel,
          t,
          p.k,
          p.mode,
          p.daily,
          p.active,
          p.layers.siting,
          p.layers.fringe,
          p.hatch,
        );
      }
      if (p.circles && !p.tool) paintDiscs(c, p.circles, pixel, w, h);
      if (!p.tool && ring.length > 2) {
        path(c, ring);
        c.closePath();
        if (a) {
          c.strokeStyle = "#ffffffcc";
          c.lineWidth = 3.7;
          c.stroke();
        }
        c.strokeStyle = a ? "#284641" : "#235f51";
        c.lineWidth = p.circles ? 1.95 : 2.2;
        if (a) c.setLineDash([7, 5]);
        c.stroke();
        c.setLineDash([]);
        if (!a) {
          c.fillStyle = "#41816a30";
          c.fill();
        }
        if (!a && ring.length < 35)
          for (let [x, y] of ring) {
            c.fillStyle = "#f8faf7";
            c.strokeStyle = "#235f51";
            c.lineWidth = 1.7;
            c.beginPath();
            c.arc(x, y, 3.6, 0, 7);
            c.fill();
            c.stroke();
          }
      }
      if (p.layers.names) {
        const icons =
          !a || p.tool || p.layers.terrain || a.nodes.length > 24
            ? []
            : a.nodes
                .filter(
                  (n) => p.layers[n.kind] && (!p.active || p.active === n),
                )
                .map((n) => pixel(position(n, t)));
        const occupied: number[][] = [];
        for (const [name, x, y, z] of places.current) {
          const [cx, cy] = pixel([x, y]);
          if (
            cx < 5 ||
            cx > w - 5 ||
            cy < 0 ||
            cy > h ||
            icons.some(
              ([x, y]) => Math.abs(x - cx) < 59 && Math.abs(y - cy) < 39,
            ) ||
            occupied.some(
              ([a, b]) => Math.abs(cx - a) < 128 && Math.abs(cy - b) < 54,
            )
          )
            continue;
          occupied.push([cx, cy]);
          c.font =
            (z <= 8 ? "600 13px" : "12px") + ' "Microsoft YaHei",sans-serif';
          c.textAlign = "center";
          c.lineWidth = 3;
          c.strokeStyle = "#f7f8f0ed";
          c.strokeText(name, cx, cy);
          c.fillStyle = "#47544e";
          c.fillText(name, cx, cy);
        }
      }
      if (p.tool && radiusLine.current.length === 2) {
        const [center, edge] = radiusLine.current;
        const [cx, cy] = pixel(center),
          [ex, ey] = pixel(edge);
        const label = "半径 " + radiusText(getDistance(center, edge));
        c.save();
        c.strokeStyle = "#125548";
        c.lineWidth = 1.6;
        c.setLineDash([4, 3]);
        path(c, [
          [cx, cy],
          [ex, ey],
        ]);
        c.stroke();
        c.setLineDash([]);
        c.fillStyle = "#125548";
        c.beginPath();
        c.arc(cx, cy, 4.5, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = "#fff";
        c.stroke();
        c.font = '600 14px "Segoe UI","Microsoft YaHei",sans-serif';
        c.textAlign = "center";
        c.lineJoin = "round";
        c.lineWidth = 4;
        const tx = Math.min(w - 62, Math.max(62, (cx + ex) / 2));
        const ty = Math.max(24, Math.min(h - 30, (cy + ey) / 2 - 15));
        c.strokeText(label, tx, ty);
        c.fillText(label, tx, ty);
        c.restore();
      }
      if (!a || p.tool || p.layers.terrain) return;
      const zoom = m.getView().getZoom()!;
      const overview = (p.allNodes ?? a.nodes).length > 24 && zoom < 14;
      const dot = zoom < 9 ? 2.8 : zoom < 11 ? 3.5 : 4.5;
      for (const n of a.nodes) {
        if (p.active && p.active.id !== n.id) continue;
        if (!p.layers[n.kind]) continue;
        if (
          (p.compare || (p.timeline && a.collection)) &&
          n.kind === "sat" &&
          !n.ticks.includes(t)
        )
          continue;
        if (
          n.kind === "uav" ||
          (n.kind === "sat" && (p.active === n || p.compare))
        ) {
          let line =
            n.kind === "uav"
              ? [...n.track, n.track[0]]
              : Array.from({ length: 121 }, (_, i) => position(n, t - 60 + i));
          c.strokeStyle = colors[n.kind];
          c.lineWidth = 1.5;
          c.setLineDash([5, 5]);
          path(c, line.map(pixel));
          c.stroke();
          if (n === p.active && n.launch) {
            const [x, y] = pixel(n.launch);
            path(c, [[x, y], pixel(n.track[0])]);
            c.stroke();
            c.fillStyle = "#fff";
            c.fillRect(x - 4, y - 4, 8, 8);
            c.strokeRect(x - 4, y - 4, 8, 8);
          }
          c.setLineDash([]);
        }
        if (n === p.active && n.accessEnd) {
          c.strokeStyle = "#8c5911";
          c.lineWidth = 2.5;
          c.setLineDash([4, 4]);
          path(c, [pixel(n.accessEnd), pixel([n.lon, n.lat])]);
          c.stroke();
          c.setLineDash([]);
        }
        const pos = pixel(
          n.kind === "uav" && p.daily && !p.active && p.mode === 0
            ? [n.lon, n.lat]
            : position(n, t),
        );
        if (pos[0] < -30 || pos[0] > w + 30 || pos[1] < -30 || pos[1] > h + 30)
          continue;
        pins.current.push([n, pos]);
      }
      // Mark the true positions with dots. Separate only the callouts for
      // nearby aircraft, keeping the routes and coverage at map coordinates.
      const aircraft = pins.current.filter(([n]) => n.kind === "uav");
      const icons = pins.current.filter(
        ([n]) => n.kind !== "ground" || !overview,
      );
      const crowded = aircraft.filter(([, pos]) =>
        icons.some(
          ([, other]) =>
            pos !== other &&
            Math.hypot(pos[0] - other[0], pos[1] - other[1]) < 43,
        ),
      );
      const labels = new globalThis.Map<Site, XY>();
      for (const [n, point] of crowded) {
        const [x, y] = point;
        const peers = icons.filter(
          ([, q]) => Math.hypot(q[0] - x, q[1] - y) < 43,
        );
        const dx = peers.reduce((s, [, q]) => s + x - q[0], 0),
          dy = peers.reduce((s, [, q]) => s + y - q[1], 0);
        const initial = Math.atan2(dy, dx);
        let anchor = point;
        for (let trial = 0; trial < 36; trial++) {
          const angle = initial + (Math.PI / 6) * (trial % 12);
          const dist = 36 + Math.floor(trial / 12) * 40;
          const tx = x + dist * Math.cos(angle),
            ty = y + dist * Math.sin(angle);
          if (tx < 21 || ty < 25 || tx > w - 21 || ty > h - 30) continue;
          if (
            callouts.current.some(
              ([, q]) => Math.hypot(q[0] - tx, q[1] - ty) < 44,
            )
          )
            continue;
          if (
            pins.current.some(
              ([node, q]) =>
                Math.hypot(q[0] - tx, q[1] - ty) <
                (node.kind === "ground" && overview
                  ? 18
                  : node === n
                    ? 22
                    : 44),
            )
          )
            continue;
          anchor = [tx, ty];
          break;
        }
        labels.set(n, anchor);
        callouts.current.push([n, anchor]);
      }
      for (const [n, pos] of pins.current) {
        if (overview && n.kind === "ground" && !p.active) {
          c.beginPath();
          c.arc(
            pos[0],
            pos[1],
            dot + (n.role === "骨干站" ? 1 : 0),
            0,
            2 * Math.PI,
          );
          c.fillStyle = n.role === "骨干站" ? "#11456e" : colors.ground;
          c.fill();
          c.lineWidth = 1.2;
          c.strokeStyle = "#ffffff";
          c.stroke();
          continue;
        }
        const label = labels.get(n);
        if (label) {
          c.save();
          path(c, [pos, label]);
          c.strokeStyle = "#ffffffed";
          c.lineWidth = 3.7;
          c.stroke();
          c.strokeStyle = colors.uav;
          c.lineWidth = 1.3;
          c.stroke();
          c.beginPath();
          c.arc(pos[0], pos[1], 2.2, 0, Math.PI * 2);
          c.fillStyle = colors.uav;
          c.fill();
          c.strokeStyle = "#fff";
          c.stroke();
          c.restore();
        }
        marker(
          c,
          n,
          (label ?? pos)[0],
          (label ?? pos)[1],
          n === p.active,
          overview && n.kind === "uav" && !label && aircraft.length > 12,
          !!label ||
            w < 590 ||
            (n.kind !== "ground" &&
              pins.current.some(
                ([other, [x, y]]) =>
                  other !== n && Math.hypot(pos[0] - x, pos[1] - y) < 48,
              )),
        );
      }
      if (
        p.circles &&
        !p.active &&
        preview &&
        p.layers.ground &&
        a.nodes.includes(preview)
      ) {
        const d = singleDisc(
          a,
          preview,
          t,
          a.task && p.k === 4 ? 5 : p.k,
          !a.collection && !a.task && p.mode === 0 ? 1 : p.mode,
        );
        paintDiscs(c, { single: true, sets: [[d]] }, pixel, w, h);
      }
      if (w > 560) {
        const view = m.getView();
        const meters = getPointResolution(
          view.getProjection(),
          view.getResolution()!,
          view.getCenter()!,
          "m",
        );
        const power = 10 ** Math.floor(Math.log10(meters * 115));
        const length =
          power * ([5, 2, 1].find((x) => x * power <= meters * 115) ?? 1);
        const px = length / meters;
        const cx = w - 28 - px / 2,
          cy = h - (p.timeline ? 120 : 58);
        c.save();
        c.fillStyle = "#ffffffec";
        c.beginPath();
        c.roundRect(cx - px / 2 - 10, cy - 26, px + 20, 34, 6);
        c.fill();
        c.fillStyle = c.strokeStyle = "#253d39";
        c.font = "600 13px Segoe UI,sans-serif";
        c.textAlign = "center";
        c.fillText(
          length >= 1000 ? length / 1000 + " km" : length + " m",
          cx,
          cy - 9,
        );
        c.lineWidth = 1.7;
        path(c, [
          [cx - px / 2, cy - 4],
          [cx - px / 2, cy],
          [cx + px / 2, cy],
          [cx + px / 2, cy - 4],
        ]);
        c.stroke();
        c.restore();
      }
    });
    const ro = new ResizeObserver(() => m.updateSize());
    ro.observe(root.current!);
    query();
    return () => {
      controller?.abort();
      ro.disconnect();
      m.getViewport()!.removeEventListener("pointerleave", clearPreview);
      m.setTarget(undefined);
    };
  }, []);
  useEffect(() => {
    tiles.current?.setUrl(
      p.layers.terrain
        ? "/map/{z}/{x}/{y}.png?style=terrain&v=3"
        : "/map/{z}/{x}/{y}.png?style=3",
    );
  }, [p.layers.terrain]);
  useEffect(() => {
    const m = map.current!;
    source.current.clear();
    draw.current = null;
    radiusLine.current = [];
    if (!p.tool) {
      m.render();
      return;
    }
    let interaction: Draw | Modify;
    const update = (geo: Polygon) =>
      p.onRing(geo.getCoordinates()[0].map((a) => xy(a)));
    if (p.tool === "edit") {
      if (p.ring.length < 3) return;
      const boundary = new Polygon([p.ring.map((a) => ll(a))]);
      source.current.addFeature(new Feature(boundary));
      const shape = readCircle(p.ring);
      if (shape) {
        const center = new Point(ll(shape.center)),
          edge = new Point(ll(shape.edge));
        const handles = new Collection<Feature>([
          new Feature(center),
          new Feature(edge),
        ]);
        source.current.addFeatures(handles.getArray());
        radiusLine.current = [shape.center, shape.edge];
        const mod = new Modify({
          features: handles,
          style: outline,
          pixelTolerance: 14,
          deleteCondition: () => false,
        });
        const redraw = () => {
          const a = xy(center.getCoordinates()),
            b = xy(edge.getCoordinates());
          radiusLine.current = [a, b];
          const ring = circleRing(a, getDistance(a, b));
          p.onCirclePreview(ring);
          boundary.setCoordinates([ring.map((point) => ll(point))]);
        };
        center.on("change", () => {
          const next = xy(center.getCoordinates());
          const east = offset(next, shape.radius, Math.PI / 2);
          edge.setCoordinates(ll(east));
        });
        edge.on("change", redraw);
        mod.on("modifyend", () => update(boundary));
        interaction = mod;
      } else {
        const mod = new Modify({ source: source.current, style: outline });
        mod.on("modifyend", () => update(boundary));
        interaction = mod;
      }
    } else {
      const r = p.tool === "box",
        circle = p.tool === "circle";
      const d = new Draw({
        type: r || circle ? "Circle" : "Polygon",
        geometryFunction: r
          ? createBox()
          : circle
            ? (coords, old) => {
                const [first, last] = coords as XY[];
                const center = xy(first),
                  edge = xy(last ?? first);
                radiusLine.current = last ? [center, edge] : [];
                const polygon = old instanceof Polygon ? old : new Polygon([]);
                const ring = circleRing(center, getDistance(center, edge));
                p.onCirclePreview(last ? ring : undefined);
                polygon.setCoordinates([ring.map((pt) => ll(pt))]);
                return polygon;
              }
            : undefined,
        freehand: p.tool === "free",
        style: outline,
      });
      d.on("drawend", (e) => {
        let geo = e.feature.getGeometry() as any;

        if (p.tool === "free")
          geo = geo.simplify(m.getView().getResolution()! * 2.5);
        update(geo);
      });
      d.on("drawabort", () => {
        if (circle) p.onCirclePreview();
        radiusLine.current = [];
        m.render();
      });
      draw.current = d;
      interaction = d;
    }
    m.addInteraction(interaction);
    return () => {
      m.removeInteraction(interaction);
      source.current.clear();
    };
  }, [p.tool]);
  useEffect(() => {
    map.current?.render();
  }, [
    p.ring,
    p.plan,
    p.tick,
    p.k,
    p.mode,
    p.layers,
    p.active,
    p.tool,
    p.daily,
    p.timeline,
    p.compare,
    p.hatch,
    p.circles,
  ]);
  return (
    <>
      <div ref={root} className={"map " + (p.tool ? "drawing" : "")} />
      <canvas ref={overlay} className="overlay" />
    </>
  );
});
