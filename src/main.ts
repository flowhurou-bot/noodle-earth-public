import { captureFeedCut, type CapturedCut } from './feed-cut';
import * as THREE from 'three';
import { makeDough, makeRoller, makeStudio } from './scene';
import { makeGallery } from './gallery';
import { makeExhibition, type ExhibitionPreset } from './exhibition';
import { feedShadow, makeCutting, nipFloor } from './cutting';
import { anvilRadius, anvilZ, cutterZ, rollerInset, makeToolGeometry, parseTool, rollerToolProfile, shearRadii, toolSection } from './cutter-profile';
import { contactStages, resistanceMetrics, stockDepth } from './deformation';
import { makeInspection } from './inspection';
import { makeReaction, parseReaction, reactionDuration, type ReactionSample } from './reaction';
import { makeSheet, parseCoast, type SheetPose } from './sheet';
import { baseSheetLength, defaultSheetLength, makeOutline, parseOutline } from './sheet-outline';
import { baselinePitch, parsePitch, type NoodleFinish } from './pitch';
import { defaultNoodleValue, machineSheetLength, noodleFloor, noodleParameters, readNoodleSettings, standardMachineSheetLength, type NoodleControl } from './noodle-motion';
import { makeMachineBody } from './machine-body';
import { machineBenchY, machineSettings } from './machine-settings';
import { attachRollerFlour } from './roller-flour';
import { flourHistory, flourSize, parseFlour, type CleaningMode } from './flour-field';
import { cleaningDuration, cleaningTravel, makeFlourCleaning } from './flour-cleaning';
import { makeInteractiveSheet, parseDrive } from './interactive-sheet';
import { bindCrankInput } from './crank-input';
import { parseHoldPosition, parseIntake } from './intake';
import { makeStockSupply, parseHandoff, parseSupply } from './stock-supply';
import './style.css';
import { publishReviewBridge } from './visual-review';
import { makeNoodlePacking } from './noodle-packing';
import { makeNoodleTouch } from './noodle-touch';
import { mountBowlCounter } from './bowl-counter';
import { makePerformanceMonitor, mountPerformanceControls } from './performance';

const stage = document.querySelector<HTMLElement>('#stage')!;
const status = document.querySelector<HTMLElement>('#status')!;
const params = new URLSearchParams(location.search);
const counterTest = import.meta.env.MODE === 'counter-test' && ['localhost', '127.0.0.1'].includes(location.hostname);
const visualReview = import.meta.env.MODE === 'visual-review' || counterTest;
const sharedCounter = import.meta.env.MODE === 'production' && location.origin === 'https://noodle-earth.pages.dev' &&
  [...params].every(([key, value]) => key === 'preview' && value === '1');
const comparisonOptions = ['view', 'phase', 'drive', 'hold', 'supply', 'handoff', 'machine', 'width', 'angle',
  'tool', 'debug', 'bands', 'rollers', 'detail', 'finish', 'shape', 'length', 'pitch', 'intake', 'coast', 'flour',
  'reaction', 'gain', 'stress', 'bend', 'gravity', 'strand', 'ground', 'damping'];
const preview = !params.has('dev') && (params.get('preview') === '1' ||
  (!visualReview && !comparisonOptions.some(key => params.has(key))));
if (preview) for (const key of comparisonOptions) params.delete(key);
const debug = params.get('debug') === '1';
const phase = params.get('phase') === '0' ? '0' : '1';
const requestedView = params.get('view');
const defaultView = phase === '1' && !requestedView && !['tool', 'debug', 'bands', 'rollers'].some(key => params.has(key))
  ? 'sheet' : 'nip';
const view = phase === '1' && (requestedView === 'section' || requestedView === 'process' || requestedView === 'reaction' || requestedView === 'sheet') ? requestedView
  : phase === '1' && params.get('view') === 'mesh' ? 'mesh'
  : phase === '1' && params.get('view') === 'cut' ? 'cut'
  : phase === '1' && params.get('view') === 'feed' ? 'feed' : defaultView;
