import * as THREE from 'three';
import { anvilZ, cutterZ, cutPosition, rollerToolProfile } from './cutter-profile';
import { contactStages } from './deformation';

function windowedProfile(side: 'cutter' | 'anvil', left: number, right: number) {
  const points = rollerToolProfile('d', side);
  const at = (x: number) => {
    const next = points.findIndex(point => point.y >= x);
    const a = points[next - 1], b = points[next];
    return new THREE.Vector2(THREE.MathUtils.lerp(a.x, b.x, (x - a.y) / (b.y - a.y)), x);
  };
  return [at(left), ...points.filter(point => point.y > left && point.y < right), at(right)];
}

function sectionOfRoller(side: 'cutter' | 'anvil', left: number, right: number) {
  const points = windowedProfile(side, left, right);
  const center = side === 'cutter' ? cutterZ : anvilZ;
  const direction = side === 'cutter' ? -1 : 1;
  const positions: number[] = [];
  const angularSteps = 28;
  const theta = (i: number) => THREE.MathUtils.lerp(-.63, .63, i / angularSteps);
  function point(p: THREE.Vector2, angle: number, inner = false) {
    const radius = inner ? .22 : p.x;
    return [p.y, Math.sin(angle) * radius, center + direction * Math.cos(angle) * radius];
  }
  function quad(a: number[], b: number[], c: number[], d: number[]) {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1], b = points[index];
    for (let i = 0; i < angularSteps; i++) {
      const t = theta(i), u = theta(i + 1);
      quad(point(a, t), point(b, t), point(b, u), point(a, u));
    }
    for (const t of [theta(0), theta(angularSteps)]) {
      quad(point(a, t), point(b, t), point(b, t, true), point(a, t, true));
    }
  }
  for (const end of [points[0], points[points.length - 1]]) {
    for (let i = 0; i < angularSteps; i++) {
      const t = theta(i), u = theta(i + 1);
      quad(point(end, t), point(end, u), point(end, u, true), point(end, t, true));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: side === 'cutter' ? 0x536c73 : 0xabb4b0, roughness: .79, side: THREE.DoubleSide,
  }));
}

export function makeInspection() {
  const group = new THREE.Group();
  group.add(
    sectionOfRoller('cutter', cutPosition(9), cutPosition(11)),
    sectionOfRoller('anvil', cutPosition(9), cutPosition(15)),
  );
  const guides: number[] = [];
  const stages = contactStages();
  for (const stage of stages) {
    const [, back, front] = stage.samples[0];
    const x = cutPosition(15) + .024;
    guides.push(x, stage.y, back, x, stage.y, front,
      x - .008, stage.y, back, x + .008, stage.y, back,
      x - .008, stage.y, front, x + .008, stage.y, front);
  }
  const gauge = new THREE.BufferGeometry();
  gauge.setAttribute('position', new THREE.Float32BufferAttribute(guides, 3));
  group.add(new THREE.LineSegments(gauge, new THREE.LineBasicMaterial({ color: 0x26635a })));
  return group;
}
