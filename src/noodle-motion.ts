import type { SheetOutline } from './sheet-outline';
import { cutPosition } from './cutter-profile';
import { type NoodleFinish, type Pitch } from './pitch';
import { doughAt } from './deformation';
import { groovePitch } from './scene';

export const gripY = -.18;
export const noodleFloor = -1.96;
export const noodleSegments = 24;
export const machineSheetLength = 1.36;
export const standardMachineSheetLength = 2 * machineSheetLength;
export const maximumSheetLength = 3 * machineSheetLength;
export function noodleSegmentsFor(length: number) {
  return length <= 1.58 ? noodleSegments : Math.ceil(noodleSegments * length / machineSheetLength - 1e-9);
}
const hz = 120;
export const noodleStep = 1 / hz;
const dt = noodleStep;
const skin = .021;
const clamp = (v: number, low = 0, high = 1) => Math.min(high, Math.max(low, v));
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

export const noodleParameters = {
  bend: [.52, .16, .86],
  gravity: [6.3, 3.8, 9.2],
  strand: [.38, 0, .92],
  ground: [.61, .10, .95],
  damping: [.55, .20, .95],
  length: [.79, .58, maximumSheetLength],
} as const;

export type NoodleControl = keyof typeof noodleParameters;
export type NoodleSettings = Record<NoodleControl, number>;

export function defaultNoodleValue(key: NoodleControl, finish: NoodleFinish) {
  return key === 'bend' && finish === 'refined' ? .74 : noodleParameters[key][0];
}

export function readNoodleSettings(params: URLSearchParams, finish: NoodleFinish = 'original'): NoodleSettings {
  return Object.fromEntries(Object.entries(noodleParameters).map(([key, [, low, high]]) => {
    const value = Number(params.get(key));
    return [key, params.has(key) && Number.isFinite(value) ? clamp(value, low, high) : defaultNoodleValue(key as NoodleControl, finish)];
  })) as NoodleSettings;
}

type FeedPoint = { lead: number; travel: number; opening: number };
type LiveFeedPoint = FeedPoint & { attached: boolean };
type Node = {
  x: number; y: number; z: number; px: number; py: number; pz: number;
  lane: number; row: number; pinned: boolean;
};
type Snapshot = { points: Float32Array; shade?: Float32Array; lengths: Float64Array; speed: number; grounded: number; contacts: number; stretch: number };
export type NoodlePose = { points: Float32Array; shade: Float32Array; lengths: Float64Array; segments: number; twist: number; packed?: number; packingFloor?: number };