const alternate = view === 'feed';
const macro = view === 'cut';
const meshing = view === 'mesh';
const inspection = view === 'section';
const process = view === 'process';
const reactionView = view === 'reaction';
const sheetView = view === 'sheet';
const sheetDetail = sheetView && params.get('detail') === '1';
const sheetLanding = sheetView && params.get('detail') === 'landing';
const sheetFeed = sheetView && params.get('detail') === 'feed';
const mainEntry = sheetView && (preview || (!visualReview && !params.has('view') && !params.has('drive')));
let driveMode = sheetView ? parseDrive(params.get('drive')) ?? (mainEntry ? 'c' : undefined) : undefined;
if (mainEntry && !preview) params.set('drive', 'c');
const machine = sheetView && (params.has('machine') || driveMode) ? machineSettings(params) : undefined;
const supplyPosition = params.has('supply') ? parseSupply(params.get('supply')) : mainEntry ? 'b' : undefined;
const pitch = machine?.pitch ?? (sheetView ? parsePitch(params.get('pitch')) : baselinePitch);
const finish: NoodleFinish = params.get('finish') === 'original' ? 'original' : 'refined';
const outlineMode = parseOutline(params.get('shape'), finish === 'original');
const comparisonLength = machine ? machineSheetLength : outlineMode === 'rectangle' ? baseSheetLength : defaultSheetLength;
const standardLength = machine ? standardMachineSheetLength : comparisonLength;
function readSheetSettings() {
  const settings = readNoodleSettings(params, finish);
  if (!params.has('length')) settings.length = standardLength;
  return settings;
}
const tool = inspection || process || reactionView || sheetView ? 'd' : parseTool(params.get('tool'));
const initiallyMarked = (debug || visualReview) && params.get('bands') === '1';
const initiallyHidden = (debug || visualReview) && params.get('rollers') === '0';
type Preset = 'a' | 'b' | 'c' | ExhibitionPreset;
const isExhibition = (value: string | null): value is ExhibitionPreset => value === 'c1' || value === 'c2' || value === 'c3';
const isPreset = (value: string | null): value is Preset => value === 'a' || value === 'b' || value === 'c' || isExhibition(value);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function start() {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', phase === '1' ? '透明ローラーで一枚の生地を圧縮して切り分ける製麺機' : '生地の手前で回転する透明樹脂の溝付きローラー');
  canvas.setAttribute('role', 'img');
  const context = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: visualReview });
  if (!context) {
    status.textContent = 'WebGL 2を初期化できませんでした。対応ブラウザとグラフィックス設定を確認してください。';
    return;
  }

  const renderer = new THREE.WebGLRenderer({ canvas, context });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  stage.prepend(canvas);

  const scene = new THREE.Scene();
  let studio: ReturnType<typeof makeStudio> | undefined;
  let gallery: ReturnType<typeof makeGallery> | undefined;
  const { group, rotor, shell: originalShell, resin, core } = makeRoller(rollerInset(pitch));
  const shell: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial> = originalShell;
  let flourLevel = parseFlour(params.get('flour'));
  const flour = sheetView ? attachRollerFlour(resin, pitch, flourLevel) : undefined;
  const oldGeometry = shell.geometry;
  const oldDough = phase === '0' ? makeDough() : undefined;
  const profile = phase === '1' ? rollerToolProfile(tool, 'cutter', pitch) : undefined;
  const section = profile ? toolSection(tool, pitch) : undefined;
  const cuttingGeometry = profile ? makeToolGeometry(tool, 'cutter', profile) : undefined;
  const initialSheetSettings = readSheetSettings();
  if (sheetView && initialSheetSettings.length >= comparisonLength * 1.45) stage.dataset.longSheet = '';
  const mechanism = profile ? makeCutting(rotor, shell, core, tool, inspection, sheetView, pitch, !!machine, initialSheetSettings.length) : undefined;
  if (mechanism) {
    group.position.z = cutterZ;
    scene.add(mechanism.rig);
    mechanism.setMarkers(initiallyMarked);
    mechanism.setRollers(!initiallyHidden);
  }
  const machineBody = machine ? makeMachineBody(machine) : undefined;
  if (machineBody) scene.add(machineBody.frame);
  const roomFloor = machine ? machineBenchY : nipFloor;
  const optics = profile ? { cutterZ, anvilZ, anvilRadius: tool === 'd' ? shearRadii.anvil.crown : anvilRadius,
    floor: roomFloor, sheet: feedShadow, profile } : undefined;
  const cue = params.get('cue');
  const previewCue = cue === 'highlight' || cue === 'label' || cue === 'gloss' ? cue : 'once';
  let firstFeed = true, firstDrive = true, gripCueStrength = 0;
  const feedIntroKey = 'noodle-earth:preview-gesture:v1';
  const driveIntroKey = 'noodle-earth:preview-crank-guide:v1';
  const gripCue = stage.querySelector<HTMLElement>('[data-grip-cue]')!;
  if (preview) {
    stage.dataset.preview = previewCue;
    stage.setAttribute('aria-label', 'NOODLE EARTH');
    try {
      firstFeed = localStorage.getItem(feedIntroKey) !== 'seen';
      firstDrive = previewCue !== 'once' || localStorage.getItem(driveIntroKey) !== 'seen';
    } catch { /* Intro remains usable without storage. */ }
    gripCue.hidden = false;
    gripCueStrength = firstDrive && (previewCue === 'once' || previewCue === 'gloss') ? 1 : 0;
    machineBody?.setGripCue(gripCueStrength);
  }
  stage.dataset.phase = phase;
  stage.dataset.view = view;
  if (machine) stage.dataset.machine = machine.model;
  let exhibition: ReturnType<typeof makeExhibition> | undefined;
  let thickDough: ReturnType<typeof makeDough> | undefined;
  scene.add(group);
  if (oldDough) scene.add(oldDough);

  const lighting = document.querySelector<HTMLFieldSetElement>('#lighting')!;
  const warmResin = resin.color.clone();
  const warmAttenuation = resin.attenuationColor.clone();
  scene.environmentIntensity = 1.15;
  function selectPreset(mode: Preset) {
    const newRoom = isExhibition(mode);
    if (oldDough) oldDough.visible = !newRoom;
    if (thickDough) thickDough.visible = newRoom;
    if (exhibition) exhibition.room.visible = newRoom;
    if (studio) studio.room.visible = mode === 'a';
    if (gallery) gallery.room.visible = mode === 'b' || mode === 'c';
    shell.geometry = cuttingGeometry ?? oldGeometry;
    if (mode === 'a') {
      if (!studio) {
        studio = makeStudio(renderer);
        if (sheetView) {
          const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24),
            new THREE.MeshStandardMaterial({ color: 0x39312d, roughness: .9 }));
          floor.rotation.x = -Math.PI / 2;
          floor.position.y = roomFloor;
          studio.room.add(floor);
        }
        scene.add(studio.room);
      }
      scene.environment = studio.environment;
      resin.color.copy(warmResin);
      resin.attenuationColor.copy(warmAttenuation);
    } else if (mode === 'b' || mode === 'c') {
      if (!gallery) {
        gallery = makeGallery(renderer, mechanism ? roomFloor : undefined);
        scene.add(gallery.room);
      }
      scene.environment = gallery.setLight(mode);
      resin.color.setHex(0xffffff);
      resin.attenuationColor.setHex(0xffffff);
      gallery.setOptics(resin, shell.visible && phase === '0');
    } else {
      if (!exhibition) {
        exhibition = makeExhibition(renderer, optics);
        scene.add(exhibition.room);
      }
      if (phase === '0' && !thickDough) {
        thickDough = makeDough(true);
        scene.add(thickDough);
      }
      const { environment, geometry } = exhibition.setLight(mode);
      shell.geometry = cuttingGeometry ?? geometry;
      scene.environment = environment;
      resin.color.setHex(0xffffff);
      resin.attenuationColor.setHex(0xffffff);
      exhibition.setOptics(resin, shell.visible);
    }
    stage.dataset.preset = mode;
  }
  const requested = params.get('light');
  const initialPreset = isPreset(requested) ? requested : 'c1';
  if (inspection && mechanism) {
    scene.background = new THREE.Color(0xe0e4e0);
    group.visible = false;
    mechanism.setRollers(false);
    scene.add(makeInspection(), new THREE.HemisphereLight(0xffffff, 0x586763, 2.05));
    const key = new THREE.DirectionalLight(0xfff1dc, 2.7);
    key.position.set(1.4, 3, 2);
    scene.add(key);
    stage.dataset.preset = initialPreset;
  } else selectPreset(initialPreset);
  lighting.querySelector<HTMLInputElement>(`[value="${initialPreset}"]`)!.checked = true;
  lighting.addEventListener('change', (event) => {
    const input = event.target;
    if (lost || !(input instanceof HTMLInputElement) || !isPreset(input.value)) return;
    selectPreset(input.value);
    params.set('light', input.value);
    history.replaceState(null, '', `?${params}`);
    renderer.render(scene, camera);
  });
  lighting.hidden = inspection;
  if (mechanism && !inspection && !process && !reactionView && !sheetView) {
    const select = document.querySelector<HTMLSelectElement>('#tool-profile')!;
    select.value = tool;
    select.parentElement!.hidden = false;
    select.addEventListener('change', () => {
      params.set('tool', parseTool(select.value));
      location.search = params.toString();
    });
    const cutView = document.querySelector<HTMLAnchorElement>('#cut-view')!;
    function updateViewLink() {
      const target = new URLSearchParams(params);
      if (macro || meshing) target.set('view', 'nip');
      else target.set('view', tool === 'd' ? 'mesh' : 'cut');
      cutView.href = '?' + target;
    }
    updateViewLink();
    lighting.addEventListener('change', updateViewLink);
    cutView.textContent = macro || meshing ? '全景に戻る' : '噛み合わせの接写';
    cutView.hidden = false;
    const sheetLink = document.querySelector<HTMLAnchorElement>('#sheet-view')!;
    function updateSheetLink() { sheetLink.href = `?view=sheet&light=${stage.dataset.preset}`; }
    updateSheetLink();
    sheetLink.hidden = false;
    lighting.addEventListener('change', updateSheetLink);
  }

  const camera = new THREE.OrthographicCamera();
  let angle = phase === '0' ? -23 : meshing ? -31 : macro ? -16 : alternate ? 31 : -24;
  let paused = reducedMotion.matches;
  let packingView = 0;
  let lost = false;

  function placeCamera() {
    const yaw = THREE.MathUtils.degToRad(angle);
    if (phase === '0') {
      camera.position.set(Math.sin(yaw) * 7, 1.83, Math.cos(yaw) * 7);
      camera.lookAt(0, -.08, -.1);
      camera.rotateZ(-.04);
    } else if (machine) {
      const drive = machine.camera === 'drive';
      const cut = machine.camera === 'cut';
      const inlet = machine.camera === 'inlet';
      const target = new THREE.Vector3(drive ? 1.39 - rollerInset(pitch) : driveMode && machine.camera === 'three-quarter' ? .38 : .18,
        drive ? .02 : inlet ? .31 : cut ? -.24 : -.59, .08);
      const direction = machine.camera === 'front' ? new THREE.Vector3(0, .83, 7)
        : drive ? new THREE.Vector3(5.75, 1.18, 2.48)
        : inlet ? new THREE.Vector3(.66, 2.9, 4.6)
        : cut ? new THREE.Vector3(.62, 1.27, 4.8) : new THREE.Vector3(3.02, 1.93, 6.3);
      const storageFraming = machine.camera === 'three-quarter' || machine.camera === 'front'
        ? THREE.MathUtils.smoothstep(packingView, 0, 1) : 0;
      target.y -= .64 * storageFraming;
      target.x -= .85 * storageFraming;
      target.z += .10 * storageFraming;
      direction.y += .42 * storageFraming;
      camera.position.copy(target).add(direction);
      camera.lookAt(target);
    } else if (sheetView) {
      const target = new THREE.Vector3(0, sheetFeed ? .48 : sheetLanding ? -1.27 : sheetDetail ? -.13 : -.76, .05);
      const angle = sheetFeed ? new THREE.Vector3(-1.25, 2.5, 4.6) : sheetLanding ? new THREE.Vector3(-1.30, 1.5, 4.6) : sheetDetail ? new THREE.Vector3(-.90, 1.30, 3.4)
        : new THREE.Vector3(-2.15, 1.82, 5.8);
      camera.position.copy(target).add(angle);
      camera.lookAt(target);
    } else if (reactionView) {
      const target = new THREE.Vector3(-1.05, -.055, .09);
      camera.position.copy(target).add(new THREE.Vector3(-2.3, 2.25, 5.1));
      camera.lookAt(target);
    } else if (inspection || process) {
      const target = new THREE.Vector3(.045, -.065, .042);
      camera.position.copy(target).add(inspection ? new THREE.Vector3(.62, .42, 1.85)
        : new THREE.Vector3(.41, 1.27, 2.6));
      camera.lookAt(target);
    } else if (meshing) {
      const target = new THREE.Vector3(-1.12, .18, -.04);
      camera.position.set(Math.sin(yaw) * 5, 6.3, Math.cos(yaw) * 4).add(target);
      camera.lookAt(target);
    } else if (macro) {
      // Aim at the left dye-free edge of the sheet where the receiving grooves are exposed.
      const target = new THREE.Vector3(-.86, .08, .08);
      camera.position.set(Math.sin(yaw) * 7, 4.25, Math.cos(yaw) * 7).add(target);
      camera.lookAt(target);
    } else {
      camera.position.set(Math.sin(yaw) * 7, alternate ? 4.65 : 1.58, Math.cos(yaw) * 7);
      camera.lookAt(0, alternate ? .04 : -.13, .13);
    }
  }
  placeCamera();

  const cueProjection = new THREE.Vector3();
  let positionSceneDrive = () => {};
  function resize() {
    const { clientWidth: width, clientHeight: height } = stage;
    if (width < 1 || height < 1) return;
    const aspect = width / height;
    const viewWidth = machine ? machine.camera === 'drive' ? Math.max(1.87, 1.82 * aspect)
      : machine.camera === 'inlet' ? Math.max(1.42, 1.35 * aspect)
      : machine.camera === 'cut' ? Math.max(1.39, 1.54 * aspect) : Math.max(driveMode ? 4.05 : 3.72, 4.22 * aspect)
      : sheetView ? sheetFeed ? Math.max(1.55, 1.30 * aspect) : sheetLanding ? Math.max(2.02, 2.14 * aspect) : sheetDetail ? Math.max(1.3, 1.37 * aspect) : Math.max(2.02, 3.25 * aspect)
      : reactionView ? Math.max(1.6, 1.36 * aspect) : inspection || process ? Math.max(.76, .95 * aspect) : meshing ? Math.max(.96, .78 * aspect) : macro ? Math.max(.94, .76 * aspect)
      : Math.max(phase === '1' ? 4.30 : 4.35, (phase === '1' ? 4.05 : 3.67) * aspect);
    camera.left = -viewWidth / 2;
    camera.right = viewWidth / 2;
    camera.top = viewWidth / aspect / 2;
    camera.bottom = -camera.top;
    camera.near = .1;
    camera.far = 40;
    camera.updateProjectionMatrix();
    const pixelBudget = aspect < .8 ? 920_000 : 1_650_000;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75, Math.sqrt(pixelBudget / (width * height))));
    renderer.transmissionResolutionScale = aspect < .8 ? .65 : .78;
    renderer.setSize(width, height, false);
    camera.updateMatrixWorld();
    stockSupply?.resize();
    positionSceneDrive();
    if (preview) updateGripCue(0);
    paintStock();
    if (!lost) renderer.render(scene, camera);
  }

  const panel = document.querySelector<HTMLDetailsElement>('#optics')!;
  const form = panel.querySelector<HTMLFormElement>('form')!;
  const metrics = document.querySelector<HTMLElement>('#metrics')!;
  if (debug && !inspection) {
    panel.hidden = false;
    const bands = form.querySelector<HTMLInputElement>('[name=bands]')!;
    const hide = form.querySelector<HTMLInputElement>('[name=hide]')!;
    const angleInput = form.querySelector<HTMLInputElement>('[name=angle]')!;
    bands.closest('label')!.hidden = !mechanism;
    bands.checked = initiallyMarked;
    hide.checked = initiallyHidden;
    angleInput.min = '-48';
    angleInput.max = '48';
    angleInput.defaultValue = String(angle);
    form.querySelector<HTMLInputElement>('[name=pause]')!.checked = paused;
    const read = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    const synchronize = () => {
      resin.ior = read('ior').valueAsNumber;
      resin.roughness = read('roughness').valueAsNumber;
      resin.thickness = read('thickness').valueAsNumber;
      resin.transmission = read('transmission').valueAsNumber;
      scene.environmentIntensity = read('light').valueAsNumber;
      angle = read('angle').valueAsNumber;
      shell.visible = !read('hide').checked;
      mechanism?.setRollers(shell.visible);
      mechanism?.setMarkers(read('bands').checked);
      gallery?.setOptics(resin, shell.visible && phase === '0');
      exhibition?.setOptics(resin, shell.visible);
      paused = read('pause').checked;
      for (const output of form.querySelectorAll('output')) {
        const input = output.previousElementSibling as HTMLInputElement;
        output.value = input.value;
      }
      placeCamera();
    };
    form.addEventListener('input', synchronize);
    form.addEventListener('reset', () => requestAnimationFrame(() => {
      read('pause').checked = reducedMotion.matches;
      synchronize();
    }));
    synchronize();
  }
  reducedMotion.addEventListener('change', (event) => {
    paused = event.matches;
    form.querySelector<HTMLInputElement>('[name=pause]')!.checked = paused;
  });

  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    lost = true;
    status.textContent = 'グラフィックス接続が切れました。復旧を待つか、ページを再読み込みしてください。';
    status.hidden = false;
  });
  canvas.addEventListener('webglcontextrestored', () => location.reload());

  let elapsedFeed = 0;
  let playbackRate = .4;
  let reactionRate = 1;
  let sheetRate = 1;
  let sheetRotorOffset = 0;
  let sheetSettings = initialSheetSettings;
  let outline = makeOutline(outlineMode, sheetSettings.length, pitch);
  let coast = parseCoast(params.get('coast'));
  let sheetPlaybackEnd = 11;
  function makeCurrentSheet() {
    const sample = makeSheet(params.get('gain') === '3', sheetSettings, pitch, finish, outlineMode, machine?.model, coast);
    const timing = sample(0);
    sheetPlaybackEnd = Math.max(11, timing.motionEnd + .5, timing.driveStopAt);
    return sample;
  }
  let sampleSheet = sheetView && !driveMode ? makeCurrentSheet() : undefined;
  let refreshSheet = false;
  function prepareSheet() {
    if (refreshSheet || !sampleSheet) {
      sampleSheet = makeCurrentSheet();
      refreshSheet = false;
    }
    return sampleSheet;
  }
  let sheetSample: SheetPose | undefined;
  let feeding = !driveMode && flourLevel !== 'history';
  let live: ReturnType<typeof makeInteractiveSheet> | undefined;
  let crankInput: ReturnType<typeof bindCrankInput> | undefined;
  let stockSupply: ReturnType<typeof makeStockSupply> | undefined;
  let stockPreview: ReturnType<NonNullable<typeof mechanism>['makeStockPreview']> | undefined;
  type StockSnapshot = ReturnType<NonNullable<typeof stockSupply>['snapshot']>;
  type StockMesh = NonNullable<typeof stockPreview>;
  const waitingStock: { sheet: StockSnapshot; mesh: StockMesh; lift: number; paintedLift: number }[] = [];
  const stockMeshPool: StockMesh[] = [];
  const stockCapacity = 3;
  let activeStock: StockSnapshot | undefined;
  let approachLift = 0, lastApproachLift = 0;
  let driveRequested = false, storageRequested = false, cleaningRequested = false;
  let paintedStock = -1, waitingForNextSheet = false, sheetFromStock = false;
  let capturedCut: CapturedCut | undefined;
  let speedSetting = 1;
  let holdPosition = parseHoldPosition(params.get('hold'));
  let intake = parseIntake(params.get('intake'));
  let liveSettingsChanged = false;
  let lastSavedAngle = 0;
  let comparison = false;
  let cleanRun: { mode: CleaningMode; seconds: number } | undefined;
  const cleaning = flour ? makeFlourCleaning(scene, pitch, roomFloor) : undefined;
  const historyKey = 'noodle-earth:flour:v1:' + [pitch.scale, pitch.rollerLanes, pitch.firstLane, machine?.model].join('/');
  function readHistory() {
    try {
      const raw = localStorage.getItem(historyKey);
      if (!raw) return undefined;
      const stored = JSON.parse(raw) as { offset: number; density: string };
      if (!Number.isFinite(stored.offset) || typeof stored.density !== 'string') return undefined;
      const bytes = atob(stored.density);
      if (bytes.length === flourSize.x * flourSize.angle) {
        return { offset: stored.offset, density: Uint8Array.from(bytes, c => c.charCodeAt(0)) };
      }
    } catch { /* Storage is optional in private browsing. */ }
  }
  function saveHistory(offset: number) {
    if (!flour || flourLevel !== 'history' || comparison) return;
    try {
      localStorage.setItem(historyKey, JSON.stringify({ offset,
        density: btoa(String.fromCharCode(...flour.read())) }));
    } catch { /* Continue with the current surface held in memory. */ }
  }
  function resetFlour(state?: Uint8Array) {
    if (driveMode && machine) {
      live = makeInteractiveSheet(driveMode, machine.model, sheetSettings, outline, pitch, finish, coast, flourLevel, sheetRotorOffset, state);
      live.setAuto(speedSetting);
      live.setIntake(intake);
      lastSavedAngle = sheetRotorOffset;
      liveSettingsChanged = false;
      sheetFromStock = false;
      if (capturedCut) {
        capturedCut = undefined;
        mechanism?.setStockCut();
      }
      return;
    }
    if (sampleSheet) flour?.reset(flourLevel, outline, sampleSheet, sheetRotorOffset, state,
      flourLevel === 'history' ? sheetPlaybackEnd : undefined);
  }
  const saved = sheetView && flourLevel === 'history' ? readHistory() : undefined;
  if (saved) sheetRotorOffset = saved.offset;
  resetFlour(saved?.density);
  const packing = live && mechanism && makeNoodlePacking(scene);
  const packingInProgress = () => !!packing?.busy;
  let reactionMode = parseReaction(params.get('reaction'));
  let gain = params.get('gain') === '3' ? 3 : 1;
  let getReaction = reactionView ? makeReaction(reactionMode) : undefined;
  let reactionSample: ReactionSample | undefined;
  const reactionControls = document.querySelector<HTMLElement>('#reaction-controls')!;
  const readout = reactionControls.querySelector('output')!;
  function poseReaction(seconds: number) {
    if (!getReaction) return;
    reactionSample = getReaction(seconds);
    mechanism?.frame(seconds, reactionSample, gain);
    readout.textContent = `モデル値　圧縮負荷 ${(reactionSample.squeeze * 100).toFixed(1)}　軸間差 ${(Math.abs(reactionSample.opening) < .000005 ? 0 : reactionSample.opening * 1000).toFixed(2)} ×10⁻³　回転 ${(reactionSample.speed * 100).toFixed(1)}%`;
  }
  if (reactionView) {
    reactionControls.hidden = false;
    const select = reactionControls.querySelector<HTMLSelectElement>('#reaction-mode')!;
    const gainInput = reactionControls.querySelector<HTMLInputElement>('#reaction-gain')!;
    select.value = reactionMode;
    gainInput.checked = gain === 3;
    const replay = () => {
      elapsedFeed = 0;
      paused = false;
      poseReaction(0);
      renderer.render(scene, camera);
    };
    select.addEventListener('change', () => {
      reactionMode = parseReaction(select.value);
      getReaction = makeReaction(reactionMode);
      params.set('reaction', reactionMode);
      history.replaceState(null, '', `?${params}`);
      replay();
    });
    gainInput.addEventListener('change', () => {
      gain = gainInput.checked ? 3 : 1;
      if (gain === 3) params.set('gain', '3');
      else params.delete('gain');
      history.replaceState(null, '', `?${params}`);
      poseReaction(elapsedFeed);
      renderer.render(scene, camera);
    });
    reactionControls.querySelector('[data-reaction-replay]')!.addEventListener('click', replay);
    const rate = reactionControls.querySelector<HTMLButtonElement>('[data-reaction-rate]')!;
    rate.addEventListener('click', () => {
      reactionRate = reactionRate === 1 ? .4 : 1;
      rate.textContent = reactionRate === 1 ? '0.4倍速にする' : '通常速度にする';
    });
    poseReaction(0);
  }
  function paintStock() {
    if (!stockSupply || !stockPreview) return;
    stockPreview.show(stockSupply.visible() && (preview || !cleanRun));
    if (!stockSupply.visible()) return;
    const next = stockSupply.revision();
    const lift = preview && stockSupply.landing() ? approachLift : 0;
    if (next === paintedStock && lift === lastApproachLift) return;
    const placement = stockSupply.placement;
    stockPreview.pose(outline, stockSupply.parked() && !stockSupply.keepsParkedShape() ? undefined : lift > 0
      ? (material, x, fiber, y, z, out) => {
          placement(material, x, fiber, y, z, out);
          out.y += lift;
          out.z += lift * .68;
        }
      : placement);
    lastApproachLift = lift;
    paintedStock = next;
  }
  function poseSheet(seconds: number, cleaningOffset?: number) {
    const sample = live?.read() ?? sampleSheet?.(seconds);
    if (!sample) return;
    sheetSample = sample;
    if (cleaningOffset === undefined) {
      if (live) {
        const surface = live.readFlour();
        if (surface) flour?.replace(surface);
      } else flour?.pose(seconds);
    }
    mechanism?.frame(seconds, sheetSample, gain, sheetRotorOffset + (cleaningOffset ?? 0), capturedCut?.outline ?? outline, sheetFromStock ? 1 : 0,
      sheetFromStock ? (preview ? activeStock?.placementForFeed(sheetSample.travel) : stockSupply?.placementForFeed(sheetSample.travel)) : undefined);
    if (mechanism && machineBody) machineBody.pose(rotor.rotation.x, mechanism.rear.rotation.x,
      sheetSample.bearing * gain, sheetSample.squeeze);
  }
  function advanceCleaning(seconds: number) {
    if (!cleanRun || !cleaning || !flour) return;
    if (seconds < cleanRun.seconds) return;
    const duration = cleaningDuration(cleanRun.mode);
    cleanRun.seconds = Math.min(duration, seconds);
    const currentTravel = sheetSample?.rotorTravel ?? 0;
    const turn = cleaningTravel(cleanRun.mode, cleanRun.seconds);
    poseSheet(elapsedFeed, turn);
    cleaning.advance(cleanRun.seconds, currentTravel + sheetRotorOffset, flour.replace);
    if (cleanRun.seconds >= duration) {
      sheetRotorOffset += turn;
      live?.replaceFlour(sheetRotorOffset, flour.read());
      saveHistory(sheetRotorOffset + currentTravel);
      cleanRun = undefined;
    }
  }
  let updateFlourControls = () => {};
  if (sheetView) {
    const controls = document.querySelector<HTMLElement>('#sheet-controls')!;
    controls.hidden = preview;
    const flourSelect = controls.querySelector<HTMLSelectElement>('[name="flour"]')!;
    flourSelect.value = flourLevel;
    flourSelect.addEventListener('change', () => {
      flourLevel = parseFlour(flourSelect.value);
      params.set('flour', flourLevel);
      history.replaceState(null, '', `?${params}`);
      comparison = false;
      passes.value = 'live';
      cleanRun = undefined;
      cleaning?.hide();
      elapsedFeed = 0;
      feeding = !live && flourLevel !== 'history';
      const stored = flourLevel === 'history' ? readHistory() : undefined;
      sheetRotorOffset = stored?.offset ?? 0;
      resetFlour(stored?.density);
      stockSupply?.show();
      paintStock();
      poseSheet(0);
      setSheetControls();
      updateSheetLinks();
      renderer.render(scene, camera);
    });
    const machineLink = controls.querySelector<HTMLAnchorElement>('[data-machine-link]')!;
    const machinePanel = document.querySelector<HTMLFormElement>('#machine-controls')!;
    if (machine) {
      machinePanel.hidden = preview;
      for (const [name, value] of [['machine', machine.model], ['width', machine.size], ['angle', machine.camera]]) {
        const select = machinePanel.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
        select.value = value;
        select.addEventListener('change', () => {
          params.set('view', 'sheet');
          params.set(name, select.value);
          location.search = params.toString();
        });
      }
      const stress = machinePanel.querySelector<HTMLInputElement>('[name="stress"]')!;
      stress.checked = machine.stress;
      stress.closest('label')!.hidden = machine.model !== 'b';
      stress.addEventListener('change', () => {
        if (stress.checked) params.set('stress', '1');
        else params.delete('stress');
        location.search = params.toString();
      });
    }
    const gainInput = controls.querySelector<HTMLInputElement>('#sheet-gain')!;
    const cameraLink = controls.querySelector<HTMLAnchorElement>('[data-sheet-camera]')!;
    const landing = controls.querySelector<HTMLAnchorElement>('[data-sheet-landing]')!;
    const continuous = controls.querySelector<HTMLAnchorElement>('[data-sheet-continuous]')!;
    const rate = controls.querySelector<HTMLButtonElement>('[data-sheet-rate]')!;
    const coastSelect = controls.querySelector<HTMLSelectElement>('[name="coast"]')!;
    coastSelect.value = coast;
    coastSelect.addEventListener('change', () => {
      coast = parseCoast(coastSelect.value);
      live?.setCoast(coast);
      refreshSheet = true;
      params.set('coast', coast);
      history.replaceState(null, '', `?${params}`);
      updateSheetLinks();
    });
    gainInput.checked = gain === 3;
    function updateSheetLinks() {
      const next = new URLSearchParams(params);
      next.set('view', 'sheet');
      if (sheetDetail) next.delete('detail');
      else next.set('detail', '1');
      cameraLink.href = '?' + next;
      cameraLink.textContent = sheetDetail ? '一枚の工程を見る' : '切り口の接写';
      if (sheetLanding) next.delete('detail');
      else next.set('detail', 'landing');
      landing.href = '?' + next;
      landing.textContent = sheetLanding ? '一枚の工程を見る' : '接地の接写';
      continuous.href = `?view=nip&light=${stage.dataset.preset}`;
      const machineTarget = new URLSearchParams({ view: 'sheet', light: stage.dataset.preset ?? 'c1', coast });
      if (!machine) machineTarget.set('machine', 'a');
      machineLink.href = '?' + machineTarget;
      machineLink.textContent = machine ? 'ローラーの試作へ' : '手回し機の試作';
    }
    const modeSelect = controls.querySelector<HTMLSelectElement>('[name="drive"]')!;
    const supplySelect = controls.querySelector<HTMLSelectElement>('[name="supply"]')!;
    supplySelect.closest('label')!.hidden = !live;
    supplySelect.value = supplyPosition ?? 'button';
    supplySelect.addEventListener('change', () => {
      params.set('view', 'sheet');
      params.set('supply', supplySelect.value);
      if (parseSupply(supplySelect.value)) params.set('angle', 'three-quarter');
      location.search = params.toString();
    });
    const speedInput = controls.querySelector<HTMLInputElement>('[name="drive-speed"]')!;
    const speedOutput = controls.querySelector<HTMLOutputElement>('[data-drive-speed]')!;
    const push = controls.querySelector<HTMLButtonElement>('[data-drive-push]')!;
    const scenePush = stage.querySelector<HTMLButtonElement>('[data-scene-drive]')!;
    const hint = controls.querySelector<HTMLElement>('[data-drive-hint]')!;
    const anchors = {
      handle: machineBody?.crankPivot().add(new THREE.Vector3(.07, .48, .03)) ?? new THREE.Vector3(1.35, .48, .48),
      roller: new THREE.Vector3(.28, .43, .53),
      guide: new THREE.Vector3(.43, 1.02, -.20),
    };
    const isSceneHold = () => holdPosition !== 'button' && holdPosition !== 'grip';
    let pressOwner: HTMLButtonElement | undefined;
    let heldPointer: number | undefined;
    const projectedHold = new THREE.Vector3();
    positionSceneDrive = () => {
      if (scenePush.hidden || !isSceneHold()) return;
      const { clientWidth: width, clientHeight: height } = stage;
      if (preview && machineBody) {
        const angle = machineBody.readDrive().handle;
        let left = width, right = 0, top = height, bottom = 0;
        // Sample one complete orbit in a fixed phase at both ends of the grip.
        // The resulting rectangle covers the arm and remains independent of rotation.
        for (let step = 0; step < 24; step++) for (const axial of [-.25, .25]) {
          projectedHold.copy(machineBody.crankWorld(step * Math.PI / 12 - angle, axial)).project(camera);
          const x = (projectedHold.x + 1) * width / 2;
          const y = (1 - projectedHold.y) * height / 2;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
        left = Math.max(0, left - 26);
        right = Math.min(width, right + 26);
        top = Math.max(0, top - 24);
        bottom = Math.min(height, bottom + 24);
        scenePush.style.width = right - left + 'px';
        scenePush.style.height = bottom - top + 'px';
        scenePush.style.left = (right + left) / 2 + 'px';
        scenePush.style.top = (bottom + top) / 2 + 'px';
        return;
      }
      const position = holdPosition === 'roller' ? anchors.roller : holdPosition === 'guide' ? anchors.guide : anchors.handle;
      projectedHold.copy(position).project(camera);
      const x = THREE.MathUtils.clamp((projectedHold.x + 1) * width / 2, 53, Math.max(53, width - 53));
      const y = (1 - projectedHold.y) * height / 2;
      // Keep inspection close-ups usable even if their world anchor is outside the frame.
      const floor = controls.offsetTop - 38;
      scenePush.style.left = x + 'px';
      scenePush.style.top = THREE.MathUtils.clamp(y, Math.min(190, Math.max(40, height * .24)), Math.max(40, floor)) + 'px';
    };
    const holdSelect = controls.querySelector<HTMLSelectElement>('[name="hold"]')!;
    const intakeSelect = controls.querySelector<HTMLSelectElement>('[name="intake"]')!;
    holdSelect.value = holdPosition;
    intakeSelect.value = intake;
    intakeSelect.closest('label')!.hidden = !live;
    intakeSelect.addEventListener('change', () => {
      intake = parseIntake(intakeSelect.value);
      live?.setIntake(intake);
      params.set('intake', intake);
      history.replaceState(null, '', `?${params}`);
    });
    holdSelect.addEventListener('change', () => {
      releaseHold();
      crankInput?.release();
      holdPosition = parseHoldPosition(holdSelect.value);
      params.set('hold', holdPosition);
      history.replaceState(null, '', `?${params}`);
      showDriveControls();
    });
    const options = controls.querySelector<HTMLElement>('#sheet-options')!;
    const optionsToggle = controls.querySelector<HTMLButtonElement>('[data-sheet-options-toggle]')!;
    if (live) {
      options.hidden = true;
      optionsToggle.hidden = false;
      optionsToggle.addEventListener('click', () => {
        options.hidden = !options.hidden;
        optionsToggle.setAttribute('aria-expanded', String(!options.hidden));
      });
    }
    function setSpeed(value: number, userInput = false) {
      speedInput.value = String(Math.round(Math.max(0, Math.min(1.5, value)) * 100));
      speedSetting = speedInput.valueAsNumber / 100;
      speedOutput.value = speedInput.value + '%';
      live?.setAuto(speedSetting);
      if (userInput && speedSetting > 0) startParkedStock();
    }
    function showDriveControls() {
      modeSelect.value = driveMode ?? 'auto';
      if (driveMode) canvas.dataset.driver = driveMode;
      speedInput.closest('label')!.hidden = driveMode !== 'd';
      holdSelect.closest('label')!.hidden = driveMode !== 'c';
      push.hidden = driveMode !== 'c' || holdPosition !== 'button';
      hint.hidden = !driveMode || (driveMode === 'c' && holdPosition !== 'grip');
      setSheetControls();
      positionSceneDrive();
      hint.textContent = driveMode === 'a' ? 'グリップをつかんで円を描く'
        : driveMode === 'b' ? '画面を右へドラッグ' : driveMode === 'c' ? 'グリップを押し続ける'
        : '速度を調整。グリップを回しても調整できます。';
    }
    modeSelect.addEventListener('change', () => {
      const selected = parseDrive(modeSelect.value);
      if (selected && live) {
        releaseHold();
        crankInput?.release();
        driveMode = selected;
        live.setMode(selected);
        params.set('drive', selected);
        history.replaceState(null, '', `?${params}`);
        showDriveControls();
        updateSheetLinks();
        return;
      }
      if (selected) {
        params.set('view', 'sheet');
        params.set('drive', selected);
        if (!machine) params.set('machine', 'a');
        if (!machine || machine.camera === 'front' || machine.camera === 'cut' || machine.camera === 'inlet') params.set('angle', 'three-quarter');
      } else {
        params.delete('drive');
      }
      location.search = params.toString();
    });
    if (live && machineBody) {
      crankInput = bindCrankInput(canvas, camera, machineBody, {
        mode: () => driveMode === 'c' && holdPosition !== 'grip' ? undefined : driveMode,
        enabled: () => !cleanRun && !packing?.busy && !stockSupply?.busy() && (stockSupply?.released() ?? true),
        turn: radians => { paused = false; if (radians > 0) startParkedStock(); live?.turn(radians); },
        press: value => {
          if (value) { paused = false; startParkedStock(); }
          live?.press(value);
        },
        release: () => live?.release(),
        trim: delta => setSpeed(speedSetting + delta, true),
      });
    }
    function releaseHold() {
      const owner = pressOwner, pointer = heldPointer;
      pressOwner = undefined;
      heldPointer = undefined;
      owner?.classList.remove('holding');
      if (pointer !== undefined && owner?.hasPointerCapture(pointer)) owner.releasePointerCapture(pointer);
      if (owner) { driveRequested = false; live?.release(); }
    }
    for (const button of [push, scenePush]) {
      const begin = () => {
        if (pressOwner || button.disabled || button.hidden) return false;
        pressOwner = button;
        button.classList.add('holding');
        paused = false;
        if (preview) driveRequested = true;
        else {
          startParkedStock();
          live?.press(true);
        }
        return true;
      };
      for (const type of ['contextmenu', 'selectstart', 'dragstart']) {
        button.addEventListener(type, event => event.preventDefault());
      }
      button.addEventListener('pointerdown', event => {
        if (event.button !== 0 || (!event.isPrimary && !(preview && event.pointerType === 'touch'))) return;
        event.preventDefault();
        if (!begin()) return;
        heldPointer = event.pointerId;
        button.setPointerCapture(heldPointer);
      });
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
        button.addEventListener(name, event => {
          if (pressOwner === button && heldPointer === event.pointerId) releaseHold();
        });
      }
      button.addEventListener('blur', () => { if (pressOwner === button && heldPointer === undefined) releaseHold(); });
      button.addEventListener('keydown', event => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        if (!event.repeat) begin();
      });
      button.addEventListener('keyup', event => {
        if ((event.key === ' ' || event.key === 'Enter') && pressOwner === button && heldPointer === undefined) releaseHold();
      });
    }
    window.addEventListener('blur', releaseHold);
    window.addEventListener('pagehide', releaseHold);
    document.addEventListener('visibilitychange', () => { if (document.hidden) releaseHold(); });
    setSpeed(1);
    speedInput.addEventListener('input', () => setSpeed(speedInput.valueAsNumber / 100, true));
    const insert = controls.querySelector<HTMLButtonElement>('[data-sheet-replay]')!;
    const cleanButton = controls.querySelector<HTMLButtonElement>('[data-flour-clean]')!;
    const storeButton = controls.querySelector<HTMLButtonElement>('[data-store-noodles]')!;
    storeButton.hidden = !packing;
    const cleanMode = controls.querySelector<HTMLSelectElement>('[name="flour-cleaning"]')!;
    const passes = controls.querySelector<HTMLSelectElement>('[name="flour-passes"]')!;
    const footer = stage.querySelector<HTMLElement>('#preview-controls')!;
    const previewInsert = footer.querySelector<HTMLButtonElement>('[data-preview-insert]')!;
    const previewHint = footer.querySelector<HTMLElement>('[data-preview-hint]')!;
    let keyboardInsertion = false;
    if (preview) {
      footer.append(storeButton, cleanButton);
      footer.hidden = false;
      previewInsert.addEventListener('click', () => {
        keyboardInsertion = stockSupply?.assist() ?? false;
      });
    }
    function setSheetControls() {
      const parked = preview ? waitingStock.length > 0 : stockSupply?.parked() ?? false;
      const held = stockSupply && !stockSupply.released();
      const storing = packingInProgress();
      insert.disabled = storing || (parked && (driveMode !== 'd' || !!held)) || !!cleanRun || (stockSupply?.busy() ?? false) || (live ? live.busy() : feeding && flourLevel === 'history');
      insert.textContent = parked ? '麺帯を送る' : live || flourLevel === 'history' ? '麺帯を入れる' : '最初から再生';
      cleanButton.disabled = !preview && (storing || parked || !!cleanRun || (stockSupply?.busy() ?? false) || (live ? live.busy() || (sheetSample?.speed ?? 0) > 0 : feeding && flourLevel === 'history'));
      storeButton.disabled = !preview && (!packing?.pending || storing || !!cleanRun || !!live?.busy() || !!stockSupply?.busy() || !!held);
      storeButton.textContent = storing ? '収納中…' : 'しまう';
      storeButton.setAttribute('aria-busy', String(storing));
      flourSelect.disabled = storing;
      passes.disabled = storing;
      push.disabled = storing || !!cleanRun || !!stockSupply?.busy() || !!held;
      push.textContent = parked ? '押して製麺する' : '押して回す';
      scenePush.disabled = !preview && push.disabled;
      const wasHidden = scenePush.hidden;
      scenePush.hidden = preview ? !live : !live || driveMode !== 'c' || !isSceneHold() || push.disabled ||
        !(parked || sheetSample?.supported || pressOwner === scenePush);
      if (wasHidden && !scenePush.hidden) positionSceneDrive();
      if (scenePush.hidden && pressOwner === scenePush) releaseHold();
      if (preview) {
        storeButton.hidden = false;
        cleanButton.hidden = false;
        scenePush.hidden = !live;
        storeButton.textContent = storing ? '収納中…' : storageRequested ? '収納待ち…' : 'しまう';
        cleanButton.textContent = cleanRun ? '粉を落としています…' : cleaningRequested ? '清掃待ち…' : '粉を落とす';
        storeButton.setAttribute('aria-busy', String(storing || storageRequested));
        cleanButton.setAttribute('aria-busy', String(!!cleanRun || cleaningRequested));
        previewInsert.hidden = !stockSupply?.available();
        const hint = firstFeed && stockSupply?.available() ? '手前の麺帯を持ち上げ、上の透明なガイドへ' : '';
        previewHint.hidden = !hint;
        if (previewHint.textContent !== hint) previewHint.textContent = hint;
        // The keyboard insertion aid may disappear after activation; hand its
        // focus over to the drive once the sheet is ready.
        if (parked && keyboardInsertion) {
          keyboardInsertion = false;
          scenePush.focus({ preventScroll: true });
        }
      }
    }
    storeButton.addEventListener('click', () => {
      if (preview) {
        if (!packing || packing.busy || storageRequested) return;
        // Keep the request for the sheet already in the rollers even if
        // the finished pile fits in a box before that sheet lands.
        storageRequested = waitingForNextSheet;
        startPreviewStorage();
        paused = false;
        setSheetControls();
        return;
      }
      if (storeButton.disabled || !packing?.start(reducedMotion.matches)) return;
      crankInput?.release();
      live?.release();
      paused = false;
      setSheetControls();
    });
    cleanButton.addEventListener('click', () => {
      if (preview) {
        if (!flour?.hasDeposit() || cleanRun || cleaningRequested) return;
        cleaningRequested = true;
        paused = false;
        setSheetControls();
        return;
      }
      if (!cleaning || !flour || cleanButton.disabled) return;
      crankInput?.release();
      feeding = false;
      const mode = cleanMode.value as CleaningMode;
      cleanRun = { mode, seconds: 0 };
      cleaning.begin(flour.read(), mode);
      paused = false;
      setSheetControls();
    });
    passes.addEventListener('change', () => {
      const feed = prepareSheet();
      if (!feed) return;
      cleanRun = undefined;
      cleaning?.hide();
      comparison = passes.value !== 'live';
      flourLevel = 'history';
      flourSelect.value = 'history';
      params.delete('flour');
      history.replaceState(null, '', params.size ? `?${params}` : location.pathname);
      const state = comparison ? flourHistory(pitch, outline, feed, Number(passes.value), sheetPlaybackEnd) : readHistory();
      sheetRotorOffset = state?.offset ?? 0;
      elapsedFeed = 0;
      feeding = false;
      resetFlour(state?.density);
      stockSupply?.show();
      paintStock();
      poseSheet(0);
      setSheetControls();
      updateSheetLinks();
      renderer.render(scene, camera);
    });
    function replaySheet(fromStock = false) {
      if (cleanRun || packing?.busy) return;
      if (live) {
        if (live.busy()) return;
        if (liveSettingsChanged) {
          sheetRotorOffset += live.read().rotorTravel;
          resetFlour(flour?.read());
        }
        if (!fromStock && stockSupply?.busy()) return;
        if (!fromStock) stockSupply?.hide();
        sheetFromStock = fromStock;
        const nextCut = fromStock && stockSupply?.keepsParkedShape()
          ? captureFeedCut(outline, pitch, stockSupply.feedSections()) : undefined;
        packing?.dismiss();
        mechanism?.setStockCut(nextCut);
        capturedCut = nextCut;
        live.insert(capturedCut);
        waitingForNextSheet = true;
        paintStock();
        paused = false;
        poseSheet(0);
        setSheetControls();
        renderer.render(scene, camera);
        return;
      }
      sheetRotorOffset += sheetSample?.rotorTravel ?? 0;
      prepareSheet();
      resetFlour(flour?.read());
      feeding = true;
      elapsedFeed = 0;
      paused = false;
      poseSheet(0);
      setSheetControls();
      renderer.render(scene, camera);
    }
    function startParkedStock() {
      if (!live || live.busy() || cleanRun || packingInProgress() || !stockSupply?.take()) return false;
      replaySheet(true);
      return true;
    }

    if (live && supplyPosition && machine?.camera === 'three-quarter' && mechanism && machineBody) {
      stockPreview = mechanism.makeStockPreview();
      stockPreview.show(false);
      stockSupply = makeStockSupply(scene, canvas, camera, supplyPosition, parseHandoff(params.get('handoff')), outline.length, outline.width, roomFloor,
        machineBody.stockClearance, controls, {
          enabled: () => !!live && (preview ? waitingStock.length < stockCapacity : !live.busy() && !cleanRun && !packingInProgress()),
          wake: () => { paused = false; },
          allowSecondary: preview,
          parked: () => {
            if (preview && stockSupply?.take()) {
              const mesh = stockMeshPool.pop()!;
              waitingStock.push({ sheet: stockSupply.snapshot(), mesh,
                lift: waitingStock.length * .105, paintedLift: -1 });
              if (waitingStock.length < stockCapacity) stockSupply.show();
              else stockSupply.hide();
            } else if (!preview) live?.release();
            setSheetControls();
          },
        });
      if (preview) for (let slot = 0; slot < stockCapacity; slot++) {
        const mesh = mechanism.makeStockPreview();
        mesh.show(false);
        stockMeshPool.push(mesh);
      }
      canvas.dataset.supply = supplyPosition;
    }
    showDriveControls();
    updateSheetLinks();
    lighting.addEventListener('change', updateSheetLinks);
    insert.addEventListener('click', () => { if (!startParkedStock()) replaySheet(); });
    updateFlourControls = setSheetControls;
    gainInput.addEventListener('change', () => {
      gain = gainInput.checked ? 3 : 1;
      if (gain === 3) params.set('gain', '3');
      else params.delete('gain');
      history.replaceState(null, '', `?${params}`);
      updateSheetLinks();
      if (live) live.setGain(gain);
      else replaySheet();
    });
    const physics = controls.querySelector<HTMLDetailsElement>('#sheet-physics')!;
    for (const [name, value] of [['pitch', pitch.id], ['finish', finish], ['shape', outlineMode]]) {
      const select = physics.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
      select.value = value;
      if (name === 'pitch' && machine) select.closest('label')!.hidden = true;
      select.addEventListener('change', () => {
        params.set('view', 'sheet');
        params.set(name, select.value);
        if (name === 'shape') params.set('length', String(sheetSettings.length));
        location.search = params.toString();
      });
    }
    const lengthPreset = controls.querySelector<HTMLSelectElement>('[name="sheet-length"]')!;
    if (machine) {
      lengthPreset.options[0].text = '従来の長さ';
      lengthPreset.options[1].text = '従来の1.5倍';
      lengthPreset.options[2].text = '標準（従来の2倍）';
      lengthPreset.options[3].text = '従来の3倍';
    }
    const showLength = () => {
      const match = [1, 1.5, 2, 3].find(ratio => Math.abs(ratio * comparisonLength - sheetSettings.length) < .0001);
      lengthPreset.value = match === undefined ? 'custom' : String(match);
    };
    showLength();
    lengthPreset.addEventListener('change', () => {
      if (lengthPreset.value === 'custom') return;
      params.set('view', 'sheet');
      const ratio = Number(lengthPreset.value);
      const length = Math.round(comparisonLength * ratio * 1000) / 1000;
      if (length === standardLength) params.delete('length');
      else params.set('length', String(length));
      location.search = params.toString();
    });
    for (const [name, [, min, max]] of Object.entries(noodleParameters)) {
      const key = name as NoodleControl;
      const baseline = key === 'length' ? standardLength : defaultNoodleValue(key, finish);
      const input = physics.querySelector<HTMLInputElement>(`[name="${key}"]`)!;
      const output = input.nextElementSibling as HTMLOutputElement;
      input.min = String(min); input.max = String(max); input.value = String(sheetSettings[key]);
      output.value = input.value;
      input.addEventListener('input', () => { output.value = input.value; });
      input.addEventListener('change', () => {
        if (input.valueAsNumber === baseline) params.delete(key);
        else params.set(key, input.value);
        params.set('view', 'sheet');
        if (key === 'length') {
          location.search = params.toString();
          return;
        }
        history.replaceState(null, '', `?${params}`);
        sheetSettings = readSheetSettings();
        outline = makeOutline(outlineMode, sheetSettings.length, pitch);
        refreshSheet = true;
        liveSettingsChanged = true;
        showLength();
        updateSheetLinks();
        if (!live) replaySheet();
      });
    }
    const reset = physics.querySelector('button')!;
    reset.addEventListener('click', () => {
      for (const key of Object.keys(noodleParameters) as NoodleControl[]) {
        const input = physics.querySelector<HTMLInputElement>(`[name="${key}"]`)!;
        params.delete(key);
        input.value = String(key === 'length' ? standardLength : defaultNoodleValue(key, finish));
        (input.nextElementSibling as HTMLOutputElement).value = input.value;
      }
      if (sheetSettings.length !== standardLength) {
        params.set('view', 'sheet');
        location.search = params.toString();
        return;
      }
      history.replaceState(null, '', params.size ? `?${params}` : location.pathname);
      sheetSettings = readSheetSettings();
      outline = makeOutline(outlineMode, sheetSettings.length, pitch);
      refreshSheet = true;
      liveSettingsChanged = true;
      showLength();
      updateSheetLinks();
      if (!live) replaySheet();
    });
    rate.addEventListener('click', () => {
      sheetRate = sheetRate === 1 ? .4 : 1;
      rate.textContent = sheetRate === 1 ? '0.4倍速にする' : '通常速度にする';
    });
    live?.setGain(gain);
    poseSheet(0);
  }
  if (inspection || process) {
    const controls = document.querySelector<HTMLElement>('#inspection-controls')!;
    controls.hidden = false;
    const counterpart = controls.querySelector<HTMLAnchorElement>('a')!;
    counterpart.href = inspection ? '?view=process' : '?view=section';
    counterpart.textContent = inspection ? '透明樹脂で見る' : '断面で見る';
    controls.querySelector('button')!.addEventListener('click', () => {
      elapsedFeed = 0;
      mechanism?.frame(0);
      renderer.render(scene, camera);
    });
    const label = controls.querySelector<HTMLElement>('span')!;
    const speed = controls.querySelector<HTMLButtonElement>('[data-speed]')!;
    function setSpeedLabel() {
      label.textContent = (inspection ? '断面・接触と厚み' : '透明樹脂・同じ送り') + '・' + playbackRate + '倍速';
      speed.textContent = playbackRate === 1 ? '0.4倍速にする' : '通常速度にする';
    }
    speed.addEventListener('click', () => {
      playbackRate = playbackRate === 1 ? .4 : 1;
      setSpeedLabel();
    });
    setSpeedLabel();
  }
  resize();
  new ResizeObserver(resize).observe(stage);
  status.hidden = true;

  function advanceSheet(seconds: number) {
    elapsedFeed = feeding && flourLevel === 'history' ? Math.min(seconds, sheetPlaybackEnd) : seconds;
    poseSheet(elapsedFeed);
    if (feeding && flourLevel === 'history' && elapsedFeed >= sheetPlaybackEnd) {
      feeding = false;
      saveHistory(sheetRotorOffset + (sheetSample?.rotorTravel ?? 0));
      updateFlourControls();
    }
  }
  function updateGripCue(delta: number) {
    const show = firstDrive && !cleanRun;
    const desired = show && (previewCue === 'once' || previewCue === 'gloss') ? 1 : 0;
    if (desired !== gripCueStrength) {
      const blend = reducedMotion.matches ? 1 : Math.min(1, delta / .34);
      gripCueStrength = Math.abs(desired - gripCueStrength) < .01 ? desired : THREE.MathUtils.lerp(gripCueStrength, desired, blend);
      machineBody?.setGripCue(gripCueStrength);
    }
    gripCue.classList.toggle('visible', show && previewCue !== 'gloss');
    if (!show || !machineBody || previewCue === 'gloss') return;
    cueProjection.copy(machineBody.crankWorld()).project(camera);
    const { clientWidth: width, clientHeight: height } = stage;
    const x = (cueProjection.x + 1) * width / 2;
    const y = (1 - cueProjection.y) * height / 2;
    const halo = previewCue === 'highlight';
    const sideRoom = width - x > 115;
    const left = halo ? x : sideRoom ? x + 65 : THREE.MathUtils.clamp(x + 24, 44, width - 44);
    const top = halo || sideRoom ? y : y + 31;
    gripCue.style.left = left + 'px';
    gripCue.style.top = top + 'px';
  }

  const contactMode = params.get('noodle-touch');
  const pileTouch = preview && packing && machineBody ? makeNoodleTouch(canvas, camera,
    machineBody.stockClearance.halfWidth, contactMode === 'a' || contactMode === 'b' ? contactMode : 'c',
    () => packing.touchable, () => { paused = false; },
    (visualReview || params.get('perf') === '1') && params.get('noodle-response') === 'legacy') : undefined;

  const monitor = preview && params.get('perf') === '1' ? makePerformanceMonitor(renderer, context, () => {
    const liveStrands = waitingForNextSheet ?
      sheetSample?.motion?.lengths.reduce((sum, length) => sum + Number(length >= .055), 0) ?? 0 : 0;
    return { strands: (packing?.strandCount() ?? 0) + liveStrands,
      awake: (pileTouch?.activeStrands ?? 0) + (live?.materialBusy() ? liveStrands : 0) };
  }) : undefined;
  const measure = monitor ? monitor.measure : <T,>(_stage: string, work: () => T) => work();
  const measureGeometry = monitor ? (work: () => void) => monitor.measure('geometry', work) : undefined;
  if (monitor) {
    Object.assign(window, { __NOODLE_PERF__: monitor });
    if (!visualReview) mountPerformanceControls(stage, monitor);
  }

  function performancePhase() {
    const phases: string[] = [];
    if (cleanRun) phases.push('cleaning');
    else if (live?.materialBusy()) phases.push(sheetSample?.phase ?? 'feeding');
    else if ((sheetSample?.speed ?? 0) > 0) phases.push('free-spin');
    if (packing?.busy) phases.push('packing');
    if (pileTouch?.activeStrands) phases.push('touch');
    return phases.join('+') || (packing?.pending ? 'resting-pile' : 'idle');
  }

  const bowls = preview && (sharedCounter || counterTest) ?
    mountBowlCounter(document.querySelector<HTMLElement>('#bowl-counter')!) : undefined;

  function startPreviewStorage() {
    if (!packing?.pending || packing.busy) return false;
    pileTouch?.finish();
    return packing.start(reducedMotion.matches);
  }

  function advancePreview(delta: number) {
    if (!live) return;
    // Exclude the contact geometry pass from solver time.
    pileTouch?.advance(delta, measureGeometry, monitor && (work => monitor.measure('physics', work)));
    measure('packing', () => packing?.advance(delta));
    const approachTarget = stockSupply?.landing() ? waitingStock.length * .105 : 0;
    approachLift += (approachTarget - approachLift) * (1 - Math.exp(-delta * 7));
    stockSupply?.advance(delta);
    const next = waitingStock[0];
    if (cleanRun) {
      const seconds = cleanRun.seconds + delta;
      measure('cleaning', () => advanceCleaning(seconds));
    } else {
      if (driveRequested && !cleaningRequested && !live.materialBusy() && next && next.lift === 0) {
        waitingStock.shift();
        next.mesh.show(false);
        stockMeshPool.push(next.mesh);
        if (waitingStock.length === stockCapacity - 1 && !stockSupply?.visible()) stockSupply?.show();
        activeStock = next.sheet;
        capturedCut = activeStock.keepsShape ? captureFeedCut(outline, pitch, activeStock.sections) : undefined;
        sheetFromStock = true;
        packing?.dismiss();
        mechanism?.setStockCut(capturedCut);
        live.insert(capturedCut, true);
        waitingForNextSheet = true;
        if (firstFeed) {
          firstFeed = false;
          try { localStorage.setItem(feedIntroKey, 'seen'); } catch { /* This session still remembers the hint. */ }
        }
      }
      const applyDrive = driveRequested && (!cleaningRequested || live.materialBusy());
      if (applyDrive && delta > 0 && firstDrive) {
        firstDrive = false;
        if (previewCue === 'once') {
          try { localStorage.setItem(driveIntroKey, 'seen'); } catch { /* In-memory guidance is sufficient. */ }
        }
      }
      live.press(applyDrive);
      live.setGain(gain);
      const feed = live;
      const finishedCut = measure('physics', () => feed.advance(delta));
      if (finishedCut) bowls?.completed();
      measure('geometry', () => poseSheet(elapsedFeed));
      if (waitingForNextSheet && !live.materialBusy()) {
        waitingForNextSheet = false;
        const bundle = sheetSample && mechanism?.archiveNoodles(sheetSample, capturedCut?.outline ?? outline, gain);
        if (bundle) packing?.add(bundle);
        activeStock = undefined;
        if (storageRequested) {
          storageRequested = false;
          startPreviewStorage();
        }
      }
      const angle = sheetRotorOffset + (sheetSample?.rotorTravel ?? 0);
      if (sheetSample?.speed === 0 && !sheetSample.supported) {
        if (angle !== lastSavedAngle) {
          saveHistory(angle);
          lastSavedAngle = angle;
        }
        if (cleaningRequested && cleaning && flour) {
          cleaningRequested = false;
          if (flour.hasDeposit()) {
            cleanRun = { mode: 'sweep', seconds: 0 };
            cleaning.begin(flour.read(), 'sweep');
          }
        }
      }
    }
    waitingStock.forEach((item, index) => {
      item.lift = Math.max(index * .105, item.lift - delta * .68);
      if (item.lift === item.paintedLift) return;
      item.mesh.pose(outline, (material, x, fiber, y, z, out) => {
        item.sheet.placement(material, x, fiber, y, z, out);
        out.y += item.lift;
        // Lift the draped ends away from the sheet below as they cross the guide.
        out.z += item.lift * .68;
      });
      item.mesh.show(true);
      item.paintedLift = item.lift;
    });
    paintStock();
    updateGripCue(delta);
    updateFlourControls();
  }

  let reviewClock = 0;
  function advanceInteractive(delta: number) {
    if (!live) return;
    packing?.advance(delta);
    const framing = packing?.inView ? 1 : 0;
    if (packingView !== framing) {
      const step = Math.min(Math.abs(packingView - framing), delta / .32);
      packingView += Math.sign(framing - packingView) * step;
      placeCamera();
      camera.updateMatrixWorld();
      positionSceneDrive();
    }
    if (packingInProgress()) {
      updateFlourControls();
      return;
    }
    stockSupply?.advance(delta);
    live.setGain(gain);
    live.advance(delta);
    poseSheet(elapsedFeed);
    if (waitingForNextSheet && !live.busy()) {
      waitingForNextSheet = false;
      const bundle = packing && sheetSample && mechanism?.archiveNoodles(sheetSample, capturedCut?.outline ?? outline, gain);
      if (bundle) packing?.add(bundle);
      stockSupply?.show();
    }
    paintStock();
    const state = sheetSample;
    if (state && !state.supported && state.speed === 0) {
      const angle = sheetRotorOffset + state.rotorTravel;
      if (angle !== lastSavedAngle) {
        saveHistory(angle);
        lastSavedAngle = angle;
      }
    }
    updateFlourControls();
  }
  if (visualReview) {
    if (monitor) Object.assign(window, {
      __NOODLE_PERF_STEP__: (time: number, seconds: number, draw = true) => {
        if (lost || context.isContextLost()) throw new Error('WebGL context lost');
        monitor.begin(time);
        advancePreview(seconds);
        if (draw) monitor.measure('renderSubmit', () => renderer.render(scene, camera));
        monitor.end(performancePhase());
      },
    });
    publishReviewBridge({
      canvas, context, renderer, camera, scene, group, rotor, resin,
      getPreset: () => stage.dataset.preset,
      getDrive: machineBody?.readDrive,
      getCrank: crankInput?.orbit,
      getStock: stockSupply && (() => ({
        ...stockSupply?.review(),
        ...(preview ? { waiting: waitingStock.map(item => item.lift), storageRequested, cleaningRequested,
          active: waitingForNextSheet, pool: stockMeshPool.length } : {}),
        feedDifference: !preview && sheetFromStock ? stockPreview?.reviewFeedDifference() : undefined,
        cut: capturedCut && {
          minX: capturedCut.minX, maxX: capturedCut.maxX, edgeCorrection: capturedCut.edgeCorrection,
          firstLane: capturedCut.pitch.firstLane, laneCount: capturedCut.pitch.noodleLanes,
          ...capturedCut.reviewWidths(),
          skew: capturedCut.xAt(outline.length, 0) - capturedCut.xAt(0, 0),
        },
      })),
      getPacking: packing?.review,
      getNoodleTouch: pileTouch?.review,
      getFlour: flour && (() => ({ ...flour.measure(), cleaning: cleaning?.measure() })),
      pose: sheetView ? (seconds) => {
         const delta = Math.max(0, seconds - reviewClock);
         reviewClock = seconds;
         if (preview) {
           advancePreview(delta);
         } else if (cleanRun) {
           advanceCleaning(cleanRun.seconds + delta);
           paintStock();
           updateFlourControls();
         } else if (live) {
           advanceInteractive(delta);
         } else {
           advanceSheet(seconds);
         }
       } : reactionView ? poseReaction : mechanism ? (seconds) => mechanism.frame(inspection || process ? seconds * .4 : seconds + 4.3) : undefined,
      getReaction: reactionView ? () => reactionSample : undefined,
      getSheet: sheetView ? () => {
        if (!sheetSample) return undefined;
        const { motion, laneTravels: _travels, ...summary } = sheetSample;
        const roots: number[] = [];
        let pileCenter = 0, pileCount = 0;
        if (motion) {
          for (let lane = 0; lane < motion.lengths.length; lane++) {
            if (motion.lengths[lane] < .055) continue;
            const first = lane * (motion.segments + 1) * 3;
            roots.push(motion.points[first]);
            for (let i = first; i < first + (motion.segments + 1) * 3; i += 3) {
              if (motion.points[i + 1] > noodleFloor + .07) continue;
              pileCenter += motion.points[i];
              pileCount++;
            }
          }
        }
        return { ...summary, stockWidth: outline.width, stockDepth,
          longestStrand: motion ? Math.max(...motion.lengths) : 0, segments: motion?.segments,
          roots, pileCenter: pileCount ? pileCenter / pileCount : undefined };
      } : undefined,
      setup: { phase, view, tool, section, machine, flourLevel: sheetView ? flourLevel : undefined, bands: initiallyMarked, rollers: !initiallyHidden, reactionMode: reactionView ? reactionMode : undefined, gain: reactionView || sheetView ? gain : undefined, sheetDetail: sheetView ? sheetDetail : undefined, sheetLanding: sheetView ? sheetLanding : undefined, sheetFeed: sheetView ? sheetFeed : undefined, sheetOutline: sheetView ? outlineMode : undefined, sheetSettings: sheetView ? sheetSettings : undefined, sheetPitch: sheetView ? pitch : undefined, sheetFinish: sheetView ? finish : undefined, stages: inspection ? contactStages() : undefined, resistance: inspection ? resistanceMetrics() : undefined },
    });
    return;
  }

  let previous = 0;
  let intervalStart = 0;
  let frames = 0;
  renderer.setAnimationLoop((time) => {
    const seconds = previous ? Math.min((time - previous) / 1000, .05) : 0;
    previous = time;
    if (lost) return;
    monitor?.begin(time);
    if (!paused) {
      if (sheetView) {
        if (preview) {
          advancePreview(seconds * sheetRate);
        } else if (cleanRun) {
          advanceCleaning(cleanRun.seconds + seconds);
          paintStock();
          if (!cleanRun) updateFlourControls();
        } else if (live) {
          advanceInteractive(seconds * sheetRate);
        } else if (feeding) {
          advanceSheet(elapsedFeed + seconds * sheetRate);
        }
      } else if (reactionView) {
        elapsedFeed += seconds * reactionRate;
        if (elapsedFeed > reactionDuration) elapsedFeed = 0;
        poseReaction(elapsedFeed);
      } else if (mechanism) {
        elapsedFeed += seconds * (inspection || process ? playbackRate : 1);
        if ((inspection || process) && elapsedFeed > 2.4) elapsedFeed = 0;
        mechanism.frame(elapsedFeed);
      } else rotor.rotation.x += seconds * .38;
    }
    measure('renderSubmit', () => renderer.render(scene, camera));
    monitor?.end(performancePhase());
    if (!debug || !panel.open) {
      intervalStart = 0;
      frames = 0;
      return;
    }
    if (!intervalStart) intervalStart = time;
    frames++;
    const elapsed = time - intervalStart;
    if (elapsed >= 600) {
      metrics.textContent = `${Math.round(frames * 1000 / elapsed)} fps · ${(elapsed / frames).toFixed(1)} ms · ${canvas.width} × ${canvas.height} · ${renderer.info.render.calls} calls`;
      frames = 0;
      intervalStart = time;
    }
  });
}

try {
  start();
} catch (error) {
  console.error(error);
  status.hidden = false;
  status.textContent = '3D描画の開始時にエラーが発生しました。ページを再読み込みしてください。';
}
