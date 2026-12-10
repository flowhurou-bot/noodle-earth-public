import * as THREE from 'three';
import { groovePitch } from './scene';
import { baselinePitch, type Pitch } from './pitch';

export type ToolProfile = 'a' | 'b' | 'c' | 'd';
type Point = readonly [axial: number, radius: number];

export const lanes = baselinePitch.rollerLanes;
export const doughWidth = lanes * groovePitch;
export const cutterZ = .455;
export const anvilZ = -.348;
export const anvilRadius = .340;
export const landRadius = .427;
export const nipDough = { back: -.008, front: .028 };
const tip = .465;
const receivingFloor = .329;

export const parseTool = (value: string | null): ToolProfile =>
  value === 'a' || value === 'b' || value === 'c' ? value : 'd';
export const workingWidth = (profile: Pitch) => profile.rollerLanes * groovePitch * profile.scale;
export const rollerInset = (profile: Pitch) => Math.max(0, (doughWidth - workingWidth(profile)) / 2);
export const cutPosition = (lane: number, profile: Pitch = baselinePitch) => -workingWidth(profile) / 2 + lane * groovePitch * profile.scale;

const edges: Record<Exclude<ToolProfile, 'd'>, { cutter: Point[]; anvil: Point[] }> = {
  a: {
    cutter: [[-.027, landRadius], [-.021, landRadius + .004], [-.013, tip - .008], [-.006, tip - .001],
      [-.002, tip], [.002, tip], [.006, tip - .001], [.013, tip - .008], [.021, landRadius + .004], [.027, landRadius]],
    anvil: [[-.014, anvilRadius], [-.007, receivingFloor], [.007, receivingFloor], [.014, anvilRadius]],
  },
  b: {
    cutter: [[-.0103, landRadius], [-.0097, landRadius + .0006], [-.0097, tip - .0007], [-.0090, tip],
      [.0090, tip], [.0097, tip - .0007], [.0097, landRadius + .0006], [.0103, landRadius]],
    anvil: [[-.0130, anvilRadius], [-.0123, anvilRadius - .0007], [-.0123, receivingFloor + .0006],
      [-.0117, receivingFloor], [.0117, receivingFloor], [.0123, receivingFloor + .0006],
      [.0123, anvilRadius - .0007], [.0130, anvilRadius]],
  },
  c: {
    cutter: [[-.0205, landRadius], [-.0190, landRadius + .0007], [-.0068, tip - .0014], [-.0050, tip],
      [.0050, tip], [.0068, tip - .0014], [.0190, landRadius + .0007], [.0205, landRadius]],
    anvil: [[-.0156, anvilRadius], [-.0146, anvilRadius - .0006], [-.0110, receivingFloor + .0008],
      [-.0098, receivingFloor], [.0098, receivingFloor], [.0110, receivingFloor + .0008],
      [.0146, anvilRadius - .0006], [.0156, anvilRadius]],
  },
};

function withLands(points: Point[], radius: number): Point[] {
  return [[-groovePitch / 2, radius], ...points, [groovePitch / 2, radius]];
}

export function toolSection(tool: ToolProfile, pitch: Pitch = baselinePitch) {
  if (tool === 'd') return shearSection(pitch);
  const cutter = withLands(edges[tool].cutter, landRadius);
  const anvil = withLands(edges[tool].anvil, anvilRadius);
  // Distance along the compression direction at the nip. Check both limits of each
  // vertical flank as well as the vertices. A difference of linear faces is linear.
  const hits = (points: Point[], x: number) => points.flatMap(([u0, r0], i) => {
    if (i === 0) return [];
    const [u1, r1] = points[i - 1];
    if (x < u1 || x > u0) return [];
    return u0 === u1 ? [r0, r1] : [THREE.MathUtils.lerp(r1, r0, (x - u1) / (u0 - u1))];
  });
  const nodes = new Set([...cutter, ...anvil].map(([x]) => x));
  const minGap = Math.min(...[...nodes].map(x => cutterZ - anvilZ
    - Math.max(...hits(cutter, x)) - Math.max(...hits(anvil, x))));
  if (minGap <= 0 || cutterZ - tip >= nipDough.back) {
    throw new Error('Invalid cutter engagement: ' + tool);
  }
  const surface = (points: Point[], center: number, side: number) =>
    points.map(([x, radius]) => [x, center + side * radius] as const);
  return {
    mechanism: 'edge' as const,
    cutter: surface(cutter, cutterZ, -1),
    anvil: surface(anvil, anvilZ, 1),
    dough: nipDough, minGap,
    landGap: cutterZ - landRadius - (anvilZ + anvilRadius),
    penetration: nipDough.back - (cutterZ - tip),
    groovePitch,
  };
}

