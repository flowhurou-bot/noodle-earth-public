import * as THREE from 'three';
import type { DriveMode } from './interactive-sheet';

type Point = { x: number; y: number };
type Handle = { crankWorld: (offset?: number, axial?: number) => THREE.Vector3; crankPivot: () => THREE.Vector3 };

export function bindCrankInput(canvas: HTMLCanvasElement, camera: THREE.Camera, handle: Handle, controls: {
  mode: () => DriveMode | undefined;
  enabled: () => boolean;
  turn: (radians: number) => void;
  press: (value: boolean) => void;
  release: () => void;
  trim: (delta: number) => void;
}) {
  let pointer: number | undefined;
  let lastX = 0, lastAngle = 0;
  const raycaster = new THREE.Raycaster();
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
  function screen(point: THREE.Vector3) {
    const rect = canvas.getBoundingClientRect();
    const ndc = point.project(camera);
    return { x: rect.left + (ndc.x + 1) * rect.width / 2, y: rect.top + (1 - ndc.y) * rect.height / 2 };
  }
  function hit(point: Point, touch: boolean) {
    const a = screen(handle.crankWorld(0, -.21)), b = screen(handle.crankWorld(0, .21));
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / Math.max(1, dx * dx + dy * dy), 0, 1);
    return Math.hypot(point.x - a.x - dx * t, point.y - a.y - dy * t) <= (touch ? 31 : 21);
  }
  function angle(point: Point) {
    const rect = canvas.getBoundingClientRect();
    const center = handle.crankPivot();
    raycaster.setFromCamera(new THREE.Vector2(2 * (point.x - rect.left) / rect.width - 1,
      1 - 2 * (point.y - rect.top) / rect.height), camera);
    const { origin, direction } = raycaster.ray;
    if (Math.abs(direction.x) < .12) {
      const pivot = screen(center);
      return Math.atan2(pivot.x - point.x, pivot.y - point.y);
    }
    const t = (center.x - origin.x) / direction.x;
    return Math.atan2(origin.z + direction.z * t - center.z, origin.y + direction.y * t - center.y);
  }
  function pointOf(event: PointerEvent) { return { x: event.clientX, y: event.clientY }; }
  function end(event?: PointerEvent) {
    if (event && event.pointerId !== pointer) return;
    const before = pointer;
    pointer = undefined;
    if (before !== undefined && canvas.hasPointerCapture(before)) canvas.releasePointerCapture(before);
    canvas.classList.remove('crank-grabbed');
    controls.release();
  }
  canvas.addEventListener('pointerdown', event => {
    const mode = controls.mode();
    if (!mode || !controls.enabled() || pointer !== undefined || event.button !== 0 || !event.isPrimary) return;
    const point = pointOf(event);
    if (mode !== 'b' && !hit(point, event.pointerType === 'touch')) return;
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    canvas.classList.add('crank-grabbed');
    lastX = point.x;
    lastAngle = angle(point);
    if (mode === 'c') controls.press(true);
    event.preventDefault();
  });
  canvas.addEventListener('pointermove', event => {
    const mode = controls.mode();
    const point = pointOf(event);
    if (pointer !== event.pointerId) {
      canvas.classList.toggle('crank-reachable', !!mode && controls.enabled() && (mode === 'b' || hit(point, false)));
      return;
    }
    if (!controls.enabled()) { end(event); return; }
    const next = angle(point);
    const delta = -Math.atan2(Math.sin(next - lastAngle), Math.cos(next - lastAngle));
    if (mode === 'a') controls.turn(clamp(delta, -.42, .42));
    if (mode === 'b') controls.turn(clamp((point.x - lastX) / 37, -.50, .50));
    if (mode === 'd') controls.trim(clamp(delta, -.45, .45) * .34);
    lastAngle = next;
    lastX = point.x;
  });
  canvas.addEventListener('contextmenu', event => { if (pointer !== undefined) event.preventDefault(); });
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', end);
  window.addEventListener('blur', () => end());
  return {
    release: () => end(),
    orbit: (offset = 0) => screen(handle.crankWorld(offset)),
  };
}
