import * as THREE from 'three';
import { rollerLength } from './scene';

export const floorY = -1.27;
export const towardWindow = new THREE.Vector3(-.55, .82, -.33).normalize();
export const causticDomain = new THREE.Vector4(-2.35, -.45, 5.85, 2.2);

// Centerline of a thin proxy for the static dough sheet, from bottom to top.
export const doughProxy = [
  [-1.12, .29], [-.74, -.30], [-.25, -.56], [.22, -.62], [.66, -.68], [1.21, -1.05],
] as const;

type SheetProxy = readonly (readonly [number, number])[];

function hitsDough(point: THREE.Vector3, ray: THREE.Vector3, maxTravel: number, sheet: SheetProxy) {
  for (let i = 1; i < sheet.length; i++) {
    const [y, z] = sheet[i - 1];
    const [nextY, nextZ] = sheet[i];
    const slope = (nextZ - z) / (nextY - y);
    const divisor = ray.z - slope * ray.y;
    if (Math.abs(divisor) < 1e-5) continue;
    const travel = (z + slope * (point.y - y) - point.z) / divisor;
    const hitY = point.y + ray.y * travel;
    if (travel > .001 && travel < maxTravel && hitY >= y && hitY <= nextY
      && Math.abs(point.x + ray.x * travel) < 1.11) return true;
  }
  return false;
}

function refract(ray: THREE.Vector3, normal: THREE.Vector3, eta: number, output: THREE.Vector3) {
  const cosine = -ray.dot(normal);
  const discriminant = 1 - eta * eta * (1 - cosine * cosine);
  if (cosine <= 0 || discriminant < 0) return false;
  output.copy(ray).multiplyScalar(eta).addScaledVector(normal, eta * cosine - Math.sqrt(discriminant));
  return true;
}

