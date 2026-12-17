import { useEffect, useRef, useState } from "react";
import { paintDiscs, kmPerDegree, bounds } from "./coverage";
import { paintSurface } from "./surface";
import { MapProps } from "./MapView";
import { position, colors, Site } from "./types";
declare global {
  interface Window {
    Cesium: any;
    CESIUM_BASE_URL: string;
  }
}
let cesium: Promise<any>;
function engine() {
  if (cesium) return cesium;
  window.CESIUM_BASE_URL = "/cesium/";
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/cesium/Widgets/widgets.css";
  document.head.append(css);
  return (cesium = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/cesium/Cesium.js";
    s.onload = () => resolve(window.Cesium);
    s.onerror = reject;
    document.head.append(s);
  }));
}
export function Globe(p: MapProps) {
  const ref = useRef<HTMLDivElement>(null),
    viewer = useRef<any>(null),
    refs = useRef<{ entity: any; line: any; beam: any; n: Site }[]>([]),
    props = useRef(p);
  const [err, setErr] = useState("正在加载离线三维地球…");
  props.current = p;
  const focus = (near: boolean) => {
    const a = props.current.plan,
      C = window.Cesium;
    if (!viewer.current || !a) return;
    const zoom = near ? Math.max(4000, Math.sqrt(a.area) * 2550) : 17000000;
    if (near) {
      viewer.current.camera.flyToBoundingSphere(
        new C.BoundingSphere(
          C.Cartesian3.fromDegrees(...a.center),
          zoom * 0.28,
        ),
        {
          offset: new C.HeadingPitchRange(0, -Math.PI / 3.3, zoom),
          duration: 1.2,
        },
      );
      return;
    }
    viewer.current.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(a.center[0], a.center[1], zoom),
      duration: 1.2,
    });
  };
  const sync = () => {
    const v = viewer.current,
      C = window.Cesium,
      {
        plan: a,
        tick: t,
        layers,
        k,
        mode,
        active,
        daily,
        circles,
      } = props.current;
    if (!v || !a) return;
    refs.current.forEach(({ entity: e, line, beam, n }) => {
      const pos =
        n.kind === "uav" && daily && mode === 0 && !active
          ? [n.lon, n.lat]
          : position(n, t);
      const point = C.Cartesian3.fromDegrees(pos[0], pos[1], n.alt);
      e.position = point;
      e.show =
        layers[n.kind] &&
        (!active || active.id === n.id) &&
        (!props.current.compare || n.kind !== "sat" || n.ticks.includes(t));
      if (e.model) {
        const heading =
          n.kind === "uav"
            ? (2 * Math.PI * t) / 12
            : n.kind === "ground"
              ? ((n.azimuth ?? 0) * Math.PI) / 180
              : -0.68;
        e.orientation = C.Transforms.headingPitchRollQuaternion(
          point,
          new C.HeadingPitchRoll(heading, 0, 0),
        );
        e.model.minimumPixelSize = active
          ? 92
          : n.kind === "sat"
            ? 84
            : n.kind === "uav"
              ? 54
              : 48;
      }
      if (line) {
        line.show =
          e.show &&
          (n.kind !== "sat" ||
            props.current.compare ||
            (active ? active.id === n.id : n.id === "S01"));
        if (n.kind === "sat")
          line.polyline.positions = Array.from({ length: 113 }, (_, j) => {
            const pos = position(n, t + (j - 56) * 6);
            return C.Cartesian3.fromDegrees(pos[0], pos[1], n.alt);
          });
      }
      if (beam) {
        beam.show =
          e.show && n.windows.some(([s, b]) => s <= t * 10 && t * 10 < b);
        beam.polyline.positions = [
          point,
          C.Cartesian3.fromDegrees(a.center[0], a.center[1]),
        ];
      }
    });
    const cover = v.entities.getById("cover");
    if (cover) {
      cover.show = layers.cover || layers.siting;
      const siting = layers.siting && a.siting;
      if (circles) {
        const outer = circles.sets.flat().flatMap(bounds);
        const pts = [...a.ring, ...outer];
        const left = Math.min(...pts.map((v) => v[0])),
          bottom = Math.min(...pts.map((v) => v[1]));
        const right = Math.max(...pts.map((v) => v[0])),
          top = Math.max(...pts.map((v) => v[1]));
        const sx = (right - left) * kmPerDegree(a.center[1]),
          sy = (top - bottom) * 111.132;
        const scale = 1024 / Math.max(sx, sy);
        const buffer = document.createElement("canvas");
        buffer.width = Math.ceil(sx * scale);
        buffer.height = Math.ceil(sy * scale);
        paintDiscs(
          buffer.getContext("2d")!,
          circles,
          ([x, y]) => [
            ((x - left) * buffer.width) / (right - left),
            ((top - y) * buffer.height) / (top - bottom),
          ],
          buffer.width,
          buffer.height,
          false,
        );
        cover.rectangle.coordinates = C.Rectangle.fromDegrees(
          left,
          bottom,
          right,
          top,
        );
        cover.rectangle.material = new C.ImageMaterialProperty({
          image: buffer,
          transparent: true,
        });
      } else {
        const pts =
          layers.fringe && !siting && a.boundary
            ? a.boundary.rings.flat()
            : a.ring;
        const xs = pts.map((p) => p[0]),
          ys = pts.map((p) => p[1]);
        const west = Math.min(...xs),
          east = Math.max(...xs),
          south = Math.min(...ys),
          north = Math.max(...ys);
        cover.rectangle.coordinates = C.Rectangle.fromDegrees(
          west,
          south,
          east,
          north,
        );
        const canvas = document.createElement("canvas");
        const dx = (east - west) * kmPerDegree(a.center[1]),
          dy = (north - south) * 111.132;
        canvas.width = Math.max(1, Math.round((1536 * dx) / Math.max(dx, dy)));
        canvas.height = Math.max(1, Math.round((1536 * dy) / Math.max(dx, dy)));
        paintSurface(
          canvas.getContext("2d")!,
          a,
          ([x, y]) => [
            ((x - west) * canvas.width) / (east - west),
            ((north - y) * canvas.height) / (north - south),
          ],
          t,
          k,
          mode,
          daily,
          active,
          !!siting,
          layers.fringe,
          props.current.hatch,
        );
        cover.rectangle.material = new C.ImageMaterialProperty({
          image: canvas,
          transparent: true,
        });
      }
    }
    v.scene.requestRender();
  };
  useEffect(() => {
    let disposed = false;
    engine()
      .then((C) => {
        if (disposed) return;
        const a = p.plan!;
        const v = new C.Viewer(ref.current, {
          baseLayer: false,
          baseLayerPicker: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          timeline: false,
          animation: false,
          navigationHelpButton: false,
          fullscreenButton: false,
          infoBox: false,
          selectionIndicator: false,
          scene3DOnly: true,
          requestRenderMode: true,
          maximumRenderTimeChange: Infinity,
          terrainProvider: new C.EllipsoidTerrainProvider(),
          skyBox: false,
          skyAtmosphere: false,
        });
        viewer.current = v;
        v.imageryLayers.addImageryProvider(
          new C.UrlTemplateImageryProvider({
            url: location.origin + "/map/{z}/{x}/{y}.png?style=3",
            maximumLevel: 15,
          }),
        );
        v.scene.globe.baseColor = C.Color.fromCssColorString("#1c354c");
        // A camera fill keeps the miniature station geometry readable at
        // both ends of the simulated week, independently of the orbital time.
        v.scene.light = new C.DirectionalLight({
          direction: v.camera.directionWC.clone(),
          intensity: 2.6,
        });
        v.scene.preRender.addEventListener(() => {
          C.Cartesian3.clone(v.camera.directionWC, v.scene.light.direction);
        });
        v.scene.backgroundColor = C.Color.fromCssColorString("#06101d");
        if (v.scene.sun) v.scene.sun.show = false;
        if (v.scene.moon) v.scene.moon.show = false;
        v.camera.setView({
          destination: C.Cartesian3.fromDegrees(
            a.center[0] - 5,
            a.center[1] - 17,
            15500000,
          ),
        });
        const point = (pair: number[], h = 0) =>
          C.Cartesian3.fromDegrees(pair[0], pair[1], h);
        refs.current = (p.allNodes ?? a.nodes).map((n) => {
          const color = C.Color.fromCssColorString(colors[n.kind]);
          const isSat = n.kind === "sat";
          const dense = (p.allNodes ?? a.nodes).length > 28;
          const cutoff = dense ? 14000 : 110000;
          const entity = v.entities.add({
            id: n.id,
            position: point(position(n, p.tick), n.alt),
            model: {
              uri: "/stations/" + n.kind + ".glb",
              scale:
                n.kind === "ground"
                  ? (n.height || 15) / 9
                  : n.kind === "sat"
                    ? 1
                    : 0.25,
              minimumPixelSize: 48,
              lightColor: new C.Cartesian3(3.1, 3.1, 3.1),
              distanceDisplayCondition: isSat
                ? undefined
                : new C.DistanceDisplayCondition(0, cutoff),
            },
            point: isSat
              ? undefined
              : {
                  distanceDisplayCondition: new C.DistanceDisplayCondition(
                    cutoff,
                    4e7,
                  ),
                  pixelSize: dense ? 6 : 9,
                  color,
                  outlineWidth: 2,
                  outlineColor: C.Color.WHITE,
                },
            label: {
              text: n.id,
              font: "bold 13px sans-serif",
              fillColor: C.Color.fromCssColorString("#192c43"),
              outlineColor: C.Color.WHITE,
              outlineWidth: 3,
              style: C.LabelStyle.FILL_AND_OUTLINE,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              pixelOffset: new C.Cartesian2(0, isSat ? -47 : 26),
              distanceDisplayCondition: new C.DistanceDisplayCondition(
                0,
                isSat ? 4e7 : cutoff,
              ),
            },
          });
          let line, beam;
          if (n.track) {
            const pts =
              n.kind === "sat"
                ? Array.from({ length: 115 }, (_, i) =>
                    position(n, p.tick + (i - 57) * 6),
                  )
                : [...n.track, n.track[0]];
            line = v.entities.add({
              polyline: {
                positions: pts.map((v) => point(v, n.alt)),
                width: 2,
                material: color.withAlpha(0.85),
              },
            });
            if (n.kind === "sat")
              beam = v.entities.add({
                polyline: {
                  positions: [
                    point(position(n, p.tick), n.alt),
                    point(a.center),
                  ],
                  width: 2,
                  material: color.withAlpha(0.94),
                  arcType: C.ArcType.NONE,
                },
              });
          }
          return { entity, line, beam, n };
        });
        v.entities.add({
          polyline: {
            positions: a.ring.map((x) => point(x, 3)),
            width: 2,
            material: new C.PolylineDashMaterialProperty({
              color: C.Color.fromCssColorString("#224a46"),
              dashLength: 13,
            }),
          },
        });
        v.entities.add({
          id: "cover",
          rectangle: {
            coordinates: C.Rectangle.fromDegrees(
              a.origin[0],
              a.origin[1],
              a.origin[0] + a.spacing[0] * a.shape[1],
              a.origin[1] + a.spacing[1] * a.shape[0],
            ),
            height: 1,
          },
        });
        v.screenSpaceEventHandler.setInputAction((e: any) => {
          let obj = v.scene.pick(e.position);
          const n = props.current.plan?.nodes.find(
            (site) => site.id === obj?.id?.id,
          );
          if (n) props.current.onPick(position(n, props.current.tick), -1, n);
        }, C.ScreenSpaceEventType.LEFT_CLICK);
        setErr("");
        sync();
      })
      .catch((e) => {
        console.error(e);
        setErr(
          "三维渲染未能启动，请检查浏览器 WebGL 支持。二维测算可正常使用。",
        );
      });
    return () => {
      disposed = true;
      viewer.current?.destroy();
      viewer.current = null;
    };
  }, [p.plan?.id]);
  useEffect(sync, [
    p.tick,
    p.mode,
    p.k,
    p.active,
    p.layers,
    p.daily,
    p.circles,
    p.compare,
    p.hatch,
  ]);
  return (
    <div className="globe">
      <div ref={ref} style={{ height: "100%" }} />
      {err && <div className="globe-msg">{err}</div>}
      <div className="floating scene-btn">
        <button onClick={() => focus(false)}>轨道全景</button>
        <button onClick={() => focus(true)}>选区近景</button>
      </div>
    </div>
  );
}
