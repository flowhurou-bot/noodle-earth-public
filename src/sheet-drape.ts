// The centerline runs along the existing guide and hangs over its upper bar.
// Distance along the curve is used as the material coordinate.
type Point = readonly [y: number, z: number];
const start = .72;
const spans: readonly (readonly [Point, Point, Point, Point])[] = [
  [[start, .049], [.99, .049], [1.135, -.085], [1.12, -.27]],
  [[1.12, -.27], [1.105, -.455], [.89, -.62], [.68, -.67]],
  [[.68, -.67], [.47, -.72], [.28, -.75], [.08, -.76]],
];
const path: { y: number; z: number; ny: number; nz: number; distance: number }[] = [];
let distance = 0;
for (const [a, b, c, d] of spans) {
  for (let i = path.length ? 1 : 0; i <= 40; i++) {
    const t = i / 40, u = 1 - t;
    const point = (k: 0 | 1) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
    const tangent = (k: 0 | 1) => u * u * (b[k] - a[k]) + 2 * u * t * (c[k] - b[k]) + t * t * (d[k] - c[k]);
    const y = point(0), z = point(1), dy = tangent(0), dz = tangent(1);
    const length = Math.hypot(dy, dz);
    const previous = path[path.length - 1];
    if (previous) distance += Math.hypot(y - previous.y, z - previous.z);
    path.push({ y, z, ny: -dz / length, nz: dy / length, distance });
  }
}

export function sheetDrape(height: number) {
  if (height <= start) return undefined;
  const distance = height - start;
  let a = 0, b = path.length - 1;
  while (b - a > 1) {
    const middle = (a + b) >> 1;
    if (path[middle].distance <= distance) a = middle;
    else b = middle;
  }
  const from = path[a], to = path[b];
  if (distance > to.distance) {
    const tail = distance - to.distance;
    return { ...to, y: to.y + tail * to.nz, z: to.z - tail * to.ny };
  }
  const t = Math.min(1, (distance - from.distance) / (to.distance - from.distance));
  return {
    y: from.y + (to.y - from.y) * t, z: from.z + (to.z - from.z) * t,
    ny: from.ny + (to.ny - from.ny) * t, nz: from.nz + (to.nz - from.nz) * t,
  };
}
