import { cutPosition, rollerClearance } from './cutter-profile';
import { doughAt, feedRate, leadingEdge, splitY, stockDepth } from './deformation';
import { groovePitch } from './scene';
import { baselinePitch, type Pitch } from './pitch';
import { type SheetOutline } from './sheet-outline';

export type ReactionMode = 'a' | 'b' | 'c';
export const reactionDuration = 3.4;
const step = 1 / 240;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
export const parseReaction = (value: string | null): ReactionMode => value === 'b' || value === 'c' ? value : 'a';

const contactTop = .184;
const contactBottom = -.115;
const slices = 32;
const sliceHeight = (contactTop - contactBottom) / slices;

function loads(lead: number, tail: number, opening: number, pitch: Pitch, laneSpans?: [number, number, number?][]) {
  const boundary = cutPosition(pitch.rollerLanes / 2, pitch);
  const center = boundary + groovePitch * pitch.scale / 2;
  const width = laneSpans?.reduce((sum, span) => sum + (span[2] ?? 1), 0) ?? 1;
  let squeeze = 0, shear = 0;
  for (let slice = 0; slice < slices; slice++) {
    const from = contactBottom + slice * sliceHeight;
    const to = from + sliceHeight;
    const occupation = (front: number, back: number) => clamp((Math.min(back, to) - Math.max(front, from)) / sliceHeight);
    const occupied = laneSpans ? laneSpans.reduce((sum, [front, back, weight]) => sum + (weight ?? 1) * occupation(front, back), 0) / width
      : occupation(lead, tail);
    if (occupied === 0) continue;
    const y = (from + to) / 2;
    const gap = rollerClearance(center, y, opening, pitch).gap;
    const strain = clamp((stockDepth - gap) / stockDepth);
    squeeze += occupied * strain ** 1.4 / slices;
    if (y >= splitY && y < .045) {
      const web = doughAt(boundary, y, -1, 0, opening, pitch).thickness;
      shear += occupied * strain * (1 - clamp(web / stockDepth)) / slices;
    }
  }
  return { squeeze, shear, torque: squeeze * .65 + shear * 1.1 };
}

export function spring(position: number, velocity: number, target: number, rate: number, damping: number, dt = step) {
  const next = velocity + dt * ((target - position) * rate ** 2 - 2 * damping * rate * velocity);
  return [position + next * dt, next] as const;
}

export function nipLoad(travel: number, opening: number, pitch: Pitch, outline: SheetOutline) {
  const spans = outline.mode !== 'rectangle' || outline.lanes[0]?.width !== undefined
    ? outline.lanes.map(({ front, back, width }): [number, number, number?] =>
      [leadingEdge(travel - front), leadingEdge(travel - back), width]) : undefined;
  return loads(leadingEdge(travel), leadingEdge(travel - outline.length), opening, pitch, spans);
}

export function makeReaction(mode: ReactionMode, {
  length = .43, duration = reactionDuration, driveResponse = 1.35, displacement = 1, pitch = baselinePitch as Pitch, outline, drive, compliance = 1,
}: { length?: number; duration?: number; driveResponse?: number; displacement?: number; pitch?: Pitch; outline?: SheetOutline; drive?: { recovery: number; stopAtTravel: number }; compliance?: number } = {}) {
  let travel = 0, speed = 1;
  let opening = 0, openingVelocity = 0;
  let bearing = 0, bearingVelocity = 0;
  const samples = Array.from({ length: Math.ceil(duration / step) + 1 }, (_, tick) => {
    const seconds = tick * step;
    const lead = leadingEdge(travel);
    const tail = leadingEdge(travel - length);
    const laneSpans = outline && outline.mode !== 'rectangle'
      ? outline.lanes.map(({ front, back }): [number, number] => [leadingEdge(travel - front), leadingEdge(travel - back)]) : undefined;
    const load = loads(lead, tail, opening * displacement, pitch, laneSpans);
    const sample = { seconds, travel, lead, tail, opening, bearing, speed, ...load };
    if (mode !== 'a' && compliance > 0) {
      [opening, openingVelocity] = spring(opening, openingVelocity, .0060 * load.squeeze * compliance, 57, .84);
      [bearing, bearingVelocity] = spring(bearing, bearingVelocity, .00165 * load.squeeze * compliance, 81, .64);
    }
    if (mode === 'c') {
      const unwind = drive ? clamp((travel - drive.stopAtTravel) / .045) : 0;
      const target = 1 - unwind * unwind * (3 - 2 * unwind);
      speed = Math.max(0, speed + step * ((drive?.recovery ?? 11) * (target - speed) - driveResponse * load.torque));
      if (drive && target === 0 && speed < .002) speed = 0;
    }
    travel = mode === 'c' ? travel + step * feedRate * speed : (tick + 1) * step * feedRate;
    return sample;
  });
  return (seconds: number) => {
    const index = Math.max(0, Math.min(seconds / step, samples.length - 1));
    const i = Math.min(Math.floor(index), samples.length - 2);
    const a = samples[i], b = samples[i + 1], blend = index - i;
    const mix = (from: number, to: number) => from + (to - from) * blend;
    const travel = mix(a.travel, b.travel);
    return {
      seconds, travel, lead: leadingEdge(travel), tail: leadingEdge(travel - length),
      opening: mix(a.opening, b.opening), bearing: mix(a.bearing, b.bearing),
      speed: mix(a.speed, b.speed), squeeze: mix(a.squeeze, b.squeeze),
      shear: mix(a.shear, b.shear), torque: mix(a.torque, b.torque),
    };
  };
}

export type ReactionSample = ReturnType<ReturnType<typeof makeReaction>>;