export function makeNoodleSolver(settings: NoodleSettings, pitch: Pitch, finish: NoodleFinish, lanes?: SheetOutline["lanes"]) {
  const segments = noodleSegmentsFor(settings.length), nodeCount = segments + 1;
  const longStock = segments > noodleSegments;
  const refined = finish === 'refined';
  const laneCount = pitch.noodleLanes;
  const count = laneCount * nodeCount;
  const nodes: Node[] = Array.from({ length: count }, (_, index) => ({
    x: 0, y: gripY, z: 0, px: 0, py: gripY, pz: 0,
    lane: Math.floor(index / nodeCount), row: index % nodeCount, pinned: false,
  }));
  const profile = Array.from({ length: laneCount }, (_, lane) => ({
    x: lanes?.[lane]?.x ?? cutPosition(pitch.firstLane + lane, pitch) + groovePitch * pitch.scale / 2,
    bow: ((lane * 13 % 19) / 18 - .5),
    curl: ((lane * 29 % 23) / 22 - .5),
  }));
  const prior = new Float64Array(count * 6);
  const predicted = new Float64Array(count * 2);
  const contactShade = new Float32Array(count), smoothedShade = new Float32Array(count);
  const roots = profile.map(p => ({ x: p.x, z: 0 }));
  const lengths = new Float64Array(laneCount), spacings = new Float64Array(laneCount);
  const attached = new Array<boolean>(laneCount), active = new Array<boolean>(laneCount);
  let firstContact = Infinity, settleAt = 0, quiet = 0;
  const damping = Math.exp(-settings.damping * 3.8 * dt);
  let contacts = 0;

  function moveLength(a: Node, b: Node, distance: number, strength: number, compressionOnly = false) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const span = Math.hypot(dx, dy, dz);
    if (span < 1e-8 || (compressionOnly && span >= distance) || (a.pinned && b.pinned)) return;
    const correction = (span - distance) / span * strength * (a.pinned || b.pinned ? 1 : .5);
    if (!a.pinned) { a.x += dx * correction; a.y += dy * correction; a.z += dz * correction; }
    if (!b.pinned) { b.x -= dx * correction; b.y -= dy * correction; b.z -= dz * correction; }
  }

  const radiusX = .081 * pitch.scale, radiusY = .024, radiusZ = .027;
  const separationX = 1 / radiusX, separationY = 1 / radiusY, separationZ = 1 / radiusZ;
  // The stock is wider than it is thick. Use an anisotropic contact envelope
  // around the nodes, including nonadjacent portions that fold onto themselves.
  function collide(applyFriction: boolean) {
    const bins = new Map<number, number[]>();
    const key = (x: number, y: number, z: number) => x + y * 256 + z * 65536;
    nodes.forEach((a, i) => {
      if (!active[a.lane]) return;
      const x = Math.floor(a.x * separationX), y = Math.floor(a.y * separationY), z = Math.floor(a.z * separationZ);
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const bucket = bins.get(key(x + dx, y + dy, z + dz));
        if (!bucket) continue;
        for (const j of bucket) {
          const b = nodes[j];
          if ((a.pinned && b.pinned) || (a.lane === b.lane && ((attached[a.lane] && !longStock) || Math.abs(a.row - b.row) * spacings[a.lane] < .092))) continue;
          const sx = (a.x - b.x) * separationX, sy = (a.y - b.y) * separationY, sz = (a.z - b.z) * separationZ;
          const distance = Math.hypot(sx, sy, sz);
          if (applyFriction && distance < 1.18) {
            const shade = Math.max(0, 1.18 - distance) * .72;
            contactShade[i] = Math.max(contactShade[i], shade * (a.y < b.y ? 1 : .54));
            contactShade[j] = Math.max(contactShade[j], shade * (b.y < a.y ? 1 : .54));
          }
          if (distance >= 1 || distance < 1e-6) continue;
          const correction = (1 - distance) / distance * (a.pinned || b.pinned ? .87 : .435);
          if (!a.pinned) { a.x += sx * radiusX * correction; a.y += sy * radiusY * correction; a.z += sz * radiusZ * correction; }
          if (!b.pinned) { b.x -= sx * radiusX * correction; b.y -= sy * radiusY * correction; b.z -= sz * radiusZ * correction; }
          if (applyFriction && a.lane !== b.lane) contacts++;
          if (applyFriction) {
            const drag = settings.strand * .13;
            const vx = ((a.x - a.px) - (b.x - b.px)) * drag;
            const vy = ((a.y - a.py) - (b.y - b.py)) * drag;
            const vz = ((a.z - a.pz) - (b.z - b.pz)) * drag;
            if (!a.pinned) { a.px += vx; a.py += vy; a.pz += vz; }
            if (!b.pinned) { b.px -= vx; b.py -= vy; b.pz -= vz; }
          }
        }
      }
      const k = key(x, y, z);
      const bucket = bins.get(k);
      if (bucket) bucket.push(i);
      else bins.set(k, [i]);
    });
  }

  function step(seconds: number, feedState: LiveFeedPoint[]): Snapshot {
    const previous = lengths.slice();
    for (let lane = 0; lane < laneCount; lane++) {
      const sample = feedState[lane];
      lengths[lane] = Math.max(0, gripY - sample.lead);
      spacings[lane] = lengths[lane] / segments;
      attached[lane] = sample.attached;
      active[lane] = lengths[lane] >= .055;
      if (active[lane] && lengths[lane] !== previous[lane]) {
        for (let row = 0; row < nodeCount; row++) {
          const i = lane * nodeCount + row;
          const n = nodes[i];
          prior.set([n.x, n.y, n.z, n.px, n.py, n.pz], i * 6);
        }
        const fit = doughAt(profile[lane].x, gripY, pitch.firstLane + lane, sample.travel, sample.opening, pitch, undefined, lanes?.[lane]?.x);
        roots[lane] = { x: fit.x, z: fit.center };
      }
    }
    if (!active.some(Boolean)) {
      return { points: new Float32Array(0), lengths: lengths.slice(), speed: 0, grounded: 0, contacts: 0, stretch: 0 };
    }

    for (const [index, p] of nodes.entries()) {
      if (!active[p.lane]) continue;
      const length = lengths[p.lane], previousLength = previous[p.lane], spacing = spacings[p.lane];
      const growing = previousLength !== length;
      const u = p.row / segments;
      const shape = profile[p.lane];
      const root = roots[p.lane];
      p.pinned = attached[p.lane] && p.row === 0;
      if (growing) {
        const q = 1 - (1 - u) * length / Math.max(previousLength, 1e-6);
        if (previousLength >= .055 && q >= 0 && !p.pinned) {
          const r = Math.min(segments - 1, Math.floor(q * segments));
          const w = q * segments - r;
          const i = (p.lane * nodeCount + r) * 6, j = i + 6;
          p.x = lerp(prior[i], prior[j], w); p.y = lerp(prior[i + 1], prior[j + 1], w); p.z = lerp(prior[i + 2], prior[j + 2], w);
          p.px = lerp(prior[i + 3], prior[j + 3], w); p.py = lerp(prior[i + 4], prior[j + 4], w); p.pz = lerp(prior[i + 5], prior[j + 5], w);
        } else {
          const span = u * length;
          p.x = p.px = root.x + shape.bow * span * (refined ? .029 : .048) * pitch.scale;
          p.y = p.py = gripY - span;
          p.z = p.pz = root.z + (shape.curl * (refined ? .14 : .23) + (refined ? .285 : .22)) * span;
        }
      }
      if (p.pinned) {
        p.x = p.px = root.x; p.y = p.py = gripY; p.z = p.pz = root.z;
        continue;
      }
      const { x, y, z } = p;
      p.x += (x - p.px) * damping;
      p.y += (y - p.py) * damping - settings.gravity * dt * dt;
      p.z += (z - p.pz) * damping;
      predicted[index * 2] = p.x - x; predicted[index * 2 + 1] = p.z - z;
      // Bias the tip slightly in the same direction as it leaves the nip.
      // Longer strands have more free length to bend and straighten under load.
      if (attached[p.lane] && p.row === 1) {
        const control = Math.min(.7, .18 + settings.bend * .45);
        p.z += (root.z + spacing * (refined ? .37 + shape.curl * .16 : .32 + shape.curl * .25) - p.z) * control;
        p.x += (root.x + spacing * shape.bow * .045 * pitch.scale - p.x) * control;
      }
      p.px = x; p.py = y; p.pz = z;
    }

    contacts = 0;
    contactShade.fill(0);
    for (let pass = 0; pass < 7; pass++) {
      const reverse = pass % 2 !== 0;
      for (let n = 0; n < count; n++) {
        const index = reverse ? count - 1 - n : n;
        const a = nodes[index];
        if (!active[a.lane]) continue;
        const spacing = spacings[a.lane];
        if (a.row < segments) moveLength(a, nodes[index + 1], spacing, 1);
        if (a.row < segments - 1) {
          const shape = profile[a.lane];
          const chord = refined ? 1.993 - Math.abs(shape.curl) * .021 : 1.98 - Math.abs(shape.curl) * .052;
          moveLength(a, nodes[index + 2], spacing * chord, settings.bend * .65);
        }
        if (refined && a.row < segments - 3) {
          // Support broad bends across four segments while leaving axial length to
          // the direct neighbours and eventual shape to gravity and contact.
          moveLength(a, nodes[index + 4], spacing * 3.76, settings.bend * .38, true);
        }
      }
      if (pass === 2 || pass === 5) collide(pass === 5);
      for (const p of nodes) if (active[p.lane] && p.y < noodleFloor + skin) p.y = noodleFloor + skin;
    }

    let maxSpeed = 0, weightedSpeed = 0, grounded = 0, nearTray = 0, stretch = 0;
    const points = new Float32Array(count * 3);
    for (const [i, p] of nodes.entries()) {
      if (!active[p.lane]) continue;
      const spacing = spacings[p.lane];
      if (longStock && p.y <= noodleFloor + skin + .095) nearTray++;
      if (p.y <= noodleFloor + skin + .001) {
        grounded++;
        // Remove incoming normal velocity. Preserve tangential motion with friction.
        const contactAge = firstContact === Infinity ? 0 : seconds - firstContact;
        const glide = Math.exp(-(settings.ground * 28 + (refined ? 7 : 4) * clamp(contactAge / 2)) * dt);
        const plastic = clamp((contactAge - .22) / 1.3) * .85;
        const vx = lerp(p.x - p.px, predicted[i * 2], plastic) * glide ** (refined ? 2.65 : 2);
        const vz = lerp(p.z - p.pz, predicted[i * 2 + 1], plastic) * glide;
        const staticLimit = (.018 + settings.ground * .065) / hz;
        const sticks = Math.hypot(vx, vz) < staticLimit;
        p.px = p.x - (sticks ? 0 : vx); p.pz = p.z - (sticks ? 0 : vz); p.py = p.y;
      }
      if (firstContact !== Infinity) {
        // Soft strands dissipate motion through contact with the deposited pile,
        // including sections resting on other strands just above the floor.
        const settling = clamp((seconds - firstContact - .45) / 1.5);
        const supported = clamp(1 - (p.y - noodleFloor - skin) / .15);
        const retain = Math.exp(-settling * supported * (refined ? 70 : 52) * dt);
        p.px = lerp(p.x, p.px, retain); p.py = lerp(p.y, p.py, retain); p.pz = lerp(p.z, p.pz, retain);
      }
      const measuredSpeed = Math.hypot(p.x - p.px, p.y - p.py, p.z - p.pz) * hz;
      maxSpeed = Math.max(maxSpeed, measuredSpeed);
      weightedSpeed += measuredSpeed ** 2;
      if (p.row < segments) {
        const q = nodes[i + 1];
        stretch = Math.max(stretch, Math.abs(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) / spacing - 1));
      }
      points.set([p.x, p.y, p.z], i * 3);
    }
    if (grounded > 0 && firstContact === Infinity) firstContact = seconds;
    for (let i = 0; i < count; i++) smoothedShade[i] = lerp(smoothedShade[i], contactShade[i], .18);
    const resting = longStock ? grounded > 0 && nearTray > count * .83 : grounded > count * .54;
    const rms = Math.sqrt(weightedSpeed / count);
    if (!attached.some(Boolean) && resting && rms < (longStock ? .048 : .061) && maxSpeed < (longStock ? .22 : .31)) quiet++;
    else quiet = 0;
    if (quiet >= Math.round((longStock ? .52 : .40) * hz)) {
      settleAt = seconds;
      maxSpeed = 0;
    }
    return { points, shade: smoothedShade.slice(), lengths: lengths.slice(), speed: maxSpeed, grounded, contacts, stretch };
  }

  return { step, segments, get firstContact() { return firstContact; }, get settleAt() { return settleAt; } };
}

