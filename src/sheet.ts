import { entryY, feedRate, leadingEdge, splitY, travelAtHeight } from './deformation';
import { makeReaction } from './reaction';
import { type NoodleFinish, type Pitch } from './pitch';
import { makeOutline, type OutlineMode } from './sheet-outline';
import type { MachineModel } from './machine-settings';
import { gripY, makeNoodleMotion, type NoodleSettings } from './noodle-motion';

const approachStart = .75;
const drivenStart = 1.8;

export type Coast = 'short' | 'medium' | 'long';
export function parseCoast(value: string | null): Coast {
  return value === 'short' || value === 'long' ? value : 'medium';
}
const coastDurations: Record<Coast, number> = { short: 1.1, medium: 2.25, long: 3.6 };
export const coastTime = (coast: Coast, machine?: MachineModel) => coastDurations[coast] * (machine === 'c' ? 1.65 : 1);

export type SheetPhase = 'idle' | 'approach' | 'bite' | 'cutting' | 'tail' | 'release' | 'contact' | 'settled';

export function makeSheet(exaggerated: boolean, settings: NoodleSettings, pitch: Pitch, finish: NoodleFinish, mode: OutlineMode = 'rectangle', machine?: MachineModel, coast: Coast = 'medium') {
  const length = settings.length;
  const outline = makeOutline(mode, length, pitch);
  const timelineLength = (machine ? 8 : 5.2) + Math.max(0, length - .79) / .40;
  const drive = machine ? { recovery: machine === 'c' ? 2.35 : 10.5, stopAtTravel: travelAtHeight(gripY) + length + .026 } : undefined;
  const response = makeReaction('c', {
    length, duration: timelineLength,
    driveResponse: machine === 'c' ? .65 : exaggerated ? 5.2 : 3.0,
    displacement: exaggerated ? 3 : 1, pitch, outline, drive,
    compliance: machine === 'b' ? 1.75 : machine ? 0 : 1,
  });
  function timeAtTravel(target: number) {
    let from = 0, to = timelineLength;
    for (let i = 0; i < 30; i++) {
      const middle = (from + to) / 2;
      if (response(middle).travel < target) from = middle;
      else to = middle;
    }
    return to;
  }
  const laneEvents = outline.lanes.map(({ front, back }) => ({
    firstCut: drivenStart + timeAtTravel(travelAtHeight(splitY) + front),
    lastCut: drivenStart + timeAtTravel(travelAtHeight(splitY) + back),
    releaseAt: drivenStart + timeAtTravel(travelAtHeight(gripY) + back),
    materialLength: back - front,
  }));
  const releases = laneEvents.map(event => event.releaseAt);
  const absoluteRelease = Math.max(...releases);
  const releaseAt = absoluteRelease - drivenStart;
  const free = response(releaseAt);
  const coastDuration = coastTime(coast, machine);
  const driveStopAt = absoluteRelease + coastDuration;
  const detached = laneEvents.map(event => response(event.releaseAt - drivenStart));
  const motion = makeNoodleMotion(time => {
    const coupling = response(Math.max(0, time - drivenStart));
    return outline.lanes.map(({ front }, lane) => {
      const sample = time >= releases[lane] ? detached[lane] : coupling;
      return { travel: sample.travel, opening: sample.opening, lead: leadingEdge(sample.travel - front) };
    });
  }, releases, settings, pitch, finish);

  return (seconds: number) => {
    const clock = Math.max(0, seconds);
    const cuttingTime = Math.max(0, clock - drivenStart);
    const coupling = response(cuttingTime);
    const supported = clock < absoluteRelease;
    const coastProgress = clock >= driveStopAt ? 1 : Math.max(0, (clock - absoluteRelease) / coastDuration);
    // Match the speed at release and integrate a quadratic drag envelope to rest.
    const coastTravel = feedRate * free.speed * coastDuration *
      coastProgress * (1 - coastProgress + coastProgress * coastProgress / 3);
    const rotorTravel = Math.min(clock, drivenStart) * feedRate + (supported ? coupling.travel : free.travel + coastTravel);
    const speed = supported ? coupling.speed : free.speed * (1 - coastProgress) ** 2;
    const entered = clock > approachStart;
    const motionFrame = motion.at(clock);
    const approach = Math.max(0, Math.min(1, (clock - approachStart) / (drivenStart - approachStart)));
    const progress = approach + .89 * approach ** 2 * (1 - approach);
    const travel = clock < drivenStart ? travelAtHeight(entryY + (leadingEdge(0) - entryY) * progress)
      : supported ? coupling.travel : free.travel;
    const lead = leadingEdge(travel);
    const tail = leadingEdge(travel - length);
    const laneTravels = detached.map((state, lane) => clock >= releases[lane] ? state.travel : travel);
    const phase: SheetPhase = !entered ? 'idle' : motion.settleAt > 0 && clock >= motion.settleAt ? 'settled'
      : !supported ? clock >= motion.firstContact ? 'contact' : 'release'
      : tail <= splitY ? 'tail' : lead <= splitY ? 'cutting' : coupling.squeeze > 0 ? 'bite' : 'approach';
    return {
      ...coupling, seconds: clock, rotorTravel, speed, driveStopAt, travel, lead, tail, visible: entered, phase, supported,
      motion: motionFrame.pose, motionSpeed: motionFrame.speed, grounded: motionFrame.grounded,
      contacts: motionFrame.contacts, stretch: motionFrame.stretch,
      stockOpening: supported ? coupling.opening : free.opening,
      laneTravels, laneEvents,
      releaseAt: absoluteRelease, contactAt: motion.firstContact, settleAt: motion.settleAt, motionEnd: motion.endAt,
    };
  };
}

export type SheetSample = ReturnType<ReturnType<typeof makeSheet>>;

export type SheetPose = Pick<SheetSample, 'seconds' | 'lead' | 'tail' | 'travel' | 'rotorTravel' |
  'opening' | 'stockOpening' | 'bearing' | 'squeeze' | 'shear' | 'torque' | 'visible' | 'phase' |
  'supported' | 'motion' | 'motionSpeed' | 'stretch' | 'grounded' | 'contacts' | 'laneTravels' | 'speed'> & { intake?: number; capture?: number };
