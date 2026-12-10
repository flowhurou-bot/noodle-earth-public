import * as THREE from 'three';
import type { NoodleFinish, Pitch } from './pitch';
import type { NoodleSettings } from './noodle-motion';
import type { FlourLevel } from './flour-field';
import type { MachineSettings } from './machine-settings';
import type { OutlineMode } from './sheet-outline';
import type { SheetSample, SheetPose } from './sheet';
import type { ReactionMode, ReactionSample } from './reaction';
import type { contactStages, resistanceMetrics } from './deformation';
import { doughSeed } from './scene';
import type { ToolProfile, toolSection } from './cutter-profile';

type ReviewScene = {
  canvas: HTMLCanvasElement;
  context: WebGL2RenderingContext;
  renderer: THREE.WebGLRenderer;
  camera: THREE.OrthographicCamera;
  scene: THREE.Scene;
  group: THREE.Group;
  rotor: THREE.Group;
  resin: THREE.MeshPhysicalMaterial;
  getPreset: () => string | undefined;
  pose?: (seconds: number) => void;
  getReaction?: () => ReactionSample | undefined;
  getSheet?: () => (Omit<SheetPose, 'motion' | 'laneTravels'> & Partial<Omit<SheetSample, 'motion' | 'laneTravels'>>) | undefined;
  getStock?: () => object;
  getPacking?: () => object;
  getNoodleTouch?: () => object;
  getCrank?: (offset?: number) => { x: number; y: number };
  getDrive?: () => { handle: number; gear: number; opening: number };
  getFlour?: () => { mass: number; hash: number; angularBins: number; cleaning?: { removed: number; emitted: number; airborne: number } };
  setup: { flourLevel?: FlourLevel; machine?: MachineSettings; sheetOutline?: OutlineMode; sheetFeed?: boolean; sheetDetail?: boolean; sheetLanding?: boolean; sheetSettings?: NoodleSettings; sheetPitch?: Pitch; sheetFinish?: NoodleFinish; reactionMode?: ReactionMode; gain?: number; phase: string; view: string; tool: ToolProfile; section?: ReturnType<typeof toolSection>; bands: boolean; rollers: boolean; stages?: ReturnType<typeof contactStages>; resistance?: ReturnType<typeof resistanceMetrics> };
};

export function publishReviewBridge({
  canvas, context, renderer, camera, scene, group, rotor, resin, getPreset, pose, setup, getReaction, getSheet, getDrive, getFlour, getCrank, getStock, getPacking, getNoodleTouch,
}: ReviewScene) {
  const gl = context;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const bounds = setup.phase === '1'
    ? new THREE.Box3(new THREE.Vector3(-1.24, -.39, -.30), new THREE.Vector3(1.24, .37, .54))
    : new THREE.Box3().setFromObject(group);
  const corners = [
    bounds.min, bounds.max,
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.max.z),
  ].map((corner) => corner.clone().project(camera));
  const xs = corners.map(({ x }) => (x + 1) / 2);
  const ys = corners.map(({ y }) => (1 - y) / 2);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const padding = Math.max(12, Math.round(width * .016));
  const x = Math.max(0, Math.floor(Math.min(...xs) * width) - padding);
  const y = Math.max(0, Math.floor(Math.min(...ys) * height) - padding);
  const right = Math.min(width, Math.ceil(Math.max(...xs) * width) + padding);
  const bottom = Math.min(height, Math.ceil(Math.max(...ys) * height) + padding);

  const probe = new Uint8Array(4);
  function frame(seconds: number, draw = true) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error('Invalid capture time');
    if (gl.isContextLost()) throw new Error('WebGL context lost');
    if (pose) pose(seconds);
    else rotor.rotation.x = seconds * .38;
    if (!draw) return { seconds, rotationX: rotor.rotation.x, sheet: getSheet?.(), drive: getDrive?.(), flour: getFlour?.() };
    renderer.render(scene, camera);
    const colors = new Set<string>();
    let energy = 0;
    for (let row = 1; row <= 8; row++) {
      for (let column = 1; column <= 10; column++) {
        gl.readPixels(Math.floor(canvas.width * column / 11),
          Math.floor(canvas.height * row / 9), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probe);
        colors.add(probe.slice(0, 3).join(','));
        energy += probe[0] + probe[1] + probe[2];
      }
    }
    const error = gl.getError();
    const { calls, triangles } = renderer.info.render;
    return { seconds, rotationX: rotor.rotation.x, colors: colors.size, energy, calls, triangles, error, reaction: getReaction?.(), sheet: getSheet?.(), drive: getDrive?.(), flour: getFlour?.() };
  }

  Object.assign(window, {
    __NOODLE_REVIEW__: {
      frame,
      resources: () => ({ ...renderer.info.memory }),
      crank: getCrank,
      stock: getStock,
      packing: getPacking,
      noodleTouch: getNoodleTouch,
      info: () => ({
        commit: import.meta.env.VITE_REVIEW_SHA,
        webgl2: gl instanceof WebGL2RenderingContext && !gl.isContextLost(),
        version: gl.getParameter(gl.VERSION),
        shadingLanguage: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
        vendor: gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
        renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
        viewport: { width, height },
        drawingBuffer: { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight },
        pixelRatio: renderer.getPixelRatio(),
        transmissionResolutionScale: renderer.transmissionResolutionScale,
        preset: getPreset(),
        ...setup,
        sheet: getSheet?.(),
        material: { ior: resin.ior, roughness: resin.roughness, thickness: resin.thickness, transmission: resin.transmission },
        detail: { x, y, width: right - x, height: bottom - y },
        seed: doughSeed,
      }),
    },
  });
}