export function makeNoodleMotion(feed: (time: number) => FeedPoint[], releases: number[], settings: NoodleSettings, pitch: Pitch, finish: NoodleFinish) {
  const releaseAt = Math.max(...releases);
  const start = settings.length > 1.58 ? 0 : Math.max(0, releaseAt - 5);
  const solver = makeNoodleSolver(settings, pitch, finish);
  const frames: Snapshot[] = [];
  for (let tick = 0; tick <= Math.ceil((releaseAt + 8 - start) * hz); tick++) {
    const seconds = start + tick * dt;
    frames.push(solver.step(seconds, feed(seconds).map((lane, i) => ({ ...lane, attached: seconds < releases[i] }))));
    if (solver.settleAt) break;
  }

  const count = pitch.noodleLanes * (solver.segments + 1);
  const interpolation = new Float32Array(count * 3);
  const shading = new Float32Array(count);
  let lastTime = -Infinity;
  let lastPose: NoodlePose | undefined;
  return {
    releaseAt, firstContact: solver.firstContact, settleAt: solver.settleAt,
    endAt: start + (frames.length - 1) / hz,
    at(seconds: number) {
      const index = clamp((seconds - start) * hz, 0, frames.length - 1);
      const a = frames[Math.floor(index)], b = frames[Math.ceil(index)];
      const u = index % 1;
      const time = Math.min(seconds, start + (frames.length - 1) / hz);
      if (time !== lastTime) {
        lastTime = time;
        if (!a.points.length || !b.points.length) lastPose = undefined;
        else {
          for (let i = 0; i < interpolation.length; i++) interpolation[i] = lerp(a.points[i], b.points[i], u);
          for (let i = 0; i < count; i++) shading[i] = lerp(a.shade?.[i] ?? 0, b.shade?.[i] ?? 0, u);
          lastPose = { points: interpolation, shade: shading, lengths: Float64Array.from(a.lengths, (length, i) => lerp(length, b.lengths[i], u)), segments: solver.segments, twist: finish === 'refined' ? .54 : 1 };
        }
      }
      return { pose: lastPose, speed: lerp(a.speed, b.speed, u), grounded: a.grounded, contacts: a.contacts, stretch: a.stretch };
    },
  };
}
