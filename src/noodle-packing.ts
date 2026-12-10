import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { type NoodlePose } from './noodle-motion';
import { machineBenchY } from './machine-settings';

export type FinishedBundle = {
  mesh: THREE.Object3D;
  frame: NoodlePose;
  pose: (frame: NoodlePose) => void;
  tuckAwayShadows: () => void;
  dispose: () => void;
};

const boxX = -.68, boxZ = 1.78;
const boxFloor = machineBenchY + .075;
const slotWidth = 1.06;
const slotPositions = [-slotWidth / 2, slotWidth / 2];
const ease = (value: number) => THREE.MathUtils.smoothstep(value, 0, 1);
const boxTravel = 1.45;

const liftEnd = .34;
const firstContact = .80;
const seatStart = .97;

function makeArm(sign: number) {
  // The open ends curl loosely into the box. The shared bight at the
  // front is the single fold; the rest of each arm stays continuously curved.
  const controls = [
    [0, .13, -.31], [.13, .13, -.30], [.23, .13, -.18], [.26, .14, .03],
    [.22, .16, .25], [.02, .19, .33], [-.20, .23, .25], [-.29, .26, .05],
    [-.24, .29, -.17], [-.05, .32, -.25], [.14, .35, -.16], [.20, .37, .04],
    [.11, .40, .20], [-.07, .42, .19], [-.17, .44, .05], [-.12, .46, -.11],
    [.02, .48, -.14], [.12, .50, -.03], [.08, .52, .09], [-.05, .53, .11],
  ];
  const arm = new THREE.CatmullRomCurve3(controls.map(([x, y, z], i) =>
    new THREE.Vector3(sign * x, y + (sign < 0 ? .021 * ease(i / 5) : 0), z - (sign < 0 ? .028 * ease(i / 6) : 0))));
  arm.arcLengthDivisions = 280;
  arm.updateArcLengths();
  return arm;
}
const arms = [makeArm(-1), makeArm(1)];
const armLengths = arms.map(arm => arm.getLength());

function layGuide(lengths: number[], middle: number, x: number, roll: number, radius: number) {
  const tangent = new THREE.Vector3();
  function at(distance: number, out: THREE.Vector3) {
    const index = distance < 0 ? 0 : 1;
    const u = Math.min(1, Math.abs(distance) / armLengths[index]);
    arms[index].getPointAt(u, out);
    arms[index].getTangentAt(u, tangent).multiplyScalar(index === 0 ? -1 : 1);
    const angle = roll + .25 * Math.tanh(distance / .48);
    const r = radius * (1 + .14 * Math.sin(distance * 2.2 + roll));
    out.x += x + tangent.z * r * Math.cos(angle);
    out.z += boxZ - tangent.x * r * Math.cos(angle);
    out.y += boxFloor + r * Math.sin(angle);
    return out;
  }

  const points = Array.from({ length: lengths.length + 1 }, () => new THREE.Vector3());
  const probe = new THREE.Vector3();
  at(0, points[middle]);
  for (const sign of [-1, 1]) {
    let arc = 0;
    const limit = armLengths[sign < 0 ? 0 : 1];
    for (let i = middle + sign; i >= 0 && i < points.length; i += sign) {
      const length = lengths[Math.min(i, i - sign)];
      const previous = points[i - sign];
      // Solve the chord on the curved arm so discrete segments retain length.
      let low = arc, high = Math.min(limit, arc + length);
      while (high < limit && at(sign * high, probe).distanceTo(previous) < length - 1e-7) {
        high = Math.min(limit, high + length * .18);
      }
      for (let pass = 0; pass < 16; pass++) {
        const mid = (low + high) / 2;
        if (at(sign * mid, probe).distanceTo(previous) < length) low = mid;
        else high = mid;
      }
      arc = high;
      at(sign * arc, points[i]);
    }
  }
  return points;
}