export type CuttingOptics = {
  cutterZ: number;
  anvilZ: number;
  anvilRadius: number;
  floor: number;
  sheet: SheetProxy;
  profile: THREE.Vector2[];
};
export function bakeCaustics(profile: THREE.Vector2[], cutting?: CuttingOptics) {
  const center = cutting?.cutterZ ?? 0;
  const floor = cutting?.floor ?? floorY;
  const sheet = cutting?.sheet ?? doughProxy;
  const worldPoint = new THREE.Vector3();
  function isBlocked(point: THREE.Vector3, ray: THREE.Vector3, distance: number) {
    worldPoint.copy(point);
    worldPoint.z += center;
    if (hitsDough(worldPoint, ray, distance, sheet)) return true;
    if (!cutting) return false;
    const z = worldPoint.z - cutting.anvilZ;
    const speed = ray.y * ray.y + ray.z * ray.z;
    const closest = THREE.MathUtils.clamp(-(worldPoint.y * ray.y + z * ray.z) / speed, 0, distance);
    return Math.abs(worldPoint.x + ray.x * closest) < 1.43
      && (worldPoint.y + ray.y * closest) ** 2 + (z + ray.z * closest) ** 2 < cutting.anvilRadius ** 2;
  }
  const width = 640, height = 255;
  const irradiance = new Float32Array(width * height);
  const incoming = towardWindow.clone().negate();
  const entry = new THREE.Vector3();
  const exit = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const inside = new THREE.Vector3();
  const outgoing = new THREE.Vector3();
  const profileAt = (x: number) => {
    let low = 0, high = profile.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (profile[middle].y <= x) low = middle;
      else high = middle;
    }
    const a = profile[low], b = profile[high];
    const slope = (b.x - a.x) / Math.max(b.y - a.y, 1e-6);
    return { radius: a.x + (x - a.y) * slope, slope };
  };
  const maxX = rollerLength / 2 - .007;
  const axialSamples = 896, radialSamples = 143;
  for (let column = 0; column < axialSamples; column++) {
    const x = ((column + .5) / axialSamples * 2 - 1) * maxX;
    const stagger = (column * .61803398875) % 1;
    const surface = profileAt(x);
    for (let row = 0; row < radialSamples; row++) {
      const angle = Math.atan2(towardWindow.z, towardWindow.y) + ((row + stagger) / radialSamples - .5) * Math.PI;
      const y = Math.cos(angle), z = Math.sin(angle);
      entry.set(x, y * surface.radius, z * surface.radius);
      normal.set(-surface.slope, y, z).normalize();
      const entryCosine = -incoming.dot(normal);
      const windowX = entry.x - entry.y * towardWindow.x / towardWindow.y;
      const windowZ = entry.z + center - entry.y * towardWindow.z / towardWindow.y;
      const opening = THREE.MathUtils.smoothstep(windowX, -1.34, -1.17)
        * (1 - THREE.MathUtils.smoothstep(windowX, 3.75, 3.95))
        * THREE.MathUtils.smoothstep(windowZ, -2.9, -2.57)
        * (1 - THREE.MathUtils.smoothstep(windowZ, 1.49, 1.70))
        * THREE.MathUtils.lerp(.36, 1, THREE.MathUtils.smoothstep(Math.abs(windowX - 2.16) + .01, .012, .067));
      if (opening < .001) continue;
      if (!refract(incoming, normal, 1 / 1.49, inside) || isBlocked(entry, towardWindow, 5)) continue;
      const radialSpeed = inside.y ** 2 + inside.z ** 2;
      if (radialSpeed < .001) continue;
      const dot = entry.y * inside.y + entry.z * inside.z;
      let travel = -2 * dot / radialSpeed;
      // Seed with the cylindrical chord, then refine the exit radius using the same lathe profile.
      let target = surface;
      for (let i = 0; i < 3; i++) {
        const exitX = entry.x + inside.x * travel;
        if (Math.abs(exitX) >= maxX) break;
        target = profileAt(exitX);
        const discriminant = dot * dot + radialSpeed * (target.radius ** 2 - surface.radius ** 2);
        if (discriminant > 0) travel = (-dot + Math.sqrt(discriminant)) / radialSpeed;
      }
      exit.copy(entry).addScaledVector(inside, travel);
      if (travel <= .02 || Math.abs(exit.x) >= maxX) continue;
      const closest = THREE.MathUtils.clamp(-dot / radialSpeed, 0, travel);
      if ((entry.y + inside.y * closest) ** 2 + (entry.z + inside.z * closest) ** 2 < .056 ** 2) continue;
      const exitRadius = Math.hypot(exit.y, exit.z);
      if (!refract(inside, normal.set(target.slope, -exit.y / exitRadius, -exit.z / exitRadius).normalize(), 1.49, outgoing)
        || outgoing.y >= -.07) continue;
      const landing = (floor - exit.y) / outgoing.y;
      if (landing <= 0 || isBlocked(exit, outgoing, landing)) continue;
      // Rays near the end can be clipped by the opaque collars.
      const side = Math.sign(exit.x + outgoing.x * landing);
      const collar = (side * 1.61 - exit.x) / outgoing.x;
      if (collar > 0 && collar < landing
        && (exit.y + outgoing.y * collar) ** 2 + (exit.z + outgoing.z * collar) ** 2 < .245 ** 2) continue;
      const px = (exit.x + outgoing.x * landing - causticDomain.x) / causticDomain.z * width;
      const py = (exit.z + center + outgoing.z * landing - causticDomain.y) / causticDomain.w * height;
      for (let iy = Math.floor(py) - 3; iy <= Math.floor(py) + 3; iy++) {
        for (let ix = Math.floor(px) - 3; ix <= Math.floor(px) + 3; ix++) {
          if (ix < 0 || ix >= width || iy < 0 || iy >= height) continue;
          const distance = (ix + .5 - px) ** 2 + (iy + .5 - py) ** 2;
          irradiance[iy * width + ix] += Math.max(0, entryCosine) * opening * Math.exp(-distance * .35);
        }
      }
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < irradiance.length; i++) {
    rgba[i * 4] = Math.round(255 * (1 - Math.exp(-irradiance[i] / 19)));
    rgba[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(rgba, width, height);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
