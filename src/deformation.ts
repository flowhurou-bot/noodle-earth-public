import * as THREE from 'three';
import { cutPosition, doughWidth, lanes, rollerClearance, shearEnvelope, shearRadii, cutterZ, anvilZ } from './cutter-profile';
import { groovePitch } from './scene';
import { baselinePitch, type Pitch } from './pitch';
import type { SheetOutline } from './sheet-outline';
import type { CapturedCut } from './feed-cut';
import { intakeSection } from './intake';
import { sheetDrape } from './sheet-drape';
import { feedSupport } from './feed-support';
import { gripY, noodleFloor, noodleSegments, noodleSegmentsFor, type NoodlePose } from './noodle-motion';

export const splitY = -.046;
export const feedRate = .52;
export const stockDepth = .094;
export const entryY = 1.50;
const firstFrontY = .233;
const floorTip = -1.90;
const smooth = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;

function freeCenter(y: number) {
  return .010 + .039 * smooth(y, .075, .45) - .154 * smooth(y, .78, 1.55)
    + .22 * smooth(-y, .14, 1.86);
}

function releasePose(x: number, y: number, lane: number, travel: number, widthScale: number) {
  const distance = Math.max(0, splitY - y);
  const release = smooth(distance, .030, .47);
  const drift = smooth(distance, .24, 1.46);
  const cycle = distance * 4.5 - travel * 5.9;
  return {
    x: x + release * x * .070 + drift * .011 * widthScale * Math.sin(cycle + lane * .93),
    shift: drift * (.023 * Math.sin(cycle + lane * .67) + .009 * Math.sin(cycle * .7)),
    release,
  };
}

const edgeInset = (distance: number) => .00065 * smooth(distance, 0, .014)
  + .00605 * smooth(distance, .020, .33);

export function doughAt(stockX: number, y: number, lane: number, travel: number, opening = 0, profile: Pitch = baselinePitch, inletScale?: number, stripCenter?: number) {
  const step = groovePitch * profile.scale;
  const downstream = lane >= 0;
  const distance = Math.max(0, splitY - y);
  const ribbonCenter = downstream ? stripCenter ?? cutPosition(lane, profile) + step / 2 : 0;
  const x = downstream ? lerp(stockX, ribbonCenter, edgeInset(distance) / (groovePitch / 2)) : stockX;
  const pitch = (x - cutPosition(0, profile)) / step;
  const u = pitch - Math.floor(pitch);
  const center = x + (.5 - u) * step;
  const gap = rollerClearance(center, y, opening, profile).gap;
  const compression = THREE.MathUtils.clamp(1 - gap / stockDepth, 0, 1);
  // A first squeeze pushes dough toward the shoulders. Where the groove still has
  // room this creates a shallow bulge. The bulge disappears under full engagement.
  const movingAside = smooth(compression, .015, .24) * (1 - smooth(compression, .37, .66))
    * smooth(y, -.022, .035);
  const shoulder = Math.sin(2 * Math.PI * u) ** 2;
  const sideFlow = -.0038 * profile.scale * Math.sin(2 * Math.PI * u) * movingAside;
  const lateral = x + sideFlow;
  const motion = downstream ? releasePose(lateral, y, lane, travel, profile.scale) : { x: lateral, shift: 0, release: 0 };
  const draw = smooth(distance, .025, .84);
  const baseDepth = downstream ? lerp(.0165, .0265, 1 - draw) : stockDepth + .021 * shoulder * movingAside;
  const depth = baseDepth * (inletScale ?? 1);
  const wrap = inletScale === undefined ? 0 : smooth(y, .145, .293) * (1 - smooth(y, .333, .457));
  const crown = shearRadii.cutter.crown;
  const edge = cutterZ - Math.sqrt(Math.max(0, crown * crown - y * y)) - .004 + opening * .5;
  const centerline = lerp(freeCenter(y), edge - depth * .5, wrap);
  const shoulderDepth = .009 * movingAside * Math.sin(2 * Math.PI * u);
  const fit = shearEnvelope(motion.x, y, centerline + motion.shift + shoulderDepth, depth, opening, profile);
  return { ...fit, x: motion.x, compression, shoulderFlow: sideFlow };
}

