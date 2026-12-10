import * as THREE from 'three';
import { makeEnvironment } from './scene';

const vertexShader = `
  varying vec3 world;
  void main() {
    world = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }`;

const fragmentShader = `
  varying vec3 world;
  uniform float directional;
  uniform float floorSurface;
  uniform float focus;
  uniform float thickness;

  float gaussian(float value) {
    return exp(-value * value);
  }

  void main() {
    vec3 p = world;
    vec3 ivory = vec3(.77, .735, .674);
    vec3 cool = vec3(.47, .483, .49);
    float skylight = gaussian((p.x + 1.4) * .36) * .34
                   + smoothstep(-1.3, 2.6, p.y) * .22;
    vec3 color = mix(cool, ivory, .41 + skylight);
    float windowU = p.x + p.y * .98 - p.z * .28;
    float windowV = p.z + p.y * .57;
    float shaft = smoothstep(-.42, -.32, windowU)
                * (1.0 - smoothstep(2.95, 3.12, windowU))
                * smoothstep(-3.8, -3.45, windowV)
                * (1.0 - smoothstep(.25, .45, windowV));
    float muntin = gaussian((windowU - 2.06) * 29.0);
    color += directional * vec3(.57, .53, .46) * shaft * (1.0 - .74 * muntin);

    if (floorSurface > .5) {
      color *= .88;
      float shadowLength = 1.0 - smoothstep(1.37, 2.20, abs(p.x - directional * .44));
      float rollerShadow = gaussian((p.z + .12 - directional * .28) * 2.8) * shadowLength;
      float doughShadow = gaussian(p.x * 1.04) * gaussian((p.z - .20) * 5.5);
      color *= 1.0 - rollerShadow * (.12 + .15 * directional) - .12 * doughShadow;

      // Approximate a line focus from the cylinder and finer traces from its ring grooves.
      float along = p.x - .79;
      float across = p.z - .50 + .045 * along * along;
      float envelope = 1.0 - smoothstep(1.31, 1.79, abs(along));
      float width = mix(.72, 1.35, clamp(thickness, 0.0, 1.0));
      float central = gaussian((across - .025 * sin(along * 2.2)) * 26.0 / width);
      float second = gaussian((across + .15 + .026 * sin(along * 4.2)) * 18.0 / width);
      float rib = pow(.5 + .5 * cos((along + .46 * across + .013 * sin(along * 5.0)) * 64.78), 8.0);
      float rayed = rib * gaussian((across + .02) * 7.4);
      float endArc = gaussian((abs(along) - 1.48 + .54 * across * across) * 28.0)
                   * gaussian(across * 4.2);
      float light = envelope * (.37 * central + .33 * second + .48 * rayed) + .39 * endArc;
      color += vec3(.97, .90, .77) * light * focus * mix(.13, 1.15, directional);
    } else {
      float joint = gaussian((p.x + 1.12) * 145.0) + gaussian((p.x - 1.82) * 145.0);
      color *= 1.0 - joint * .12;
    }

    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export function makeGallery(renderer: THREE.WebGLRenderer, floorHeight = -1.27) {
  const room = new THREE.Group();
  const directional = { value: 0 };
  const focus = { value: 0 };
  const thickness = { value: .62 };
  const makeSurface = (floorSurface: number) => new THREE.Mesh(
    new THREE.PlaneGeometry(30, 30),
    new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: { directional, floorSurface: { value: floorSurface }, focus, thickness },
    }),
  );

  const wall = makeSurface(0);
  wall.position.z = -2.75;
  const floor = makeSurface(1);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = floorHeight;
  room.add(wall, floor);
  room.add(new THREE.HemisphereLight(0xf9fbff, 0xd0c2ad, .82));
  const fill = new THREE.DirectionalLight(0xfff8ec, 1.2);
  fill.position.set(-2.6, 3.8, 2.7);
  const sun = new THREE.DirectionalLight(0xfff3dd, 2.05);
  sun.position.set(-3.0, 4.0, -2.28);
  room.add(fill, sun);

  const diffuse = () => makeEnvironment(renderer, 0x938e87, [
    [[-1.4, 4.1, 1.6], [5.7, 3.2], 0xfffcf5, 2.9],
    [[3.9, .9, -.2], [3.0, 2.9], 0xe7efff, 1.1],
    [[-.25, -.95, 4.0], [4.85, .58], 0x41474f, .32],
    [[.1, 1.1, -4.0], [4.2, 1.45], 0xfff5dd, 1.35],
  ]);
  const angled = () => makeEnvironment(renderer, 0x696b6c, [
    [[-1.0, 3.7, 1.9], [6.0, 2.45], 0xeaf1ff, 1.65],
    [[-3.0, 2.1, -2.8], [3.8, .26], 0xfff3da, 7.4],
    [[.15, 1.55, -4.1], [4.5, .44], 0xfff4dc, 4.6],
    [[3.5, -.01, 2.6], [.62, 3.15], 0xf2f5ff, 2.1],
    [[.0, -.88, 4.0], [4.85, .64], 0x333c49, .26],
  ]);
  const environments: Partial<Record<'b' | 'c', THREE.Texture>> = {};
  function setLight(mode: 'b' | 'c') {
    directional.value = Number(mode === 'c');
    sun.visible = mode === 'c';
    fill.intensity = mode === 'c' ? .69 : 1.2;
    return environments[mode] ??= mode === 'c' ? angled() : diffuse();
  }
  function setOptics(resin: THREE.MeshPhysicalMaterial, visible: boolean) {
    thickness.value = resin.thickness;
    const refraction = THREE.MathUtils.clamp((resin.ior - 1) / .49, 0, 1.45);
    focus.value = visible ? refraction * resin.transmission
      * THREE.MathUtils.smoothstep(resin.thickness, 0, .38) * (1 - resin.roughness) : 0;
  }
  return { room, setLight, setOptics };
}
