import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { anvilZ, cutterZ, rollerInset, workingWidth } from './cutter-profile';
import { gearTeeth, machineBenchY, type MachineSettings } from './machine-settings';

const trayY = -1.96;

function bore(shape: THREE.Shape, z: number, y: number, radius: number) {
  const hole = new THREE.Path();
  hole.absarc(z, y, radius, 0, Math.PI * 2, true);
  shape.holes.push(hole);
}

// The section is drawn in the side plane. The extrusion runs along the shafts.
function sidePart(shape: THREE.Shape, thickness: number, bevel: number, material: THREE.Material) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness, steps: 1, curveSegments: 22,
    bevelEnabled: bevel > 0, bevelSegments: 3, bevelSize: bevel, bevelThickness: bevel,
  });
  geometry.translate(0, 0, -thickness / 2);
  geometry.rotateY(-Math.PI / 2);
  return new THREE.Mesh(geometry, material);
}

function casting(compliant: boolean) {
  const shape = new THREE.Shape();
  shape.moveTo(-.94, -1.92);
  shape.quadraticCurveTo(-.99, -1.91, -.96, -1.78);
  shape.bezierCurveTo(-.84, -1.49, -.66, -1.13, -.64, -.80);
  shape.bezierCurveTo(-.63, -.53, -.84, -.32, -.81, .01);
  shape.bezierCurveTo(-.79, .28, -.64, .47, -.39, .54);
  shape.quadraticCurveTo(-.04, .66, .49, .54);
  shape.bezierCurveTo(.71, .51, .84, .34, .83, .09);
  shape.bezierCurveTo(.83, -.17, .76, -.35, .66, -.55);
  shape.bezierCurveTo(.51, -.93, .75, -1.52, .99, -1.8);
  shape.quadraticCurveTo(1.06, -1.92, .96, -1.94);
  shape.lineTo(.59, -1.94);
  shape.bezierCurveTo(.46, -1.6, .34, -1.20, .26, -1.00);
  shape.quadraticCurveTo(.04, -.49, -.23, -.90);
  shape.bezierCurveTo(-.42, -1.17, -.49, -1.55, -.57, -1.94);
  shape.closePath();
  for (const z of [anvilZ, cutterZ]) bore(shape, z, 0, compliant ? .226 : .164);
  return shape;
}

function axle(parent: THREE.Group, x: number, y: number, z: number, radius: number, depth: number,
  material: THREE.Material, segments = 48) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, depth, segments), material);
  mesh.rotation.z = Math.PI / 2;
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function rounded(parent: THREE.Group, size: [number, number, number], position: [number, number, number],
  radius: number, material: THREE.Material) {
  const mesh = new THREE.Mesh(new RoundedBoxGeometry(...size, 3, radius), material);
  mesh.position.set(...position);
  parent.add(mesh);
  return mesh;
}

function ring(radius: number, cutout: number, depth: number, material: THREE.Material) {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, radius, 0, Math.PI * 2, false);
  bore(shape, 0, 0, cutout);
  return sidePart(shape, depth, .005, material);
}

function turnedHub(parent: THREE.Group, x: number, steps: [radius: number, offset: number][], material: THREE.Material) {
  const shape = steps.map(([radius, offset]) => new THREE.Vector2(radius, offset));
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(shape, 48), material);
  mesh.rotation.z = -Math.PI / 2;
  mesh.position.x = x;
  parent.add(mesh);
}

function spur(teeth: number, pitch: number, phase: number, material: THREE.Material) {
  const shape = new THREE.Shape();
  const sector = Math.PI * 2 / teeth;
  const module = 2 * pitch / teeth;
  const faces = [[-.5, -1.19], [-.35, -1.19], [-.266, -.55], [-.233, 0], [-.147, .81],
    [-.108, .90], [.108, .90], [.147, .81], [.233, 0], [.266, -.55], [.35, -1.19]] as const;
  let begin = true;
  for (let tooth = 0; tooth < teeth; tooth++) for (const [u, offset] of faces) {
    const angle = phase + (tooth + u) * sector;
    const r = pitch + offset * module;
    const x = Math.sin(angle) * r, y = Math.cos(angle) * r;
    if (begin) shape.moveTo(x, y);
    else shape.lineTo(x, y);
    begin = false;
  }
  shape.closePath();
  bore(shape, 0, 0, .071);
  for (let i = 0; i < 5; i++) {
    const angle = (i + .2) * 2 * Math.PI / 5;
    bore(shape, Math.cos(angle) * pitch * .59, Math.sin(angle) * pitch * .59, pitch * .175);
  }
  return sidePart(shape, .074, .0032, material);
}