function makeFold(bundle: FinishedBundle, slot: number, duration: number) {
  const { frame } = bundle;
  const divisions = frame.segments;
  const pose: NoodlePose = { ...frame, points: frame.points.slice(), packed: 0, packingFloor: machineBenchY };
  const count = [...frame.lengths].filter(length => length >= .055).length;
  const grip = Math.floor(divisions / 2);
  const gatherCenter = new THREE.Vector3();
  const slotX = boxX + slotPositions[slot];
  let order = 0;
  const lanes = Array.from(frame.lengths, (length, lane) => {
    if (length < .055) return undefined;
    const start = lane * (divisions + 1) * 3;
    const source = Array.from({ length: divisions + 1 }, (_, i) =>
      new THREE.Vector3().fromArray(frame.points, start + i * 3));
    const lengths = source.slice(1).map((point, i) => point.distanceTo(source[i]));
    const index = order++;
    const roll = index * Math.PI * (3 - Math.sqrt(5));
    const radius = .098 * Math.sqrt((index + .5) / count);
    const middle = THREE.MathUtils.clamp(grip + index % 5 - 2, 1, divisions - 1);
    gatherCenter.add(source[middle]);
    const forward = layGuide(lengths, middle, slotX, roll, radius);
    const backward = layGuide(lengths.slice().reverse(), divisions - middle, slotX, roll, radius).reverse();
    // Feed the end already following the curl. This reduces reversals during
    // capture while keeping each strand in its own part of the cross-section.
    const from = new THREE.Vector3(), to = new THREE.Vector3();
    const turnCost = (guide: THREE.Vector3[]) => lengths.reduce((sum, length, i) =>
      sum + length * (1 - from.subVectors(source[i + 1], source[i]).normalize()
        .dot(to.subVectors(guide[i + 1], guide[i]).normalize())), 0);
    const guide = turnCost(forward) <= turnCost(backward) ? forward : backward;
    return { start, source, lengths, guide, middle, roll, radius,
      points: source.map(point => point.clone()), targets: source.map(point => point.clone()),
      elastic: source.map(() => new THREE.Vector3()) };
  });
  gatherCenter.divideScalar(Math.max(1, count));
  const guidePoint = new THREE.Vector3(), axis = new THREE.Vector3();
  const yawAxis = new THREE.Vector3(0, 1, 0);
  let maxStretch = 0, lengthError = 0, contacts = 0, peakY = -Infinity, maxFrameTravel = 0;
  let previousTime = 0;

  function update(t: number) {
    const delta = duration * (t - previousTime);
    const lag = 1 - Math.exp(-delta / .065);
    previousTime = t;
    const gather = ease(t / .23);
    const lift = ease((t - .15) / .24);
    const carry = ease((t - .31) / .38);
    const twist = .26 * ease((t - .43) / .20) * (1 - ease((t - .69) / .26));
    const fold = ease((t - .29) / .40);
    contacts = 0;
    pose.packed = fold;
    for (const lane of lanes) {
      if (!lane) continue;
      const { source, guide, points, targets, lengths, middle, roll, radius, elastic } = lane;
      const gatherX = gatherCenter.x + radius * Math.cos(roll) - source[middle].x;
      const gatherZ = gatherCenter.z + radius * Math.sin(roll) * .6 - source[middle].z;
      for (let i = 0; i <= divisions; i++) {
        const u = i / divisions;
        const edge = Math.min(1, Math.abs(i - middle) / (divisions * .5));
        const hand = gather * (.70 + .30 * Math.exp(-3 * edge ** 2));
        const foldAmount = ease((fold - .23 * edge) / (1 - .23 * edge));
        const arrival = .72 * edge + .20 * u + .08 * (.5 + .5 * Math.sin(roll));
        const touchedAt = firstContact + (seatStart - firstContact - .04) * arrival;
        const handover = ease((t - .68) / (touchedAt - .68));
        const settle = ease((t - touchedAt) / .07);
        if (t >= touchedAt) contacts++;
        const point = source[i];
        const target = targets[i].set(
          point.x + hand * gatherX,
          point.y + hand * (.028 + .32 * radius * Math.sin(roll)) + lift * (.53 - .40 * edge ** 1.3),
          point.z + hand * gatherZ,
        );
        // Guide the bundle below the rollers, then across the rear wall of
        // the box. Each successive section reaches the box floor on its own.
        const rimClearance = (.71 - .38 * Math.max(0, guide[i].y - boxFloor - .13)) * (1 - handover);
        guidePoint.copy(guide[i]);
        guidePoint.x -= slotX;
        guidePoint.z -= boxZ;
        guidePoint.multiplyScalar(1 - .075 * (1 - settle)).applyAxisAngle(yawAxis, twist);
        guidePoint.x += THREE.MathUtils.lerp(gatherCenter.x, slotX, carry);
        guidePoint.z += THREE.MathUtils.lerp(gatherCenter.z, boxZ, carry);
        guidePoint.y = guide[i].y + rimClearance + .028 * handover * (1 - settle);
        target.lerp(guidePoint, foldAmount);
        if (t < .72) {
          const rim = boxZ - .48;
          const clearance = ease((target.z - rim + .18) / .15) * (1 - ease((target.z - rim - .02) / .12));
          target.y += Math.max(0, boxFloor + .70 - target.y) * clearance * (1 - ease((t - .66) / .06));
        }
        if (t < .74) target.y += .018 * Math.sin(Math.PI * lift) * Math.sin(Math.PI * u) * (1 - carry);
      }

      // Local elasticity removes excess stretch in the transition. The guide
      // bounds every correction so a curled source link cannot propel its tail.
      const flexibility = ease(Math.sin(Math.PI * fold) * 1.8);
      for (let i = 0; i <= divisions; i++) points[i].copy(targets[i]);
      for (let pass = 0; pass < 18; pass++) {
        const reverse = pass % 2 === 1;
        for (let j = 0; j < divisions; j++) {
          const i = reverse ? divisions - 1 - j : j;
          const a = points[i], b = points[i + 1];
          axis.subVectors(b, a);
          const actual = axis.length();
          if (actual < 1e-8) continue;
          axis.multiplyScalar(THREE.MathUtils.clamp((actual - lengths[i]) / 2, -.025, .025)
            / Math.max(actual, .018) * flexibility);
          a.add(axis);
          b.sub(axis);
        }
        for (let i = 0; i <= divisions; i++) {
          axis.subVectors(points[i], targets[i]).clampLength(0, .092 * flexibility);
          points[i].copy(targets[i]).add(axis);
        }
      }
      let measuredLength = 0, originalLength = 0;
      for (let i = 0; i <= divisions; i++) {
        axis.subVectors(points[i], targets[i]).sub(elastic[i]).multiplyScalar(lag).clampLength(0, 1.05 * delta);
        elastic[i].add(axis).clampLength(0, .092 * flexibility);
        const point = points[i].copy(targets[i]).add(elastic[i]);
        const offset = lane.start + i * 3;
        maxFrameTravel = Math.max(maxFrameTravel, Math.hypot(
          point.x - pose.points[offset], point.y - pose.points[offset + 1], point.z - pose.points[offset + 2]));
        pose.points.set([point.x, point.y, point.z], offset);
        peakY = Math.max(peakY, point.y);
        if (i) {
          const length = point.distanceTo(points[i - 1]);
          measuredLength += length;
          originalLength += lengths[i - 1];
          if (t === 1) maxStretch = Math.max(maxStretch, Math.abs(length - lengths[i - 1]));
        }
      }
      lengthError = Math.max(lengthError, Math.abs(measuredLength / originalLength - 1));
    }
    bundle.pose({ ...pose });
  }

  return {
    update,
    get contacts() { return contacts; },
    get contactRatio() { return contacts / Math.max(1, count * (divisions + 1)); },
    get maxStretch() { return maxStretch; },
    get lengthError() { return lengthError; },
    get peakY() { return peakY; },
    get maxFrameTravel() { return maxFrameTravel; },
    range(): [number, number] {
      let min = Infinity, max = -Infinity;
      for (const lane of lanes) if (lane) for (const point of lane.points) {
        min = Math.min(min, point.x);
        max = Math.max(max, point.x);
      }
      return [min, max];
    },
  };
}

