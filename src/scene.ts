import * as THREE from 'three';

export const rollerRadius = 0.50;
export const rollerLength = 3.10;
export const groovePitch = .097;
const radius = rollerRadius;
const length = rollerLength;

export function rollerProfile(cut: 'original' | 'gallery' | 'precision') {
  const profile: THREE.Vector2[] = [];
  const point = (r: number, x: number) => profile.push(new THREE.Vector2(r, x));
  const end = length / 2;
  point(0, -end);
  point(radius + .015, -end);
  point(radius + .069, -end + .032);
  point(radius + .079, -end + .055);
  point(radius + .079, -end + .099);
  point(radius + .05, -end + .125);
  point(radius, -end + .143);
  for (let index = -14; index <= 14; index++) {
    const x = index * groovePitch;
    if (cut !== 'original') {
      const precision = cut === 'precision';
      const depth = precision ? .048 : .036;
      const shoulder = precision ? .031 : .028;
      const bevel = [
        [-shoulder, 0], [-shoulder + .005, .002], [-.019, .007],
        [-.014, depth * .48], [-.010, depth * .84], [-.006, depth], [0, depth],
        [.006, depth], [.010, depth * .84], [.014, depth * .48],
        [.019, .007], [shoulder - .005, .002], [shoulder, 0],
      ];
      for (const [offset, inset] of bevel) point(radius - inset, x + offset);
      continue;
    }
    point(radius, x - .019);
    point(radius - .002, x - .014);
    point(radius - .015, x - .007);
    point(radius - .021, x - .003);
    point(radius - .021, x + .003);
    point(radius - .015, x + .007);
    point(radius - .002, x + .014);
    point(radius, x + .019);
  }
  point(radius, end - .143);
  point(radius + .05, end - .125);
  point(radius + .079, end - .099);
  point(radius + .079, end - .055);
  point(radius + .069, end - .032);
  point(radius + .015, end);
  point(0, end);

  return profile;
}

export function makeRoller(inset = 0) {
  const profile = rollerProfile('original');
  const resin = new THREE.MeshPhysicalMaterial({
    color: 0xfffbf5, transmission: 1, ior: 1.49, roughness: .04,
    thickness: .62, attenuationColor: 0xffe9cb, attenuationDistance: 6.0,
    specularIntensity: 1,
  });
  const shell = new THREE.Mesh(new THREE.LatheGeometry(profile, 96), resin);
  shell.rotation.z = -Math.PI / 2;

  const steel = new THREE.MeshStandardMaterial({ color: 0xa9a6a2, metalness: .94, roughness: .23 });
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x4a4138, metalness: .86, roughness: .3 });
  const group = new THREE.Group();
  const rotor = new THREE.Group();
  group.add(rotor);
  rotor.add(shell);

  const shaft = (r: number, width: number, x: number, material: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, width, 64, x === 0 ? 20 : 1), material);
    mesh.rotation.z = -Math.PI / 2;
    mesh.position.x = x;
    rotor.add(mesh);
    return mesh;
  };
  const core = shaft(.051, 3.12 - 2 * inset, 0, steel);
  for (const side of [-1, 1]) {
    shaft(.245, .115, side * (1.60 - inset), steel);
    shaft(.197, .05, side * (1.677 - inset), darkSteel);
    shaft(.140, .14, side * (1.728 - inset), steel);
    shaft(.123, .04, side * (1.81 - inset), darkSteel);
    shaft(.104, .14, side * (1.90 - inset), steel);
  }

  const indexMark = new THREE.Mesh(new THREE.BoxGeometry(.008, .041, .022), darkSteel);
  indexMark.position.set(-1.661 + inset, .215, 0);
  rotor.add(indexMark);
  return { group, rotor, shell, resin, core };
}

export const doughSeed = 1607;