function link(parent: THREE.Group, x: number, y0: number, z0: number, y1: number, z1: number,
  thickness: number, width: number, material: THREE.Material) {
  const length = Math.hypot(y1 - y0, z1 - z0);
  const part = rounded(parent, [thickness, length + width * .66, width], [x, (y0 + y1) / 2, (z0 + z1) / 2],
    Math.min(.025, width * .27), material);
  part.rotation.x = Math.atan2(z1 - z0, y1 - y0);
  return part;
}

export function makeMachineBody(settings: MachineSettings) {
  const frame = new THREE.Group();
  const compliant = settings.model === 'b';
  const inset = rollerInset(settings.pitch);
  const panelX = 1.495 - inset;
  const chrome = new THREE.MeshStandardMaterial({ color: 0xa7a7a3, metalness: .94, roughness: .27 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x4b4e4a, metalness: .78, roughness: .37 });
  const warm = new THREE.MeshStandardMaterial({ color: 0xb49869, metalness: .86, roughness: .28 });
  const pad = new THREE.MeshStandardMaterial({ color: 0x252622, roughness: .76 });
  const tray = new THREE.MeshStandardMaterial({ color: 0xb9b5a6, metalness: .42, roughness: .38 });
  const cast = new THREE.MeshPhysicalMaterial({
    color: 0xf4f7f4, transmission: .96, ior: 1.48, thickness: .29, roughness: .038,
    attenuationColor: 0xa5c5bf, attenuationDistance: 3.9, clearcoat: .42, clearcoatRoughness: .07,
  });
  const bladeResin = cast.clone();
  const grip = new THREE.MeshPhysicalMaterial({
    color: 0xe09a3a, transmission: .78, ior: 1.49, roughness: .115, thickness: .18,
    attenuationColor: 0xaf5520, attenuationDistance: .38, clearcoat: .55,
  });

  const baseWidth = panelX * 2 + .52;
  rounded(frame, [baseWidth, .188, 2.46], [0, -2.089, .02], .073, dark);
  rounded(frame, [baseWidth - .048, .054, 2.40], [0, -1.991, .02], .026, cast);
  const receiving = new THREE.Mesh(new THREE.PlaneGeometry(baseWidth - .18, 2.19), tray);
  receiving.rotation.x = -Math.PI / 2;
  receiving.position.set(0, trayY, .035);
  frame.add(receiving);
  for (const s of [-1, 1]) for (const z of [-.82, .86]) {
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(.18, .20, .105, 36), pad);
    foot.position.set(s * (panelX + .06), machineBenchY + .0525, z);
    frame.add(foot);
    rounded(frame, [.31, .083, .30], [s * panelX, -1.927, z], .032, chrome);
    const stud = new THREE.Mesh(new THREE.CylinderGeometry(.047, .047, .032, 6), warm);
    stud.position.set(s * panelX, -1.870, z + .09);
    frame.add(stud);
  }
  rounded(frame, [1.12, .103, .015], [0, -2.077, 1.251], .006, warm);
  const plaque = document.createElement('canvas');
  plaque.width = 768; plaque.height = 84;
  const letter = plaque.getContext('2d')!;
  letter.fillStyle = '#312c23';
  letter.font = '500 30px system-ui';
  letter.textAlign = 'center';
  letter.textBaseline = 'middle';
  letter.fillText('N O O D L E   E A R T H', 384, 43);
  const enamel = new THREE.CanvasTexture(plaque);
  enamel.colorSpace = THREE.SRGBColorSpace;
  const badge = new THREE.Mesh(new THREE.PlaneGeometry(1.02, .111), new THREE.MeshBasicMaterial({
    map: enamel, transparent: true, toneMapped: false, depthWrite: false,
  }));
  badge.position.set(0, -2.074, 1.261);
  frame.add(badge);

  const bearings: { part: THREE.Group; z: number; sign: number }[] = [];
  const leafs: { mesh: THREE.Mesh; sign: number; span: number; rest: Float32Array; surface: Float32Array }[] = [];
  for (const s of [-1, 1]) {
    const upright = sidePart(casting(compliant), .155, .032, cast);
    upright.position.x = s * panelX;
    frame.add(upright);
    for (const z of [anvilZ, cutterZ]) {
      const sign = z === cutterZ ? 1 : -1;
      const cartridge = new THREE.Group();
      cartridge.position.z = z;
      frame.add(cartridge);
      const outer = ring(compliant ? .178 : .194, .108, .071, chrome);
      outer.position.x = s * (panelX + .106);
      cartridge.add(outer);
      const gasket = ring(.145, .104, .018, dark);
      gasket.position.x = s * (panelX + .153);
      cartridge.add(gasket);
      const brass = ring(.119, .071, .027, warm);
      brass.position.x = s * (panelX + .17);
      cartridge.add(brass);
      for (const y of [-.263, .263]) axle(frame, s * (panelX + .094), y, z, .035, .035, warm, 6);
      if (compliant) for (const y of [-.235, .235]) {
        const y1 = y * .52;
        const mesh = link(frame, s * (panelX + .11), y, z - sign * .076, y1, z, .079, .047, bladeResin);
        const position = mesh.geometry.getAttribute('position');
        leafs.push({ mesh, sign,
          span: Math.hypot(y1 - y, .076), rest: new Float32Array(position.array),
          surface: new Float32Array(mesh.geometry.getAttribute('normal').array) });
      }
      bearings.push({ part: cartridge, z, sign });
    }
    // The stationary feed cheeks live outside the strip and leave the nip open from the front.
    link(frame, s * (panelX - .28), .35, -.12, .95, -.27, .11, .12, cast);
  }

  const guideWidth = workingWidth(settings.pitch) * .69;
  const guide = rounded(frame, [guideWidth, .48, .052], [0, .674, -.182], .018, cast);
  guide.rotation.x = -.32;
  axle(frame, 0, .97, -.27, .035, panelX * 2 - .39, warm);
  // The rear tie is below the roller; it leaves the noodle curtain and tray visible.
  axle(frame, 0, -1.41, -.736, .043, panelX * 2 + .042, dark);

  const frontDrive = new THREE.Group(), rearDrive = new THREE.Group();
  frame.add(frontDrive, rearDrive);
  const shaftX = 1.81 - inset;
  const meshDistance = cutterZ - anvilZ;
  const frontPitch = meshDistance * gearTeeth.cutter / (gearTeeth.cutter + gearTeeth.anvil);
  const rearPitch = meshDistance - frontPitch;
  const frontGear = spur(gearTeeth.cutter, frontPitch, -Math.PI / 2, chrome);
  const rearGear = spur(gearTeeth.anvil, rearPitch, Math.PI / 2 - Math.PI / gearTeeth.anvil, warm);
  frontGear.position.x = rearGear.position.x = shaftX;
  frontDrive.add(frontGear);
  rearDrive.add(rearGear);
  // A single turned hub on each shaft ties the gear to its bearing and crank.
  turnedHub(frontDrive, shaftX, [[0, -.038], [.124, -.038], [.124, .058], [.112, .068],
    [.112, .262], [.096, .283], [0, .283]], warm);
  turnedHub(rearDrive, shaftX, [[0, -.046], [.120, -.046], [.120, .050], [.100, .067],
    [.100, .146], [.089, .154], [0, .154]], chrome);
  for (const [part, span] of [[frontDrive, .285], [rearDrive, .162]] as const) {
    axle(part, shaftX + span, 0, 0, .058, .041, dark, 6);
  }

  const crankX = shaftX + .295;
  link(frontDrive, crankX, 0, 0, -.60, .224, .086, .112, chrome);
  axle(frontDrive, crankX, -.60, .224, .075, .13, warm);
  const handle = [
    [0, -.217], [.056, -.217], [.087, -.201], [.098, -.164], [.095, -.09], [.087, 0],
    [.092, .089], [.107, .164], [.104, .194], [.080, .224], [0, .226],
  ].map(([r, x]) => new THREE.Vector2(r, x));
  const knob = new THREE.Mesh(new THREE.LatheGeometry(handle, 56), grip);
  knob.rotation.z = -Math.PI / 2;
  knob.position.set(crankX + .267, -.60, .224);
  frontDrive.add(knob);
  axle(frontDrive, crankX + .488, -.60, .224, .036, .020, chrome);

  if (settings.model === 'c') {
    const outside = shaftX + .164;
    const wheel = ring(.46, .372, .121, warm);
    wheel.position.x = outside;
    rearDrive.add(wheel);
    for (let i = 0; i < 6; i++) {
      const angle = i * Math.PI / 3 + .20;
      link(rearDrive, outside, 0, 0, Math.cos(angle) * .397, Math.sin(angle) * .397, .068, .057, warm);
    }
    axle(rearDrive, outside + .052, 0, 0, .134, .172, chrome);
    axle(rearDrive, outside + .146, 0, 0, .064, .030, dark, 6);
  }

  let previousBearing = 0;
  function pose(frontAngle: number, rearAngle: number, bearing: number, squeeze: number) {
    frontDrive.position.z = cutterZ + bearing;
    rearDrive.position.z = anvilZ - bearing;
    frontDrive.rotation.x = frontAngle;
    rearDrive.rotation.x = rearAngle;
    for (const { part, sign, z } of bearings) part.position.z = z + sign * bearing;
    if (bearing !== previousBearing) {
      for (const { mesh, sign, span, rest, surface } of leafs) {
        const position = mesh.geometry.getAttribute('position');
        const normals = mesh.geometry.getAttribute('normal');
        const { x: angle } = mesh.rotation;
        for (let i = 0; i < position.count; i++) {
          const y = rest[3 * i + 1];
          // One end is fixed in the casting and the other follows the bearing.
          // Both end tangents stay seated as the blade flexes between them.
          const t = Math.max(0, Math.min(1, .5 + y / span));
          const offset = sign * bearing * t * t * (3 - 2 * t);
          position.setXYZ(i, rest[3 * i], y + offset * Math.sin(angle), rest[3 * i + 2] + offset * Math.cos(angle));
          const slope = sign * bearing * 6 * t * (1 - t) / span;
          const nx = surface[3 * i], nz = surface[3 * i + 2];
          const ny = (surface[3 * i + 1] - nz * slope * Math.cos(angle)) / (1 + slope * Math.sin(angle));
          const norm = Math.hypot(nx, ny, nz) || 1;
          normals.setXYZ(i, nx / norm, ny / norm, nz / norm);
        }
        position.needsUpdate = true;
        normals.needsUpdate = true;
      }
      previousBearing = bearing;
    }
    if (settings.stress) {
      const load = Math.min(1, squeeze * 1.65);
      bladeResin.color.setRGB(.95 - load * .35, .975 - load * .11, .97);
    }
  }
  pose(0, 0, 0, 0);
  // Add a small amount of reflected light to the existing amber grip until
  // the first input. At zero this restores the original material exactly.
  return { frame, pose, setGripCue(strength: number) { grip.clearcoat = .55 + .23 * strength; }, stockClearance: { halfWidth: baseWidth / 2, front: 1.275, back: -1.22 },
    crankWorld: (offset = 0, axial = 0) => frontDrive.localToWorld(
      new THREE.Vector3(knob.position.x + axial, -.60 * Math.cos(offset) - .224 * Math.sin(offset),
        -.60 * Math.sin(offset) + .224 * Math.cos(offset))),
    crankPivot: () => frontDrive.localToWorld(new THREE.Vector3(knob.position.x, 0, 0)),
    ratio: gearTeeth.cutter / gearTeeth.anvil,
    readDrive: () => ({ gripCoat: grip.clearcoat, handle: frontDrive.rotation.x, gear: rearDrive.rotation.x,
      opening: frontDrive.position.z - rearDrive.position.z - meshDistance }),
  };
}