export function rollerToolProfile(tool: ToolProfile, side: 'cutter' | 'anvil', pitch: Pitch = baselinePitch) {
  const repeated: Point[] = tool === 'd' ? shearRidges(side, pitch) : [];
  if (tool !== 'd') {
    for (let i = 1; i < lanes; i++) {
      for (const [x, r] of edges[tool][side]) repeated.push([cutPosition(i) + x, r]);
    }
  }
  const cutterRoot = tool === 'd' ? shearRadii.cutter.root : landRadius;
  const anvilRoot = tool === 'd' ? shearRadii.anvil.root : anvilRadius;
  const inset = rollerInset(pitch);
  const caps: Point[] = side === 'cutter' ? [[1.36, cutterRoot], [1.40, .49], [1.44, .518],
    [1.49, .518], [1.52, .502], [1.55, .43], [1.55, 0]] : [[1.39, anvilRoot], [1.43, .29], [1.43, 0]];
  const right: Point[] = caps.map(([x, radius]) => [x - inset, radius]);
  const left: Point[] = right.map(([x, radius]): Point => [-x, radius]).reverse();
  const profile = [...left, ...repeated, ...right];
  return profile.map(([x, r]) => new THREE.Vector2(r, x));
}

export function makeToolGeometry(tool: ToolProfile, side: 'cutter' | 'anvil', profile = rollerToolProfile(tool, side)) {
  const segments = side === 'cutter' ? 120 : 80;
  if (tool === 'a') return new THREE.LatheGeometry(profile, segments);

  // Preserve smooth normals around the cylinder. Only the axial junctions between
  // the flank, chamfer and land have independent normals.
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const radial = Array.from({ length: segments + 1 }, (_, i) => {
    const phi = (i % segments) / segments * Math.PI * 2;
    return [Math.sin(phi), Math.cos(phi)] as const;
  });
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1], b = profile[i];
    const rise = b.x - a.x, run = b.y - a.y;
    const scale = Math.hypot(rise, run);
    const first = positions.length / 3;
    for (const [sin, cos] of radial) {
      for (const point of [a, b]) {
        positions.push(point.x * sin, point.y, point.x * cos);
        normals.push(run * sin / scale, -rise / scale, run * cos / scale);
      }
    }
    for (let j = 0; j < segments; j++) {
      const k = first + j * 2;
      indices.push(k, k + 2, k + 1, k + 2, k + 3, k + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  return geometry;
}

type RollerSide = 'cutter' | 'anvil';
export const shearRadii = {
  cutter: { root: .428, crown: .460, parity: 0 },
  anvil: { root: .321, crown: .353, parity: 1 },
} as const;

const sideClearance = .005;
const chamfer = .0007;
const shoulder = sideClearance / 2;

function crownProfile(side: RollerSide): Point[] {
  const { root, crown } = shearRadii[side];
  return [
    [shoulder - chamfer, root], [shoulder, root + chamfer],
    [shoulder, crown - chamfer], [shoulder + chamfer, crown],
    [groovePitch - shoulder - chamfer, crown], [groovePitch - shoulder, crown - chamfer],
    [groovePitch - shoulder, root + chamfer], [groovePitch - shoulder + chamfer, root],
  ];
}

const interlockingCrown = { cutter: crownProfile('cutter'), anvil: crownProfile('anvil') };

function shearRidges(side: RollerSide, pitch: Pitch): Point[] {
  const points: Point[] = [];
  for (let lane = shearRadii[side].parity; lane < pitch.rollerLanes; lane += 2) {
    const start = cutPosition(lane, pitch);
    for (const [x, r] of interlockingCrown[side]) points.push([start + x * pitch.scale, r]);
  }
  return points;
}

function shearRadiusAt(side: RollerSide, x: number, profile: Pitch) {
  const pitch = (x - cutPosition(0)) / (groovePitch * profile.scale);
  const lane = Math.floor(pitch);
  const { root, parity } = shearRadii[side];
  if (lane < 0 || lane >= profile.rollerLanes || lane % 2 !== parity) return root;
  const offset = (pitch - lane) * groovePitch;
  const points = interlockingCrown[side];
  if (offset < points[0][0] || offset > points[points.length - 1][0]) return root;
  for (let i = 1; i < points.length; i++) {
    const [a, r0] = points[i - 1];
    const [b, r1] = points[i];
    if (offset <= b) return a === b ? Math.max(r0, r1)
      : THREE.MathUtils.lerp(r0, r1, (offset - a) / (b - a));
  }
  return root;
}

const smooth = THREE.MathUtils.smoothstep;

export function rollerClearance(x: number, y: number, spacingDelta = 0, pitch: Pitch = baselinePitch) {
  const foreRadius = shearRadiusAt('cutter', x, pitch), rearRadius = shearRadiusAt('anvil', x, pitch);
  const front = cutterZ - Math.sqrt(Math.max(0, foreRadius * foreRadius - y * y)) - .0005 + spacingDelta / 2;
  const back = anvilZ + Math.sqrt(Math.max(0, rearRadius * rearRadius - y * y)) + .0005 - spacingDelta / 2;
  return { front, back, gap: front - back };
}

export function shearEnvelope(x: number, y: number, baseCenter: number, baseDepth: number, opening = 0, profile: Pitch = baselinePitch) {
  const step = groovePitch * profile.scale;
  const { front, back } = rollerClearance(x, y, opening, profile);
  const pitch = (x - cutPosition(0)) / step;
  const seam = Math.round(pitch);
  const distance = Math.abs(pitch - seam) * groovePitch;
  const flank = (side: number) => {
    const center = cutPosition(seam, profile) + side * step / 2;
    const { front: hi, back: lo } = rollerClearance(center, y, opening, profile);
    return { middle: (hi + lo) / 2, gap: hi - lo };
  };
  const left = flank(-1), right = flank(1);
  const engagement = 1 - smooth((left.gap + right.gap) / 2, .025, .132);
  const transition = smooth(pitch - seam, -.032, .032);
  const cavity = THREE.MathUtils.lerp(left.middle, right.middle, transition);
  const boundary = 1 - smooth(distance, .0012, .013);
  const overlap = 1 - smooth(Math.abs(y), .045, .14);
  const depth = THREE.MathUtils.lerp(baseDepth, .0024, boundary * engagement * overlap);
  const thickness = Math.min(depth, front - back);
  const center = THREE.MathUtils.clamp(THREE.MathUtils.lerp(baseCenter, cavity, engagement),
    back + thickness / 2, front - thickness / 2);
  return { center, thickness, back, front };
}

function shearSection(pitch: Pitch) {
  const limit = groovePitch * pitch.scale;
  const surface = (side: RollerSide, center: number, direction: number) => [
    [-limit, shearRadii[side].root] as Point,
    ...shearRidges(side, pitch).filter(([x]) => x > -limit + 1e-8 && x < limit - 1e-8),
    [limit, shearRadii[side].root] as Point,
  ].map(([x, r]) => [x, center + direction * r] as const);
  const cutter = surface('cutter', cutterZ, -1);
  const anvil = surface('anvil', anvilZ, 1);
  // At an axial wall use the two one-sided limits, including the point on the wall.
  const stops = new Set([...cutter, ...anvil].flatMap(([x]) => [x - 1e-7, x, x + 1e-7]));
  const minGap = Math.min(...[...stops].map(x => cutterZ - anvilZ - shearRadiusAt('cutter', x, pitch) - shearRadiusAt('anvil', x, pitch)));
  const overlap = shearRadii.cutter.crown + shearRadii.anvil.crown - (cutterZ - anvilZ);
  if (minGap <= 0 || overlap <= 0 || sideClearance <= 0) throw new Error('Invalid interlocking roller profile');
  const compressed = nipDough.front - nipDough.back;
  const feedDepth = compressed + .071;
  const sample = (x: number, y: number) => {
    const envelope = shearEnvelope(x, y, y < 0 ? .010 : .010 + .075 * smooth(y, .05, .52), compressed, 0, pitch);
    return [x, envelope.center - envelope.thickness / 2, envelope.center + envelope.thickness / 2];
  };
  const material = Array.from({ length: 241 }, (_, index) => sample((index / 120 - 1) * limit, 0));
  return {
    mechanism: 'shear' as const, cutter, anvil, material, minGap, sideClearance: sideClearance * pitch.scale, overlap,
    plateau: (groovePitch - 2 * (shoulder + chamfer)) * pitch.scale,
    compressedDepth: shearEnvelope(limit / 2, 0, .010, compressed, 0, pitch).thickness,
    feedDepth, groovePitch: limit,
  };
}