export function makeDough(thick = false) {
  const spine = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 1.21, -1.05),
    new THREE.Vector3(0, .66, -.68),
    new THREE.Vector3(0, .22, -.62),
    new THREE.Vector3(0, -.25, -.56),
    new THREE.Vector3(0, -.74, -.30),
    new THREE.Vector3(0, -1.00, -.04),
    new THREE.Vector3(0, -1.12, .29),
  ]);
  const across = 60, along = 68;
  const geometry = new THREE.BufferGeometry();
  const positions: number[] = [], uvs: number[] = [], faces: number[] = [];
  for (let row = 0; row <= along; row++) {
    const v = row / along;
    const center = spine.getPointAt(v);
    for (let column = 0; column <= across; column++) {
      const u = column / across;
      const edge = Math.pow(Math.abs(u * 2 - 1), 7);
      const x = (u - .5) * (2.22 + .055 * Math.sin(v * 8)) + .016 * edge * Math.sin(v * 36);
      const y = center.y + .025 * Math.cos(u * 7 + v * 4) + .011 * v ** 12 * Math.sin(u * 21);
      const z = center.z + .03 * Math.sin(u * 8 + v * 6) + .13 * (u - .37) ** 2;
      positions.push(x, y, z);
      uvs.push(u, v);
      if (row > 0 && column > 0) {
        const i = row * (across + 1) + column;
        faces.push(i - across - 2, i - across - 1, i, i - across - 2, i, i - 1);
      }
    }
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  if (thick) {
    const count = positions.length / 3;
    const normals = geometry.getAttribute('normal');
    const faceCount = faces.length;
    for (let i = 0; i < count; i++) {
      positions.push(positions[i * 3] + normals.getX(i) * .024,
        positions[i * 3 + 1] + normals.getY(i) * .024,
        positions[i * 3 + 2] + normals.getZ(i) * .024);
      uvs.push(uvs[i * 2], uvs[i * 2 + 1]);
    }
    for (let i = 0; i < faceCount; i += 3) {
      faces.push(faces[i + 2] + count, faces[i + 1] + count, faces[i] + count);
    }
    const rim = (a: number, b: number) => faces.push(a, a + count, b, b, a + count, b + count);
    for (let column = 0; column < across; column++) {
      rim(column, column + 1);
      const bottom = along * (across + 1) + column;
      rim(bottom + 1, bottom);
    }
    for (let row = 0; row < along; row++) {
      const left = row * (across + 1);
      const next = left + across + 1;
      rim(next, left);
      rim(left + across, next + across);
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.deleteAttribute('normal');
    geometry.setIndex(faces);
    geometry.computeVertexNormals();
  }

  const side = 256;
  const pixels = new Uint8Array(side * side * 4);
  let seed = doughSeed;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = (seed >>> 24) / 255;
      const streak = Math.sin(x * .13 + Math.sin(y * .026) * 1.5);
      const speck = grain > .993 ? 11 : 0;
      const shade = (grain - .5) * 9 + streak * 2 + speck;
      const i = (y * side + x) * 4;
      pixels.set([222 + shade, 178 + shade, 123 + shade, 255], i);
    }
  }
  const texture = new THREE.DataTexture(pixels, side, side);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;

  const material = new THREE.MeshStandardMaterial({
    map: texture, roughness: .83, side: THREE.DoubleSide,
    ...(thick ? { bumpMap: texture, bumpScale: .011, roughness: .94, color: 0xfff9ee } : {}),
  });
  return new THREE.Mesh(geometry, material);
}

type LightCard = [[number, number, number], [number, number], number, number];

export function makeEnvironment(renderer: THREE.WebGLRenderer, background: number, cards: LightCard[]) {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(background);
  const card = (position: [number, number, number], size: [number, number],
    color: number, strength: number) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(...size),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength) }));
    mesh.position.set(...position);
    mesh.lookAt(0, 0, 0);
    studio.add(mesh);
  };
  for (const specification of cards) card(...specification);
  const generator = new THREE.PMREMGenerator(renderer);
  const environment = generator.fromScene(studio, .02).texture;
  generator.dispose();
  for (const child of studio.children) {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      child.material.dispose();
    }
  }
  return environment;
}

export function makeStudio(renderer: THREE.WebGLRenderer) {
  const room = new THREE.Group();
  const environment = makeEnvironment(renderer, 0x221b19, [
    [[-1.6, 3.9, 1.6], [5.7, .75], 0xfff1e3, 6.4],
    [[.7, 1.4, -3.6], [5.6, .8], 0xffd6ad, 4.3],
    [[3.8, 1.2, 2.3], [.9, 3.2], 0xffdfc2, 2.6],
    [[-2.8, -.5, 3.2], [.72, 3.1], 0xe2eaff, 2.15],
    [[-1.4, -3.4, .2], [4.0, 1.9], 0xc18a59, .65],
  ]);

  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 worldPosition;
      void main() {
        worldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 worldPosition;
      void main() {
        vec2 p = (worldPosition.xy - vec2(-1.9, 0.6)) * vec2(.31, .45);
        float glow = exp(-dot(p, p));
        vec3 color = mix(vec3(.017, .012, .010), vec3(.100, .061, .036), glow);
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  backdrop.position.z = -3.1;
  room.add(backdrop);
  room.add(new THREE.HemisphereLight(0xffedda, 0x52423d, .58));
  const softKey = new THREE.DirectionalLight(0xffe6c9, 2.15);
  softKey.position.set(-2, 4, 2);
  room.add(softKey);
  const rim = new THREE.DirectionalLight(0xffc58c, 1.28);
  rim.position.set(1, 3, -4);
  room.add(rim);
  return { room, environment };
}
