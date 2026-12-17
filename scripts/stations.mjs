// Rebuild the original local GLBs and their transparent map projections.
// Run with "npm run models". No asset service or remote textures.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
const dest = resolve("public/stations");
await mkdir(dest, { recursive: true });
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  const root = resolve("node_modules/three");
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "assets.local") return route.abort();
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<script type="importmap">{"imports":{"three":"/build/three.module.js","three/addons/":"/examples/jsm/"}}</script>',
      });
    const path = resolve(root, url.pathname.slice(1));
    return path.startsWith(root + sep)
      ? route.fulfill({ path, contentType: "application/javascript" })
      : route.abort();
  });
  await page.goto("http://assets.local/");
  const assets = await page.evaluate(async () => {
    const T = await import("three");
    const { GLTFExporter } =
      await import("three/addons/exporters/GLTFExporter.js");
    const { mergeGeometries } =
      await import("three/addons/utils/BufferGeometryUtils.js");
    const { RoundedBoxGeometry } =
      await import("three/addons/geometries/RoundedBoxGeometry.js");
    const scene = new T.Scene(),
      renderer = new T.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
    renderer.setSize(512, 512);
    scene.add(new T.HemisphereLight(0xe1efff, 0xffe7d7, 1.85));
    const sun = new T.DirectionalLight(0xfff5e7, 2.65);
    sun.position.set(-4, 7, 5);
    const rim = new T.DirectionalLight(0xbadfff, 1.9);
    rim.position.set(4, 1, -5);
    scene.add(sun, rim);
    const v = (...x) => new T.Vector3(...x);
    const rgb = {
      ink: 0x152432,
      dark: 0x304555,
      metal: 0x8ba2b6,
      silver: 0xdce7ed,
      white: 0xfafcff,
      blue: 0x0668c3,
      navy: 0x0c4286,
      orange: 0xff7506,
      amber: 0xffb019,
      gold: 0xe69520,
      violet: 0x5f3abc,
      purple: 0x361d88,
      panel: 0x402497,
      grid: 0x9285ed,
      red: 0xeb3917,
      glass: 0x29c1f3,
    };
    let group;
    const materials = new Map();
    function part(
      g,
      col,
      at = [0, 0, 0],
      rotation = [0, 0, 0],
      parent = group,
    ) {
      if (!materials.has(col))
        materials.set(
          col,
          new T.MeshStandardMaterial({
            color: rgb[col],
            roughness: 0.52,
            metalness: col === "metal" || col === "gold" ? 0.4 : 0.12,
            side: T.DoubleSide,
          }),
        );
      const mesh = new T.Mesh(g, materials.get(col));
      mesh.position.set(...at);
      mesh.rotation.set(...rotation);
      parent.add(mesh);
      return mesh;
    }
    function box(at, d, col, bevel = 0, rot, par) {
      return part(
        bevel
          ? new RoundedBoxGeometry(...d, 1, bevel)
          : new T.BoxGeometry(...d),
        col,
        at,
        rot,
        par,
      );
    }
    function rod(a, b, r, col, par, r2 = r) {
      const start = v(...a),
        end = v(...b),
        axis = end.clone().sub(start);
      const mesh = part(
        new T.CylinderGeometry(r2, r, axis.length(), r < 0.065 ? 8 : 16),
        col,
        start.lerp(end, 0.5).toArray(),
        undefined,
        par,
      );
      mesh.quaternion.setFromUnitVectors(v(0, 1, 0), axis.normalize());
      return mesh;
    }
    function ball(at, r, col, par) {
      return part(new T.SphereGeometry(r, 16, 10), col, at, undefined, par);
    }
    function dish(at, r, normal, col) {
      const holder = new T.Group();
      holder.position.set(...at);
      holder.quaternion.setFromUnitVectors(
        v(0, 1, 0),
        v(...normal).normalize(),
      );
      group.add(holder);
      const shape = [0, 0.3, 0.6, 0.8, 1].map(
        (x) => new T.Vector2(r * x, r * x * x * 0.32),
      );
      part(
        new T.LatheGeometry(shape, 24),
        "white",
        undefined,
        undefined,
        holder,
      );
      part(
        new T.TorusGeometry(r, 0.055 * r, 6, 30),
        col,
        [0, 0.32 * r, 0],
        [Math.PI / 2, 0, 0],
        holder,
      );
      rod([0, -r * 0.26, 0], [0, 0.6 * r, 0], r * 0.06, "dark", holder);
      rod([0, 0.54 * r, 0], [0, 0.75 * r, 0], 0.14 * r, col, holder);
    }
    function tower() {
      box([0, 0.11, 0], [3.55, 0.22, 3.55], "navy", 0.07);
      box([0, 0.25, 0], [3.42, 0.15, 3.42], "silver");
      const span = [1.26, 0.96, 0.65, 0.36],
        y = [0.32, 2.2, 4.2, 6.12];
      const leg = (i, j) => [
        Math.sign(Math.cos((Math.PI * (j + 0.5)) / 2)) * span[i],
        y[i],
        Math.sign(Math.sin((Math.PI * (j + 0.5)) / 2)) * span[i],
      ];
      for (let j = 0; j < 4; j++) {
        const [x, , z] = leg(0, j);
        box([x, 0.43, z], [0.48, 0.25, 0.48], "dark");
        for (let i = 0; i < 3; i++) {
          rod(leg(i, j), leg(i + 1, j), 0.134, "navy");
          rod(leg(i, j), leg(i, j + 1), 0.09, "blue");
          rod(leg(i, j), leg(i + 1, j + 1), 0.075, "blue");
          rod(leg(i, j + 1), leg(i + 1, j), 0.064, "blue");
        }
      }
      box([0, 0.79, 0], [1.3, 1, 1.15], "blue", 0.07);
      box([0, 1.32, 0], [1.4, 0.1, 1.25], "white");
      rod([0, 5.7, 0], [0, 8.02, 0], 0.17, "metal");
      rod([0, 7.95, 0], [0, 8.84, 0], 0.08, "dark");
      ball([0, 8.87, 0], 0.18, "red");
      rod([0, 5.88, 0], [0, 6.15, 0], 1.15, "navy");
      rod([0, 6.15, 0], [0, 6.25, 0], 1.19, "blue");
      for (let i = 0; i < 3; i++) {
        const a = (i * 2 * Math.PI) / 3 + 0.1,
          x = Math.sin(a) * 1.05,
          z = Math.cos(a) * 1.05;
        rod([0, 7.05, 0], [x, 7.05, z], 0.1, "dark");
        box([x, 7.12, z], [0.7, 2.05, 0.4], "blue", 0.09, [0, a, 0]);
        box([x * 1.15, 7.12, z * 1.15], [0.53, 1.61, 0.17], "white", 0.055, [
          0,
          a,
          0,
        ]);
      }
      rod([0, 4.65, 0], [0.93, 4.7, 1], 0.2, "metal");
      dish([0.93, 4.7, 1], 1.03, [0.8, 0.22, 0.75], "blue");
      rod([0, 4, 0], [-1.18, 4.1, 0], 0.14, "metal");
      dish([-1.18, 4.1, 0], 0.69, [-0.92, 0.22, 0.35], "navy");
    }
    function aircraft() {
      for (const x of [-1, 1])
        for (const z of [-1, 1]) {
          const u = x * 1.52,
            w = z * 1.25;
          rod([x * 0.35, 0.03, z * 0.34], [u, 0.27, w], 0.145, "ink");
          rod(
            [x * 0.44, 0.05, z * 0.41],
            [u * 0.74, 0.19, w * 0.74],
            0.177,
            "orange",
          );
          rod([u, 0.14, w], [u, 0.41, w], 0.22, "orange");
          rod([u, 0.41, w], [u, 0.53, w], 0.175, "dark");
          const angle = (x === 1 ? 0.27 : -0.7) * z;
          for (const sign of [-1, 1]) {
            const blade = new T.Group();
            blade.position.set(u, 0.56, w);
            blade.rotation.y = angle + (sign === 1 ? 0 : Math.PI);
            group.add(blade);
            box(
              [0.56, 0, 0],
              [1.11, 0.062, 0.205],
              "ink",
              0.028,
              [0.11, 0, 0],
              blade,
            );
            box(
              [1.03, 0, 0],
              [0.15, 0.069, 0.201],
              "amber",
              0,
              [0.11, 0, 0],
              blade,
            );
          }
          ball([u, 0.58, w], 0.119, "metal");
          rod(
            [x * 0.37, -0.15, z * 0.49],
            [x * 0.73, -0.84, z * 0.61],
            0.061,
            "ink",
          );
        }
      for (const x of [-1, 1])
        rod([x * 0.73, -0.84, -0.85], [x * 0.73, -0.84, 0.9], 0.079, "dark");
      box([0, -0.12, 0], [1.13, 0.53, 1.65], "ink", 0.16);
      box([0, 0.16, 0], [1.22, 0.45, 1.72], "orange", 0.18);
      box([0, 0.385, -0.23], [0.75, 0.09, 0.75], "amber", 0.04);
      box([0, 0.445, -0.23], [0.52, 0.04, 0.5], "dark", 0.015);
      box([0, 0.09, 0.85], [0.8, 0.22, 0.11], "ink", 0.03);
      for (const x of [-1, 1]) ball([x * 0.24, 0.09, 0.905], 0.067, "white");
      rod([0, -0.29, 0.56], [0, -0.61, 0.56], 0.15, "metal");
      box([0, -0.58, 0.65], [0.56, 0.45, 0.47], "dark", 0.12);
      rod([0, -0.58, 0.82], [0, -0.58, 1.03], 0.209, "ink");
      rod([0, -0.58, 1.03], [0, -0.58, 1.06], 0.126, "glass");
    }
    function satellite() {
      box([0, 0, 0], [1.42, 1.33, 1.49], "gold", 0.075);
      for (const y of [-0.62, 0.62])
        box([0, y, 0], [1.55, 0.12, 1.57], "silver");
      for (const z of [-0.64, 0.64]) box([0, 0, z], [1.47, 1.31, 0.06], "dark");
      for (const sign of [-1, 1]) {
        rod([0.7 * sign, 0, 0], [1.16 * sign, 0, 0], 0.145, "dark");
        for (const x of [1.75, 3.13]) {
          box([x * sign, 0, 0], [1.34, 0.13, 1.69], "purple", 0.03);
          box([x * sign, 0.07, 0], [1.32, 0.038, 1.68], "grid");
          for (const k of [-1, 0, 1])
            for (const j of [-1.5, -0.5, 0.5, 1.5]) {
              box(
                [sign * (x + k * 0.422), 0.105, j * 0.413],
                [0.398, 0.036, 0.385],
                (j + 1.5 + k) % 2 === 0 ? "panel" : "violet",
              );
            }
          box([x * sign, -0.09, 0], [1.24, 0.06, 1.58], "violet");
        }
      }
      box([0, 0.78, -0.16], [1.07, 0.19, 0.99], "dark", 0.04);
      box([0, 0.94, -0.16], [0.83, 0.14, 0.75], "silver", 0.045);
      rod([-0.58, 0.43, -0.6], [-0.58, 1.35, -0.6], 0.037, "ink");
      ball([-0.58, 1.35, -0.6], 0.081, "amber");
      dish([0, -0.05, 0.96], 0.8, [0, 0.34, 0.96], "purple");
      rod([0, -0.6, 0], [0, -1.03, 0], 0.43, "dark", undefined, 0.34);
    }
    const assets = [];
    for (const [kind, build, eye, tilt] of [
      ["ground", tower, [4, 2.7, 9], 0],
      ["uav", aircraft, [2.2, 6.6, 8.5], -0.09],
      ["sat", satellite, [3.3, 7.6, 8], 0.72],
    ]) {
      group = new T.Group();
      build();
      group.updateMatrixWorld();
      const parts = new Map();
      group.traverse((m) => {
        if (!m.isMesh) return;
        const geo = m.geometry.index
          ? m.geometry.toNonIndexed()
          : m.geometry.clone();
        geo.deleteAttribute("uv");
        geo.applyMatrix4(m.matrixWorld);
        if (!parts.has(m.material)) parts.set(m.material, []);
        parts.get(m.material).push(geo);
      });
      const model = new T.Group();
      model.name = kind;
      for (const [material, meshes] of parts)
        model.add(new T.Mesh(mergeGeometries(meshes), material));
      const glb = await new GLTFExporter().parseAsync(model, { binary: true });
      let data = "";
      for (let i = 0; i < glb.byteLength; i += 8192)
        data += String.fromCharCode(
          ...new Uint8Array(glb, i, Math.min(8192, glb.byteLength - i)),
        );
      assets.push([kind + ".glb", btoa(data)]);
      scene.add(model);
      const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
      camera.position.copy(
        v(...eye)
          .normalize()
          .multiplyScalar(30),
      );
      camera.lookAt(0, 0, 0);
      camera.rotateZ(-tilt);
      camera.updateMatrixWorld();
      const bounds = new T.Box3();
      for (const m of model.children) {
        const p = m.geometry.attributes.position;
        for (let i = 0; i < p.count; i++)
          bounds.expandByPoint(
            v()
              .fromBufferAttribute(p, i)
              .applyMatrix4(camera.matrixWorldInverse),
          );
      }
      const size = bounds.getSize(v()),
        center = bounds.getCenter(v()),
        r = Math.max(size.x, size.y) * 0.533;
      Object.assign(camera, {
        left: center.x - r,
        right: center.x + r,
        top: center.y + r,
        bottom: center.y - r,
      });
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      assets.push([
        kind + ".png",
        renderer.domElement.toDataURL().split(",")[1],
      ]);
      scene.remove(model);
    }
    return assets;
  });
  for (const [key, data] of assets) {
    const buf = Buffer.from(data, "base64");
    await writeFile(resolve(dest, key), buf);
    console.log(key, buf.length);
  }
} finally {
  await browser.close();
}
