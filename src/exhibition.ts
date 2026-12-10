import * as THREE from 'three';
import { makeEnvironment, rollerProfile } from './scene';
import { bakeCaustics, causticDomain, doughProxy, floorY, towardWindow, type CuttingOptics } from './caustics';

export type ExhibitionPreset = 'c1' | 'c2' | 'c3';

const needsPrecision = (preset: ExhibitionPreset) => preset === 'c3';
const vertexShader = `
  varying vec3 world;
  void main() {
    world = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }`;

const fragmentShader = `
  varying vec3 world;
  uniform vec3 lightDirection;
  uniform vec2 dough[6];
  uniform sampler2D caustics;
  uniform vec4 causticDomain;
  uniform float focus;
  uniform float gain;
  uniform float isFloor;
  uniform float fill;
  uniform float sunStrength;
  uniform vec4 machine;
  uniform float ground;

  float sheetShadow(vec3 p, vec3 ray) {
    float result = 0.0;
    for (int i = 0; i < 5; i++) {
      vec2 start = dough[i];
      vec2 end = dough[i + 1];
      float slope = (end.y - start.y) / (end.x - start.x);
      float travel = (start.y + (p.y - start.x) * slope - p.z) / (ray.z - ray.y * slope);
      vec3 hit = p + ray * travel;
      float vertical = smoothstep(start.x - .055, start.x + .02, hit.y)
                     * (1.0 - smoothstep(end.x - .02, end.x + .055, hit.y));
      float across = 1.0 - smoothstep(1.035, 1.14, abs(hit.x));
      result = max(result, step(.001, travel) * vertical * across);
    }
    return result;
  }

  float cylinderShadow(vec3 p, vec3 ray, float x, float width, float radius) {
    float travel = max(0.0, -dot(p.yz, ray.yz) / dot(ray.yz, ray.yz));
    vec3 closest = p + ray * travel;
    float radial = 1.0 - smoothstep(radius - .035, radius + .06, length(closest.yz));
    float axial = 1.0 - smoothstep(width - .055, width + .06, abs(closest.x - x));
    return radial * axial;
  }

  void main() {
    vec3 p = world;
    vec3 ray = lightDirection;
    // These window coordinates remain constant along the same incoming light ray.
    vec2 window = p.xz - p.y * ray.xz / ray.y;
    float aperture = smoothstep(-1.34, -1.17, window.x)
                   * (1.0 - smoothstep(3.75, 3.95, window.x))
                   * smoothstep(-2.9, -2.57, window.y)
                   * (1.0 - smoothstep(1.49, 1.7, window.y));
    float frame = smoothstep(.012, .067, abs(window.x - 2.16) + .01);
    float sunlight = aperture * mix(.36, 1.0, frame) * sunStrength;
    float bounce = exp(-.09 * (p.x + 1.8) * (p.x + 1.8));
    vec3 color = mix(vec3(.51, .535, .56), vec3(1.02, .957, .836), .29 + fill + .18 * bounce);

    if (isFloor > .5) {
      color *= .81;
      float doughMask = sheetShadow(p, ray);
      vec3 front = vec3(p.xy, p.z - machine.x);
      float shaftMask = cylinderShadow(front, ray, 0.0, 1.91, .066);
      shaftMask = max(shaftMask, cylinderShadow(front, ray, -1.62, .145, .245));
      shaftMask = max(shaftMask, cylinderShadow(front, ray, 1.62, .145, .245));
      float outer = cylinderShadow(front, ray, 0.0, 1.55, .50);
      if (machine.z > 0.0) {
        vec3 rear = vec3(p.xy, p.z - machine.y);
        shaftMask = max(shaftMask, cylinderShadow(rear, ray, 0.0, 1.43, machine.z) * machine.w);
      }
      float shadow = max(doughMask * (machine.z > 0.0 ? .59 : .81), shaftMask * .88);
      color += vec3(.60, .57, .49) * sunlight * (1.0 - shadow) * (1.0 - outer * focus * .26);
      color *= 1.0 - .11 * doughMask - .055 * shaftMask;
      vec2 uv = (p.xz - causticDomain.xy) / causticDomain.zw;
      float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
      float light = texture2D(caustics, uv).r * inside * focus * gain;
      color += vec3(1.0, .965, .89) * light;
    } else {
      color *= .96 + .045 * smoothstep(-1.2, 2.5, p.y);
      color += vec3(.51, .49, .427) * sunlight;
      float pier = 1.0 - smoothstep(-2.57, -2.47, p.x);
      float joint = 1.0 - smoothstep(.007, .034, abs(p.x - 1.63));
      color *= 1.0 - .072 * pier - .048 * joint;
      float reveal = smoothstep(-2.62, -2.58, p.x) * (1.0 - smoothstep(-2.49, -2.45, p.x));
      color *= 1.0 - .22 * reveal;
      color *= .94 + .06 * smoothstep(ground, ground + .35, p.y);
    }

    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export function makeExhibition(renderer: THREE.WebGLRenderer, cutting?: CuttingOptics) {
  const room = new THREE.Group();
  const machine = new THREE.Vector4(cutting?.cutterZ ?? 0, cutting?.anvilZ ?? 0, cutting?.anvilRadius ?? 0, 1);
  const profiles = { gallery: rollerProfile('gallery'), precision: rollerProfile('precision') };
  const geometries = {
    gallery: new THREE.LatheGeometry(profiles.gallery, 112),
    precision: new THREE.LatheGeometry(profiles.precision, 128),
  };
  const maps: Partial<Record<keyof typeof profiles, THREE.DataTexture>> = {};
  const environments: Partial<Record<ExhibitionPreset, THREE.Texture>> = {};
  const caustics = { value: null as THREE.Texture | null };
  let cuttingMap: THREE.DataTexture | undefined;
  const focus = { value: 0 };
  const gain = { value: 0 };
  const fill = { value: 0 };
  const sunStrength = { value: 1 };
  const surface = (isFloor: number) => new THREE.Mesh(new THREE.PlaneGeometry(30, 30),
    new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        lightDirection: { value: towardWindow },
        dough: { value: (cutting?.sheet ?? doughProxy).map(([y, z]) => new THREE.Vector2(y, z)) },
        caustics, causticDomain: { value: causticDomain }, focus, gain, isFloor: { value: isFloor }, fill, sunStrength, machine: { value: machine }, ground: { value: cutting?.floor ?? floorY },
      },
    }),
  );
  const wall = surface(0);
  wall.position.z = -2.65;
  const floor = surface(1);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = cutting?.floor ?? floorY;
  const sky = new THREE.HemisphereLight(0xf4f8ff, 0xeee2ce, 1.08);
  const direct = new THREE.DirectionalLight(0xfff5e6, 1.7);
  direct.position.copy(towardWindow).multiplyScalar(7);
  room.add(wall, floor, sky, direct);

  function setLight(preset: ExhibitionPreset) {
    const precision = needsPrecision(preset);
    const concentrated = preset === 'c2';
    const cut = precision ? 'precision' : 'gallery';
    caustics.value = cutting ? (cuttingMap ??= bakeCaustics(cutting.profile, cutting))
      : (maps[cut] ??= bakeCaustics(profiles[cut]));
    focus.value = 1;
    gain.value = concentrated ? 2.45 : precision ? .80 : 1.05;
    fill.value = concentrated ? .07 : precision ? .16 : .29;
    sunStrength.value = concentrated ? 1.12 : precision ? .94 : .78;
    sky.intensity = concentrated ? .95 : 1.16;
    direct.intensity = concentrated ? 2.08 : precision ? 1.55 : 1.52;
    const environment = environments[preset] ??= makeEnvironment(renderer, precision ? 0x72777c : 0x99968f, [
      [[-2.75, 4.1, -1.65], precision ? [3.15, .38] : concentrated ? [3.5, 1.2] : [3.7, 2.7], 0xfff7e8, precision ? 7.8 : 4.5],
      [[2.7, 3.1, .9], [4.6, 2.4], 0xe7efff, concentrated ? 1.25 : 2.0],
      [[.25, -2.2, .55], [5.5, 2.8], 0xffe8cb, 1.25],
      [[.4, -.42, 4.4], precision ? [4.9, .78] : [4.0, .52], 0x373e48, .30],
      [[3.9, .95, -1.35], precision ? [.42, 3.4] : [.85, 3.05], 0xf9f9f4, precision ? 4.4 : 2.3],
      [[-.75, .88, -3.95], [5.8, .47], 0xfff5eb, precision ? 5.2 : 2.8],
    ]);
    return { environment, geometry: geometries[cut] };
  }

  function setOptics(resin: THREE.MeshPhysicalMaterial, visible: boolean) {
    machine.w = visible ? 1 : 0;
    focus.value = visible ? THREE.MathUtils.clamp((resin.ior - 1) / .49, 0, 1.25)
      * resin.transmission * THREE.MathUtils.smoothstep(resin.thickness, 0, .35)
      * THREE.MathUtils.clamp((1 - resin.roughness) / .96, 0, 1.1) : 0;
  }

  return { room, setLight, setOptics };
}
