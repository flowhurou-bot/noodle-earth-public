import * as THREE from 'three';
import { cutterZ, workingWidth } from './cutter-profile';
import { brushX, cleanFlour, flourRadius, flourTurn, sweepStart, sweepEnd, type CleaningMode } from './flour-field';
import type { Pitch } from './pitch';

export const cleaningDuration = (mode: CleaningMode) => mode === 'sweep' ? sweepEnd + 1.6 : 4.5;
export function cleaningTravel(mode: CleaningMode, seconds: number) {
  if (mode === 'tap') {
    const impact = seconds - .26;
    return impact > 0 ? .012 * Math.exp(-impact * 17) * Math.sin(impact * 77) : 0;
  }
  if (mode === 'brush') return 0;
  if (mode === 'sweep') {
    const duration = sweepEnd - sweepStart, ramp = .14;
    const t = THREE.MathUtils.clamp(seconds - sweepStart, 0, duration);
    // Ease the roller into seven full revolutions and leave it at the
    // original physical stop angle after the brush lifts.
    const distance = t < ramp ? t * t / (2 * ramp)
      : t > duration - ramp ? duration - ramp - (duration - t) ** 2 / (2 * ramp)
      : t - ramp / 2;
    return 7 * flourTurn * flourRadius * distance / (duration - ramp);
  }
  const t = THREE.MathUtils.clamp((seconds - .16) / 2.7, 0, 1);
  return 1.1 * flourTurn * flourRadius * t * t * (3 - 2 * t);
}

export function makeFlourCleaning(scene: THREE.Scene, pitch: Pitch, floor: number) {
  const head = new THREE.Group();
  const backing = new THREE.MeshStandardMaterial({ color: 0x7c5b3b, roughness: .58 });
  const bristles = new THREE.MeshStandardMaterial({ color: 0xbca37f, roughness: .92 });
  const stock = new THREE.Mesh(new THREE.BoxGeometry(1, .08, .10), backing);
  stock.position.y = .072;
  head.add(stock);
  const tufts = new THREE.InstancedMesh(new THREE.CylinderGeometry(.011, .016, .087, 5), bristles, 184);
  const tuft = new THREE.Object3D();
  for (let i = 0; i < tufts.count; i++) {
    tuft.position.set((i % 46 + .5) / 46 - .5, 0, (Math.floor(i / 46) - 1.5) * .022);
    tuft.rotation.z = ((i * 29) % 11 - 5) * .021;
    tuft.updateMatrix();
    tufts.setMatrixAt(i, tuft.matrix);
  }
  const brush = new THREE.Group();
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(.023, .036, .46, 12), backing);
  handle.position.y = .31;
  brush.add(head, handle);
  brush.rotation.x = 1.06;
  brush.visible = false;
  scene.add(brush);
  head.add(tufts);

  const capacity = 1800;
  const xyz = new Float32Array(capacity * 3);
  const opacity = new Float32Array(capacity);
  const size = new Float32Array(capacity);
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.BufferAttribute(xyz, 3).setUsage(THREE.DynamicDrawUsage);
  const alphas = new THREE.BufferAttribute(opacity, 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('strength', alphas);
  geometry.setAttribute('grainSize', new THREE.BufferAttribute(size, 1));
  for (let i = 0; i < capacity; i++) size[i] = 1.25 + ((i * 37) % 71) / 32;
  const powder = new THREE.Points(geometry, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: `
      attribute float strength;
      attribute float grainSize;
      varying float alpha;
      void main() {
        alpha = strength;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = grainSize;
      }`,
    fragmentShader: `
      varying float alpha;
      void main() {
        float edge = 1.0 - smoothstep(.18, .5, length(gl_PointCoord - .5));
        gl_FragColor = vec4(.91, .83, .70, alpha * edge);
      }`,
  }));
  powder.frustumCulled = false;
  scene.add(powder);
  let particles: { x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number }[] = [];
  let seed = 82;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let density: Float32Array | undefined;
  let current = 0;
  let pocket = 0;
  let removed = 0;
  let emitted = 0;
  let mode: CleaningMode = 'brush';
  function begin(state: Uint8Array, selected: CleaningMode) {
    density = Float32Array.from(state, n => n / 255);
    mode = selected;
    seed = 82;
    current = pocket = removed = emitted = 0;
    particles = [];
    geometry.setDrawRange(0, 0);
  }
  function advance(seconds: number, startTravel: number, apply: (state: Uint8Array) => void) {
    if (!density) return;
    const dt = 1 / 60;
    const end = mode === 'sweep' ? sweepEnd : mode === 'turn' ? 2.86 : 1.05;
    while (current + dt <= seconds + 1e-8) {
      current += dt;
      const active = mode === 'tap' || (current >= sweepStart && current < end);
      if (active) cleanFlour(density, pitch, -(startTravel + cleaningTravel(mode, current)) / flourRadius, mode, current, dt, (x, theta, radius, amount) => {
        removed += amount;
        pocket += amount;
        if (pocket < .068 || particles.length >= capacity) return;
        pocket %= .068;
        const outward = .10 + random() * .30;
        particles.push({
          x: x + (random() - .5) * .022, y: -radius * Math.sin(theta),
          z: cutterZ + (radius + .02) * Math.cos(theta),
          vx: (random() - .5) * .39 + (mode === 'tap' ? 0 : .12),
          vy: -Math.sin(theta) * outward - .09, vz: Math.cos(theta) * outward + .16,
          age: 0,
        });
        emitted++;
      });
      for (const grain of particles) {
        grain.age += dt;
        grain.vy -= 2.8 * dt;
        grain.x += grain.vx * dt;
        grain.y += grain.vy * dt;
        grain.z += grain.vz * dt;
        if (grain.y < floor + .007) {
          grain.y = floor + .007;
          grain.vy = 0;
          grain.vx *= .47;
          grain.vz *= .47;
        }
      }
      particles = particles.filter(grain => grain.age < 1.6);
    }
    apply(Uint8Array.from(density, n => Math.round(n * 255)));
    const reach = mode === 'turn' ? workingWidth(pitch) : .6;
    const x = mode === 'turn' ? 0 : brushX(pitch, mode, seconds);
    const lift = .19 * Math.max(0, 1 - seconds / .16, Math.min(1, (seconds - end) / .28));
    brush.visible = mode !== 'tap' && seconds < end + .28;
    brush.position.set(x, .255 + lift, cutterZ + .447 + lift);
    head.scale.x = reach;
    particles.forEach((grain, i) => {
      xyz.set([grain.x, grain.y, grain.z], i * 3);
      opacity[i] = .83 * Math.min(1, (1.6 - grain.age) / .3);
    });
    geometry.setDrawRange(0, particles.length);
    positions.needsUpdate = alphas.needsUpdate = true;
  }
  return {
    begin, advance,
    measure: () => ({ removed, emitted, airborne: particles.length }),
    hide() { brush.visible = false; geometry.setDrawRange(0, 0); },
  };
}
