import { cutPosition } from './cutter-profile';
import type { Pitch } from './pitch';
import type { MaterialBounds, SheetOutline } from './sheet-outline';

type Section = { center: number; widthScale: number };
type Point = { x: number; material: number };
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// Project the strip onto the roller axis in material coordinates. Each section
// retains its X position unless its edge would run off the working surface.
export function captureFeedCut(source: SheetOutline, sourcePitch: Pitch, sections: readonly Section[]) {
  const left = cutPosition(0, sourcePitch);
  const right = cutPosition(sourcePitch.rollerLanes, sourcePitch);
  const spacing = (right - left) / sourcePitch.rollerLanes;
  const sourceLeft = cutPosition(sourcePitch.firstLane, sourcePitch);
  const sourceRight = sourceLeft + source.width;
  const projectedSections = sections.map(({ center, widthScale }) => {
    const low = left - sourceLeft * widthScale;
    const high = right - sourceRight * widthScale;
    return { center, widthScale, correction: clamp(center, low, high) - center };
  });

  function xAt(material: number, x: number) {
    const sample = clamp(material / source.length, 0, 1) * (projectedSections.length - 1);
    const index = Math.min(Math.floor(sample), projectedSections.length - 2);
    const a = projectedSections[index], b = projectedSections[index + 1];
    const t = sample - index;
    const from = a.center + a.correction + a.widthScale * x;
    const to = b.center + b.correction + b.widthScale * x;
    return from + (to - from) * t;
  }

  const nose: Point[] = [], tail: Point[] = [];
  for (let i = 0; i <= 64; i++) {
    const x = sourceLeft + source.width * i / 64;
    const { front, back } = source.bounds(x);
    nose.push({ x: xAt(front, x), material: front });
    tail.push({ x: xAt(back, x), material: back });
  }
  function side(x: number) {
    const { front, back } = source.bounds(x);
    return projectedSections.slice(1, -1)
      .map((_, index) => source.length * (index + 1) / (projectedSections.length - 1))
      .filter(material => material > front && material < back)
      .map(material => ({ x: xAt(material, x), material }));
  }
  const polygon = [...nose, ...side(sourceRight), ...tail.reverse(), ...side(sourceLeft).reverse()];
  const minX = Math.min(...polygon.map(p => p.x)), maxX = Math.max(...polygon.map(p => p.x));
  const cache = new Map<number, MaterialBounds>();

  function intersections(value: number, input: keyof Point, output: keyof Point) {
    const hits: number[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      if (value < Math.min(a[input], b[input]) - 1e-8 || value > Math.max(a[input], b[input]) + 1e-8) continue;
      const span = b[input] - a[input];
      if (Math.abs(span) < 1e-8) hits.push(a[output], b[output]);
      else hits.push(a[output] + (b[output] - a[output]) * clamp((value - a[input]) / span, 0, 1));
    }
    return hits;
  }

  // The envelope over the whole sheet selects grooves. Only the transverse
  // slice currently passing the cutter determines how much each groove cuts.
  function sliceAt(material: number) {
    const hits = intersections(material, 'material', 'x');
    return { from: Math.min(...hits), to: Math.max(...hits) };
  }

  function bounds(x: number) {
    if (x < minX - 1e-8 || x > maxX + 1e-8) return { front: Infinity, back: -Infinity };
    const stored = cache.get(x);
    if (stored) return stored;
    const hits = intersections(x, 'x', 'material');
    const result = { front: Math.min(...hits), back: Math.max(...hits) };
    cache.set(x, result);
    return result;
  }

  const firstLane = clamp(Math.floor((minX - left + 1e-8) / spacing), 0, sourcePitch.rollerLanes - 1);
  const lastLane = clamp(Math.ceil((maxX - left - 1e-8) / spacing), firstLane + 1, sourcePitch.rollerLanes);
  const pitch = { ...sourcePitch, firstLane, noodleLanes: lastLane - firstLane };
  const lanes = Array.from({ length: pitch.noodleLanes }, (_, index) => {
    const lane = firstLane + index;
    const from = Math.max(minX, cutPosition(lane, pitch)), to = Math.min(maxX, cutPosition(lane + 1, pitch));
    const hits = [...intersections(from, 'x', 'material'), ...intersections(to, 'x', 'material'),
      ...polygon.filter(p => p.x > from && p.x < to).map(p => p.material)];
    return { from, to, x: (from + to) * .5, width: to - from,
      front: Math.min(...hits), back: Math.max(...hits) };
  });
  function sectionAt(lane: number, { from, to }: ReturnType<typeof sliceAt>) {
    const groove = lanes[lane];
    const start = clamp(from, groove.from, groove.to);
    return { from: start, to: clamp(to, start, groove.to) };
  }

  let widths: { spacing: number; maxWidth: number; minFull: number; full: number; maxCoverageError: number } | undefined;
  function reviewWidths() {
    if (widths) return widths;
    let maxWidth = 0, minFull = Infinity, full = 0, maxCoverageError = 0;
    for (let i = 1; i < 64; i++) {
      const slice = sliceAt(source.length * i / 64);
      if (slice.to <= slice.from) continue;
      let covered = 0;
      for (let lane = 0; lane < lanes.length; lane++) {
        const section = sectionAt(lane, slice);
        const width = section.to - section.from;
        covered += width;
        maxWidth = Math.max(maxWidth, width);
        if (slice.from <= lanes[lane].from && slice.to >= lanes[lane].to &&
            lanes[lane].width >= spacing - 1e-8) {
          minFull = Math.min(minFull, width);
          full++;
        }
      }
      maxCoverageError = Math.max(maxCoverageError, Math.abs(covered - (slice.to - slice.from)));
    }
    return widths = { spacing, maxWidth, minFull, full, maxCoverageError };
  }

  const outline: SheetOutline = { ...source, width: maxX - minX, bounds, lanes };
  return { source, sourcePitch, pitch, outline, lanes, xAt, sliceAt, sectionAt, reviewWidths, minX, maxX,
    edgeCorrection: Math.max(...projectedSections.map(section => Math.abs(section.correction))) };
}

export type CapturedCut = ReturnType<typeof captureFeedCut>;
