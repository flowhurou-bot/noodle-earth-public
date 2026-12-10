import * as THREE from 'three';
import { noodleFloor, noodleSegmentsFor, type NoodlePose } from './noodle-motion';

export function makeNoodleShadows(lanes: number, scale: number, sheetLength: number) {
  const size = 32;
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const index = (y * size + x) * 4;
    const a = Math.max(0, 1 - Math.hypot((x + .5) * 2 / size - 1, (y + .5) * 2 / size - 1));
    rgba.set([64, 51, 38, Math.round(160 * a * a)], index);
  }
  const texture = new THREE.DataTexture(rgba, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const shape = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const mesh = new THREE.InstancedMesh(shape, new THREE.MeshBasicMaterial({
    map: texture, transparent: true, depthWrite: false, opacity: .38,
  }), lanes * (noodleSegmentsFor(sheetLength) + 1));
  mesh.count = 0;
  mesh.frustumCulled = false;
  const marker = new THREE.Object3D();
  let previous: NoodlePose | undefined;
  function pose(frame?: NoodlePose) {
    if (frame === previous) return;
    previous = frame;
    let count = 0;
    const points = frame?.points;
    if (points) for (let i = 0; i < points.length; i += 3) {
      const extent = Math.max(0, 1 - (points[i + 1] - noodleFloor) / .18);
      if (extent <= .02) continue;
      marker.position.set(points[i], noodleFloor + .001, points[i + 2]);
      marker.scale.set(.14 * extent * Math.sqrt(scale), 1, .14 * extent);
      marker.updateMatrix();
      mesh.setMatrixAt(count++, marker.matrix);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  }
  return {
    mesh, pose,
    dispose() {
      mesh.removeFromParent();
      mesh.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
      texture.dispose();
    },
  };
}
