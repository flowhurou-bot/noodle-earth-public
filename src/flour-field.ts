import { cutPosition, workingWidth } from './cutter-profile';
import { travelAtHeight } from './deformation';
import type { Pitch } from './pitch';
import { groovePitch } from './scene';
import type { SheetOutline } from './sheet-outline';

export type FlourLevel = 'a' | 'b' | 'c' | 'history';
export const flourSize = { x: 80, angle: 96 };
export const flourClock = 24;
export const parseFlour = (value: string | null): FlourLevel => value === 'a' || value === 'b' || value === 'c' ? value : 'history';

type Feed = (seconds: number) => { rotorTravel: number; travel: number; squeeze: number };
export const flourTurn = Math.PI * 2;
export const flourRadius = .460;
const noise = (u: number) => {
  const seed = Math.imul(u ^ 41759, 2654435761) >>> 0;
  return ((seed ^ (seed >>> 19)) >>> 0) / 4294967295;
};
const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function makeFlourField(level: FlourLevel, pitch: Pitch, outline: SheetOutline, offset = 0, carry?: Uint8Array) {
  const { x: width, angle: height } = flourSize;
  const rollWidth = workingWidth(pitch);
  const degrees = (row: number) => (row + .5) * flourTurn / height;
  let left = cutPosition(pitch.firstLane, pitch), right = cutPosition(pitch.firstLane + pitch.noodleLanes, pitch);
  const columns = Array.from({ length: width }, (_, i) => {
    const x = ((i + .5) / width - .5) * rollWidth;
    const u = x / rollWidth;
    const flank = (x + rollWidth / 2) / (groovePitch * pitch.scale);
    const seam = Math.min(flank % 1, 1 - flank % 1);
    const grooved = Math.floor(flank) % 2 === 1;
    const recess = Math.max(grooved ? .76 : 0, 1 - Math.min(1, seam * 13));
    return { x, u, worn: level === 'history' ? recess : 1 - Math.min(1, seam * 13), bounds: outline.bounds(x) };
  });
  const density = new Float32Array(width * height);
  if (level !== 'a') density.forEach((_, i) => {
    if (carry) { density[i] = carry[i] / 255; return; }
    if (level === 'history') return;
    const column = columns[i % width];
    if (column.x < left - .035 || column.x > right + .035) return;
    const angle = degrees(Math.floor(i / width));
    const broad = clamp(.50 + .31 * Math.cos(3 * angle + 9 * column.u) + .24 * Math.sin(5 * angle - 19 * column.u));
    const uneven = .55 + noise(i + 33) * .45;
    density[i] = (level === 'c' ? .30 : .085) * broad * uneven * (1 + .35 * column.worn);
  });
  const bytes = () => Uint8Array.from(density, value => Math.round(clamp(value) * 255));
  // Bins remain in tool coordinates and return to the nip on the next turn.
  const strength = level === 'history' ? .51 : level === 'c' ? 2.15 : 1.55;
  let previousAngle = -offset / flourRadius;
  function advance(shot: ReturnType<Feed>, contactSeconds: number) {
    if (level === 'a') return;
    const angle = -(shot.rotorTravel + offset) / flourRadius;
    if (level === 'history') {
      const rotation = Math.abs(angle - previousAngle);
      if (rotation > 0) for (let i = 0; i < density.length; i++) {
        const { worn } = columns[i % width];
        density[i] *= 1 - rotation * (.009 - .007 * worn);
      }
      previousAngle = angle;
    }
    if (contactSeconds > 0 && shot.squeeze > .0005) for (let row = 0; row < height; row++) {
      const theta = degrees(row) + angle;
      if (Math.cos(theta) > -.88) continue;
      const y = -flourRadius * Math.sin(theta);
      const pressure = clamp((.16 - y) / .115) * clamp((y + .105) / .075);
      if (pressure === 0) continue;
      const material = shot.travel - travelAtHeight(y);
      for (let col = 0; col < width; col++) {
        const { x, bounds, worn } = columns[col];
        if (x < left || x > right || material < bounds.front || material > bounds.back) continue;
        const i = row * width + col;
        const grain = .38 + .62 * noise(i + 417);
        const incoming = pressure * (.58 + worn * .28) * grain;
        const wipe = .23 + (1 - worn) * .46;
        density[i] += (incoming * (1 - density[i]) - density[i] * wipe) * strength * contactSeconds;
      }
    }
  }
  return {
    bytes, advance,
    setContact(activePitch: Pitch, activeOutline: SheetOutline) {
      left = cutPosition(activePitch.firstLane, activePitch);
      right = cutPosition(activePitch.firstLane + activePitch.noodleLanes, activePitch);
      for (const column of columns) column.bounds = activeOutline.bounds(column.x);
    },
  };
}

