import type { CapturedCut } from './feed-cut';
import type { FinishedBundle } from './noodle-packing';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeDeformingDough, leadingEdge, travelAtHeight, type StockPlacement } from './deformation';
import { doughSeed, groovePitch } from './scene';
import type { ReactionSample } from './reaction';
import type { SheetPose } from './sheet';
import type { SheetOutline } from './sheet-outline';
import { gearTeeth } from './machine-settings';
import { makeNoodleShadows } from './noodle-shadows';
import { noodleFloor } from './noodle-motion';
import { intakeStartY } from './intake';
import { baselinePitch, type Pitch } from './pitch';
import { anvilRadius, anvilZ, cutterZ, cutPosition, doughWidth, landRadius, lanes, makeToolGeometry, nipDough, rollerInset, rollerToolProfile, shearRadii, type ToolProfile } from './cutter-profile';

const width = doughWidth;
const halfWidth = width / 2;
export const nipFloor = noodleFloor;
const feedRate = .52;

export const feedShadow = [
  [-1.72, .24], [-.72, .081], [0, .010], [.47, .063], [.99, .075], [1.52, -.11],
] as const;

const smooth = THREE.MathUtils.smoothstep;
const mix = THREE.MathUtils.lerp;
const top = 1.50;
const bottom = -1.77;
const rows = 240;
// A single arclength coordinate shared by the sheet and every strip at the cutting line.
function centerZ(y: number) {
  return y >= 0 ? (nipDough.front + nipDough.back) / 2 + .075 * smooth(y, .05, .52) - .19 * smooth(y, .78, 1.55)
    : (nipDough.front + nipDough.back) / 2 + .27 * smooth(-y, .13, 2.08);
}
const arclength = [0];
for (let i = 1; i <= rows; i++) {
  const segment = (top - bottom) / rows;
  const y = top - segment * i;
  arclength.push(arclength[i - 1] + Math.hypot(segment, centerZ(y) - centerZ(y + segment)));
}
function materialV(y: number) {
  const row = THREE.MathUtils.clamp((top - y) / (top - bottom) * rows, 0, rows);
  const i = Math.min(Math.floor(row), rows - 1);
  return mix(arclength[i], arclength[i + 1], row - i) / 1.6;
}

