import { cpSync } from "node:fs";
cpSync("node_modules/cesium/Build/Cesium", "dist/cesium", { recursive: true });
