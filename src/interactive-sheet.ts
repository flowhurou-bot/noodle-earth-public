import { feedRate, leadingEdge, splitY, travelAtHeight } from './deformation';
import { flourRadius, makeFlourField, type FlourLevel } from './flour-field';
import type { MachineModel } from './machine-settings';
import { gripY, makeNoodleSolver, noodleStep, type NoodlePose, type NoodleSettings } from './noodle-motion';
import type { NoodleFinish, Pitch } from './pitch';
import { nipLoad, spring } from './reaction';
import { coastTime, type Coast, type SheetPose } from './sheet';
import { intakeAmplitude, intakeStartY, intakeTouchY, type IntakeStrength } from './intake';
import type { SheetOutline } from './sheet-outline';
import type { CapturedCut } from './feed-cut';

export type DriveMode = 'a' | 'b' | 'c' | 'd';
export const parseDrive = (value: string | null): DriveMode | undefined => value === 'a' || value === 'b' || value === 'c' || value === 'd' ? value : undefined;
const dt = noodleStep;
const limit = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const noLoad = { squeeze: 0, shear: 0, torque: 0 };

export function makeInteractiveSheet(mode: DriveMode, machine: MachineModel, settings: NoodleSettings, outline: SheetOutline,
  pitch: Pitch, finish: NoodleFinish, coast: Coast, level: FlourLevel, angleOffset: number, carry?: Uint8Array) {
  let field = makeFlourField(level, pitch, outline, angleOffset, carry);
  let solver = makeNoodleSolver(settings, pitch, finish);
  const startTravel = travelAtHeight(intakeStartY);
  const touchTravel = travelAtHeight(intakeTouchY);
  const gripTravel = travelAtHeight(gripY);
  let activeOutline = outline, activePitch = pitch;
  let holdUntil = outline.lanes.map(lane => lane.back + gripTravel);
  let exit = Math.max(...holdUntil);
  let contactWidth = outline.lanes.length;
  let coastDuration = coastTime(coast, machine);
  let currentMode = mode;
  const inertia = machine === 'c' ? 1.32 : 1;
  let rotorTravel = 0, travel = startTravel, speed = 0, seconds = 0, remainder = 0;
  let opening = 0, bearing = 0, openingVelocity = 0, bearingVelocity = 0, stockOpening = 0;
  let impulse = 0, pressed = false, automatic = 1, gain = 1;
  let inserted = false, released = false, releasedAt = Infinity;
  let flourDirty = true;
  let load = noLoad;
  let contact = 0, pressure = 0;
  let intake: IntakeStrength = 'medium';
  let motion: ReturnType<typeof solver.step> | undefined;
  let lastMotion: typeof motion;
  let pose: NoodlePose | undefined;

  function step() {
    seconds += dt;
    const hold = currentMode === 'c';
    const command = currentMode === 'd' && inserted && !released ? automatic * feedRate : limit(impulse * 17, -.65, 1.26);
    impulse *= Math.exp(-dt * 13);
    const grip = currentMode === 'd' ? 8.6 : 18;
    const pull = hold ? (pressed ? 3.55 : 0) : limit((command - speed) * grip, 0, 6.5);
    const braking = !hold && command < 0 ? Math.min(speed * 14, -command * 11) : 0;
    const friction = 2 * Math.sqrt(feedRate * speed) / coastDuration + (hold ? 6.0 * speed ** 3 : 0);
    const cuttingDrag = hold ? Math.min(2.70, 6.1 * load.torque) + .20 * contact : load.torque * (currentMode === 'd' ? 2.8 : 3.25);
    const acceleration = (pull - braking - cuttingDrag) / inertia - friction;
    speed = limit(speed + acceleration * dt, 0, 1.3);
    if (speed < .001 && pull < .012) speed = 0;
    const moved = dt * speed;
    rotorTravel += moved;
    if (inserted && !released) {
      const approach = limit((touchTravel - travel) / (touchTravel - startTravel), 0, 1);
      const wrap = limit((travel - touchTravel) / .42, 0, 1);
      // The lead slides slightly on first contact, then matches the roller travel.
      const transfer = travel < touchTravel ? .72 + .72 * approach : .72 + .28 * wrap;
      travel = Math.min(exit, travel + moved * transfer);
    }
    load = inserted && travel < exit ? nipLoad(travel, opening * gain, activePitch, activeOutline) : noLoad;
    const widthInContact = activeOutline.lanes.reduce((width, lane) =>
      travel - lane.front >= touchTravel && travel - lane.back < touchTravel + .44
        ? width + (lane.width ?? 1) : width, 0) / contactWidth;
    contact = inserted && travel < exit ? widthInContact * limit((travel - touchTravel) / .20, 0, 1) : 0;
    const compression = inserted && travel < exit ? limit(load.squeeze * 2.4 + contact * .12, 0, 1) : 0;
    const target = compression * (speed > .012 ? 1 : .79);
    pressure += (target - pressure) * (1 - Math.exp(-dt * (target > pressure ? 18 : 6)));
    if (machine === 'b') {
      [opening, openingVelocity] = spring(opening, openingVelocity, .0105 * load.squeeze, 57, .84, dt);
      [bearing, bearingVelocity] = spring(bearing, bearingVelocity, .00289 * load.squeeze, 81, .64, dt);
    }
    if (inserted && !released) stockOpening = opening;
    if (inserted && !released && travel >= exit) {
      released = true;
      releasedAt = seconds;
    }
    if (moved > 0) {
      field.advance({ rotorTravel, travel, squeeze: load.squeeze }, moved / feedRate);
      flourDirty = true;
    }
    if (inserted && travel >= gripTravel && !solver.settleAt && seconds - releasedAt < 8) {
      motion = solver.step(seconds, activeOutline.lanes.map(({ front }, lane) => {
        const laneTravel = Math.min(travel, holdUntil[lane]);
        return { travel: laneTravel, lead: leadingEdge(laneTravel - front),
          opening: stockOpening * gain, attached: travel < holdUntil[lane] };
      }));
    }
  }

  const materialBusy = () => inserted && (!released || (!solver.settleAt && seconds - releasedAt < 8));
  const busy = () => materialBusy() || (inserted && speed > 0);

  return {
    setMode(value: DriveMode) { currentMode = value; },
    setIntake(value: IntakeStrength) { intake = value; },
    setCoast(value: Coast) { coastDuration = coastTime(value, machine); },
    setAuto(value: number) { automatic = value; },
    setGain(value: number) { gain = value; },
    turn(radians: number) { impulse = limit(impulse + radians * flourRadius, -.085, .092); },
    press(value: boolean) { pressed = value; },
    release() { impulse = 0; pressed = false; },
    insert(cut?: CapturedCut, continuous = false) {
      if (continuous ? materialBusy() : busy()) return;
      activeOutline = cut?.outline ?? outline;
      activePitch = cut?.pitch ?? pitch;
      holdUntil = activeOutline.lanes.map(lane => lane.back + gripTravel);
      exit = Math.max(...holdUntil);
      contactWidth = activeOutline.lanes.reduce((sum, lane) => sum + (lane.width ?? 1), 0);
      field.setContact(activePitch, activeOutline);
      inserted = true;
      released = false;
      releasedAt = Infinity;
      motion = undefined;
      travel = startTravel;
      contact = pressure = 0;
      load = noLoad;
      solver = makeNoodleSolver(settings, activePitch, finish, cut?.outline.lanes);
    },
    busy, materialBusy,
    advance(delta: number) {
      const wasReleased = released;
      remainder += delta;
      while (remainder >= dt - 1e-9) {
        step();
        remainder -= dt;
      }
      return !wasReleased && released;
    },
    read(): SheetPose {
      const supported = inserted && !released;
      const lead = leadingEdge(travel), tail = leadingEdge(travel - settings.length);
      if (motion !== lastMotion) {
        lastMotion = motion;
        pose = motion?.shade ? {
          points: motion.points, shade: motion.shade, lengths: motion.lengths,
          segments: solver.segments, twist: finish === 'refined' ? .54 : 1,
        } : undefined;
      }
      return {
        seconds, rotorTravel, travel, speed: speed / feedRate, lead, tail, opening, bearing, stockOpening,
        visible: inserted, supported, intake: pressure * intakeAmplitude[intake], capture: contact, ...load,
        phase: !inserted ? 'idle' : solver.settleAt ? 'settled' : released ? solver.firstContact < Infinity ? 'contact' : 'release'
          : tail <= splitY ? 'tail' : lead <= splitY ? 'cutting' : load.squeeze > 0 ? 'bite' : 'approach',
        motion: pose, motionSpeed: motion?.speed ?? 0, contacts: motion?.contacts ?? 0,
        grounded: motion?.grounded ?? 0, stretch: motion?.stretch ?? 0,
        laneTravels: activeOutline.lanes.map((_, lane) => Math.min(travel, holdUntil[lane])),
      };
    },
    readFlour() {
      if (!flourDirty) return undefined;
      flourDirty = false;
      return field.bytes();
    },
    replaceFlour(offset: number, density: Uint8Array) {
      field = makeFlourField(level, activePitch, activeOutline, offset + rotorTravel, density);
      flourDirty = false;
    },
  };
}
