import * as THREE from 'three';
import { workingWidth } from './cutter-profile';
import { flourClock, flourSize, flourTimeline, type FlourLevel } from './flour-field';
import type { Pitch } from './pitch';
import { groovePitch } from './scene';

const fragment = `
varying vec3 vFlourLocal;
uniform sampler2D flourDensity;
uniform float flourWidth;
uniform float flourPitch;
uniform float flourEnabled;

float flourHash(vec2 q) {
  vec3 p = fract(q.xyx * .1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float depositedFlour() {
  if (flourEnabled < .5) return 0.0;
  float angle = atan(vFlourLocal.x, vFlourLocal.z) / 6.283185307 + 1.0;
  float x = vFlourLocal.y;
  if (abs(x) >= flourWidth * .5 || length(vFlourLocal.xz) < .4) return 0.0;
  float film = texture2D(flourDensity, vec2(x / flourWidth + .5, angle)).r;

  vec2 grainUV = vec2(x * 96.0, angle * 236.0);
  vec2 cell = floor(grainUV);
  vec2 seed = vec2(cell.x, mod(cell.y, 236.0));
  vec2 drift = vec2(flourHash(seed), flourHash(seed + 53.8)) * .54 + .23;
  float grain = flourHash(seed + 9.2);
  float distanceToGrain = length((fract(grainUV) - drift) * vec2(1.0, .88));
  float smoothEdge = min(.28, max(.035, length(fwidth(grainUV)) * .46));
  float radius = .085 + grain * .20;
  float speck = (1.0 - smoothstep(radius - smoothEdge, radius + smoothEdge, distanceToGrain))
    * smoothstep(.82 - film * .58, .91 - film * .58, grain);
  float shoulder = abs(fract((x + flourWidth * .5) / flourPitch + .5) - .5);
  float seam = 1.0 - smoothstep(.036, .13, shoulder);
  float noisePatch = .65 + .35 * sin(angle * 50.265482 + x * 69.0) * sin(x * 118.0 - angle * 87.964594);
  float traces = film * noisePatch * (.069 + .07 * seam);
  return min(.82, speck * min(.74, film * 3.4) + traces);
}
`;

export function attachRollerFlour(material: THREE.MeshPhysicalMaterial, pitch: Pitch, initial: FlourLevel) {
  const { x, angle } = flourSize;
  const pixels = new Uint8Array(x * angle);
  const map = new THREE.DataTexture(pixels, x, angle, THREE.RedFormat);
  map.wrapT = THREE.RepeatWrapping;
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const enabled = { value: initial === 'a' ? 0 : 1 };
  material.onBeforeCompile = shader => {
    shader.uniforms.flourDensity = { value: map };
    shader.uniforms.flourWidth = { value: workingWidth(pitch) };
    shader.uniforms.flourPitch = { value: groovePitch * pitch.scale };
    shader.uniforms.flourEnabled = enabled;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFlourLocal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlourLocal = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\n' + fragment)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float flour = depositedFlour();
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.83, .78, .69), flour);
        roughnessFactor = mix(roughnessFactor, .76, flour);`)
      .replace('#include <transmission_fragment>', THREE.ShaderChunk.transmission_fragment
        .replace('material.transmission = transmission;', 'material.transmission = transmission * (1.0 - flour);'));
  };
  material.customProgramCacheKey = () => 'roller-flour-local-v1';
  material.needsUpdate = true;

  let frames: Uint8Array[] = [];
  let frameIndex = -1;
  let depositVersion = -1, deposited = false;
  return {
    read: () => pixels.slice(),
    hasDeposit() {
      if (depositVersion !== map.version) {
        depositVersion = map.version;
        deposited = enabled.value > 0 && pixels.some(value => value > 0);
      }
      return deposited;
    },
    replace(density: Uint8Array) {
      pixels.set(density);
      enabled.value = 1;
      frameIndex = -1;
      map.needsUpdate = true;
    },
    measure: () => {
      let mass = 0, hash = 2166136261, angularBins = 0, moment = 0;
      let minX = Infinity, maxX = -Infinity;
      const width = workingWidth(pitch);
      for (let row = 0; row < angle; row++) {
        let peak = 0;
        for (let col = 0; col < x; col++) {
          const value = pixels[row * x + col];
          mass += value;
          if (value > 0) {
            const position = ((col + .5) / x - .5) * width;
            minX = Math.min(minX, position);
            maxX = Math.max(maxX, position);
            moment += value * position;
          }
          hash = Math.imul(hash ^ value, 16777619);
          peak = Math.max(peak, value);
        }
        if (peak >= 12) angularBins++;
      }
      return { mass, hash: hash >>> 0, angularBins, axial: mass ? { minX, maxX, center: moment / mass } : undefined };
    },
    reset(level: FlourLevel, outline: Parameters<typeof flourTimeline>[2], feed: Parameters<typeof flourTimeline>[3],
      offset = 0, carry?: Uint8Array, end?: number) {
      enabled.value = level === 'a' ? 0 : 1;
      frames = flourTimeline(level, pitch, outline, feed, offset, carry, false, end);
      frameIndex = -1;
    },
    pose(seconds: number) {
      if (!frames.length) return;
      const index = Math.max(0, Math.min(frames.length - 1, Math.floor(seconds * flourClock)));
      if (frameIndex === index) return;
      pixels.set(frames[index]);
      map.needsUpdate = true;
      frameIndex = index;
    },
  };
}