// Integrate the final XZ faces, including the displaced shoulders and shrinking edges.
// A constant area x travel-speed product carries the same amount of dough per second.
function sectionArea(y: number) {
  let area = 0;
  const from = lanes / 2 - 1;
  for (let lane = from; lane < from + 2; lane++) {
    let previous = doughAt(cutPosition(lane), y, y < splitY ? lane : -1, 0);
    for (let i = 1; i <= 48; i++) {
      const next = doughAt(cutPosition(lane) + groovePitch * i / 48, y, y < splitY ? lane : -1, 0);
      area += (next.x - previous.x) * (next.thickness + previous.thickness) / 2;
      previous = next;
    }
  }
  return area;
}

const flowY = Array.from({ length: 43 }, (_, i) => lerp(entryY, .27, i / 42))
  .concat(Array.from({ length: 95 }, (_, i) => lerp(.27, splitY, (i + 1) / 95)),
    Array.from({ length: 125 }, (_, i) => lerp(splitY, floorTip, (i + 1) / 125)),
    Array.from({ length: 112 }, (_, i) => lerp(floorTip, -3.6, (i + 1) / 112)));
const driveArea = sectionArea(splitY);
const flowDistance = [0];
let previousArea = sectionArea(flowY[0]);
for (let i = 1; i < flowY.length; i++) {
  const area = sectionArea(flowY[i]);
  flowDistance.push(flowDistance[i - 1] + (flowY[i - 1] - flowY[i]) * (previousArea + area) / (2 * driveArea));
  previousArea = area;
}

function interpolate(value: number, values: number[], outputs: number[], ascending: boolean) {
  let lower = 0, upper = values.length - 1;
  while (upper - lower > 1) {
    const middle = (lower + upper) >> 1;
    if (ascending ? values[middle] <= value : values[middle] >= value) lower = middle;
    else upper = middle;
  }
  return lerp(outputs[lower], outputs[upper], THREE.MathUtils.clamp(
    (value - values[lower]) / (values[upper] - values[lower]), 0, 1,
  ));
}
const lastFlow = flowY.length - 1;
const sourceArea = (flowDistance[1] - flowDistance[0]) / (flowY[0] - flowY[1]);
const cutArea = (flowDistance[lastFlow] - flowDistance[lastFlow - 1]) / (flowY[lastFlow - 1] - flowY[lastFlow]);

function materialDistance(y: number) {
  if (y > entryY) return (entryY - y) * sourceArea;
  if (y < flowY[lastFlow]) return flowDistance[lastFlow] + (flowY[lastFlow] - y) * cutArea;
  return interpolate(y, flowY, flowDistance, false);
}
const frontAtStart = materialDistance(firstFrontY);
export const travelAtHeight = (y: number) => materialDistance(y) - frontAtStart;

export function leadingEdge(travel: number) {
  const distance = frontAtStart + travel;
  if (distance < 0) return entryY - distance / sourceArea;
  if (distance > flowDistance[lastFlow]) return flowY[lastFlow] - (distance - flowDistance[lastFlow]) / cutArea;
  return interpolate(distance, flowDistance, flowY, true);
}

export function resistanceMetrics() {
  const center = groovePitch / 2;
  const settings = [-.008, 0, .008].map(spacing => {
    let low = 0, high = .36;
    for (let i = 0; i < 30; i++) {
      const middle = (low + high) / 2;
      if (rollerClearance(center, middle, spacing).gap > stockDepth) high = middle;
      else low = middle;
    }
    return { spacing, engagementDepth: shearRadii.cutter.crown + shearRadii.anvil.crown - (cutterZ - anvilZ + spacing),
      nipGap: rollerClearance(center, 0, spacing).gap, firstCompressionAt: low };
  });
  return {
    settings, driveArea, pitch: groovePitch, stockDepth,
    contactTime: (materialDistance(splitY) - materialDistance(settings[1].firstCompressionAt)) / feedRate,
    stage: [.25, .17, .11, .03, splitY, -.18, -.44].map(y => {
      const area = sectionArea(y);
      const speed = feedRate * driveArea / area;
      return { y, area, speed, flow: area * speed };
    }),
  };
}

