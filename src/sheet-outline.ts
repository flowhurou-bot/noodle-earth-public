import { groovePitch } from './scene';
import { cutPosition } from './cutter-profile';
import { type Pitch } from './pitch';

export type OutlineMode = 'rectangle' | 'rounded' | 'hand';
export type MaterialBounds = { front: number; back: number };
export type SheetOutline = {
  mode: OutlineMode;
  length: number;
  width: number;
  lanes: (MaterialBounds & { x?: number; width?: number })[];
  bounds: (x: number) => MaterialBounds;
  looseEdge: (x: number, along: number, y: number) => { x: number; depth: number };
};
export const baseSheetLength = .79;
export const defaultSheetLength = 1.185;
export const sheetHalfWidth = groovePitch * 6;

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (v: number) => { const t = clamp(v); return t * t * (3 - 2 * t); };

export function parseOutline(value: string | null, original: boolean): OutlineMode {
  if (value === 'rectangle' || value === 'rounded' || value === 'hand') return value;
  return original ? 'rectangle' : 'hand';
}

export function makeOutline(mode: OutlineMode, length: number, pitch: Pitch): SheetOutline {
  const halfWidth = groovePitch * pitch.scale * pitch.noodleLanes / 2;
  const center = cutPosition(pitch.firstLane, pitch) + halfWidth;
  function bounds(x: number): MaterialBounds {
    if (mode === 'rectangle') return { front: 0, back: length };
    const u = clamp((x - center) / halfWidth, -1, 1);
    const hand = mode === 'hand';
    const curvedEnd = (center: number, bias: number) => {
      const distance = clamp(u < center ? (center - u) / (1 + center) : (u - center) / (1 - center));
      return (1 - Math.sqrt(1 - distance * distance)) * (1 + bias * u);
    };
    const cap = Math.min(.43, length * .32);
    const front = cap * curvedEnd(hand ? .095 : 0, hand ? -.09 : 0);
    const back = length - cap * .89 * curvedEnd(hand ? -.12 : 0, hand ? .12 : 0);
    return { front, back };
  }
  const lanes = Array.from({ length: pitch.noodleLanes }, (_, lane) =>
    bounds(cutPosition(pitch.firstLane + lane, pitch) + .5 * groovePitch * pitch.scale));

  function looseEdge(x: number, along: number, y: number) {
    if (mode === 'rectangle') return { x, depth: 1 };
    const slack = smooth((y - .23) / .44);
    const u = clamp((x - center) / halfWidth, -1, 1);
    const across = Math.abs(u);
    const v = clamp(along / length);
    const edge = smooth((across - .77) / .23);
    const corner = Math.min(smooth(v / .13), smooth((1 - v) / .13));
    const hand = mode === 'hand';
    const uneven = hand ? .018 * Math.sin(5.3 * v + .45) - .013 * Math.sin(11.2 * v - .3 + u * .7) : 0;
    return {
      x: x + slack * (u * halfWidth * uneven + (hand ? .014 * Math.sin(v * 4.6 - .28) : 0)),
      depth: 1 - slack * ((.057 + (hand ? .035 * Math.sin(v * 7.2 + u) : 0)) * edge + .105 * (1 - corner)),
    };
  }
  return { mode, length, width: halfWidth * 2, lanes, bounds, looseEdge };
}

