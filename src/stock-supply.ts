import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { leadingEdge, stockDepth, travelAtHeight, type StockPlacement } from './deformation';
import { noodleFloor } from './noodle-motion';
import { intakeStartY } from './intake';
import { sheetDrape } from './sheet-drape';
import { feedSupport } from './feed-support';
import { anvilRadius, anvilZ, cutterZ, shearRadii } from './cutter-profile';

export type SupplyPosition = 'a' | 'b' | 'c';
export function parseSupply(value: string | null): SupplyPosition | undefined {
  return value === 'a' || value === 'b' || value === 'c' ? value : undefined;
}
export function parseHandoff(value: string | null) {
  return value === 'a' || value === 'b' ? value : 'c';
}
type Handoff = ReturnType<typeof parseHandoff>;
type StockState = 'home' | 'held' | 'returning' | 'guiding' | 'landing' | 'settling' | 'parked' | 'received' | 'hidden';
export type StockClearance = { halfWidth: number; front: number; back: number };
type Point = { x: number; y: number };
const count = 23;
const timeStep = 1 / 120;
const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(max, n));

export function makeStockSupply(scene: THREE.Scene, canvas: HTMLCanvasElement, camera: THREE.OrthographicCamera,
  supply: SupplyPosition, handoff: Handoff, length: number, width: number, floor: number, clearance: StockClearance,
  panel: HTMLElement, controls: {
    enabled: () => boolean; wake: () => void; parked: () => void; allowSecondary?: boolean;
  }) {
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(), floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -floor);
  const cameraDirection = new THREE.Vector3();
  const approachPlane = new THREE.Plane();
  const approachPoint = new THREE.Vector3(0, .74, .035);
  const atGuide = new THREE.Vector3();
  let approach = 0;
  const scratch = new THREE.Vector3(), hitPoint = new THREE.Vector3();
  const center = new THREE.Vector3(), side = new THREE.Vector3(), normal = new THREE.Vector3();
  const target = new THREE.Vector3(), grabOffset = new THREE.Vector3();
  const mouth = new THREE.Vector3(0, .55, .00);
  const points = Array.from({ length: count }, () => new THREE.Vector3());
  const hand = new THREE.Vector3(), velocity = new THREE.Vector3();
  const forward = new THREE.Vector3(), nudge = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const home = points.map(p => p.clone());
  const sides = points.map(p => p.clone());
  const normals = points.map(p => p.clone());
  const startTravel = travelAtHeight(intakeStartY);
  const span = leadingEdge(startTravel - length) - intakeStartY;
  const segment = span / (count - 1);
  const boardX = width / 2 + .115 + span * .10;
  const boardZ = span / 2 + .13 + width * .094;
  const boardTop = supply === 'b' ? noodleFloor + .40 : floor + .062;
  const boardPosition = new THREE.Vector3();
  const board = new THREE.Group();
  if (supply !== 'c') {
    const surface = new THREE.MeshStandardMaterial({ color: 0xa4aaa4, roughness: .53, metalness: .28 });
    const foot = new THREE.MeshPhysicalMaterial({ color: 0xb7c4bc, transmission: .35, roughness: .17, thickness: .08 });
    const worktop = new THREE.Mesh(new RoundedBoxGeometry(boardX * 2, .054, boardZ * 2, 3, .025), surface);
    worktop.position.y = -.027;
    board.add(worktop);
    const height = boardTop - floor - .05;
    if (height > .05) for (const x of [-1, 1]) {
      const support = new THREE.Mesh(new RoundedBoxGeometry(.095, height, boardZ * 1.6, 3, .022), foot);
      support.position.set(x * (boardX - .10), -height / 2 - .05, 0);
      board.add(support);
    }
    scene.add(board);
  }
  const staged = points.map((_, i) => {
    const y = leadingEdge(startTravel - length * i / (count - 1));
    const shape = sheetDrape(y);
    const seat = shape && length > 1.58 ? feedSupport(shape.y, shape.z, 1) : feedSupport(y, .049, 1);
    return new THREE.Vector3(0, seat.y, seat.z);
  });
  // The parked curve already wraps over the top of the guide. Use its crest as
  // the first material section to take weight, then settle the two hanging ends.
  const crest = staged.reduce((highest, point, i) => point.y > staged[highest].y ? i : highest, 0);
  const guideTop = new THREE.Vector3(0, 1.005, -.27);
  const guideRadius = .035 + stockDepth / 2;
  const support = points.map(() => 0);
  const releasedSupport = points.map(() => 0);
  const onGuide = staged.map(point => Math.abs(point.z - guideTop.z) < .24 && point.y > .82);
  const source = points.map(p => p.clone());
  const previous = points.map(p => p.clone());
  const incoming = points.map(p => p.clone());
  const restLength = new Float64Array(count - 1);
  const restBend = new Float64Array(count - 2);
  const supported = new Array<boolean>(count).fill(false);
  const rollerSurfaces = [
    { y: .97, z: guideTop.z, radius: guideRadius, width: width * .69 },
    { y: 0, z: cutterZ, radius: shearRadii.cutter.crown + stockDepth * .4, width: width * 1.05 },
    { y: 0, z: anvilZ, radius: anvilRadius + stockDepth * .4, width: width * 1.05 },
  ];
  const axis = new THREE.Vector3(), correction = new THREE.Vector3();
  const rotation = new THREE.Quaternion(), turn = new THREE.Quaternion();
  let rect = canvas.getBoundingClientRect();
  let state: StockState = 'home', revision = 0;
  let pointer: number | undefined, grabbed = 0;
  let lastPointer: Point = { x: 0, y: 0 };
  let start: Point = lastPointer, moved = false, elapsed = 0, remainder = 0;
  let duration = .65, finishMix = 0, holdAge = 0;
  let accepted = false;
  let contactCount = 0, landingLift = 0, quiet = 0, releaseSpeed = 0;
  let homeGap = 0, carryArc = span, peakBend = 0;

  function screen(point: THREE.Vector3) {
    scratch.copy(point).project(camera);
    return { x: rect.left + (scratch.x + 1) * rect.width / 2, y: rect.top + (1 - scratch.y) * rect.height / 2 };
  }
  function intersect(point: Point, surface: THREE.Plane, out: THREE.Vector3) {
    ray.setFromCamera(new THREE.Vector2(2 * (point.x - rect.left) / rect.width - 1, 1 - 2 * (point.y - rect.top) / rect.height), camera);
    return ray.ray.intersectPlane(surface, out);
  }
  function pointAt(x: number, y: number) { return { x: rect.left + rect.width * x, y: rect.top + rect.height * y }; }
  function setReadyFrames() {
    for (let i = 0; i < count; i++) {
      axis.subVectors(points[Math.min(count - 1, i + 1)], points[Math.max(0, i - 1)]).normalize();
      side.set(1, 0, 0).addScaledVector(axis, -axis.x);
      if (side.lengthSq() < .002) side.set(0, 0, 1).addScaledVector(axis, -axis.z);
      side.normalize();
      sides[i].copy(side);
      normals[i].crossVectors(side, axis).normalize();
    }
    revision++;
  }
  function resetPositions() {
    for (let i = 0; i < count; i++) {
      points[i].copy(home[i]);
    }
    finishMix = 0;
    contactCount = 0;
    releaseSpeed = 0;
    carryArc = span;
    peakBend = 0;
    setReadyFrames();
  }
  function findSidePosition(base: THREE.Vector3) {
    const hud = panel.getBoundingClientRect();
    const footprint = new THREE.Box3(new THREE.Vector3(-clearance.halfWidth, floor, clearance.back),
      new THREE.Vector3(clearance.halfWidth, noodleFloor + .04, clearance.front));
    const hx = Math.max(boardX, width * .48 + span * .18);
    const hz = Math.max(boardZ, span * .48 + width * .18);
    let best = -Infinity;
    const candidate = new THREE.Vector3();
    for (const x of [.105, .13, .17, .22, .27, .33, .40]) for (const y of [.60, .66, .70, .735, .77, .805, .84]) {
      if (!intersect(pointAt(x, y), floorPlane, candidate)) continue;
      const gap = Math.max(-clearance.halfWidth - candidate.x - hx, candidate.z - hz - clearance.front,
        clearance.back - candidate.z - hz);
      if (gap < .075) continue;
      let visible = true;
      for (const dx of [-hx, hx]) for (const dz of [-hz, hz]) {
        const corner = scratch.set(candidate.x + dx, floor + .11, candidate.z + dz);
        const p = screen(corner);
        if (p.x < rect.left + 8 || p.x > rect.right - 8 || p.y < rect.top + 65 || p.y > rect.bottom - 12 ||
          (p.x >= hud.left && p.x <= hud.right && p.y >= hud.top - 7)) visible = false;
        ray.setFromCamera(new THREE.Vector2(2 * (p.x - rect.left) / rect.width - 1,
          1 - 2 * (p.y - rect.top) / rect.height), camera);
        const obstruction = ray.ray.intersectBox(footprint, hitPoint);
        if (obstruction && obstruction.distanceToSquared(ray.ray.origin) <
          new THREE.Vector3(candidate.x + dx, floor + .11, candidate.z + dz).distanceToSquared(ray.ray.origin)) visible = false;
      }
      if (!visible) continue;
      const score = -Math.abs(x - .15) * 6 - Math.abs(y - .75) * 2 + (candidate.x < -clearance.halfWidth - hx ? .08 : 0);
      if (score <= best) continue;
      best = score;
      homeGap = gap;
      base.copy(candidate);
    }
    if (best === -Infinity) {
      // A narrow portrait crop can use the front-left apron of the same bench.
      intersect(pointAt(.20, .785), floorPlane, base);
      base.z = Math.max(base.z, clearance.front + hz + .09);
      homeGap = base.z - hz - clearance.front;
    }
  }
  function resize() {
    rect = canvas.getBoundingClientRect();
    const mobile = rect.width < 721;
    const base = new THREE.Vector3();
    if (supply === 'c') {
      camera.getWorldDirection(cameraDirection);
      plane.setFromNormalAndCoplanarPoint(cameraDirection, new THREE.Vector3(0, 1.3, .09));
      intersect(pointAt(.55, mobile ? .265 : .18), plane, base);
    } else if (supply === 'a') {
      findSidePosition(base);
    } else {
      // Leave a physical gap to the front edge of the receiving tray.
      base.set(1.77, boardTop, clearance.front + boardZ + .12);
      homeGap = base.z - boardZ - clearance.front;
    }
    if (supply !== 'c') {
      base.y = boardTop;
      boardPosition.copy(base);
      board.position.copy(boardPosition);
    }
    for (let i = 0; i < count; i++) {
      const u = i / (count - 1), offset = (u - .5) * span;
      home[i].copy(base);
      if (supply === 'c') {
        home[i].y += offset * .94;
        home[i].z += .075 * Math.sin(u * Math.PI) - offset * .32;
      } else {
        home[i].x += (supply === 'a' ? -.34 : .16) * offset;
        home[i].z -= (supply === 'a' ? .94 : .987) * offset;
        home[i].y += .054 + .024 * u ** 5;
      }
    }
    forward.subVectors(home[count - 1], home[0]);
    forward.y = 0;
    forward.normalize();
    if (state === 'home') resetPositions();
  }
  function closest(point: Point, touch: boolean) {
    let distance = Infinity, index = 0;
    for (let i = 0; i < count; i++) {
      const p = screen(points[i]);
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < distance) { distance = d; index = i; }
    }
    const pixels = rect.width / (camera.right - camera.left);
    return distance <= width * pixels * .49 + (touch ? 21 : 12) ? index : -1;
  }
  function intakeDistance(point: Point) {
    const p = screen(mouth), pixels = rect.width / (camera.right - camera.left);
    const horizontal = Math.max(76, pixels * 1.12);
    const vertical = Math.max(68, pixels * .78);
    return Math.hypot((point.x - p.x) / horizontal, (point.y - p.y) / vertical);
  }
  function near(point: Point) { return intakeDistance(point) < 1; }
  function wantsIntake(point: Point) {
    if (!near(point)) return false;
    if (!near(start)) return true;
    const inlet = screen(mouth);
    return point.y - start.y > 14 ||
      Math.hypot(point.x - inlet.x, point.y - inlet.y) + 8 < Math.hypot(start.x - inlet.x, start.y - inlet.y);
  }
  function clearPointer() {
    const active = pointer;
    pointer = undefined;
    if (active !== undefined && canvas.hasPointerCapture(active)) canvas.releasePointerCapture(active);
    canvas.classList.remove('stock-held');
  }
  function begin(next: 'guiding' | 'landing' | 'returning', tap = false) {
    for (let i = 0; i < count; i++) source[i].copy(points[i]);
    state = next;
    accepted = next !== 'returning';
    const reach = source[0].distanceTo(staged[0]);
    duration = next === 'returning' ? .64 : tap ? .94 : Math.min(.96, .60 + .13 * reach);
    if (next === 'landing') {
      duration = tap ? 1.02 : .82;
      // A generous release can start beside or below the bar. Clear it first
      // only as much as needed, then let the crest settle down onto the support.
      landingLift = Math.max(.035, 1.19 - source[crest].y);
      const supported = !tap && contactCount > 0;
      if (supported) landingLift = Math.min(landingLift, .07);
      for (let i = 0; i < count; i++) {
        const neighborhood = Math.max(support[i], (support[i - 1] ?? 0) * .55, (support[i + 1] ?? 0) * .55);
        releasedSupport[i] = supported ? smooth(clamp(neighborhood / .035)) : 0;
      }
    }
    elapsed = 0;
    finishMix = 0;
    if (next === 'returning') clearPointer();
    controls.wake();
  }
  function supportHeight(point: THREE.Vector3) {
    if (supply !== 'c' && Math.abs(point.x - boardPosition.x) <= boardX && Math.abs(point.z - boardPosition.z) <= boardZ) {
      return boardTop;
    }
    return Math.abs(point.x) < clearance.halfWidth && point.z > clearance.back && point.z < clearance.front
      ? noodleFloor : floor;
  }
  function slideAlongFrame(point: THREE.Vector3, padding: number, strength: number) {
    if (supply === 'c') return;
    // Move only along the contact normal. Sliding sideways or lifting stays
    // under the pointer. Fade the response at the edges and above the frame.
    const front = clearance.front + padding;
    const half = clearance.halfWidth + padding;
    const across = 1 - smooth(clamp((Math.abs(point.x) - half + .27) / .33));
    const below = 1 - smooth(clamp((point.y - .74) / .54));
    const side = smooth(clamp((point.z - clearance.back + .16) / .30));
    const depth = front - point.z;
    const contact = across * below * side * (1 - approach) * strength;
    if (depth > 0) point.z += depth * smooth(clamp(depth / .25)) * contact;
  }
  function restOnGuide() {
    contactCount = 0;
    for (let i = 0; i < count; i++) {
      const point = points[i];
      const dz = point.z - guideTop.z;
      // Only the upper side of the guide can carry weight. Its finite width
      // and depth are independent of the much larger screen-space drop target.
      const onBar = Math.abs(point.x) < width * .69 &&
        Math.abs(dz) < guideRadius && point.y >= guideTop.y - .075;
      const surface = onBar ? guideTop.y - .035 + Math.sqrt(guideRadius ** 2 - dz ** 2) : point.y;
      support[i] = i === grabbed ? 0 : Math.max(0, surface - point.y);
      if (support[i] > 0) contactCount++;
    }
    for (let i = 0; i < count; i++) {
      if (i === grabbed) continue;
      let lift = support[i];
      for (let offset = -3; offset <= 3; offset++) {
        lift = Math.max(lift, (support[i + offset] ?? 0) * smooth(1 - Math.abs(offset) / 4));
      }
      // Transfer support into neighboring sections without moving the grip.
      const gripWeight = smooth(clamp(Math.abs(i - grabbed) / 3));
      points[i].y += Math.max(support[i], lift * gripWeight);
    }
  }
  function holdStep() {
    velocity.add(correction.subVectors(target, hand).multiplyScalar(135 * timeStep));
    velocity.multiplyScalar(Math.exp(-20 * timeStep));
    hand.addScaledVector(velocity, timeStep);
    hand.y = Math.max(supportHeight(hand) + .071, hand.y);
    holdAge += timeStep;
    const softPickup = smooth(clamp(holdAge / .23));
    const lift = smooth(clamp((hand.y - supportHeight(hand) - .057) / .39));
    const restTilt = supply === 'c' ? 1.17 * (1 - .66 * lift) : 0;
    const momentum = clamp(velocity.y * .12, -.14, .14);
    const startPitch = clamp(restTilt + momentum, -.36, 1.19);
    nudge.copy(forward).applyAxisAngle(up, clamp(velocity.x * .11, -.25, .25));

    // Integrate a curve of constant length. The tangent stays in one plane and
    // keeps a forward component, so fast movements cannot flip or fold the slab.
    points[grabbed].copy(hand);
    for (const sign of [-1, 1]) {
      for (let i = grabbed + sign; i >= 0 && i < count; i += sign) {
        const arc = Math.abs(i - grabbed - sign * .5) * segment;
        const carriedPitch = clamp(startPitch - sign * .86 * lift * Math.tanh(arc / .26), -1.12, 1.20);
        correction.subVectors(home[i], home[i - sign]).multiplyScalar(sign);
        const restPitch = Math.atan2(correction.y, Math.hypot(correction.x, correction.z));
        const pitch = THREE.MathUtils.lerp(restPitch, carriedPitch, softPickup);
        points[i].copy(points[i - sign]).addScaledVector(nudge, sign * segment * Math.cos(pitch));
        points[i].y += sign * segment * Math.sin(pitch);
      }
    }
    // The bench and frame support individual sections. This leaves the grip
    // in the user's control while adjacent sections peel and flex.
    for (let i = 0; i < count; i++) {
      const point = points[i];
      point.y = Math.max(supportHeight(point) + .054, point.y);
      if (i !== grabbed) slideAlongFrame(point, width * .19, .74 * smooth(clamp(Math.abs(i - grabbed) / 4)));
    }
    if (handoff === 'c') restOnGuide();
  }
  function releaseStock() {
    state = 'settling';
    accepted = true;
    elapsed = quiet = 0;
    releaseSpeed = 0;
    for (let i = 0; i < count; i++) {
      // A section already on the bar keeps its tangent velocity.
      const motion = incoming[i];
      if (support[i] > 0) motion.y = Math.max(0, motion.y);
      supported[i] = support[i] > 0;
      motion.clampLength(0, 2.2 * timeStep);
      releaseSpeed = Math.max(releaseSpeed, motion.length() / timeStep);
      previous[i].copy(points[i]).sub(motion);
      if (i + 1 < count) restLength[i] = points[i].distanceTo(points[i + 1]);
      if (i + 2 < count) restBend[i] = points[i].distanceTo(points[i + 2]);
    }
    controls.wake();
  }

  function constrainLength(i: number, j: number, length: number, strength: number) {
    const a = points[i], b = points[j];
    axis.subVectors(b, a);
    const actual = axis.length();
    if (actual < 1e-7) return;
    axis.multiplyScalar(strength * (actual - length) / actual * .5);
    a.add(axis);
    b.sub(axis);
  }

  function collideStock(i: number) {
    const point = points[i];
    for (const surface of rollerSurfaces) {
      if (Math.abs(point.x) > surface.width) continue;
      const dz = point.z - surface.z;
      if (Math.abs(dz) >= surface.radius) continue;
      const top = surface.y + Math.sqrt(surface.radius ** 2 - dz ** 2);
      if (point.y < top && (point.y >= surface.y || previous[i].y >= surface.y)) {
        point.y = top;
        supported[i] = true;
      } else if (point.y >= top && point.y - top < .0025) {
        supported[i] = true;
      }
    }
    // A stationary nip supports a thickness of dough across the narrow gap.
    if (Math.abs(point.x) < width * .72 && point.z > -.16 && point.z < .095 &&
        point.y < .30 && previous[i].y >= .296) {
      point.y = .30;
      supported[i] = true;
    }
    point.y = Math.max(point.y, supportHeight(point) + stockDepth / 2);
  }

  function settleStep() {
    elapsed += timeStep;
    let maxSpeed = 0, speedSquared = 0;
    for (let i = 0; i < count; i++) {
      const point = points[i];
      axis.subVectors(point, previous[i]).multiplyScalar(supported[i] ? .55 : .925);
      previous[i].copy(point);
      point.add(axis);
      point.y -= 4.7 * timeStep ** 2;
      supported[i] = false;
    }

    // A short strip needs only longitudinal and bend constraints. Contact
    // holds individual sections in place while the adjacent material drapes.
    for (let pass = 0; pass < 7; pass++) {
      for (let i = 0; i + 1 < count; i++) constrainLength(i, i + 1, restLength[i], .92);
      for (let i = 0; i + 2 < count; i++) constrainLength(i, i + 2, restBend[i], .16);
      for (let i = 0; i < count; i++) collideStock(i);
    }

    contactCount = 0;
    for (let i = 0; i < count; i++) {
      if (supported[i]) {
        contactCount++;
        // Constraint projection supplies contact force, not a rebound impulse.
        // Keep the tangential drift, with high friction on the support.
        axis.subVectors(points[i], previous[i]);
        axis.y = 0;
        axis.clampLength(0, .75 * timeStep).multiplyScalar(.34);
        previous[i].copy(points[i]).sub(axis);
      } else {
        axis.subVectors(points[i], previous[i]);
        axis.y = clamp(axis.y, -1.55 * timeStep, .55 * timeStep);
        axis.clampLength(0, 1.75 * timeStep);
        previous[i].copy(points[i]).sub(axis);
      }
      const speed = points[i].distanceTo(previous[i]) / timeStep;
      speedSquared += speed * speed;
      maxSpeed = Math.max(maxSpeed, speed);
    }
    // Any quiet section supported above the opening is sufficient. The
    // running rollers take up lateral and angular differences at the inlet.
    const stable = contactCount > 0 && maxSpeed < .55 && speedSquared < count * .17 ** 2;
    quiet = stable ? quiet + timeStep : 0;
    if (quiet >= .15) {
      state = 'parked';
      setReadyFrames();
      controls.parked();
    } else if (contactCount === 0 && elapsed > .9 && points.every(point => point.y < .22)) {
      begin('returning');
    } else if (controls.allowSecondary && elapsed >= 2.4) {
      begin('landing');
    }
  }

  function land(delta: number) {
    elapsed = Math.min(duration, elapsed + delta);
    const progress = elapsed / duration;
    contactCount = 0;
    const first = clamp(progress / .85);
    const align = smooth(clamp((first - .15) / .54));
    const fall = smooth(clamp((first - .34) / .66));
    const crestPoint = points[crest];
    crestPoint.lerpVectors(source[crest], staged[crest], align);
    crestPoint.y = THREE.MathUtils.lerp(source[crest].y, staged[crest].y, fall) +
      landingLift * smooth(clamp(first / .32)) * (1 - fall) * (1 - releasedSupport[crest]);

    // Unroll the neighboring sections around the crest. Rotating the tangents
    // keeps the strip from collapsing as a hanging end changes direction.
    for (const direction of [-1, 1]) {
      for (let i = crest + direction; i >= 0 && i < count; i += direction) {
        const previous = i - direction;
        const distance = Math.abs(i - crest) / (count - 1);
        const delay = .19 * distance;
        const t = clamp((progress - delay) / (.87 - delay));
        const wrap = smooth(t);
        const free = 1 - releasedSupport[i];
        const spacing = THREE.MathUtils.lerp(source[i].distanceTo(source[previous]),
          staged[i].distanceTo(staged[previous]), wrap);
        axis.subVectors(source[i], source[previous]).normalize();
        correction.subVectors(staged[i], staged[previous]).normalize();
        rotation.setFromUnitVectors(axis, correction);
        turn.identity().slerp(rotation, wrap);
        axis.applyQuaternion(turn);
        // A loose end droops and sways briefly as its weight transfers.
        axis.y -= .29 * distance * Math.sin(Math.PI * t) * free;
        axis.z += .32 * distance * Math.sin(15 * t) * t ** 2 * (1 - t) ** 2 * free;
        const point = points[i].copy(points[previous]).addScaledVector(axis.normalize(), spacing);
        point.y = Math.max(supportHeight(point) + .052, point.y);
        if (releasedSupport[i] > .25 || (onGuide[i] && wrap > .86)) contactCount++;
      }
    }
    if (releasedSupport[crest] > .25 || fall > .88) contactCount++;
    // Blend only at the end, after the visible drape has nearly stopped.
    finishMix = smooth(clamp((progress - .85) / .15));
    setReadyFrames();
    if (progress === 1) {
      state = 'parked';
      controls.parked();
    }
  }
  function guide(delta: number) {
    elapsed = Math.min(duration, elapsed + delta);
    const progress = elapsed / duration, t = smooth(progress);
    const guiding = state === 'guiding';
    const destination = guiding ? staged : home;
    const middle = Math.floor(count / 2);
    const from = source[middle], to = destination[middle];
    const anchor = points[middle];
    anchor.lerpVectors(from, to, t);
    if (guiding && supply !== 'c') {
      // Move in front of the casting before sweeping across it. Only once the
      // strip is above the rollers does it descend onto the guide.
      const outside = Math.max(from.z, clearance.front + .16);
      const approach = smooth(clamp((progress - .61) / .39));
      anchor.z = THREE.MathUtils.lerp(THREE.MathUtils.lerp(from.z, outside, smooth(clamp(progress / .27))), to.z, approach);
      anchor.x = THREE.MathUtils.lerp(from.x, to.x, smooth(clamp((progress - .22) / .61)));
      const high = Math.max(1.06, to.y + .12);
      anchor.y = THREE.MathUtils.lerp(THREE.MathUtils.lerp(from.y, high, smooth(clamp(progress / .72))), to.y, approach);
    } else {
      anchor.y += Math.sin(Math.PI * t) * (guiding ? .15 : .08);
      anchor.z += Math.sin(Math.PI * t) * (guiding ? .12 : .045);
    }
    const shapeBlend = smooth(clamp(guiding && supply !== 'c' ? (progress - .16) / .76 : progress / .96));
    for (const direction of [-1, 1]) {
      for (let i = middle + direction; i >= 0 && i < count; i += direction) {
        const previous = i - direction;
        axis.subVectors(source[i], source[previous]);
        correction.subVectors(destination[i], destination[previous]);
        const distance = THREE.MathUtils.lerp(axis.length(), correction.length(), t);
        axis.normalize();
        correction.normalize();
        rotation.setFromUnitVectors(axis, correction);
        turn.identity().slerp(rotation, shapeBlend);
        points[i].copy(points[previous]).addScaledVector(axis.applyQuaternion(turn), distance);
        points[i].y = Math.max(supportHeight(points[i]) + .052, points[i].y);
      }
    }
    finishMix = guiding ? smooth(clamp((progress - .88) / .12)) : 0;
    setReadyFrames();
    if (progress < 1) return;
    if (guiding) {
      state = 'parked';
      controls.parked();
    } else {
      state = 'home';
      resetPositions();
    }
  }
  function getPoint(event: PointerEvent) { return { x: event.clientX, y: event.clientY }; }
  canvas.addEventListener('pointerdown', event => {
    if (state !== 'home' || !controls.enabled() || event.button !== 0 || (!event.isPrimary && !(controls.allowSecondary && event.pointerType === 'touch'))) return;
    const point = getPoint(event);
    const index = closest(point, event.pointerType === 'touch');
    if (index < 0) return;
    event.preventDefault();
    // Claim the stock gesture before the crank can capture the same pointer.
    event.stopImmediatePropagation();
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    canvas.classList.add('stock-held');
    grabbed = index;
    approach = 0;
    start = lastPointer = point;
    moved = false;
    accepted = false;
    contactCount = 0;
    supported.fill(false);
    incoming.forEach(motion => motion.set(0, 0, 0));
    remainder = 0;
    state = 'held';
    camera.getWorldDirection(cameraDirection);
    plane.setFromNormalAndCoplanarPoint(cameraDirection, points[grabbed]);
    intersect(point, plane, hitPoint);
    grabOffset.subVectors(points[grabbed], hitPoint);
    hand.copy(points[grabbed]);
    holdAge = 0;
    velocity.set(0, 0, 0);
    target.copy(hand);
    target.y += .14;
    slideAlongFrame(target, .11, .89);
    controls.wake();
  }, true);
  canvas.addEventListener('pointermove', event => {
    const point = getPoint(event);
    if (event.pointerId !== pointer) {
      canvas.classList.toggle('stock-reachable', state === 'home' && controls.enabled() && closest(point, false) >= 0);
      return;
    }
    event.stopImmediatePropagation();
    if (state !== 'held') return;
    lastPointer = point;
    moved ||= Math.hypot(point.x - start.x, point.y - start.y) > 13;
    if (intersect(point, plane, hitPoint)) {
      if (handoff === 'c' && supply !== 'c') {
        // A pickup starts on the working surface, away from the inlet.
        // Near the working area, resolve depth along the viewing ray while
        // retaining the same grip projection and freedom to withdraw.
        const amount = smooth(clamp((1.51 - intakeDistance(point)) / .51));
        approachPlane.setFromNormalAndCoplanarPoint(cameraDirection, approachPoint);
        if (amount && intersect(point, approachPlane, atGuide)) hitPoint.lerp(atGuide, amount);
        approach = amount * smooth(clamp((hitPoint.y - .12) / .55))
          * (1 - smooth(clamp((Math.abs(hitPoint.x) - width * .85) / (width * .34))));
      }
      target.copy(hitPoint).add(grabOffset);
      target.y = Math.max(floor + .16, target.y + .14);
      slideAlongFrame(target, .11, .89);
    }
    if (handoff === 'a' && moved && wantsIntake(point)) begin('guiding');
  }, true);
  canvas.addEventListener('pointerup', event => {
    if (event.pointerId !== pointer) return;
    event.stopImmediatePropagation();
    clearPointer();
    if (state !== 'held') return;
    if (!moved) begin(handoff === 'a' ? 'guiding' : 'landing', true);
    else if (handoff === 'c' && (near(getPoint(event)) || contactCount > 0)) releaseStock();
    else if (handoff === 'a' ? wantsIntake(getPoint(event)) : near(getPoint(event))) {
      begin(handoff === 'a' ? 'guiding' : 'landing');
    } else begin('returning');
  }, true);
  const cancel = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return;
    if (state === 'held') begin('returning');
    else clearPointer();
  };
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('lostpointercapture', cancel);
  canvas.addEventListener('contextmenu', event => { if (pointer !== undefined) event.preventDefault(); });
  window.addEventListener('blur', () => {
    if (pointer === undefined) return;
    if (state === 'held') begin('returning');
    else clearPointer();
  });

  function makePlacement(points: THREE.Vector3[], sides: THREE.Vector3[], normals: THREE.Vector3[], mix: () => number): StockPlacement {
    return (material, x, fiber, stagedY, stagedZ, out) => {
      const u = clamp(material / length) * (count - 1);
      const a = Math.min(count - 2, Math.floor(u)), t = u - a;
      center.lerpVectors(points[a], points[a + 1], t);
      side.lerpVectors(sides[a], sides[a + 1], t).normalize();
      normal.lerpVectors(normals[a], normals[a + 1], t).normalize();
      out.copy(center).addScaledVector(side, x).addScaledVector(normal, fiber);
      const finish = mix();
      if (finish) out.lerp(scratch.set(x, stagedY, stagedZ), finish);
    };
  }
  function feedPlacement(placement: StockPlacement, travel: number): StockPlacement | undefined {
    const feed = Math.max(0, travel - startTravel);
    if (feed >= .82 + length * .48) return undefined;
    return (material, x, fiber, stagedY, stagedZ, out, feedX = x) => {
      placement(material, x, fiber, stagedY, stagedZ, out);
      const pull = THREE.MathUtils.smoothstep(feed - material * .48, 0, .82);
      const throat = THREE.MathUtils.smoothstep(feed, 0, .35) *
        (1 - THREE.MathUtils.smoothstep(leadingEdge(travel - material), .37, .64));
      out.lerp(scratch.set(feedX, stagedY, stagedZ), Math.max(pull, throat));
    };
  }
  const placement = makePlacement(points, sides, normals, () => finishMix);
  const feedSections = () => points.map((point, i) => ({ center: point.x, widthScale: sides[i].x }));
  return {
    resize, placement, feedSections,
    assist() {
      if (state !== 'home' || !controls.enabled()) return false;
      begin(handoff === 'a' ? 'guiding' : 'landing', true);
      return true;
    },
    snapshot() {
      const mix = finishMix;
      const frozen = makePlacement(points.map(p => p.clone()), sides.map(p => p.clone()), normals.map(p => p.clone()), () => mix);
      const sections = feedSections();
      return { placement: frozen, sections, keepsShape: handoff === 'c' && mix === 0,
        placementForFeed: (travel: number) => mix === 1 ? undefined : feedPlacement(frozen, travel) };
    },
    placementForFeed(travel: number): StockPlacement | undefined {
      if (handoff !== 'c' || finishMix === 1 || state !== 'received') return undefined;
      return feedPlacement(placement, travel);
    },
    keepsParkedShape: () => handoff === 'c' && finishMix === 0,
    advance(delta: number) {
      if (state === 'landing') land(delta);
      if (state === 'guiding' || state === 'returning') guide(delta);
      if (state !== 'held' && state !== 'settling') return;
      remainder += delta;
      while (remainder >= timeStep && (state === 'held' || state === 'settling')) {
        remainder -= timeStep;
        if (state === 'settling') settleStep();
        else {
          if (handoff === 'c') for (let i = 0; i < count; i++) previous[i].copy(points[i]);
          holdStep();
          if (handoff === 'c') for (let i = 0; i < count; i++) incoming[i].subVectors(points[i], previous[i]);
        }
      }
      carryArc = 0;
      peakBend = 0;
      for (let i = 1; i < count; i++) {
        axis.subVectors(points[i], points[i - 1]);
        carryArc += axis.length();
        if (i + 1 < count) peakBend = Math.max(peakBend, axis.angleTo(correction.subVectors(points[i + 1], points[i])));
      }
      setReadyFrames();
    },
    show() { state = 'home'; accepted = false; resetPositions(); },
    hide() { clearPointer(); state = 'hidden'; },
    available: () => state === 'home',
    landing: () => state === 'landing' || state === 'settling',
    parked: () => state === 'parked',
    released: () => pointer === undefined,
    take() { if (state === 'parked' && pointer === undefined) { state = 'received'; return true; } return false; },
    visible: () => state === 'home' || state === 'held' || state === 'guiding' || state === 'landing' || state === 'settling' || state === 'returning' || state === 'parked',
    busy: () => state === 'held' || state === 'guiding' || state === 'landing' || state === 'settling' || state === 'returning',
    revision: () => revision,
    review: () => ({
      supply, handoff, state, accepted, contactCount, releaseSpeed,
      shape: [points[0], points[5], points[11], points[17], points[22]].map(point => point.toArray()),
      canRelease: pointer !== undefined && near(lastPointer),
      grip: screen(points[grabbed]), center: screen(points[Math.floor(count / 2)]),
      mouth: screen(mouth), guide: screen(guideTop), head: screen(points[0]), tail: screen(points[count - 1]),
      span, carryArc, peakBend, homeGap,
      workSurface: supply !== 'c' ? { position: boardPosition.toArray(), halfWidth: boardX, halfDepth: boardZ } : undefined,
      pointerHeld: pointer !== undefined, progress: elapsed / duration,
      height: Math.max(...points.map(p => p.y)) - Math.min(...points.map(p => p.y)),
    }),
  };
}
