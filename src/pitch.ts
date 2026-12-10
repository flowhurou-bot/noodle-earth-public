export type CutPitch = '100' | '67' | '50';
export type NoodleFinish = 'original' | 'refined';

export const cutPitches = {
  '100': { id: '100', scale: 1, rollerLanes: 24, noodleLanes: 12, firstLane: 6 },
  '67': { id: '67', scale: 2 / 3, rollerLanes: 36, noodleLanes: 18, firstLane: 9 },
  '50': { id: '50', scale: .5, rollerLanes: 48, noodleLanes: 24, firstLane: 12 },
} as const;

export type Pitch = { id: CutPitch; scale: number; rollerLanes: number; noodleLanes: number; firstLane: number };
export const baselinePitch = cutPitches['100'];

export function parsePitch(value: string | null) {
  return value === '50' || value === '100' ? cutPitches[value] : cutPitches['67'];
}