export function makeNoodlePacking(scene: THREE.Scene) {
  const queue: FinishedBundle[] = [];
  const packed: FinishedBundle[] = [];
  const packedRanges: [number, number][] = [];
  let drawer: THREE.Group | undefined;
  let leaving: { drawer: THREE.Group; bundles: FinishedBundle[]; elapsed: number } | undefined;
  const strandCounts = new WeakMap<FinishedBundle, number>();
  let phase: 'idle' | 'arrive' | 'lift' | 'fold' | 'seat' | 'stored' = 'idle';
  let active: { bundle: FinishedBundle; fold: ReturnType<typeof makeFold>; elapsed: number } | undefined;
  let elapsed = 0, duration = 1.64, totalLength = 0, made = 0, stored = 0, maxStretch = 0;
  const metal = new THREE.MeshStandardMaterial({ color: 0xc5c0ae, roughness: .32, metalness: .62 });
  const clear = new THREE.MeshPhysicalMaterial({
    color: 0xedf4f1, transmission: .86, ior: 1.47, thickness: .035, roughness: .11, clearcoat: .36,
  });

  function showBox() {
    const box = new THREE.Group();
    const slab = (width: number, height: number, depth: number, x: number, y: number, z: number,
      round: number, material: THREE.Material) => {
      const part = new THREE.Mesh(new RoundedBoxGeometry(width, height, depth, 3, round), material);
      part.position.set(boxX + x, boxFloor + y, boxZ + z);
      box.add(part);
    };
    const w = 2.16, h = .65, d = .96, wall = .038;
    slab(w, .075, d, 0, -.0375, 0, .03, metal);
    for (const side of [-1, 1]) {
      const height = side > 0 ? .24 : h;
      slab(w, height, wall, 0, height / 2, side * (d - wall) / 2, .014, clear);
      slab(w, .019, wall + .006, 0, height, side * (d - wall) / 2, .008, metal);
      slab(wall, h, d - .05, side * (w - wall) / 2, h / 2, 0, .014, clear);
      slab(wall + .006, .019, d - .05, side * (w - wall) / 2, h, 0, .008, metal);
    }
    slab(.027, .10, d - .08, 0, .046, 0, .010, metal);
    box.position.z = boxTravel;
    scene.add(box);
    drawer = box;
    elapsed = 0;
    phase = 'arrive';
  }

  function moveBoxAside() {
    if (!drawer) return;
    leaving = { drawer, bundles: packed.splice(0), elapsed: 0 };
    packedRanges.length = 0;
    drawer = undefined;
  }

  function next() {
    const bundle = queue[0];
    if (!bundle) { phase = 'stored'; return; }
    if (packed.length === slotPositions.length) {
      moveBoxAside();
      showBox();
      return;
    }
    active = { bundle, fold: makeFold(bundle, packed.length, duration), elapsed: 0 };
    phase = 'lift';
  }

  function advance(delta: number) {
    if (leaving) {
      leaving.elapsed += delta;
      const t = ease(leaving.elapsed / .36);
      leaving.drawer.position.x = -2.7 * t;
      leaving.drawer.position.z = .9 * t;
      if (t >= 1) {
        for (const bundle of leaving.bundles) bundle.dispose();
        for (const part of leaving.drawer.children) if (part instanceof THREE.Mesh) part.geometry.dispose();
        leaving.drawer.removeFromParent();
        leaving = undefined;
      }
    }
    if (phase === 'arrive') {
      elapsed += delta;
      const t = ease(elapsed / .33);
      if (drawer) drawer.position.z = boxTravel * (1 - t);
      if (t === 1) next();
      return;
    }
    if (!active) return;
    active.elapsed += delta;
    const t = Math.min(1, active.elapsed / duration);
    phase = t < liftEnd ? 'lift' : t < seatStart ? 'fold' : 'seat';
    if (t >= firstContact) active.bundle.tuckAwayShadows();
    active.fold.update(t);
    maxStretch = Math.max(maxStretch, active.fold.maxStretch);
    if (t < 1) return;
    drawer?.attach(active.bundle.mesh);
    packed.push(active.bundle);
    packedRanges.push(active.fold.range());
    queue.shift();
    stored++;
    active = undefined;
    next();
  }

  return {
    add(bundle: FinishedBundle) {
      strandCounts.set(bundle, bundle.frame.lengths.reduce((sum, length) => sum + Number(length >= .055), 0));
      queue.push(bundle);
      made++;
      totalLength += bundle.frame.lengths.reduce((sum, length) => sum + length, 0);
    },
    start(fast = false) {
      if (!queue.length || (phase !== 'idle' && phase !== 'stored')) return false;
      duration = fast ? .75 : THREE.MathUtils.clamp(3.42 / Math.sqrt(queue.length), .78, 2.44);
      if (drawer) next();
      else showBox();
      return true;
    },
    strandCount() {
      const sum = (bundles: FinishedBundle[]) => bundles.reduce((count, bundle) => count + (strandCounts.get(bundle) ?? 0), 0);
      return sum(queue) + sum(packed) + (leaving ? sum(leaving.bundles) : 0);
    },
    get pending() { return queue.length; },
    get touchable(): readonly FinishedBundle[] { return this.busy ? [] : queue; },
    get inView() { return !!drawer; },
    get busy() { return phase !== 'idle' && phase !== 'stored'; },
    dismiss() {
      if (phase !== 'stored') return;
      moveBoxAside();
      phase = 'idle';
    },
    advance,
    review: () => ({ phase, pending: queue.length, made, stored, inBox: packed.length,
      totalLength, maxStretch, lengthError: active?.fold.lengthError ?? 0, peakY: active?.fold.peakY ?? null, maxFrameTravel: active?.fold.maxFrameTravel ?? 0, contacts: active?.fold.contacts ?? 0, contactRatio: active?.fold.contactRatio ?? 0, boxVisible: !!drawer, packedRanges }),
  };
}
