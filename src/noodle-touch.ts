import * as THREE from 'three';
import { noodleFloor } from './noodle-motion';
import type { FinishedBundle } from './noodle-packing';

export type NoodleTouchMode = 'a' | 'b' | 'c';
const dt = 1 / 60;
const surfaceCell = .14;
const activeLimit = 224;
const neighborhoodLimit = 520;
const activeBundleLimit = 4;
const trayFloor = noodleFloor + .019;
const radius = new THREE.Vector3(.046, .023, .028);
const clamp = THREE.MathUtils.clamp;
type StrandNode = {
  bundle: FinishedBundle;
  order: number;
  index: number;
  position: THREE.Vector3;
  before: THREE.Vector3;
  rest: THREE.Vector3;
  weight: number;
  influence: number;
};
type Candidate = {
  bundle: FinishedBundle;
  index: number;
  distance: number;
  horizontal: number;
  height: number;
  cell: string;
  depth: number;
  priority: number;
};
type Link = { a: StrandNode; b: StrandNode; length: number; bend: boolean };
type Contact = { a: StrandNode; b: StrandNode; minimum: number };
const statistics = () => ({ lift: 0, press: 0, slide: 0, strands: 0, linkError: 0, lengthChange: 0, localNodes: 0, activeStrands: 0, activeBundles: 0, surfaceStrands: 0, deepNodes: 0, pronouncedStrands: 0, movedSpan: 0, residual: 0 });