function doughTexture(markers: boolean) {
  const size = 256;
  const pixels = new Uint8Array(size * size * 4);
  const ink = [[63, 112, 147], [175, 79, 63], [69, 127, 105], [166, 112, 148]];
  let seed = doughSeed;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = (seed >>> 24) / 255;
      const tint = (grain - .5) * 12 + 2.7 * Math.sin(x * .095 + .65 * Math.sin(y * Math.PI / 64))
        + (grain > .985 ? 14 : 0);
      const distance = Math.abs(y % 64 - 24 - 5 * Math.sin(x * Math.PI / 128));
      const amount = markers ? 1 - smooth(distance, 8, 11) : 0;
      const band = ink[Math.floor(y / 64)];
      const base = [226 + tint, 181 + tint, 128 + tint];
      const index = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        pixels[index + channel] = mix(base[channel], band[channel], amount);
      }
      pixels[index + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

type Ribbon = { from: number; to: number; lane: number };
const bevel = [[-1, -.57], [-.90, -1], [.90, -1], [1, -.57], [1, .57], [.90, 1], [-.90, 1], [-1, .57]];
const verticesPerRing = bevel.length;

function makeRibbon(ribbon: Ribbon, material: THREE.MeshStandardMaterial) {
  const cut = ribbon.lane >= 0;
  const divisions = cut ? 42 : 54;
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array((divisions + 1) * verticesPerRing * 3);
  const uv = new Float32Array((divisions + 1) * verticesPerRing * 2);
  const indices: number[] = [];
  const half = (ribbon.to - ribbon.from) / 2;
  const center = (ribbon.to + ribbon.from) / 2;
  const y0 = cut ? 0 : top;
  const y1 = cut ? -1.50 - .18 * (.5 + .5 * Math.sin(ribbon.lane * 2.38)) : 0;
  const nodeRows = Array.from({ length: divisions + 1 }, (_, row) => {
    const y = mix(y0, y1, row / divisions);
    const distance = Math.max(0, -y);
    const separation = smooth(distance, .018, .32);
    const compressed = nipDough.front - nipDough.back;
    const thickness = cut ? mix(compressed, .045, separation) : compressed + .071 * smooth(y, .045, .57);
    const sheetEdge = cut ? 0 : .013 * smooth(y, .25, 1.45) * Math.sin(y * 12);
    const width = half * (1 - .19 * separation) + sheetEdge;
    return { y, distance, separation, thickness, width, yIndex: row * verticesPerRing };
  });
  for (const { y, yIndex } of nodeRows) {
    for (let side = 0; side < verticesPerRing; side++) {
      const i = yIndex + side;
      // Only the strand's bevel uses an inset U. Lane boundaries keep their original sheet coordinates.
      const u = (center + bevel[side][0] * half + halfWidth) / width;
      uv.set([u, materialV(y)], i * 2);
      if (yIndex > 0) {
        const next = yIndex + (side + 1) % verticesPerRing;
        indices.push(i - verticesPerRing, i, next, i - verticesPerRing, next, next - verticesPerRing);
      }
    }
  }

  // The broad upstream faces need surface divisions for their continuously curved lip.
  const columns = Array.from({ length: 21 }, (_, i) => i / 20);
  const across = columns.length - 1;
  const gridStart = positions.length / 3;
  const groundPositions = cut ? positions : new Float32Array(positions.length + (divisions + 1) * 2 * (across + 1) * 3);
  const groundUV = cut ? uv : new Float32Array(uv.length + (divisions + 1) * 2 * (across + 1) * 2);
  if (!cut) {
    groundUV.set(uv);
    // Replace the two broad spans with subdivided front and back faces.
    indices.length = 0;
    for (let row = 1; row <= divisions; row++) {
      for (let side = 0; side < verticesPerRing; side++) {
        if (side === 1 || side === 5) continue;
        const i = row * verticesPerRing + side;
        const next = row * verticesPerRing + (side + 1) % verticesPerRing;
        indices.push(i - verticesPerRing, i, next, i - verticesPerRing, next, next - verticesPerRing);
      }
    }
  }
  function cap(ringStart: number, reverse: boolean) {
    for (let side = 1; side < verticesPerRing - 1; side++) {
      indices.push(ringStart, ringStart + (reverse ? side + 1 : side), ringStart + (reverse ? side : side + 1));
    }
  }
  if (cut) cap(divisions * verticesPerRing, true);
  else cap(0, false);

  const stripe = (row: number, face: number, col: number) => gridStart + (row * 2 + face) * (across + 1) + col;
  if (!cut) {
    for (let row = 0; row <= divisions; row++) {
      for (let face = 0; face < 2; face++) {
        for (let col = 0; col <= across; col++) {
          const i = stripe(row, face, col);
          groundUV.set([mix(.05, .95, columns[col]), materialV(nodeRows[row].y)], i * 2);
          if (row > 0 && col > 0) {
            const a = stripe(row - 1, face, col - 1), b = stripe(row - 1, face, col);
            const c = stripe(row, face, col), d = stripe(row, face, col - 1);
            if (face === 1) indices.push(a, d, c, a, c, b);
            else indices.push(a, c, d, a, b, c);
          }
        }
      }
    }
  }
  const position = new THREE.BufferAttribute(groundPositions, 3);
  if (cut) position.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('uv', new THREE.BufferAttribute(groundUV, 2));
  geometry.setIndex(indices);

  function pose(travel: number) {
    for (const row of nodeRows) {
      const { y, distance, thickness, separation, yIndex } = row;
      const sway = smooth(distance, .25, 1.65);
      const wave = distance * 7.6 - travel * 9.1;
      const shiftX = cut ? separation * center * .045 + sway
        * (.026 * Math.sin(wave + ribbon.lane * .71) + .015 * Math.sin(wave * .65)) : 0;
      const shiftZ = cut ? sway * (.059 * Math.sin(wave + ribbon.lane * .54)
        + .029 * Math.sin(wave * .58 - ribbon.lane * .82)) : 0;
      const flex = cut ? sway * .014 * Math.sin(wave + ribbon.lane * 1.91) : 0;
      const frontZ = centerZ(y) + shiftZ;
      const lip = cut ? 0 : smooth(y, .44, top);
      for (let side = 0; side < verticesPerRing; side++) {
        const [cornerX, cornerZ] = bevel[side];
        const x = center + row.width * cornerX + shiftX;
        const surface = lip * .024 * Math.sin(x * 3 + y * 3.2);
        position.setXYZ(yIndex + side, x, y + flex, frontZ + surface + cornerZ * thickness / 2);
      }
      if (!cut) {
        for (let face = 0; face < 2; face++) {
          for (let col = 0; col <= across; col++) {
            const x = (columns[col] * 2 - 1) * row.width * .90;
            const surface = lip * .024 * Math.sin(x * 3 + y * 3.2);
            position.setXYZ(stripe(yIndex / verticesPerRing, face, col), x, y,
              frontZ + surface + (face * 2 - 1) * thickness / 2);
          }
        }
      }
    }
    position.needsUpdate = true;
  }
  pose(0);
  geometry.computeVertexNormals();

  const mesh = new THREE.Mesh(geometry, material);
  if (cut) mesh.frustumCulled = false;
  return { mesh, pose };
}

export function makeCutting(front: THREE.Group, shell: THREE.Mesh, core: THREE.Mesh<THREE.CylinderGeometry>, tool: ToolProfile, inspection = false, finite = false, pitch: Pitch = baselinePitch, panelMounted = false, sheetLength = 0) {
  const rig = new THREE.Group();
  const rear = new THREE.Group();
  rear.position.z = anvilZ;
  rig.add(rear);
  const metal = new THREE.MeshStandardMaterial({ color: 0x8f9293, metalness: .76, roughness: .35 });
  const hub = new THREE.MeshStandardMaterial({ color: 0xb8b9b8, metalness: .94, roughness: .24 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x424744, metalness: .44, roughness: .36 });

  const backing = new THREE.Mesh(makeToolGeometry(tool, 'anvil', rollerToolProfile(tool, 'anvil', pitch)), metal);
  backing.rotation.z = -Math.PI / 2;
  rear.add(backing);

  const cylinder = (parent: THREE.Group, radius: number, span: number, x: number, z: number, material: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, span, 48, x === 0 ? 20 : 1), material);
    mesh.rotation.z = -Math.PI / 2;
    mesh.position.set(x, 0, z);
    parent.add(mesh);
    return mesh;
  };
  const inset = rollerInset(pitch);
  const rearCore = cylinder(rear, .079, 3.78 - inset * 2, 0, 0, dark);
  const supports: THREE.Mesh[] = [];
  const bearingCollars: { mesh: THREE.Mesh; rest: number; side: number }[] = [];
  for (const side of [-1, 1]) {
    cylinder(rear, .176, .18, side * (1.49 - inset), 0, hub);
    cylinder(rear, .111, .18, side * (1.70 - inset), 0, dark);
    if (panelMounted) continue;
    const support = new THREE.Mesh(new THREE.BoxGeometry(.145, .21, .90), metal);
    support.position.set(side * 1.69, 0, .048);
    rig.add(support);
    supports.push(support);
    for (const z of [anvilZ, cutterZ]) {
      bearingCollars.push({ rest: z, side: z === cutterZ ? 1 : -1, mesh: cylinder(rig, .164, .13, side * 1.72, z, hub) });
      bearingCollars.push({ rest: z, side: z === cutterZ ? 1 : -1, mesh: cylinder(rig, .137, .035, side * 1.79, z, dark) });
    }
  }

  const plain = doughTexture(false);
  const markers = doughTexture(true);
  const material = new THREE.MeshStandardMaterial({
    map: plain, bumpMap: plain, bumpScale: .008, roughness: .86, side: THREE.DoubleSide, vertexColors: finite,
  });
  function makeNominalDough() {
    const dough = makeDeformingDough(inspection
      ? new THREE.MeshStandardMaterial({ color: 0xdca450, roughness: .78, side: THREE.DoubleSide })
      : material, inspection, finite, pitch, sheetLength);
    rig.add(dough.mesh);
    return dough;
  }
  function makeContactShadows() {
    const shadows = makeNoodleShadows(pitch.rollerLanes, pitch.scale, sheetLength);
    rig.add(shadows.mesh);
    return shadows;
  }
  let nominalDough = tool === 'd' ? makeNominalDough() : undefined;
  let deformed = nominalDough;
  let contactShadows = finite ? makeContactShadows() : undefined;
  const legacy = !deformed ? makeLegacyDough(rig, material) : undefined;
  const feedRadiusFront = tool === 'd' ? shearRadii.cutter.crown : landRadius;
  const feedRadiusRear = panelMounted ? feedRadiusFront * gearTeeth.anvil / gearTeeth.cutter
    : tool === 'd' ? shearRadii.anvil.crown : anvilRadius;

  const assemblies = [[front, core, shell, cutterZ, 1], [rear, rearCore, backing, anvilZ, -1]] as const;
  const flex = assemblies.map(([rotor, shaft, body, axis, sign]) => {
    const ends = rotor.children.filter(part => part !== shaft && part !== body)
      .map(part => ({ part, rest: part.position.clone() }));
    const position = shaft.geometry.getAttribute('position');
    const rest = new Float32Array(position.array);
    return (between: number, atBearing: number) => {
      const parent = rotor === front ? rotor.parent! : rotor;
      parent.position.z = axis + sign * between;
      const crossY = Math.sin(rotor.rotation.x), crossZ = Math.cos(rotor.rotation.x);
      const endOffset = sign * (atBearing - between);
      for (const { part, rest } of ends) {
        part.position.set(rest.x, rest.y + crossY * endOffset, rest.z + crossZ * endOffset);
      }
      for (let i = 0; i < position.count; i++) {
        const offset = endOffset * Math.min(1, (rest[i * 3 + 1] / (1.72 - inset)) ** 2);
        position.setXYZ(i, rest[i * 3] - crossY * offset, rest[i * 3 + 1], rest[i * 3 + 2] + crossZ * offset);
      }
      position.needsUpdate = true;
    };
  });

  function frame(seconds: number, reaction?: ReactionSample | SheetPose, gain = 1, rotorOffset = 0, outline?: SheetOutline, stockSupport = 0, placement?: StockPlacement) {
    const travel = reaction?.travel ?? seconds * feedRate;
    plain.offset.y = -(travel / 1.6) % 1;
    markers.offset.y = plain.offset.y;
    const sheet = reaction && 'rotorTravel' in reaction ? reaction : undefined;
    const rotorTravel = (sheet?.rotorTravel ?? travel) + rotorOffset;
    front.rotation.x = -rotorTravel / feedRadiusFront;
    rear.rotation.x = rotorTravel / feedRadiusRear;
    const opening = (reaction?.opening ?? 0) * gain;
    if (reaction) {
      const bearing = reaction.bearing * gain;
      for (const shift of flex) shift(opening / 2, bearing);
      for (const { mesh, rest, side } of bearingCollars) mesh.position.z = rest + side * bearing;
      for (const support of supports) support.scale.z = 1 + 2 * bearing / .90;
    }
    if (deformed) {
      deformed.mesh.visible = sheet?.visible ?? true;
      if (deformed.mesh.visible) deformed.pose(travel, reaction?.lead ?? leadingEdge(travel),
        sheet ? sheet.stockOpening * gain : opening, reaction?.tail, sheet?.motion, outline, sheet?.laneTravels, sheet?.intake, placement, stockSupport);
      contactShadows?.pose(sheet?.motion);
    } else legacy?.(travel);
  }

  function setStockCut(cut?: CapturedCut) {
    if (tool !== 'd') return;
    if (deformed && deformed !== nominalDough) {
      rig.remove(deformed.mesh);
      deformed.mesh.geometry.dispose();
    }
    if (nominalDough) nominalDough.mesh.visible = false;
    if (cut) {
      deformed = makeDeformingDough(material, false, true, cut.pitch, sheetLength, false, cut);
      rig.add(deformed.mesh);
    } else {
      nominalDough ??= makeNominalDough();
      deformed = nominalDough;
    }
    if (finite) contactShadows ??= makeContactShadows();
  }

  function archiveNoodles(sheet: SheetPose, outline: SheetOutline, gain: number): FinishedBundle | undefined {
    const dough = deformed, frame = sheet.motion;
    if (!dough || !frame?.points.length || sheet.supported) return undefined;
    deformed = undefined;
    if (dough === nominalDough) nominalDough = undefined;
    let shadows = contactShadows;
    contactShadows = undefined;
    // Keep the exact rendered mesh and its texture phase when another sheet starts.
    const finish = material.clone();
    const texture = material.map?.clone();
    finish.map = finish.bumpMap = texture ?? null;
    dough.mesh.material = finish;
    function tuckAwayShadows() {
      shadows?.dispose();
      shadows = undefined;
    }
    return {
      mesh: dough.mesh, frame,
      pose(next) {
        dough.pose(sheet.travel, sheet.lead, sheet.stockOpening * gain, sheet.tail, next, outline,
          sheet.laneTravels, sheet.intake);
        shadows?.pose(next);
      },
      tuckAwayShadows,
      dispose() {
        tuckAwayShadows();
        dough.mesh.removeFromParent();
        dough.mesh.geometry.dispose();
        finish.dispose();
        texture?.dispose();
      },
    };
  }

  function makeStockPreview() {
    const travel = travelAtHeight(intakeStartY);
    const stockMaterial = material.clone();
    const texture = plain.clone();
    texture.offset.y = -(travel / 1.6) % 1;
    stockMaterial.map = stockMaterial.bumpMap = texture;
    const stock = makeDeformingDough(stockMaterial, false, true, pitch, sheetLength, true);
    rig.add(stock.mesh);
    return {
      pose(outline: SheetOutline, placement?: StockPlacement) {
        stock.pose(travel, intakeStartY, 0, leadingEdge(travel - outline.length), undefined, outline, undefined, 0, placement, 1);
      },
      show(visible: boolean) { stock.mesh.visible = visible; },
      reviewFeedDifference() {
        if (!deformed) return undefined;
        const before = stock.mesh.geometry.getAttribute('position').array;
        const after = deformed.mesh.geometry.getAttribute('position').array;
        let max = 0;
        for (let i = 0; i < before.length; i += 3) {
          max = Math.max(max, Math.hypot(before[i] - after[i], before[i + 1] - after[i + 1], before[i + 2] - after[i + 2]));
        }
        return max;
      },
    };
  }

  return {
    rig, frame, rear, makeStockPreview, setStockCut, archiveNoodles,
    setMarkers(visible: boolean) { material.map = visible ? markers : plain; },
    setRollers(visible: boolean) { shell.visible = visible; backing.visible = visible; },
  };
}

function makeLegacyDough(rig: THREE.Group, material: THREE.MeshStandardMaterial) {
  const sheet = makeRibbon({ from: -halfWidth, to: halfWidth, lane: -1 }, material);
  rig.add(sheet.mesh);
  const strips = Array.from({ length: lanes }, (_, lane) => {
    const from = cutPosition(lane);
    const strip = makeRibbon({ from, to: from + groovePitch, lane }, material);
    return strip;
  });

  const merged = mergeGeometries(strips.map(({ mesh }) => mesh.geometry));
  const strandPosition = merged.getAttribute('position') as THREE.BufferAttribute;
  strandPosition.setUsage(THREE.DynamicDrawUsage);
  const strands = new THREE.Mesh(merged, material);
  strands.frustumCulled = false;
  rig.add(strands);

  return (travel: number) => {
    let offset = 0;
    for (const strip of strips) {
      strip.pose(travel);
      const data = strip.mesh.geometry.getAttribute('position').array;
      strandPosition.array.set(data, offset);
      offset += data.length;
    }
    strandPosition.needsUpdate = true;
    merged.computeVertexNormals();
  };
}
