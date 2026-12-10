import type { Pitch } from './pitch';

export type MachineModel = 'a' | 'b' | 'c';
export type MachineWidth = '60' | '70' | '80';
export type MachineView = 'front' | 'three-quarter' | 'drive' | 'cut' | 'inlet';

const widths = {
  '60': { rollerLanes: 22, noodleLanes: 11, firstLane: 5 },
  '70': { rollerLanes: 26, noodleLanes: 13, firstLane: 6 },
  '80': { rollerLanes: 28, noodleLanes: 14, firstLane: 7 },
} as const;

export const gearTeeth = { cutter: 30, anvil: 23 } as const;
export const machineBenchY = -2.27;

export function machineSettings(params: URLSearchParams) {
  const requested = params.get('machine'), width = params.get('width'), view = params.get('angle');
  const model: MachineModel = requested === 'b' || requested === 'c' ? requested : 'a';
  const size: MachineWidth = width === '60' || width === '80' ? width : '70';
  const camera: MachineView = view === 'front' || view === 'drive' || view === 'cut' || view === 'inlet' ? view : 'three-quarter';
  const pitch: Pitch = { id: '67', scale: 2 / 3, ...widths[size] };
  return { model, size, camera, pitch, stress: model === 'b' && params.get('stress') === '1' };
}

export type MachineSettings = ReturnType<typeof machineSettings>;