// Sampling follows the shoulders of the rollers and the narrow shear web.
const offsets = [0, .0017, .0025, .0032, .007, .014, .031, groovePitch / 2,
  groovePitch - .031, groovePitch - .014, groovePitch - .007, groovePitch - .0032,
  groovePitch - .0025, groovePitch - .0017, groovePitch];
const sheetY = Array.from({ length: 31 }, (_, i) => lerp(entryY, .26, i / 30))
  .concat(Array.from({ length: 31 }, (_, i) => lerp(.26, splitY, (i + 1) / 31)));

export type StockPlacement = (material: number, x: number, fiber: number, stagedY: number, stagedZ: number, target: THREE.Vector3, feedX?: number) => void;

export function makeDeformingDough(material: THREE.MeshStandardMaterial, inspection: boolean, finite = false, pitch: Pitch = baselinePitch, sheetLength = 0, stockOnly = false, captured?: CapturedCut) {
  const geometry = new THREE.BufferGeometry();
  const chunks: { columns: number[]; rows: number[]; lane: number; start: number }[] = [];
  const indices: number[] = [];
  const firstLane = finite ? pitch.firstLane : inspection ? 9 : 0;
  const lastLane = finite ? firstLane + pitch.noodleLanes : inspection ? 15 : pitch.rollerLanes;
  let count = 0;
  function chunk(columns: number[], rows: number[], lane: number) {
    const start = count;
    const stride = columns.length * 2;
    chunks.push({ columns, rows, lane, start });
    count += stride * rows.length;
    const last = columns.length - 1;
    const face = (row: number, side: number, col: number) => start + row * stride + side * columns.length + col;
    for (let row = 0; row < rows.length - 1; row++) {
      for (let col = 0; col < last; col++) {
        const a = face(row, 1, col), b = face(row, 1, col + 1);
        const c = face(row + 1, 1, col), d = face(row + 1, 1, col + 1);
        const e = face(row, 0, col), f = face(row, 0, col + 1);
        const g = face(row + 1, 0, col), h = face(row + 1, 0, col + 1);
        indices.push(a, c, b, b, c, d, e, f, g, f, h, g);
      }
      for (const col of [0, last]) {
        const a = face(row, 0, col), b = face(row, 1, col);
        const c = face(row + 1, 0, col), d = face(row + 1, 1, col);
        if (col === 0) indices.push(a, c, b, b, c, d);
        else indices.push(a, b, c, b, d, c);
      }
    }
    const end = rows.length - 1;
    for (let col = 0; col < last; col++) {
      const a = face(end, 0, col), b = face(end, 0, col + 1);
      const c = face(end, 1, col), d = face(end, 1, col + 1);
      indices.push(a, c, b, b, c, d);
      if (lane < 0) {
        const e = face(0, 0, col), f = face(0, 0, col + 1);
        const g = face(0, 1, col), h = face(0, 1, col + 1);
        indices.push(e, f, g, f, h, g);
      }
    }
  }
  const stockPitch = captured?.sourcePitch ?? pitch;
  const stockFirst = captured ? stockPitch.firstLane : firstLane;
  const stockLast = captured ? stockFirst + stockPitch.noodleLanes : lastLane;
  const columns = Array.from({ length: stockLast - stockFirst }, (_, i) => offsets.slice(0, -1)
    .map(offset => cutPosition(i + stockFirst, stockPitch) + offset * stockPitch.scale)).flat();
  columns.push(cutPosition(stockLast, stockPitch));
  const extended = finite && noodleSegmentsFor(sheetLength) > noodleSegments;
  // Include the tail even if all the stock is still above the grip.
  const top = extended ? leadingEdge(travelAtHeight(entryY) - sheetLength) : entryY;
  const extraRows = Math.ceil((top - entryY) / .035);
  const intakeRows = extended ? Array.from({ length: extraRows }, (_, i) =>
    lerp(top, entryY, i / extraRows)).concat(sheetY) : sheetY;
  chunk(columns, intakeRows, -1);
  const bottom = extended ? Math.min(-3.6, leadingEdge(travelAtHeight(gripY) + sheetLength) - .01) : -3.6;
  const sheetIndexCount = indices.length;
  for (let lane = firstLane; !stockOnly && lane < lastLane; lane++) {
    const end = finite ? floorTip : -1.50 - .17 * (.5 + .5 * Math.sin(lane * 2.38));
    const rows = Array.from({ length: 19 }, (_, i) => lerp(splitY, -.35, i / 18))
      .concat(Array.from({ length: 30 }, (_, i) => lerp(-.35, end, (i + 1) / 30)));
    if (finite) {
      const lowerRows = Math.ceil((floorTip - bottom) / (1.7 / 34) - 1e-9);
      rows.push(...Array.from({ length: lowerRows }, (_, i) => lerp(floorTip, bottom, (i + 1) / lowerRows)));
    }
    const section = captured?.lanes[lane - firstLane];
    const from = section?.from ?? cutPosition(lane, pitch);
    const scale = section ? section.width / groovePitch : pitch.scale;
    chunk(offsets.filter((_, i) => [0, 2, 4, 6, 7, 8, 10, 12, 14].includes(i)).map(offset => from + offset * scale), rows, lane);
  }
  const uncapped = indices.length;
  const tailCaps: { lane: number; from: number; to: number }[] = [];
  for (const { columns, lane, start } of chunks) {
    if (lane < 0) continue;
    const from = indices.length;
    for (let col = 0; col < columns.length - 1; col++) {
      const a = start + col, b = a + 1, c = a + columns.length, d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
    tailCaps.push({ lane, from, to: indices.length });
  }
  const position = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2).setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(indices);
  geometry.setAttribute('position', position);
  geometry.setAttribute('uv', uv);
  const colors = finite ? new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3).setUsage(THREE.DynamicDrawUsage) : undefined;
  if (colors) geometry.setAttribute('color', colors);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  let lastFront = NaN;
  let lastOpening = NaN;
  let lastTravel = NaN;
  let lastTail = NaN;
  let lastIntake: number | undefined;
  let lastSupport = 0;
  let lastPlacement = false;
  const stockPoint = new THREE.Vector3();
  let lastFrame: NoodlePose | undefined;
  const capActive = new Map<number, boolean>();
  const capIndex = geometry.getIndex()!;
  const center = new THREE.Vector3(), axis = new THREE.Vector3();
  const side = new THREE.Vector3(), normal = new THREE.Vector3();
  const across = new THREE.Vector3(), previousAxis = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  function pose(travel: number, lead: number, opening = 0, tail = entryY, frame?: NoodlePose,
    outline?: SheetOutline, laneTravels?: number[], intake?: number, placement?: StockPlacement, support = 0) {
    const organic = outline?.mode !== 'rectangle' ? outline : undefined;
    const segments = frame?.segments ?? noodleSegments;
    if (finite && frame === lastFrame && travel === lastTravel && lead === lastFront && opening === lastOpening && tail === lastTail && intake === lastIntake && support === lastSupport && !placement && !lastPlacement) return;
    const slices = new Map<number, ReturnType<CapturedCut['sliceAt']>>();
    const cutSlice = (material: number) => {
      let slice = slices.get(material);
      if (!slice) {
        slice = captured!.sliceAt(material);
        slices.set(material, slice);
      }
      return slice;
    };
    for (const { columns, rows, lane, start } of chunks) {
      const downstream = lane >= 0;
      if (!organic && !downstream && tail === entryY && lead === lastFront && opening === lastOpening && intake === lastIntake && support === lastSupport && !placement && !lastPlacement) continue;
      const laneIndex = lane - firstLane;
      const transport = downstream ? laneTravels?.[laneIndex] ?? travel : travel;
      const stockShape = !downstream && captured ? captured.source : organic;
      const columnShape = downstream && captured ? outline : stockShape;
      const laneBounds = downstream ? columnShape?.lanes[laneIndex] : undefined;
      const section = downstream ? captured?.lanes[laneIndex] : undefined;
      const ribbonCenter = section?.x;
      const ahead = laneBounds ? Math.min(splitY, leadingEdge(transport - laneBounds.front)) : lead;
      const behind = laneBounds ? Math.min(splitY, leadingEdge(transport - laneBounds.back)) : tail;
      const boundsByColumn = !section && columnShape ? columns.map(x => {
        const bounds = columnShape.bounds(x);
        const front = leadingEdge(transport - bounds.front);
        const back = leadingEdge(transport - bounds.back);
        return downstream
          ? { front: Math.min(splitY, front), back: Math.min(splitY, back), visible: front < splitY }
          : { front: Math.max(splitY, front), back: Math.max(splitY, back), visible: back > splitY };
      }) : undefined;
      const packed = frame?.packed ?? 0;
      across.set(1 - packed, 0, packed).normalize();
      previousAxis.set(0, -1, 0);
      for (let r = 0; r < rows.length; r++) {
        // Before the front arrives, downstream geometry collapses to the leading edge.
        const y = Math.max(ahead, Math.min(rows[r], behind));
        const cut = section && captured?.sectionAt(laneIndex, cutSlice(transport - travelAtHeight(y)));
        const laneLength = downstream ? frame?.lengths[laneIndex] ?? 0 : 0;
        const moving = frame && laneLength >= .055 && downstream && y <= gripY + 1e-7;
        let baseX = 0, baseZ = 0, brightness = 1;
        if (moving && frame) {
          const distance = Math.max(0, Math.min(1, (gripY - y) / laneLength));
          const u = distance * segments;
          const k = Math.min(segments - 1, Math.floor(u));
          const start = (lane - firstLane) * (segments + 1) * 3;
          const i = start + k * 3;
          const p = frame.points;
          brightness = 1 - Math.min(.20, lerp(frame.shade[i / 3], frame.shade[i / 3 + 1], u - k));
          center.set(lerp(p[i], p[i + 3], u - k), lerp(p[i + 1], p[i + 4], u - k), lerp(p[i + 2], p[i + 5], u - k));
          const above = start + Math.max(0, k - 1) * 3;
          const below = start + Math.min(segments, k + 2) * 3;
          axis.set(p[below] - p[above], p[below + 1] - p[above + 1], p[below + 2] - p[above + 2]).normalize();
          const orient = smooth(gripY - y, 0, .09);
          axis.set(axis.x * orient, lerp(-1, axis.y, orient), axis.z * orient).normalize();
          across.applyQuaternion(turn.setFromUnitVectors(previousAxis, axis));
          previousAxis.copy(axis);
          side.copy(across).applyAxisAngle(axis, orient * frame.twist * Math.max(-.23, Math.min(.23, (axis.z + axis.x * .7) * (lane % 2 ? .19 : -.17))));
          normal.crossVectors(axis, side).normalize();
          const base = doughAt(ribbonCenter ?? cutPosition(lane, pitch) + groovePitch * pitch.scale / 2,
            y, lane, transport, opening, pitch, undefined, ribbonCenter);
          baseX = base.x;
          baseZ = base.center;
        }
        for (let c = 0; c < columns.length; c++) {
          const stockX = section && cut ? lerp(cut.from, cut.to, (columns[c] - section.from) / section.width) : columns[c];
          const bounds = boundsByColumn?.[c];
          const vertexY = bounds ? Math.max(bounds.front, Math.min(rows[r], bounds.back)) : y;
          const along = transport - travelAtHeight(vertexY);
          const edge = !downstream ? stockShape?.looseEdge(stockX, along, vertexY) : undefined;
          const sourceX = edge?.x ?? stockX;
          const rollerX = captured && !downstream ? captured.xAt(along, sourceX) : sourceX;
          const inlet = !downstream && intake !== undefined ? intakeSection(vertexY, intake) : undefined;
          const fit = doughAt(rollerX, inlet?.y ?? vertexY, lane, transport, opening, pitch, inlet?.thicknessScale, ribbonCenter);
          const thickness = bounds?.visible === false || (cut && cut.to - cut.from < 1e-7) ? 0 : fit.thickness * (edge?.depth ?? 1);
          const v = materialDistance(vertexY) / 1.6;
          const draped = !downstream && extended ? sheetDrape(vertexY) : undefined;
          const stagedHeight = draped?.y ?? inlet?.y ?? vertexY;
          const stagedCenter = draped?.z ?? fit.center;
          const seated = !downstream && support > 0 ? feedSupport(stagedHeight, stagedCenter, support) : undefined;
          const i = start + r * columns.length * 2 + c;
          for (const face of [-1, 1]) {
            const vertex = face < 0 ? i : i + columns.length;
            colors?.setXYZ(vertex, brightness, brightness, brightness);
            const z = fit.center + face * thickness / 2;
            if (moving) {
              const dx = fit.x - baseX, dz = z - baseZ;
              const offset = Math.max(-.06, Math.min(.06, y - vertexY));
              position.setXYZ(vertex, center.x + dx * side.x + dz * normal.x + offset * axis.x,
                Math.max((frame?.packingFloor ?? noodleFloor) + .0008, center.y + dx * side.y + dz * normal.y + offset * axis.y),
                center.z + dx * side.z + dz * normal.z + offset * axis.z);
            } else {
              const fiber = z - fit.center;
              const height = (seated?.y ?? stagedHeight) + fiber * (draped?.ny ?? 0);
              const depth = (seated?.z ?? stagedCenter) + fiber * (draped?.nz ?? 1);
              if (!downstream && placement) {
                placement(along, captured ? sourceX : fit.x, fiber, height, depth, stockPoint, fit.x);
                position.setXYZ(vertex, stockPoint.x, stockPoint.y, stockPoint.z);
              } else position.setXYZ(vertex, fit.x, height, depth);
            }
          }
          uv.setXY(i, stockX / doughWidth + .5, v);
          uv.setXY(i + columns.length, stockX / doughWidth + .5, v);
        }
      }
    }
    if (organic || (captured && outline)) {
      const shape = organic ?? outline!;
      for (const { lane, from, to } of tailCaps) {
        const i = lane - firstLane;
        const closed = leadingEdge((laneTravels?.[i] ?? travel) - shape.lanes[i].back) < splitY;
        if (capActive.get(lane) === closed) continue;
        capActive.set(lane, closed);
        for (let k = from; k < to; k++) capIndex.setX(k, closed ? indices[k] : indices[from]);
        capIndex.needsUpdate = true;
      }
      const start = tail <= splitY ? sheetIndexCount : 0;
      geometry.setDrawRange(start, indices.length - start);
    } else if (lead >= splitY) geometry.setDrawRange(0, sheetIndexCount);
    else if (tail < splitY) geometry.setDrawRange(sheetIndexCount, indices.length - sheetIndexCount);
    else geometry.setDrawRange(0, uncapped);
    lastFront = lead;
    lastOpening = opening;
    lastTravel = travel;
    lastTail = tail;
    lastIntake = intake;
    lastSupport = support;
    lastPlacement = !!placement;

    lastFrame = frame;
    position.needsUpdate = true;
    uv.needsUpdate = true;
    if (colors) colors.needsUpdate = true;
    geometry.computeVertexNormals();
  }
  if (!captured) pose(0, firstFrontY);
  return { mesh, pose };
}

export function contactStages() {
  return [
    { label: 'Entry', y: .24 },
    { label: 'Dough moves to shoulders', y: .142 },
    { label: 'Compression', y: .086 },
    { label: 'Shear web', y: splitY + .001 },
    { label: 'Released', y: -.26 },
  ].map(stage => ({
    ...stage,
    samples: Array.from({ length: 201 }, (_, i) => {
      const x = (i / 100 - 1) * groovePitch;
      const lane = stage.y < splitY ? Math.max(0, Math.floor((x - cutPosition(0)) / groovePitch)) : -1;
      const fit = doughAt(x, stage.y, lane, 0);
      return [fit.x, fit.center - fit.thickness / 2, fit.center + fit.thickness / 2, fit.back, fit.front];
    }),
  }));
}
