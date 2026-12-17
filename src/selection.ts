import { circular } from "ol/geom/Polygon";
import { getDistance } from "ol/sphere";
import type { XY } from "./types";

// Use the same closed WGS84 boundary for the sketch, solver and exports.
// 256 segments keep the chord error below 10 m even at a 126 km radius.
const sides = 256;
export function circleRing(center: XY, radius: number) {
  return circular(center, radius, sides).getCoordinates()[0];
}

// Saved plans have only a ring. The first and opposite samples of circular()
// lie due north and south. Verify every radius after coordinate rounding.
export function readCircle(ring: XY[]) {
  if (ring.length !== sides + 1) return;
  const north = ring[0],
    south = ring[sides / 2];
  const center = [north[0], (north[1] + south[1]) / 2];
  const radius = getDistance(center, north);
  if (!ring.every((p) => Math.abs(getDistance(center, p) - radius) < 0.01))
    return;
  return { center, radius, edge: ring[sides / 4] };
}

export function radiusText(meters: number) {
  return meters >= 1000
    ? (meters / 1000).toFixed(2) + " km"
    : Math.round(meters) + " m";
}
// Match Region's local planar area for the preview, including its scale at
// the polygon centroid. Work near the origin for small selections.
export function selectionArea(ring: XY[]) {
  const [x, y] = ring[0];
  let twice = 0,
    moment = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const [a, b] = ring[i],
      [c, d] = ring[i + 1];
    const cross = (a - x) * (d - y) - (b - y) * (c - x);
    twice += cross;
    moment += cross * (b - y + (d - y));
  }
  if (!twice) return 0;
  const lat = y + moment / (3 * twice);
  return (
    (Math.abs(twice) / 2) * 111.32 * Math.cos((lat * Math.PI) / 180) * 111.132
  );
}