export function makeNoodleTouch(canvas: HTMLCanvasElement, camera: THREE.Camera, halfWidth: number,
  mode: NoodleTouchMode, bundles: () => readonly FinishedBundle[], wake: () => void, legacy = false) {
  const ray = new THREE.Raycaster(), pointerNdc = new THREE.Vector2();
  const anchor = new THREE.Vector3(), target = new THREE.Vector3(), finger = new THREE.Vector3();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  const a = new THREE.Vector3(), b = new THREE.Vector3(), hit = new THREE.Vector3(), change = new THREE.Vector3();
  const initial = new THREE.Vector2();
  let pointer: number | undefined;
  let nodes: StrandNode[] = [], links: Link[] = [], contacts: Contact[] = [];
  const touched = new Set<FinishedBundle>();
  const restLinks = new WeakMap<FinishedBundle, Float32Array>();
  let time = 0, still = 0, afterRelease = 0;
  let result = statistics();

  function makeRay(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    pointerNdc.set((event.clientX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - rect.top) / rect.height * 2);
    ray.setFromCamera(pointerNdc, camera);
  }

  function pick(event: PointerEvent, piles: readonly FinishedBundle[]) {
    makeRay(event);
    const tolerance = event.pointerType === 'touch' ? (legacy ? .083 : .105) : (legacy ? .058 : .075);
    let best = Infinity, nearest = Infinity;
    let found = false;
    for (const { frame } of piles) {
      const count = frame.segments + 1;
      for (let lane = 0; lane < frame.lengths.length; lane++) {
        if (frame.lengths[lane] < .055) continue;
        for (let i = 0; i < count - 1; i++) {
          const offset = (lane * count + i) * 3;
          a.fromArray(frame.points, offset);
          b.fromArray(frame.points, offset + 3);
          if (a.y > noodleFloor + .45 && b.y > noodleFloor + .45) continue;
          const distance = ray.ray.distanceSqToSegment(a, b, undefined, hit);
          if (distance > tolerance ** 2) continue;
          // Give the upper layers precedence when two strands cross in screen space.
          const depth = ray.ray.direction.dot(change.subVectors(hit, ray.ray.origin));
          const score = distance - Math.max(0, hit.y - trayFloor) * (legacy ? .012 : .018);
          if (legacy ? score >= best : depth > nearest + .07 || (depth >= nearest - .07 && score >= best)) continue;
          nearest = depth;
          best = score;
          anchor.copy(hit);
          found = true;
        }
      }
    }
    return found;
  }

  function lengthsOf(bundle: FinishedBundle) {
    let lengths = restLinks.get(bundle);
    if (lengths) return lengths;
    const { frame } = bundle;
    lengths = new Float32Array(frame.points.length / 3);
    for (let i = 1; i < lengths.length; i++) {
      if (i % (frame.segments + 1) === 0) continue;
      lengths[i - 1] = a.fromArray(frame.points, (i - 1) * 3).distanceTo(b.fromArray(frame.points, i * 3));
    }
    restLinks.set(bundle, lengths);
    return lengths;
  }

  function gather(piles: readonly FinishedBundle[]) {
    const candidates: Candidate[] = [];
    const surface = new Map<string, number>();
    const layering = new Map(piles.map((bundle, order) => [bundle, order / Math.max(1, piles.length - 1)]));
    const depthRange = THREE.MathUtils.lerp(.19, .115, THREE.MathUtils.smoothstep(piles.length, 1, 5));
    for (const bundle of piles) {
      const { frame } = bundle;
      const count = frame.segments + 1;
      for (let i = 0; i < frame.points.length / 3; i++) {
        if (frame.lengths[Math.floor(i / count)] < .055) continue;
        a.fromArray(frame.points, i * 3);
        const horizontal = Math.hypot(a.x - anchor.x, a.z - anchor.z);
        if (horizontal >= (legacy ? .59 : .66) || (!legacy && a.y > noodleFloor + .45)) continue;
        const distance = a.distanceTo(anchor);
        if (legacy && distance >= .59) continue;
        const cell = Math.floor(a.x / surfaceCell) + ',' + Math.floor(a.z / surfaceCell);
        surface.set(cell, Math.max(surface.get(cell) ?? -Infinity, a.y));
        candidates.push({ bundle, index: i, distance, horizontal, height: a.y, cell, depth: 0, priority: distance });
      }
    }
    if (!legacy) {
      for (const candidate of candidates) {
        candidate.depth = surface.get(candidate.cell)! - candidate.height;
        // Separate bundles can settle at essentially the same height. In
        // that case give the most recently laid bundle a small advantage.
        candidate.priority = candidate.horizontal + Math.max(0, candidate.depth - .026) * 3.6
          - .022 * (layering.get(candidate.bundle) ?? 0);
      }
    }
    candidates.sort((a, b) => a.priority - b.priority);
    nodes = []; links = []; contacts = []; touched.clear();
    const indices = new Map<FinishedBundle, Map<number, StrandNode>>();
    function node(bundle: FinishedBundle, index: number, weight = 0, influence = 0) {
      let byIndex = indices.get(bundle);
      if (!byIndex) { byIndex = new Map(); indices.set(bundle, byIndex); }
      let found = byIndex.get(index);
      if (!found) {
        const rest = new THREE.Vector3().fromArray(bundle.frame.points, index * 3);
        found = { bundle, index, order: nodes.length, position: rest.clone(), before: rest.clone(), rest, weight, influence };
        byIndex.set(index, found);
        nodes.push(found);
      }
      return found;
    }
    let movable = 0;
    const activeCeiling = legacy ? 128 : activeLimit;
    const neighborhoodCeiling = legacy ? 280 : neighborhoodLimit;
    const smoothstep = THREE.MathUtils.smoothstep;
    const activeLanes = new Map<FinishedBundle, Set<number>>();
    const surfaceLanes = new Map<FinishedBundle, Set<number>>();
    function addLane(lanes: Map<FinishedBundle, Set<number>>, bundle: FinishedBundle, index: number) {
      let rows = lanes.get(bundle);
      if (!rows) { rows = new Set(); lanes.set(bundle, rows); }
      rows.add(Math.floor(index / (bundle.frame.segments + 1)));
    }
    for (const { bundle, index, distance, horizontal, depth, cell } of candidates.slice(0, neighborhoodCeiling)) {
      const mobility = legacy ? 1 - smoothstep(distance, .19, .34)
        : (1 - smoothstep(horizontal, .23, .45)) * (1 - smoothstep(depth, .035, depthRange));
      const available = legacy || touched.has(bundle) || touched.size < activeBundleLimit;
      const weight = movable < activeCeiling && available ? mobility : 0;
      const influence = legacy ? 1 - smoothstep(distance, .06, .26)
        : (1 - smoothstep(horizontal, .08, .36)) * (1 - smoothstep(depth, .022, depthRange * .8));
      node(bundle, index, weight, influence);
      if (!weight) continue;
      movable++;
      touched.add(bundle);
      addLane(activeLanes, bundle, index);
      const height = bundle.frame.points[index * 3 + 1];
      if (surface.get(cell)! - height <= .045) addLane(surfaceLanes, bundle, index);
      if (surface.get(cell)! - height > .075) result.deepNodes++;
    }
    result.localNodes = movable;
    result.activeBundles = touched.size;
    for (const lanes of activeLanes.values()) result.activeStrands += lanes.size;
    for (const lanes of surfaceLanes.values()) result.surfaceStrands += lanes.size;
    const free = nodes.filter(node => node.weight > 0);
    for (const p of free) {
      const count = p.bundle.frame.segments + 1;
      const row = p.index % count;
      for (const span of [-2, -1, 1, 2]) {
        if (row + span < 0 || row + span >= count) continue;
        const neighbor = node(p.bundle, p.index + span);
        if (span < 0 && neighbor.weight > 0) continue;
        const bend = Math.abs(span) === 2;
        const length = bend ? p.rest.distanceTo(neighbor.rest) : lengthsOf(p.bundle)[Math.min(p.index, neighbor.index)];
        links.push({ a: p, b: neighbor, length, bend });
      }
    }
    for (const p of free) {
      for (const q of nodes) {
        if (q === p) continue;
        if (q.weight > 0 && q.order < p.order) continue;
        const count = p.bundle.frame.segments + 1;
        if (p.bundle === q.bundle && Math.floor(p.index / count) === Math.floor(q.index / count) &&
            Math.abs(p.index - q.index) <= 2) continue;
        if (p.rest.distanceToSquared(q.rest) > .105) continue;
        change.subVectors(p.rest, q.rest).divide(radius);
        contacts.push({ a: p, b: q, minimum: clamp(change.length() * .94, .32, 1) });
      }
    }
  }

  function bound(node: StrandNode) {
    const { rest, position } = node;
    position.x = clamp(position.x, Math.min(rest.x, -halfWidth + .12), Math.max(rest.x, halfWidth - .12));
    position.z = clamp(position.z, Math.min(rest.z, -1.015), Math.max(rest.z, 1.085));
    const rise = mode === 'a' ? .035 : mode === 'b' ? .046 : .183;
    position.y = clamp(position.y, Math.min(rest.y, trayFloor),
      Math.min(rest.y + rise, Math.max(rest.y, noodleFloor + .40)));
    change.subVectors(position, rest);
    const distance = Math.hypot(change.x, change.z);
    if (distance > .238) {
      position.x = rest.x + change.x * .238 / distance;
      position.z = rest.z + change.z * .238 / distance;
    }
  }

  function solveLinks(bends: boolean) {
    for (const link of links) {
      if (link.bend && !bends) continue;
      const { a, b, length } = link;
      change.subVectors(b.position, a.position);
      const span = change.length();
      if (span < 1e-7) continue;
      const fraction = (span - length) / (span * (a.weight + b.weight)) * (link.bend ? .19 : .94);
      a.position.addScaledVector(change, fraction * a.weight);
      b.position.addScaledVector(change, -fraction * b.weight);
    }
  }

  function step() {
    finger.lerp(target, .23);
    let speed = 0;
    for (const node of nodes) {
      const { position, before, rest, weight, influence } = node;
      if (!weight) continue;
      const floor = position.y <= trayFloor + .002;
      change.subVectors(position, before).multiplyScalar(floor ? .50 : .80);
      before.copy(position);
      position.add(change);
      position.y -= dt * dt * 5.9 * weight;
      if (pointer !== undefined && influence) {
        change.copy(rest).addScaledVector(finger, influence).sub(position);
        position.addScaledVector(change, .29 * weight * influence);
      }
      bound(node);
    }

    for (let pass = 0; pass < 6; pass++) {
      solveLinks(true);
      for (const { a, b, minimum } of contacts) {
        const dx = a.position.x - b.position.x, dy = a.position.y - b.position.y, dz = a.position.z - b.position.z;
        if (Math.abs(dx) >= radius.x || Math.abs(dy) >= radius.y || Math.abs(dz) >= radius.z) continue;
        change.set(dx / radius.x, dy / radius.y, dz / radius.z);
        const squared = change.lengthSq();
        if (squared >= minimum * minimum) continue;
        const distance = Math.sqrt(squared);
        if (distance < 1e-6) change.set(0, 1, 0);
        else change.multiplyScalar(1 / distance);
        const separation = (minimum - distance) / (a.weight + b.weight) * .74;
        change.multiply(radius);
        a.position.addScaledVector(change, separation * a.weight);
        b.position.addScaledVector(change, -separation * b.weight);
      }
      for (const node of nodes) if (node.weight) bound(node);
    }
    for (let pass = 0; pass < 3; pass++) {
      solveLinks(false);
      for (const node of nodes) if (node.weight) bound(node);
    }
    let residual = 0;
    const strands = new Map<FinishedBundle, Map<number, number>>();
    let movedSpan = 0;
    for (const node of nodes) {
      if (!node.weight) continue;
      speed = Math.max(speed, node.position.distanceTo(node.before) / dt);
      const { position, rest, bundle, index } = node;
      result.lift = Math.max(result.lift, position.y - rest.y);
      result.press = Math.max(result.press, rest.y - position.y);
      result.slide = Math.max(result.slide, Math.hypot(position.x - rest.x, position.z - rest.z));
      const distance = position.distanceTo(rest);
      residual = Math.max(residual, distance);
      if (distance > .008) {
        let lanes = strands.get(bundle);
        if (!lanes) { lanes = new Map(); strands.set(bundle, lanes); }
        const lane = Math.floor(index / (bundle.frame.segments + 1));
        lanes.set(lane, Math.max(distance, lanes.get(lane) ?? 0));
        if (distance > .02) movedSpan += bundle.frame.lengths[lane] / bundle.frame.segments;
      }
      position.toArray(bundle.frame.points, index * 3);
    }
    result.residual = residual;
    let strandCount = 0, pronounced = 0;
    for (const lanes of strands.values()) {
      strandCount += lanes.size;
      for (const distance of lanes.values()) if (distance > .02) pronounced++;
    }
    result.strands = Math.max(result.strands, strandCount);
    result.pronouncedStrands = Math.max(result.pronouncedStrands, pronounced);
    result.movedSpan = Math.max(result.movedSpan, movedSpan);
    for (const { a, b, bend, length } of links) {
      if (!bend) result.linkError = Math.max(result.linkError, Math.abs(a.position.distanceTo(b.position) - length));
    }
    if (pointer === undefined) {
      afterRelease += dt;
      still = speed < .07 ? still + dt : 0;
    }
  }

  function release(event?: PointerEvent) {
    if (pointer === undefined || (event && event.pointerId !== pointer)) return;
    const id = pointer;
    pointer = undefined;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    canvas.classList.remove('noodles-held');
  }
  function finish() {
    release();
    for (const bundle of touched) {
      const { frame } = bundle;
      const lengths = lengthsOf(bundle);
      const count = frame.segments + 1;
      for (let lane = 0; lane < frame.lengths.length; lane++) {
        if (frame.lengths[lane] < .055) continue;
        let rest = 0, length = 0;
        for (let row = 0; row < frame.segments; row++) {
          const index = lane * count + row;
          rest += lengths[index];
          length += a.fromArray(frame.points, index * 3).distanceTo(b.fromArray(frame.points, (index + 1) * 3));
        }
        if (rest > .055) result.lengthChange = Math.max(result.lengthChange, Math.abs(length - rest) / rest);
      }
    }
    nodes = []; links = []; contacts = []; touched.clear();
  }
  function move(event: PointerEvent) {
    makeRay(event);
    const lift = mode === 'c' ? clamp((initial.y - event.clientY - 10) / 240, 0, .155) : 0;
    plane.constant = -anchor.y - lift;
    if (!ray.ray.intersectPlane(plane, hit)) return;
    target.set(hit.x - anchor.x, 0, hit.z - anchor.z).clampLength(0, .205);
    target.y = lift - (mode === 'a' ? 0 : .047 * (1 - lift / .155));
  }
  canvas.addEventListener('pointerdown', event => {
    const piles = bundles();
    if (pointer !== undefined || event.button !== 0 || !piles.length || !pick(event, piles)) return;
    finish();
    result = statistics();
    gather(piles);
    if (!touched.size) { finish(); return; }
    time = still = afterRelease = 0;
    pointer = event.pointerId;
    initial.set(event.clientX, event.clientY);
    finger.set(0, 0, 0);
    move(event);
    canvas.setPointerCapture(pointer);
    canvas.classList.add('noodles-held');
    event.preventDefault();
    event.stopImmediatePropagation();
    wake();
  }, true);
  canvas.addEventListener('pointermove', event => {
    if (pointer !== event.pointerId) return;
    move(event);
    event.stopImmediatePropagation();
  }, true);
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvas.addEventListener(event, release);
  }
  canvas.addEventListener('contextmenu', event => { if (pointer !== undefined) event.preventDefault(); });
  window.addEventListener('blur', () => release());

  return {
    finish,
    get activeStrands() { return nodes.length ? result.activeStrands : 0; },
    advance(delta: number, geometry?: (update: () => void) => void, physics?: (update: () => void) => void) {
      if (!nodes.length) return;
      time += Math.min(delta, .10);
      if (time < dt) return;
      const solve = () => { while (time >= dt) { step(); time -= dt; } };
      if (physics) physics(solve);
      else solve();
      const update = () => { for (const bundle of touched) bundle.pose({ ...bundle.frame }); };
      if (geometry) geometry(update);
      else update();
      if (pointer === undefined && (still >= .18 || afterRelease >= 1.8)) finish();
    },
    review() {
      let top = -Infinity, target: { x: number; y: number } | undefined;
      const rect = canvas.getBoundingClientRect();
      for (const { frame } of bundles()) for (let i = 0; i < frame.points.length; i += 3) {
        if (frame.lengths[Math.floor(i / (frame.segments + 1) / 3)] < .055) continue;
        a.fromArray(frame.points, i);
        if (Math.abs(a.x) > 1.02 || Math.abs(a.z - .10) > .87 || a.y > noodleFloor + .39) continue;
        const score = a.y - Math.hypot(a.x, a.z - .3) * .07;
        if (score <= top) continue;
        top = score;
        a.project(camera);
        target = { x: rect.left + (a.x + 1) * rect.width / 2, y: rect.top + (1 - a.y) * rect.height / 2 };
      }
      return { ...result, mode, response: legacy ? 'legacy' : 'surface', target, held: pointer !== undefined, awake: nodes.length > 0 };
    },
  };
}