export function flourTimeline(level: FlourLevel, pitch: Pitch, outline: SheetOutline, feed: Feed, offset = 0, carry?: Uint8Array, finalOnly = false, end = 11) {
  const field = makeFlourField(level, pitch, outline, offset, carry);
  const frames = [field.bytes()];
  if (level === 'a') return frames;
  const steps = Math.ceil(end * flourClock);
  for (let step = 1; step <= steps; step++) {
    field.advance(feed(Math.min(end, step / flourClock)), 1 / flourClock);
    if (!finalOnly || step === steps) frames.push(field.bytes());
  }
  return frames;
}

export function flourHistory(pitch: Pitch, outline: SheetOutline, feed: Feed, passes: number, passEnd: number) {
  let density = new Uint8Array(flourSize.x * flourSize.angle);
  let offset = 0;
  const travel = feed(passEnd).rotorTravel;
  for (let i = 0; i < passes; i++) {
    const frames = flourTimeline('history', pitch, outline, feed, offset, density, true, passEnd);
    density = frames[frames.length - 1];
    offset += travel;
  }
  return { density, offset };
}

export type CleaningMode = 'brush' | 'turn' | 'tap' | 'sweep';
export const sweepStart = .16, sweepEnd = 4.66;

export function cleanFlour(density: Float32Array, pitch: Pitch, rotation: number, mode: CleaningMode,
  seconds: number, step: number, detach: (x: number, theta: number, radius: number, amount: number) => void) {
  const { x: width, angle: height } = flourSize;
  const rollWidth = workingWidth(pitch);
  const tip = brushX(pitch, mode, seconds);
  const impact = mode === 'tap' && seconds >= .26 && seconds < .35;
  if (mode === 'tap' && !impact) return;
  const angleTarget = -.51;
  for (let row = 0; row < height; row++) {
    const theta = (row + .5) * flourTurn / height + rotation;
    const contact = mode === 'tap' ? 1 : clamp((Math.cos(theta - angleTarget) - .97) / .026);
    if (!contact) continue;
    for (let col = 0; col < width; col++) {
      const x = ((col + .5) / width - .5) * rollWidth;
      const reach = mode === 'brush' || mode === 'sweep' ? clamp((.31 - Math.abs(x - tip)) / .12) : 1;
      if (!reach) continue;
      const i = row * width + col;
      const lane = (x + rollWidth / 2) / (groovePitch * pitch.scale);
      const recessed = Math.floor(lane) % 2 === 1;
      const rate = mode === 'tap' ? (recessed ? 1.8 : 5.3) : (recessed ? 12 : 23);
      // The automatic pass lifts a finite layer with each contact, including
      // the last grains in a recess. Repeated contacts can therefore clear a bin.
      const amount = mode === 'sweep' ? Math.min(density[i], step * contact * reach * (recessed ? 69 : 87))
        : density[i] * (1 - Math.exp(-step * contact * reach * rate));
      density[i] -= amount;
      if (amount > .0001) detach(x, theta, recessed ? .428 : flourRadius, amount);
    }
  }
}

export function brushX(pitch: Pitch, mode: CleaningMode, seconds: number) {
  if (mode === 'sweep') {
    const progress = clamp((seconds - .81) / 3.20);
    return (progress - .5) * (workingWidth(pitch) - .34);
  }
  const progress = clamp((seconds - .14) / (mode === 'turn' ? 2.7 : .9));
  return (progress - .5) * (workingWidth(pitch) + .19);
}
