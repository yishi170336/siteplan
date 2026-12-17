import { useEffect, useRef, useState } from "react";
import { X, RotateCcw } from "lucide-react";
import type { Site } from "./types";
import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

function release(root: T.Object3D) {
  root.traverse((child) => {
    if (!(child instanceof T.Mesh)) return;
    child.geometry.dispose();
    const mats = Array.isArray(child.material)
      ? child.material
      : [child.material];
    for (const m of mats) m.dispose();
  });
}
export default function ModelPreview({
  site,
  title,
  close,
}: {
  site: Site;
  title: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    host = useRef<HTMLDivElement>(null);
  const reset = useRef<() => void>(() => {});
  const [failed, fail] = useState(false);
  useEffect(() => {
    const modal = dialog.current!,
      el = host.current!;
    modal.showModal();
    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      fail(true);
      return () => modal.close();
    }
    const scene = new T.Scene(),
      camera = new T.PerspectiveCamera(34, 1, 0.02, 100);
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    el.appendChild(renderer.domElement);
    scene.add(new T.HemisphereLight(0xe1efff, 0xffe7d7, 1.85));
    const sun = new T.DirectionalLight(0xfff5e7, 2.65),
      rim = new T.DirectionalLight(0xbadfff, 1.9);
    sun.position.set(-4, 7, 5);
    rim.position.set(4, 1, -5);
    scene.add(sun, rim);
    const controls = new OrbitControls(camera, renderer.domElement);
    const draw = () => renderer.render(scene, camera);
    controls.enablePan = false;
    controls.minDistance = 1.6;
    controls.maxDistance = 10;
    controls.addEventListener("change", draw);
    const resize = new ResizeObserver(() => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      draw();
    });
    resize.observe(el);
    let dead = false;
    new GLTFLoader().load(
      "/stations/" + site.kind + ".glb",
      (asset) => {
        if (dead) {
          release(asset.scene);
          return;
        }
        const model = asset.scene;
        const b = new T.Box3().setFromObject(model);
        const scale = 2 / b.getBoundingSphere(new T.Sphere()).radius;
        model.position
          .copy(b.getCenter(new T.Vector3()))
          .multiplyScalar(-scale);
        model.scale.setScalar(scale);
        const pivot = new T.Group();
        pivot.add(model);
        if (site.kind === "sat") pivot.rotation.z = 0.36;
        scene.add(pivot);
        const eye =
          site.kind === "ground"
            ? [4, 2.7, 9]
            : site.kind === "sat"
              ? [3.3, 7.6, 8]
              : [2.2, 6.6, 8.5];
        reset.current = () => {
          camera.position.fromArray(eye).normalize().multiplyScalar(7.8);
          controls.update();
          draw();
        };
        reset.current();
      },
      undefined,
      () => !dead && fail(true),
    );
    return () => {
      dead = true;
      resize.disconnect();
      controls.dispose();
      release(scene);
      renderer.dispose();
      renderer.domElement.remove();
      modal.close();
    };
  }, [site]);
  return (
    <dialog
      className="model-view"
      ref={dialog}
      aria-label="设备三维模型"
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="model-title">
        <h3>{title}</h3>
        <button onClick={close} aria-label="关闭模型">
          <X />
        </button>
      </div>
      <div ref={host} className="model-canvas">
        {failed && <img src={"/stations/" + site.kind + ".png"} alt={title} />}
      </div>
      <div className="model-tools">
        <span>{failed ? "模型预览图" : "拖动旋转 · 滚轮或双指缩放"}</span>
        {!failed && (
          <button onClick={() => reset.current()}>
            <RotateCcw />
            复位
          </button>
        )}
      </div>
    </dialog>
  );
}
