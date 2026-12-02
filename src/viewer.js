// Viewer: rendering + interaction. Reads the document through the Store; never mutates it directly
// except through store.commit(). Geometry builders live in build3d.js / catalog.js.
import * as THREE from '@hp/vendor/three.module.js';
import { OrbitControls } from '@hp/vendor/addons/controls/OrbitControls.js';
import { TransformControls } from '@hp/vendor/addons/controls/TransformControls.js';
import { CSS2DRenderer, CSS2DObject } from '@hp/vendor/addons/renderers/CSS2DRenderer.js';
import { buildScene, toThree, resolveFinishes, wallMatrix } from '@hp/src/build3d.js';
import { buildFraming, T as LUMBER_T } from '@hp/src/framing.js';
import { computeWiring, isElectrical } from '@hp/src/wiring.js';
import { finishMaterial } from '@hp/src/materials.js';
import { EffectComposer } from '@hp/vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '@hp/vendor/addons/postprocessing/RenderPass.js';
import { GTAOPass } from '@hp/vendor/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from '@hp/vendor/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '@hp/vendor/addons/postprocessing/OutputPass.js';
import { SMAAPass } from '@hp/vendor/addons/postprocessing/SMAAPass.js';
import { Sky } from '@hp/vendor/addons/objects/Sky.js';
import { buildObject, newObject, CATALOG } from '@hp/src/catalog.js';
import { ftIn } from '@hp/src/units.js';
import { FIXTURES, isFixture, isLight, buildFixture, newFixture, effectiveLumens, resolveFixture, computeIlluminance, fcColor, sunVector, bounceFc, LIGHT_SCALE, pip } from '@hp/src/lighting.js';
import { FullScreenQuad } from '@hp/vendor/addons/postprocessing/Pass.js';
import { GuidedDenoiser } from '@hp/src/denoise.js';

import { computeBoundsTree, acceleratedRaycast } from '@hp/vendor/three-mesh-bvh.module.js';
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast; // BVH raycasts (falls back to brute force when a geometry has no tree)

/** floor height of a level: lower (slab), main (0) or loft */
export const levelZOf = (R, l) => (l === 'lower' ? R.env.lowerZ : l === 'loft' ? (R.env.loftZ ?? 0) : 0);

const ACCENT = 0x2f6fb0;
const EYE = 5.33;          // eye height (ft)
const STEP_UP = 1.1;       // max step the walker climbs
const RADIUS = 0.85;       // walker collision radius

export class Viewer extends EventTarget {
  constructor(host, store) {
    super();
    this.host = host;
    this.store = store;
    this.mode = 'orbit';
    this.tool = 'select';
    this.toggles = { roof: true, ceilings: true, extWalls: true, section: false, labels: true, grid: true };
    this.level = 'main';
    this.snap = { enabled: true, step: 0.5, angle: 15 };
    this.selection = null;
    this.measurements = [];
    this.keys = new Set();
    this.stick = { f: 0, s: 0 };      // on-screen joystick (touch): analog forward / sideways, -1…1
    // touch devices: lighter rendering (phone GPUs); phones skip the ambient-occlusion/bloom post stack
    this.touch = matchMedia('(pointer: coarse)').matches;
    this.isPhone = this.touch && Math.min(screen.width, screen.height) < 820;
    this.env = { preset: 'day', hour: 12.5, date: new Date() };
    this.lightLevels = { enabled: false, plane: 2.5, result: null };
    this.fixtureShadows = true;
    // Render quality: ?quality= in the URL > the user's saved choice > detected GPU class.
    //   high     — ambient occlusion, bloom, SMAA, all fixture lights + shadows
    //   standard — no post-processing
    //   low      — for integrated / older GPUs: few real-time lights, no fixture shadows, cheaper sun shadow
    this.gpu = detectGPU();
    const savedQ = (() => { try { return localStorage.getItem('hp.quality'); } catch { return null; } })();
    this.qualityChosen = !!(new URLSearchParams(location.search).get('quality') || savedQ);
    this.quality = new URLSearchParams(location.search).get('quality') || savedQ || (this.isPhone ? 'phone' : this.gpu.tier);
    this.perf = { ema: 16, slowSince: 0, fastSince: 0, scale: 1, startedAt: performance.now(), downgraded: false };
    this._wake = performance.now();
    this.fly = false; this.flySpeed = 9;
    this.lightView = 'off';          // 'off' | 'surfaces' (3D false-colour illuminance)
    this.photo = { active: false, pt: null, samples: 0, preparing: false, done: false, denoise: true, quality: (() => { try { return localStorage.getItem('hp.photoQuality') || 'good'; } catch { return 'good'; } })() };
    this._captureQ = [];
    // ✦ photoreal-when-still: after a moment without camera movement or input, refine a path-traced image
    this.autoPhoto = (() => { try { return localStorage.getItem('hp.autoPhoto.v2') === '1'; } catch { return false; } })(); // opt-in (Show ▾)
    this._lastActivity = performance.now(); this._sceneVersion = 0; this._ptVersion = -1; this._camKeyLast = '';
    this._bounce = 0;
    this._initRenderer();
    this._initScene();
    this._initControls();
    this._initEvents();
    this.rebuildArch();
    this.rebuildObjects();
    this.setView('home');
    store.subscribe((e) => {
      if (this.photo.active) this.stopPhoto();
      this._sceneVersion++; this._lastActivity = performance.now();
      if (e.archChanged) this.rebuildArch();
      this.rebuildObjects();
      if (this.framingView) this._buildWiring(); else this.wiring = null;
      this._scheduleLightLevels();
      // drop selection if its target vanished
      if (this.selection?.kind === 'multi') {
        const ids = this.selection.ids.filter((id) => this.store.doc.objects.some((o) => o.id === id));
        this.select(ids.length > 1 ? { kind: 'multi', ids } : ids.length ? { kind: 'object', id: ids[0] } : null, { silent: ids.length === this.selection.ids.length });
      } else if (this.selection && !this._selectionExists(this.selection)) this.select(null);
      else if (this.selection) this.select(this.selection, { silent: true });
    });
    this._applyEnvironment();
    this.clock = new THREE.Clock();
    this.renderer.setAnimationLoop(() => this._tick());
  }

  // ---------------------------------------------------------------- setup
  _initRenderer() {
    const low = this.quality === 'low';
    // MSAA can only be chosen when the context is created; Low skips it (High adds SMAA on top anyway).
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: !low, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    r.setPixelRatio(this._basePixelRatio());
    r.shadowMap.enabled = true;
    r.shadowMap.type = low ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.NeutralToneMapping; // Khronos PBR Neutral: faithful colour & material tones (AgX greyed the wood and paint)
    r.toneMappingExposure = 1.0;
    r.shadowMap.autoUpdate = false; // the house is static: re-render shadow maps only when something changes
    this.maxTextureUnits = r.getContext().getParameter(r.getContext().MAX_TEXTURE_IMAGE_UNITS);
    r.outputColorSpace = THREE.SRGBColorSpace;
    this.host.appendChild(r.domElement);
    const lr = this.labelRenderer = new CSS2DRenderer();
    lr.domElement.className = 'label-layer';
    this.host.appendChild(lr.domElement);
    new ResizeObserver(() => this._resize()).observe(this.host);
  }

  _initScene() {
    const s = this.scene = new THREE.Scene();
    s.background = new THREE.Color(0xdfe6ec);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x9a9688, 1.25);
    s.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xfff6e8, 2.2);
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(this.quality === 'low' ? 2048 : 4096);
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
    Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 20, far: 160 });
    s.add(sun, sun.target);
    const gg = new THREE.PlaneGeometry(3000, 3000); const guv = gg.attributes.uv; for (let i = 0; i < guv.count; i++) guv.setXY(i, guv.getX(i) * 3000, guv.getY(i) * 3000);
    this.ground = new THREE.Mesh(gg, finishMaterial({ id: 'grass' }).clone());
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    s.add(this.ground);
    this.archRoot = new THREE.Group(); this.objRoot = new THREE.Group(); this.helpers = new THREE.Group(); this.labels = new THREE.Group();
    this.planOverlay = new THREE.Group();
    this.symRoot = new THREE.Group(); // plan symbols for fixtures above the cut line (pickable)
    s.add(this.archRoot, this.objRoot, this.helpers, this.labels, this.planOverlay, this.symRoot);
    // framing view (studs, joists, rafters) + wiring overlay (boxes, runs, bore holes)
    this.framingView = false; this.framingLayers = { walls: true, floors: true, roof: true, wiring: true, ghost: false };
    this.framingRoot = new THREE.Group(); this.framingRoot.visible = false; this.wiringRoot = new THREE.Group(); this.wiringRoot.visible = false;
    s.add(this.framingRoot, this.wiringRoot);
    // physical sky (background) + a twin used to build the image-based-lighting environment
    this.sky = new Sky(); this.sky.scale.setScalar(4000); s.add(this.sky);
    this.envSky = new Sky(); this.envSky.scale.setScalar(10); this.envScene = new THREE.Scene(); this.envScene.add(this.envSky);
    for (const k of [this.sky, this.envSky]) Object.assign(k.material.uniforms, {}), k.material.uniforms.turbidity.value = 4, k.material.uniforms.rayleigh.value = 1.3, k.material.uniforms.mieCoefficient.value = 0.004, k.material.uniforms.mieDirectionalG.value = 0.8;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.windowLights = new THREE.Group(); s.add(this.windowLights);
    this.landscape = buildLandscape(); s.add(this.landscape);
    this.raycaster = new THREE.Raycaster();
    this.clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 4.5);
    this.floorClip = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0); // loft plan: hide everything below the loft deck
  }

  _initControls() {
    const dom = this.renderer.domElement;
    this.persp = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
    this.ortho = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 1000);
    this.ortho.up.set(0, 0, -1); // north up on screen
    this.camera = this.persp;

    this.orbit = new OrbitControls(this.persp, dom);
    this.orbit.enableDamping = true; this.orbit.dampingFactor = 0.12;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.orbit.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

    this.plan = new OrbitControls(this.ortho, dom);
    this.plan.enableRotate = false; this.plan.screenSpacePanning = true; this.plan.enabled = false;
    this.plan.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.plan.zoomToCursor = true;

    // Walk look controller: works with plain click-drag everywhere; pointer lock is an optional bonus
    // (embedded browsers often refuse it, which previously left Walk mode unusable).
    this.look = { yaw: 0, pitch: 0, locked: false, drag: null };
    this.walkEdit = true; // in Walk, clicks select/edit (turn off for pure walkthrough + mouse capture)
    document.addEventListener('pointerlockchange', () => {
      this.look.locked = document.pointerLockElement === dom;
      this._emit('walklock', { locked: this.look.locked });
    });
    document.addEventListener('mousemove', (e) => { if (this.mode === 'walk' && this.look.locked) this._lookBy(e.movementX, e.movementY); });
    this.walkState = { vy: 0, feet: 0 };

    const tc = this.gizmo = new TransformControls(this.persp, dom);
    tc.setSize(0.85);
    tc.setSpace('world');
    tc.addEventListener('dragging-changed', (e) => { this.orbit.enabled = !e.value && this.mode === 'orbit'; this.plan.enabled = !e.value && this.mode === 'plan'; this._gizmoDragging = e.value; });
    tc.addEventListener('objectChange', () => this._onGizmoChange());
    tc.addEventListener('mouseUp', () => this._commitGizmo());
    this.scene.add(tc.getHelper());
    this.setGizmoMode('translate');
    this._initPost();
  }

  _initPost() {
    const r = this.renderer;
    this.composer = new EffectComposer(r);
    this.renderPass = new RenderPass(this.scene, this.persp);
    this.gtao = new GTAOPass(this.scene, this.persp, 800, 600);
    this.gtao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 16 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    this.gtao.blendIntensity = 0.85;
    this.bloom = new UnrealBloomPass(new THREE.Vector2(800, 600), 0.05, 0.25, 1.2);
    this.smaa = new SMAAPass(800, 600);
    this.composer.addPass(this.renderPass); this.composer.addPass(this.gtao); this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass()); this.composer.addPass(this.smaa);
  }

  /** Switch render quality. `remember` saves it as the user's choice (stops auto-detection overriding it). */
  setQuality(q, { remember = true } = {}) {
    if (remember) { this.qualityChosen = true; try { localStorage.setItem('hp.quality', q); } catch { /* ignore */ } }
    const was = this.quality; this.quality = q;
    const low = q === 'low', r = this.renderer;
    r.shadowMap.type = low ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    const size = low ? 2048 : 4096;
    if (this.sun.shadow.mapSize.x !== size) { this.sun.shadow.mapSize.setScalar(size); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; }
    this.perf.scale = 1; r.setPixelRatio(this._basePixelRatio());
    this._assignFixtureShadows();
    this._applyEnvironment();
    this._resize(); this._shadowsDirty(); this._wake = performance.now();
    if ((was === 'low') !== low) this.scene.traverse((m) => { if (m.material) [].concat(m.material).forEach((mt) => { mt.needsUpdate = true; }); });
    this._emit('toggles');
  }

  /** Device pixel ratio cap for the current tier, times the adaptive-resolution scale. */
  _basePixelRatio() {
    const cap = this.quality === 'low' ? 1 : (this.touch ? 1.5 : 2);
    return Math.max(0.5, Math.min(devicePixelRatio || 1, cap) * (this.perf?.scale ?? 1));
  }

  /**
   * Adaptive resolution + safety net. Uses the real frame interval: when the GPU can't keep up it grows.
   * Sustained slow frames → render at a lower resolution (down to 60 %); if still slow at the floor and the
   * user never picked a quality, drop one tier (High → Standard → Low) and say so.
   */
  _adaptPerf(dtRaw, now) {
    const P = this.perf;
    if (this.photo.active || this.photo.preparing || document.visibilityState !== 'visible' || dtRaw > 0.5) { P.slowSince = P.fastSince = 0; return; }
    P.ema += (dtRaw * 1000 - P.ema) * 0.08;
    if (now - P.startedAt < 2500) return; // shaders are still compiling at startup
    const minScale = this.quality === 'low' ? 0.6 : 0.75;
    if (P.ema > 42) { // under ~24 fps
      P.fastSince = 0; P.slowSince ||= now;
      if (now - P.slowSince > 1200) {
        P.slowSince = now;
        if (P.scale > minScale + 1e-3) { P.scale = Math.max(minScale, P.scale * 0.85); this.renderer.setPixelRatio(this._basePixelRatio()); this._resize(); }
        else if (!this.qualityChosen && this.quality !== 'low' && this.quality !== 'phone') {
          const next = this.quality === 'high' ? 'standard' : 'low';
          this.setQuality(next, { remember: false }); P.downgraded = true;
          this._emit('perf', { message: `Graphics were struggling, so render quality was lowered to ${next === 'low' ? 'Low' : 'Standard'}. Change it with Quality at the top.` });
        }
      }
    } else if (P.ema < 22 && P.scale < 1) { // comfortably fast: creep back up
      P.slowSince = 0; P.fastSince ||= now;
      if (now - P.fastSince > 3000) { P.fastSince = now; P.scale = Math.min(1, P.scale / 0.9); this.renderer.setPixelRatio(this._basePixelRatio()); this._resize(); }
    } else { P.slowSince = 0; P.fastSince = 0; }
  }

  _initEvents() {
    const dom = this.renderer.domElement;
    // any input anywhere on the page wakes the renderer (it pauses redraws while everything is still)
    const wake = () => { this._wake = performance.now(); };
    for (const ev of ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup', 'input', 'change', 'resize']) addEventListener(ev, wake, { capture: true, passive: true });
    let down = null;
    // any direct interaction with the 3D view ends an automatic photoreal pass immediately
    dom.addEventListener('pointerdown', () => this._activity(), true);
    dom.addEventListener('wheel', () => this._activity(), { capture: true, passive: true });
    addEventListener('keydown', (e) => { if (!e.target.closest?.('input, select, textarea')) this._activity(); });
    dom.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'walk' || this.look.locked || (e.button !== 0 && e.button !== 2) || this.gizmo.axis) return;
      if (this.look.drag && this.look.drag.id !== e.pointerId) return; // one finger looks; ignore a second
      this.look.drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      dom.setPointerCapture?.(e.pointerId);
    });
    dom.addEventListener('pointermove', (e) => {
      const d = this.look.drag; if (this.mode !== 'walk' || !d || d.id !== e.pointerId) return;
      this._lookBy(e.clientX - d.x, e.clientY - d.y); d.x = e.clientX; d.y = e.clientY;
    });
    const endLook = (e) => { if (this.look.drag?.id === e.pointerId) this.look.drag = null; };
    dom.addEventListener('pointerup', endLook); dom.addEventListener('pointercancel', endLook);
    dom.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, button: e.button }; });
    dom.addEventListener('pointermove', (e) => this._onPointerMove(e));
    dom.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const btn = down.button; down = null;
      if (moved < 5 && btn === 0 && !this._gizmoClicked) this._onClick(e);
      this._gizmoClicked = false;
    });
    dom.addEventListener('pointerdown', () => { if (this.gizmo.axis) this._gizmoClicked = true; }, true);
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('wheel', (e) => {
      if (this.mode !== 'walk' || !this.fly) return;
      e.preventDefault();
      this.flySpeed = Math.max(1, Math.min(80, this.flySpeed * (e.deltaY < 0 ? 1.15 : 0.87)));
      this._emit('flyspeed', { speed: this.flySpeed });
    }, { passive: false });
    dom.addEventListener('dblclick', (e) => {
      if (this.mode !== 'orbit') return;
      const h = this._hits(e, [this.objRoot, this.archRoot])[0];
      if (h) this._animateTarget(h.point.clone());
    });
    addEventListener('keydown', (e) => {
      if (this.mode !== 'walk' || e.target.closest?.('input, select, textarea')) return;
      if (this.selection && /^(Arrow|Page)/.test(e.code)) return; // arrows edit the selection instead of walking
      if (e.code === 'PageUp' || e.code === 'PageDown') { // hop a floor
        const order = ['lower', 'main', 'loft'], i = order.indexOf(this.level) + (e.code === 'PageUp' ? 1 : -1);
        if (i >= 0 && i < order.length) this.goToFloor(order[i]);
        e.preventDefault(); return;
      }
      this.keys.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  _resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.labelRenderer.setSize(w, h);
    this.persp.aspect = w / h; this.persp.updateProjectionMatrix();
    this._updateOrthoFrustum();
    if (this.composer) {
      const pr = this.renderer.getPixelRatio();
      this.composer.setPixelRatio(pr); this.composer.setSize(w, h);
      this.smaa.setSize(w * pr, h * pr);
    }
  }

  _updateOrthoFrustum() {
    const { clientWidth: w, clientHeight: h } = this.host;
    const half = this._orthoHalf || 25;
    const a = w / Math.max(h, 1);
    Object.assign(this.ortho, { left: -half * a, right: half * a, top: half, bottom: -half });
    this.ortho.updateProjectionMatrix();
  }

  _emit(type, detail = {}) { this._wake = performance.now(); this.dispatchEvent(new CustomEvent(type, { detail })); }
  _shadowsDirty() { this.renderer.shadowMap.needsUpdate = true; this._wake = performance.now(); }

  // ---------------------------------------------------------------- building
  get R() { return this.store.resolved; }
  get levelZ() { return levelZOf(this.R, this.level); }
  get cutY() { return this.levelZ + 4.5; }

  rebuildArch() {
    disposeTree(this.archRoot);
    const { root, groups } = buildScene(this.R, { doc: this.store.doc });
    this.archRoot.add(root);
    this.archGroups = groups;
    const env = this.R.env;
    this.ground.position.y = env.lowerZ - 0.34;
    const c = toThree(env.W / 2, env.L / 2, 0);
    this.sun.position.set(c.x - 40, 60, c.z + 45);
    this.sun.target.position.copy(c);
    this._buildWindowLights();
    this._shadowsDirty();
    this._buildRoomLabels();
    this._buildPlanOverlay();
    this._buildGrid();
    this.framing = null;
    if (this.framingView) this._buildFraming();
    this._applyToggles();
  }

  // ------------------------------------------------------------ framing + wiring
  setFramingView(on) {
    if (on === this.framingView) return;
    this.framingView = on;
    if (on && !this.framing) this._buildFraming();
    if (on) this._buildWiring();
    this._applyToggles(); this._shadowsDirty(); this._wake = performance.now();
    this._emit('framing');
  }
  setFramingLayer(k, v) { this.framingLayers[k] = v; this._applyToggles(); this._shadowsDirty(); this._emit('framing'); }
  _buildFraming() {
    disposeTree(this.framingRoot);
    this.framing = buildFraming(this.R);
    this.framingRoot.add(this.framing.group);
    this._buildWiring();
  }
  _buildWiring() {
    disposeTree(this.wiringRoot);
    if (!this.framing) return;
    const doc = this.store.doc;
    try { this.wiring = computeWiring(doc, this.R, this.framing, this.fctx); } catch (err) { console.error('wiring', err); this.wiring = null; return; }
    const W = this.wiring, R = this.R, colorOf = (id) => new THREE.Color(doc.electrical?.circuits?.find((c) => c.id === id)?.color || '#9aa3ad');
    const unit = new THREE.BoxGeometry(1, 1, 1), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    // device boxes, in the wall cavity / above the ceiling, coloured by circuit
    const boxMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
    const devs = [...W.devices, ...(W.panel ? [W.panel] : [])];
    for (const d of devs) {
      const mesh = new THREE.Mesh(unit, d.panel ? new THREE.MeshStandardMaterial({ color: 0x8b9199, metalness: 0.5, roughness: 0.4 }) : boxMat.clone());
      if (!d.panel) mesh.material.color.copy(d.o.circuit ? colorOf(d.o.circuit) : new THREE.Color(0x6aa9ff));
      if (d.kind === 'wall') {
        const w = R.wallById[d.wall], depth = Math.min(d.box.d, w.thickness);
        const dd = d.side === 1 ? depth / 2 : w.thickness - depth / 2;
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(wallMatrix(w)).multiply(m4.compose(v.set(d.s, d.z, dd), q.identity(), sc.set(d.box.w, d.box.h, depth)));
      } else { mesh.position.copy(toThree(d.x, d.y, d.z + d.box.h / 2)); mesh.scale.set(d.box.w, d.box.h, d.box.d); }
      mesh.userData = d.panel ? { kind: 'panel' } : { kind: 'object', id: d.id };
      this.wiringRoot.add(mesh);
    }
    // cable runs as thin tubes, one instanced mesh per circuit
    const cyl = new THREE.CylinderGeometry(0.03, 0.03, 1, 6);
    const byC = new Map();
    for (const r of W.runs) { if (!byC.has(r.circuit)) byC.set(r.circuit, []); for (let i = 1; i < r.pts.length; i++) byC.get(r.circuit).push([r.pts[i - 1], r.pts[i], r.switchLeg]); }
    for (const [cid, segs] of byC) {
      const im = new THREE.InstancedMesh(cyl, new THREE.MeshBasicMaterial({ color: colorOf(cid) }), segs.length);
      segs.forEach(([a, b], i) => {
        const A = toThree(...a), B = toThree(...b), dir = B.clone().sub(A), len = Math.max(0.001, dir.length());
        q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        im.setMatrixAt(i, m4.compose(A.clone().add(B).multiplyScalar(0.5), q, sc.set(1, len, 1)));
      });
      im.userData = { kind: 'run', circuit: cid }; im.computeBoundingSphere(); this.wiringRoot.add(im);
    }
    // bore holes through studs (horizontal, along the wall) and plates (vertical)
    const holes = W.runs.flatMap((r) => r.bores).filter((b) => b.kind === 'stud' || b.kind === 'plate');
    if (holes.length) {
      const hg = new THREE.CylinderGeometry(0.035, 0.035, 1, 10), im = new THREE.InstancedMesh(hg, new THREE.MeshBasicMaterial({ color: 0x1b1b1b }), holes.length);
      holes.forEach((b, i) => {
        const w = R.wallById[b.wall];
        const local = b.kind === 'stud'
          ? m4.compose(v.set(b.s, b.z, w.thickness / 2), q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), sc.set(1, LUMBER_T + 0.03, 1))
          : m4.compose(v.set(b.s, b.z, w.thickness / 2), q.identity(), sc.set(1, LUMBER_T * (b.plates || 1) + 0.04, 1));
        im.setMatrixAt(i, wallMatrix(w).multiply(local));
      });
      im.userData = { kind: 'bores' }; im.computeBoundingSphere(); this.wiringRoot.add(im);
    }
    this._applyToggles();
    this._emit('wiring');
  }

  /** context the lighting module needs to place fixtures against the current architecture */
  get fctx() {
    const R = this.R, doc = this.store.doc;
    const levelZ = (l) => levelZOf(R, l);
    const ceilingAt = (x, y, level = 'main') => {
      if (level === 'lower') return -R.env.floorThk;
      if (level === 'loft') return R.roofZ(x, y);
      const room = R.rooms.find((r) => r.level === 'main' && pointInPoly([x, y], r.polygon));
      if (room?.ceiling?.type === 'flat') return room.ceiling.h;
      return R.roofZ(x, y);
    };
    const ceilingNormal = (x, y, level) => {
      const e = 0.05, dzdx = (ceilingAt(x + e, y, level) - ceilingAt(x - e, y, level)) / (2 * e), dzdy = (ceilingAt(x, y + e, level) - ceilingAt(x, y - e, level)) / (2 * e);
      const n = [-dzdx, -dzdy, 1], l = Math.hypot(...n);
      return n.map((v) => v / l);
    };
    const groups = doc.lighting?.groups || [];
    return { R, levelZ, ceilingAt, ceilingNormal, groupOf: (id) => groups.find((g) => g.id === id), zones: doc.lighting?.zones || [] };
  }

  _buildAny(o, opts) { return isFixture(o) ? buildFixture(o, this.fctx, opts) : buildObject(o, { F: resolveFinishes(this.store.doc) }); }

  // Daylight entering through the largest main-floor windows, as soft area lights facing into the rooms.
  _buildWindowLights() {
    disposeTree(this.windowLights);
    const R = this.R, cand = [];
    for (const w of R.walls) {
      if (w.kind !== 'exterior') continue;
      for (const o of w.openings) {
        if ((o.level || 'main') !== 'main' || !(o.type === 'window' || (o.style || '').startsWith('slider'))) continue;
        const zs = o.poly.map((p) => p[1]); const h = Math.max(...zs) - Math.min(...zs);
        cand.push({ w, o, area: o.width * h, h, zc: (Math.max(...zs) + Math.min(...zs)) / 2 });
      }
    }
    cand.sort((a, b) => b.area - a.area);
    for (const c of cand.slice(0, 8)) {
      const [x, y] = R.wallPoint(c.w, c.o.at, c.w.thickness / 2 + 0.05);
      const l = new THREE.RectAreaLight(0xdfe9f5, 0, c.o.width, c.h);
      l.position.copy(toThree(x, y, c.zc));
      l.lookAt(toThree(x + c.w.normal[0], y + c.w.normal[1], c.zc - 0.6));
      l.userData.area = c.area;
      this.windowLights.add(l);
    }
  }

  rebuildObjects() {
    const attachedId = this.gizmo.object?.userData?.id;
    this.gizmo.detach();
    disposeTree(this.objRoot);
    this.objectNodes = new Map();
    for (const o of this.store.doc.objects || []) {
      const node = this._buildAny(o);
      node.visible = this._objectVisibleOnLevel(o) || this.mode !== 'plan';
      this.objRoot.add(node);
      this.objectNodes.set(o.id, node);
    }
    if (attachedId && this.objectNodes.has(attachedId) && this.selection?.kind === 'object') this.gizmo.attach(this.objectNodes.get(attachedId));
    this._assignFixtureShadows();
    this._updateBounce();
    this._shadowsDirty();
    this._buildSymbols();
    if (attachedId && this.selection?.kind === 'object' && this.mode === 'plan') this.select(this.selection, { silent: true });
  }

  // ---------------------------------------------------------------- plan symbols for fixtures
  _symbolTexture(kind, on) {
    this._symTex ||= new Map();
    const key = kind + on;
    if (this._symTex.has(key)) return this._symTex.get(key);
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    const amber = on ? '#e39a1c' : '#9aa3ad', ink = '#1f3550';
    g.lineWidth = 9; g.strokeStyle = kind.startsWith('el') ? ink : amber; g.fillStyle = g.strokeStyle;
    const circ = (r, fill) => { g.beginPath(); g.arc(64, 64, r, 0, Math.PI * 2); fill ? g.fill() : g.stroke(); };
    if (kind === 'down') { circ(48); circ(20, true); }
    else if (kind === 'gimbal') { circ(48); circ(16, true); g.beginPath(); g.moveTo(64, 64); g.lineTo(64, 6); g.stroke(); }
    else if (kind === 'flush') { circ(52); g.beginPath(); g.moveTo(28, 28); g.lineTo(100, 100); g.moveTo(100, 28); g.lineTo(28, 100); g.stroke(); }
    else if (kind === 'pendant') { circ(50); circ(30, true); }
    else if (kind === 'chand') { circ(54); circ(16, true); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; g.beginPath(); g.moveTo(64 + Math.cos(a) * 18, 64 + Math.sin(a) * 18); g.lineTo(64 + Math.cos(a) * 54, 64 + Math.sin(a) * 54); g.stroke(); } }
    else if (kind === 'wall') { g.beginPath(); g.arc(64, 100, 44, Math.PI, 0); g.closePath(); g.fill(); }
    else if (kind === 'lamp') { circ(40); circ(14, true); }
    else if (kind === 'el-outlet') { circ(36); g.beginPath(); g.moveTo(44, 50); g.lineTo(44, 78); g.moveTo(84, 50); g.lineTo(84, 78); g.stroke(); }
    else if (kind === 'el-gfci') { circ(36); g.font = 'bold 38px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('G', 64, 66); }
    else if (kind === 'el-240') { circ(40); g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('240', 64, 66); }
    else if (kind === 'el-switch') { g.font = 'bold 76px serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('S', 64, 70); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    this._symTex.set(key, tex);
    return tex;
  }

  _buildSymbols() {
    disposeTree(this.symRoot);
    const ctx = this.fctx;
    for (const o of this.store.doc.objects || []) {
      const def = FIXTURES[o.type]; if (!def) continue;
      if ((o.level || 'main') !== this.level) continue;
      const res = resolveFixture(o, ctx);
      const on = effectiveLumens(o, ctx) > 0;
      const kind = def.category === 'electrical' ? ({ outletGFCI: 'el-gfci', outlet240: 'el-240', switch: 'el-switch' }[o.type] || 'el-outlet')
        : def.mount === 'wall' ? 'wall' : o.type === 'flush' ? 'flush' : o.type === 'gimbal' ? 'gimbal' : def.chandelier ? 'chand' : def.mount === 'pendant' ? 'pendant' : def.mount === 'ceiling' ? 'down' : 'lamp';
      const node = new THREE.Group();
      const linear = o.type === 'pendantLinear' || o.type === 'strip' || o.type === 'vanityBar';
      const size = def.category === 'electrical' ? 0.85 : def.chandelier ? Math.max(1.5, o.w * 0.75) : 1.15;
      const mat = new THREE.MeshBasicMaterial({ map: this._symbolTexture(kind, on), transparent: true, depthTest: false, toneMapped: false });
      if (linear) {
        const bar = new THREE.Mesh(new THREE.PlaneGeometry(o.w, Math.max(0.35, o.d)).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: on ? 0xe39a1c : 0x9aa3ad, transparent: true, opacity: 0.85, depthTest: false }));
        node.add(bar);
      } else {
        node.add(new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), mat));
      }
      // wall-mounted symbols sit just off the wall face, rotated with the wall
      const off = def.mount === 'wall' && res.normal ? 0.45 : 0;
      node.position.set(res.x + (res.normal ? res.normal[0] * off : 0), this.cutY - 0.05, -(res.y + (res.normal ? res.normal[1] * off : 0)));
      node.rotation.y = THREE.MathUtils.degToRad(res.rot);
      node.renderOrder = 12;
      node.userData = { kind: 'object', id: o.id, symbol: true };
      node.traverse((m) => { if (m.isMesh) { m.userData = { kind: 'object', id: o.id }; m.renderOrder = 12; } });
      this.symRoot.add(node);
    }
    this.symRoot.visible = this.mode === 'plan';
  }

  _symbolFor(id) { return this.symRoot.children.find((n) => n.userData.id === id); }

  // Spot shadows are expensive (one depth pass each) — give them to the brightest few spotlights that are on.
  _assignFixtureShadows() {
    // Without shadows a light shines straight through walls. Shadow maps are static (re-rendered only on change),
    // so the limit is texture units in the fragment shader, not frame time: keep a margin for material maps.
    const ctx = this.fctx, R = this.R;
    const budget = Math.max(4, Math.min(24, (this.maxTextureUnits || 16) - 9));
    const cands = [];
    for (const o of this.store.doc.objects || []) {
      if (!isLight(o)) continue;
      const node = this.objectNodes.get(o.id); if (!node) continue;
      const lm = effectiveLumens(o, ctx);
      const res = resolveFixture(o, ctx);
      const room = R.rooms.find((r) => pip([res.x, res.y], r.polygon))?.id || 'none';
      for (const l of node.userData.lights) {
        l.castShadow = false; l.distance = 0;
        if (l.isSpotLight || l.isPointLight) cands.push({ l, lm, room, level: o.level || 'main' });
      }
    }
    if (!this.fixtureShadows) { this._applyLightBudget(cands); return; }
    const on = cands.filter((c) => c.lm > 0).sort((a, b) => b.lm - a.lm);
    const chosen = new Set();
    for (const c of on) if (![...chosen].some((x) => x.room === c.room) && chosen.size < budget) chosen.add(c); // brightest light in every room first
    for (const c of on) if (chosen.size < budget) chosen.add(c);
    for (const c of cands) {
      const l = c.l;
      if (chosen.has(c)) {
        l.castShadow = true;
        l.shadow.mapSize.set(512, 512);
        l.shadow.bias = l.isPointLight ? -0.004 : -0.0006; l.shadow.normalBias = 0.04;
        l.shadow.camera.near = 0.15; l.shadow.camera.far = 45;
        if (l.isPointLight) l.shadow.radius = 3;
      } else {
        l.distance = 22; // no shadow budget left: at least stop it reaching far rooms
      }
    }
    this.shadowStats = { budget, used: chosen.size, total: cands.length };
    this._applyLightBudget(cands);
  }

  /**
   * Low quality: every real-time light is evaluated for every pixel, which is what sinks integrated GPUs.
   * Keep only the brightest few fixtures on the level being viewed (one per room first), without shadows,
   * and hide the rest. Lights are re-shown in the path-traced Render, and whenever quality goes back up.
   */
  _applyLightBudget(cands) {
    const low = this.quality === 'low';
    for (const c of cands) c.l.visible = true;
    if (!low) return;
    const MAX = 6;
    const lit = cands.filter((c) => c.lm > 0 && c.level === this.level).sort((a, b) => b.lm - a.lm);
    const keep = new Set();
    for (const c of lit) if (keep.size < MAX && ![...keep].some((k) => k.room === c.room)) keep.add(c);
    for (const c of lit) if (keep.size < MAX) keep.add(c);
    for (const c of cands) {
      c.l.castShadow = false;
      c.l.visible = keep.has(c);
      if (c.l.visible) c.l.distance = 9; // a fixture lights its own room, not the far end of the house
    }
    this.shadowStats = { ...this.shadowStats, used: 0, lightsShown: keep.size };
  }

  /** live preview while a slider moves (no commit): patch = { group?: {id, dim}, fixture?: {id, dim, lumens, cct} } */
  _updateBounce() {
    this._bounce = bounceFc(this.R, this.store.doc.objects || [], this.fctx, this.level === 'lower' ? 'lower' : 'main');
    if (this.envState) this._applyEnvironment();
  }

  previewLighting() {
    const ctx = this.fctx;
    for (const o of this.store.doc.objects || []) {
      if (!isLight(o)) continue;
      this.objectNodes.get(o.id)?.userData.setOutput(effectiveLumens(o, ctx));
    }
  }
  previewGroupDim(groupId, dim) {
    const g = (this.store.doc.lighting?.groups || []).find((x) => x.id === groupId); if (!g) return;
    this._activity();
    const prev = g.dim; g.dim = dim; this.previewLighting(); g.dim = prev; // doc untouched; commit happens on slider release
  }
  previewFixture(id, patch) {
    const o = (this.store.doc.objects || []).find((x) => x.id === id); if (!o) return;
    this._activity();
    const prev = { ...o }; Object.assign(o, patch); this.previewLighting(); Object.keys(patch).forEach((k) => { o[k] = prev[k]; });
  }

  // ---------------------------------------------------------------- environment (sun / sky)
  setEnvironment(patch) {
    this._sceneVersion++; this._activity();
    Object.assign(this.env, patch);
    if (patch.preset && patch.preset !== 'custom') this.env.hour = this._presetHour(patch.preset);
    this._applyEnvironment();
    this._emit('environment', { env: this.env });
  }

  site() { const s = this.store.doc.location || {}; return { lat: s.lat ?? 44.5, lng: s.lng ?? -72.9, north: s.northOffset ?? 0 }; }

  _dateAt(hour) { const d = new Date(this.env.date); d.setHours(Math.floor(hour), Math.round((hour % 1) * 60), 0, 0); return d; }

  _presetHour(p) {
    if (p === 'day') return 12.5;
    if (p === 'night') return 21.5;
    // evening: 15 minutes after sunset (scan for altitude crossing 0)
    const { lat, lng } = this.site();
    for (let h = 13; h < 23; h += 1 / 60) { if (sunVector(this._dateAt(h), lat, lng).altitude < 0) return Math.round((h + 0.25) * 4) / 4; }
    return 18;
  }

  sunInfo() { const { lat, lng, north } = this.site(); return sunVector(this._dateAt(this.env.hour), lat, lng, north); }

  _applyEnvironment() {
    const sun = this.sunInfo();
    const alt = THREE.MathUtils.radToDeg(sun.altitude);
    const day = smooth01((alt + 4) / 22);           // 0 at night → 1 in full daylight
    const golden = smooth01((alt + 4) / 8) * (1 - smooth01((alt - 6) / 14)); // warm band near the horizon
    const env = this.R.env, c = toThree(env.W / 2, env.L / 2, 0);
    const plan = this.mode === 'plan';
    const v = sun.v;
    this.sun.position.set(c.x + v[0] * 80, Math.max(2, v[2] * 80), c.z - v[1] * 80);
    this.sun.target.position.copy(c);
    this.sun.color.setRGB(1, 0.93 - 0.25 * golden, 0.84 - 0.45 * golden);
    this.sun.intensity = plan ? 0.9 : 2.6 * smooth01(alt / 6);
    this.sun.castShadow = !plan && alt > 0;
    const sky = new THREE.Color(0x0d1526).lerp(new THREE.Color(0xd6dfe8), day).lerp(new THREE.Color(0xe7b98d), golden * 0.55);
    this.hemi.color.copy(sky).lerp(new THREE.Color(0xfff6ea), 0.75);
    this.hemi.groundColor.setRGB(0.5 * day + 0.02, 0.4 * day + 0.02, 0.3 * day + 0.03); // warm bounce off wood floors
    this.hemi.intensity = plan ? 2.2 : 0.035 + 1.25 * day;
    this.scene.background.copy(plan ? new THREE.Color(0xf3f4f5) : sky);
    // physical sky + image based lighting
    const sunDir = new THREE.Vector3(v[0], v[2], -v[1]);
    for (const k of [this.sky, this.envSky]) k.material.uniforms.sunPosition.value.copy(sunDir);
    this.sky.visible = !plan && alt > -7;
    const envKey = `${Math.round(alt * 2)}|${Math.round(THREE.MathUtils.radToDeg(sun.azimuth) / 3)}`;
    if (envKey !== this._envKey) {
      this._envKey = envKey;
      this._envRT?.dispose();
      this._envRT = this.pmrem.fromScene(this.envScene, 0, 0.1, 100);
      this.scene.environment = this._envRT.texture;
    }
    this.scene.environmentIntensity = plan ? 0.4 : 0.03 + 0.15 * day;
    // daylight sky fill + inter-reflected light from the fixtures that are on (lumen method), in renderer units
    this.hemi.intensity = plan ? 2.0 : 0.01 + 0.2 * day + this._bounce * LIGHT_SCALE * 0.9;
    // daylight through windows
    const wl = !plan && day > 0.03 && this.quality !== 'low'; // Low: area lights are costly per pixel
    if (this.quality === 'low' && !plan) this.hemi.intensity += 0.12 * day; // stand-in for the window daylight
    for (const l of this.windowLights?.children || []) { l.visible = wl; l.intensity = 2.7 * day; l.color.copy(sky).lerp(new THREE.Color(0xfffaf2), 0.8); }
    this.bloom && (this.bloom.strength = 0.02 + 0.08 * (1 - day), this.bloom.threshold = 1.2, this.bloom.radius = 0.25);
    this.ground.material.color.setScalar(0.1 + 1.15 * day);
    // unlit scenery follows the daylight level (so it doesn't glow at night)
    this.landscape?.traverse((m) => { if (m.material) m.material.color.setScalar(0.04 + 0.96 * day); });
    const tree = this.landscape?.children.find((c) => c.isInstancedMesh); if (tree) tree.material.color.setRGB(0.24, 0.32, 0.25).multiplyScalar(0.06 + 0.94 * day);
    this.renderer.toneMappingExposure = plan ? 1.0 : 0.6 + 0.62 * (1 - day);
    this.envState = { alt, day, bearing: sun.azimuth, golden, sunV: v };
    this._shadowsDirty();
  }

  // ---------------------------------------------------------------- light levels (foot-candles)
  setLightLevels(patch) { Object.assign(this.lightLevels, patch); this._scheduleLightLevels(0); this._emit('lightlevels', {}); }

  _scheduleLightLevels(delay = 120) {
    clearTimeout(this._llTimer);
    if (!this.lightLevels.enabled) { if (this.llMesh) this.llMesh.visible = false; return; }
    this._llTimer = setTimeout(() => this._computeLightLevels(), delay);
  }

  _computeLightLevels() {
    const ctx = this.fctx;
    const res = computeIlluminance(this.R, this.store.doc.objects || [], ctx, { level: this.level, plane: this.lightLevels.plane });
    this.lightLevels.result = res;
    const data = new Uint8Array(res.nx * res.ny * 4);
    for (let k = 0; k < res.val.length; k++) {
      const v = res.val[k];
      if (Number.isNaN(v)) { data[k * 4 + 3] = 0; continue; }
      const [r, g, b] = fcColor(v);
      data.set([r, g, b, 215], k * 4);
    }
    const tex = new THREE.DataTexture(data, res.nx, res.ny, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter; tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
    if (!this.llMesh) {
      this.llMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
      this.llMesh.renderOrder = 8;
      this.scene.add(this.llMesh);
    }
    this.llMesh.material.map?.dispose();
    this.llMesh.material.map = tex; this.llMesh.material.needsUpdate = true;
    const Wd = res.nx * res.step, Ld = res.ny * res.step;
    this.llMesh.geometry.dispose();
    this.llMesh.geometry = new THREE.PlaneGeometry(Wd, Ld).rotateX(-Math.PI / 2);
    this.llMesh.position.set(Wd / 2, res.z + 0.03, -Ld / 2);
    this.llMesh.visible = true;
    this._emit('lightlevels', { result: res });
  }

  _objectVisibleOnLevel(o) {
    const lz = this.levelZ;
    return (o.z || 0) + 0 >= lz - 0.5 && (o.z || 0) < lz + 9;
  }

  _buildRoomLabels() {
    disposeTree(this.labels);
    for (const r of this.R.rooms) {
      const c = polyCentroid(r.polygon);
      const div = document.createElement('div');
      div.className = 'room-label';
      div.innerHTML = `<b>${escapeHtml(r.name.split(' (')[0])}</b><span>${Math.round(r.area)} sf</span>`;
      const obj = new CSS2DObject(div);
      const z = levelZOf(this.R, r.level);
      obj.position.copy(toThree(c[0], c[1], z + 0.1));
      obj.userData.level = r.level;
      this.labels.add(obj);
    }
  }

  _buildGrid() {
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); }
    const env = this.R.env;
    const size = Math.ceil(Math.max(env.W, env.L) / 10) * 10 + 20;
    this.grid = new THREE.GridHelper(size, size, 0x9aa7b4, 0xcfd6dd);
    this.grid.material.transparent = true; this.grid.material.opacity = 0.55; this.grid.material.depthWrite = false;
    this.grid.position.copy(toThree(env.W / 2, env.L / 2, 0));
    this.grid.renderOrder = -1;
    this.scene.add(this.grid);
  }

  // Wall poché for plan mode: solid fills for wall segments cut at the plan height
  _buildPlanOverlay() {
    disposeTree(this.planOverlay);
    const R = this.R;
    const fill = new THREE.MeshBasicMaterial({ color: 0x2b3440 });
    const glass = new THREE.MeshBasicMaterial({ color: 0x8fb8d8 });
    const guardM = new THREE.MeshBasicMaterial({ color: 0x8b96a1 });
    for (const lvl of ['main', 'lower', 'loft']) {
      const g = new THREE.Group(); g.userData.level = lvl;
      const lz = levelZOf(R, lvl), cut = lz + 4.5;
      for (const w of R.walls) {
        const isGuard = w.kind === 'guard';
        const maxTop = Math.max(...w.breaks.map((s) => w.topAt(s)));
        if (isGuard) { if (lvl === 'lower' || (lvl === 'loft') !== (w.level === 'loft') || w.base > cut) continue; }
        else if (!(w.base <= cut && maxTop >= cut) || (w.level === 'main' && lvl === 'lower')) continue;
        const ops = w.openings.filter((o) => o.z0 < cut && o.z1 > cut - 0.01 && !isGuard);
        const gaps = ops.map((o) => [Math.max(0, o.s0), Math.min(w.len, o.s1)]).sort((a, b) => a[0] - b[0]);
        let s = 0; const segs = [];
        for (const gp of gaps) { if (gp[0] > s) segs.push([s, gp[0]]); s = Math.max(s, gp[1]); }
        if (s < w.len) segs.push([s, w.len]);
        const yTop = isGuard ? lz + 3.02 : cut - 0.02;
        for (const [a, b] of segs) g.add(flatQuad(R, w, a, b, -w.thickness / 2, w.thickness / 2, yTop, isGuard ? guardM : fill));
        for (const o of ops) if (o.type === 'window' || (o.style || '').startsWith('slider')) g.add(flatQuad(R, w, o.s0, o.s1, -0.06, 0.06, cut - 0.02, glass));
      }
      // stair tread outlines
      const pts = [];
      for (const st of R.stairs) {
        for (const t of [...st.treads, ...st.landings]) {
          if (lvl === 'main' ? t.z < lz - 8.0 || t.z > cut : lvl === 'loft' ? t.z < lz - 1.5 || t.z > cut : t.z > cut) continue;
          const y = Math.min(t.z, cut) + 0.03;
          const ring = t.poly || [[t.min[0], t.min[1]], [t.max[0], t.min[1]], [t.max[0], t.max[1]], [t.min[0], t.max[1]]];
          const c = ring.map(([x, yy]) => new THREE.Vector3(x, y, -yy));
          for (let i = 0; i < c.length; i++) pts.push(c[i], c[(i + 1) % c.length]);
        }
      }
      const tl = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x5b6672 }));
      tl.renderOrder = 6; g.add(tl);
      this.planOverlay.add(g);
    }
  }

  // ---------------------------------------------------------------- toggles / modes
  setToggle(k, v) { this._sceneVersion++; this._activity(); this.toggles[k] = v; this._applyToggles(); this._emit('toggles'); }
  setLevel(l) { this.level = l; this._applyToggles(); this.rebuildObjects(); this._buildSymbols(); this._scheduleLightLevels(0); this._emit('toggles'); }
  setSnap(s) { Object.assign(this.snap, s); this._applySnap(); this._emit('toggles'); }

  _applySnap() {
    this.gizmo.setTranslationSnap(null); // absolute snapping is applied in _onGizmoChange
    this.gizmo.setRotationSnap(this.snap.enabled ? THREE.MathUtils.degToRad(this.snap.angle) : null);
  }

  _applyToggles() {
    const g = this.archGroups; if (!g) return;
    const plan = this.mode === 'plan';
    const t = this.toggles;
    const roofTop = g.roof.getObjectByName('roofTop'), vault = g.roof.getObjectByName('ceilingVault');
    const fv = this.framingView, FL = this.framingLayers;
    roofTop.visible = t.roof && !plan && !t.section && !fv;
    vault.visible = t.ceilings && !plan && !t.section && !fv;
    for (const nm of ['roofSoffit', 'roofFascia']) { const m = g.roof.getObjectByName(nm); if (m) m.visible = roofTop.visible; }
    if (g.ceilings) g.ceilings.visible = t.ceilings && !plan && !t.section && !fv;
    g.exteriorWalls.visible = (t.extWalls || plan) && (!fv || FL.ghost);
    for (const k of ['interiorWalls', 'trim', 'glazing']) if (g[k]) g[k].visible = !fv || (k === 'interiorWalls' && FL.ghost);
    this._ghostWalls(fv && FL.ghost);
    // plan: show only the chosen level's floors
    if (g.mainFloor) g.mainFloor.visible = !(plan && this.level === 'lower') && !fv;
    // framing view: studs/plates, floor joists, roof framing as separate layers; wiring overlay
    this.framingRoot.visible = fv;
    if (this.framing) for (const im of this.framing.group.children) {
      const ty = im.userData.type;
      im.visible = ['joist', 'joistHdr', 'girder', 'column'].includes(ty) || (ty === 'rim' && im.userData.members.every((m) => m.world)) ? FL.floors : ['rafter', 'ridge', 'chord', 'web'].includes(ty) ? FL.roof : FL.walls;
    }
    this.wiringRoot.visible = fv && FL.wiring;
    const clip = plan || t.section;
    this.clipPlane.constant = plan ? this.cutY : 4.5;
    const loftPlan = plan && this.level === 'loft';
    this.floorClip.constant = -(this.levelZ - (this.R.env.loftThk ?? 1.5) - 0.05);
    this.renderer.clippingPlanes = clip ? (loftPlan ? [this.clipPlane, this.floorClip] : [this.clipPlane]) : [];
    this._shadowsDirty();
    this.planOverlay.visible = plan;
    if (this.symRoot) this.symRoot.visible = plan;
    this._applyEnvironment();
    for (const c of this.planOverlay.children) c.visible = c.userData.level === this.level;
    this.labels.visible = plan && t.labels;
    for (const l of this.labels.children) l.visible = l.userData.level === this.level;
    if (this.grid) { this.grid.visible = (plan && t.grid) || this.tool === 'place'; this.grid.position.y = this.levelZ + 0.01; }
    this.ground.visible = !plan;
    this.landscape.visible = !plan;
    for (const [id, node] of this.objectNodes || []) {
      const o = this.store.doc.objects.find((x) => x.id === id);
      node.visible = !!((!plan || (o && this._objectVisibleOnLevel(o))) && (!fv || (o && isElectrical(o) && !FL.wiring)));
    }
  }

  /** framing view "sheathing ghost": exterior/interior walls drawn faintly so studs read in context */
  _ghostWalls(on) {
    const g = this.archGroups; if (!g) return;
    for (const k of ['exteriorWalls', 'interiorWalls']) {
      g[k]?.traverse((m) => {
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        if (on && !m.userData._ghost) { m.userData._ghost = m.material; const gm = mats.map((x) => { const c = x.clone(); c.transparent = true; c.opacity = 0.12; c.depthWrite = false; return c; }); m.material = Array.isArray(m.material) ? gm : gm[0]; m.castShadow = false; }
        else if (!on && m.userData._ghost) { m.material = m.userData._ghost; delete m.userData._ghost; m.castShadow = true; }
      });
    }
  }

  setMode(mode) {
    if (mode === this.mode) return;
    if (this.photo.active) this.stopPhoto();
    if (mode !== 'walk' && this.fly) this.fly = false;
    const prev = this.mode;
    if (prev === 'walk') { if (this.look.locked) document.exitPointerLock?.(); this.keys.clear(); this.look.drag = null; this.stick = { f: 0, s: 0 }; }
    this.mode = mode;
    this.orbit.enabled = mode === 'orbit';
    this.plan.enabled = mode === 'plan';
    this.camera = mode === 'plan' ? this.ortho : this.persp;
    this.gizmo.camera = this.camera;
    if (mode === 'plan') {
      this.setView('plan');
      this._buildSymbols();
    } else if (mode === 'walk') {
      this._cancelTransient(); this.tool = 'select';
      this._enterWalk();
    } else if (prev === 'walk') {
      this.setView('home');
    }
    this._applyToggles();
    if (this.selection) this.select(this.selection, { silent: true });
    this._emit('mode', { mode });
  }

  setTool(tool, arg) {
    this._cancelTransient();
    this.tool = tool;
    if (tool === 'place') this._startPlace(arg);
    this.renderer.domElement.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    this._applyToggles();
    this._emit('tool', { tool, arg });
  }

  setGizmoMode(m) {
    this.gizmoMode = m;
    this.gizmo.setMode(m);
    if (m === 'translate') { this.gizmo.showX = true; this.gizmo.showY = !!this._gizmoAllowY; this.gizmo.showZ = true; }
    else { this.gizmo.showX = false; this.gizmo.showY = true; this.gizmo.showZ = false; }
    this._applySnap();
    this._emit('gizmo', { mode: m });
  }

  setView(v) {
    const env = this.R.env;
    const c = toThree(env.W / 2, env.L / 2, 2);
    const aspect = this.host.clientWidth / Math.max(1, this.host.clientHeight);
    if (v === 'plan') {
      this._orthoHalf = Math.max(env.L, env.W, env.W / Math.max(0.3, aspect)) * 0.62; // tall phone screens: fit the width too
      this._updateOrthoFrustum();
      this.ortho.zoom = 1;
      this.ortho.position.set(c.x, 300, c.z);
      this.plan.target.set(c.x, 0, c.z);
      this.ortho.lookAt(c.x, 0, c.z);
      this.ortho.updateProjectionMatrix();
      this.plan.update();
      return;
    }
    const views = {
      home: [toThree(env.W + 30, -30, 34), c],
      sw: [toThree(-28, -30, 30), c],
      ne: [toThree(env.W + 28, env.L + 26, 30), c],
      nw: [toThree(-26, env.L + 28, 30), c],
      interior: [toThree(env.W / 2, env.yPart - 4, EYE), toThree(env.W / 2, 0, 8)],
      kitchen: [toThree(env.W * 0.62, env.yPart * 0.58, EYE), toThree(env.tExt + 3.5, env.yPart - 1.5, 3.6)],
      living: [toThree(env.tExt + 8, env.yPart - 3, EYE + 0.4), toThree(env.W - 4, env.tExt + 4, 3.2)],
    };
    const [p, t] = views[v] || views.home;
    // outside views are framed for a wide screen; on a tall (phone) screen step back so the house fits across
    if (!['interior', 'kitchen', 'living'].includes(v) && aspect < 1.15) p.sub(t).multiplyScalar(Math.min(1.7, 1.15 / aspect)).add(t);
    this.persp.position.copy(p);
    this.orbit.target.copy(t);
    this.orbit.update();
  }

  // ---------------------------------------------------------------- picking
  _ndc(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  _hits(e, roots) {
    this.raycaster.setFromCamera(this._ndc(e), this.camera);
    const clip = this.renderer.clippingPlanes.length > 0;
    return this.raycaster.intersectObjects(roots, true).filter((h) => {
      if (!h.object.isMesh || !visibleDeep(h.object)) return false;
      if (clip && h.point.y > this.clipPlane.constant + 0.01) return false;
      if (h.object.material?.opacity === 0) return false;
      return true;
    });
  }

  pick(e) {
    if (this.mode === 'plan') {
      const sh = this._hits(e, [this.symRoot])[0];
      if (sh) return { kind: 'object', id: sh.object.userData.id, point: sh.point };
    }
    const h = this._hits(e, this.framingView ? [this.wiringRoot, this.framingRoot, this.objRoot, this.archRoot] : [this.objRoot, this.archRoot])[0];
    if (!h) return null;
    const ud = h.object.userData || {};
    if (ud.kind === 'framing') return { kind: 'framing', member: ud.members[h.instanceId], point: h.point };
    if (ud.kind === 'run' || ud.kind === 'bores' || ud.kind === 'panel') return { kind: ud.kind, circuit: ud.circuit, point: h.point };
    if (ud.kind === 'object') return { kind: 'object', id: ud.id, point: h.point };
    if (ud.kind === 'ceiling') {
      const room = ud.room !== 'great' && ud.room ? ud.room : (this.R.rooms.find((r) => r.level === 'main' && pointInPoly([h.point.x, -h.point.z], r.polygon))?.id || 'great');
      return { kind: 'surface', id: 'ceiling:' + room, point: h.point };
    }
    if (ud.kind === 'roof') return { kind: 'surface', id: 'roof', point: h.point };
    if (ud.kind === 'detail') return { kind: 'surface', id: ud.surface === 'window' ? 'window' : 'trim', point: h.point };
    if (ud.kind === 'site') return { kind: 'surface', id: 'deck', point: h.point };
    if (ud.kind === 'wall') return { kind: 'wall', id: ud.id, side: ud.side, point: h.point };
    if (ud.kind === 'opening') return { kind: 'opening', id: ud.id, point: h.point };
    if (ud.kind === 'floor' || ud.kind === 'stair') {
      const x = h.point.x, y = -h.point.z;
      const lvl = h.point.y < -1 ? 'lower' : h.point.y > (this.R.env.loftZ ?? 99) - 0.6 ? 'loft' : 'main';
      const room = this.R.rooms.find((r) => r.level === lvl && pointInPoly([x, y], r.polygon))
        || this.R.rooms.find((r) => pointInPoly([x, y], r.polygon));
      if (ud.kind === 'stair') return { kind: 'stair', id: ud.id, point: h.point };
      return room ? { kind: 'room', id: room.id, point: h.point } : null;
    }
    return null;
  }

  /** world (model) point under cursor on the active level's floor plane, plus surface hit if any */
  _floorPoint(e) {
    this.raycaster.setFromCamera(this._ndc(e), this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.levelZ);
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, p) ? p : null;
  }

  _snapXY(x, y) {
    if (!this.snap.enabled) return [x, y];
    const s = this.snap.step;
    return [Math.round(x / s) * s, Math.round(y / s) * s];
  }

  // ---------------------------------------------------------------- selection
  _selectionExists(sel) {
    if (sel.kind === 'object') return (this.store.doc.objects || []).some((o) => o.id === sel.id);
    if (sel.kind === 'wall') return !!this.R.wallById[sel.id];
    if (sel.kind === 'opening') return this.R.openings.some((o) => o.id === sel.id);
    if (sel.kind === 'room') return this.R.rooms.some((r) => r.id === sel.id);
    if (sel.kind === 'surface') return true;
    return true;
  }

  select(sel, { silent = false } = {}) {
    this.selection = sel;
    disposeTree(this.helpers, (o) => !o.userData.measure);
    this.gizmo.detach();
    if (sel && (this.mode !== 'walk' || this.walkEdit)) {
      const line = new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true });
      if (sel.kind === 'object') {
        let node = this.objectNodes.get(sel.id);
        const o = (this.store.doc.objects || []).find((q) => q.id === sel.id);
        if (this.mode === 'plan' && FIXTURES[o?.type]) { node = this._symbolFor(sel.id) || node; this._drawWiring(o); }
        // up/down arrow for wall items, pendants and furniture (not ceiling-mounted fixtures, not in plan)
        this._gizmoAllowY = this.mode !== 'plan' && FIXTURES[o?.type]?.mount !== 'ceiling';
        if (this.gizmoMode === 'translate') this.gizmo.showY = this._gizmoAllowY;
        if (node) {
          const bh = new THREE.BoxHelper(node, ACCENT); bh.material.depthTest = false; bh.renderOrder = 10; bh.userData.follow = node;
          this.helpers.add(bh);
          this.gizmo.attach(node);
        }
      } else if (sel.kind === 'multi') {
        for (const id of sel.ids) {
          const node = this.mode === 'plan' ? (this._symbolFor(id) || this.objectNodes.get(id)) : this.objectNodes.get(id);
          if (!node) continue;
          const bh = new THREE.BoxHelper(node, ACCENT); bh.material.depthTest = false; bh.renderOrder = 10; bh.userData.follow = node;
          this.helpers.add(bh);
        }
      } else if (sel.kind === 'wall' || sel.kind === 'opening' || sel.kind === 'stair') {
        this.archRoot.traverse((m) => {
          if (m.isMesh && m.userData.id === sel.id && (m.userData.kind === sel.kind || sel.kind === 'stair')) {
            const ls = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), line);
            ls.position.copy(m.position); ls.quaternion.copy(m.quaternion); ls.renderOrder = 10;
            this.helpers.add(ls);
          }
        });
      } else if (sel.kind === 'room') {
        const r = this.R.rooms.find((x) => x.id === sel.id);
        const z = levelZOf(this.R, r.level) + 0.05;
        const pts = r.polygon.map(([x, y]) => toThree(x, y, z)); pts.push(pts[0].clone());
        const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false }));
        l.renderOrder = 10; this.helpers.add(l);
        const shape = new THREE.Shape(r.polygon.map(([x, y]) => new THREE.Vector2(x, y)));
        const fillG = new THREE.ShapeGeometry(shape); fillG.rotateX(-Math.PI / 2); fillG.translate(0, z, 0);
        const fm = new THREE.Mesh(fillG, new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.12, depthWrite: false }));
        this.helpers.add(fm);
      }
    }
    if (!silent) this._emit('selection', { selection: sel });
  }

  /** dashed switch-leg lines between a switch and the fixtures of the group it controls (plan only) */
  _drawWiring(o) {
    const doc = this.store.doc;
    let sw = [], fx = [];
    if (o.type === 'switch' && o.controls) { sw = [o]; fx = doc.objects.filter((q) => isLight(q) && q.group === o.controls); }
    else if (isLight(o) && o.group) { fx = doc.objects.filter((q) => isLight(q) && q.group === o.group); sw = doc.objects.filter((q) => q.type === 'switch' && q.controls === o.group); }
    if (!sw.length || !fx.length) return;
    const pos = (q) => { const n = this._symbolFor(q.id); return n ? n.position.clone().setY(this.cutY - 0.04) : null; };
    const pts = [];
    for (const s of sw) {
      const a = pos(s); if (!a) continue;
      // chain the fixtures from the switch (nearest-neighbour), like a drawn switch leg
      let cur = a; const left = fx.map(pos).filter(Boolean);
      while (left.length) {
        let bi = 0; left.forEach((p, i) => { if (p.distanceTo(cur) < left[bi].distanceTo(cur)) bi = i; });
        const nxt = left.splice(bi, 1)[0];
        const mid = cur.clone().add(nxt).multiplyScalar(0.5); const dir = nxt.clone().sub(cur); mid.add(new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(0.18));
        const curve = new THREE.QuadraticBezierCurve3(cur, mid, nxt);
        const cp = curve.getPoints(16); for (let i = 0; i < cp.length - 1; i++) pts.push(cp[i], cp[i + 1]);
        cur = nxt;
      }
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const l = new THREE.LineSegments(geo, new THREE.LineDashedMaterial({ color: 0x1f3550, dashSize: 0.35, gapSize: 0.25, depthTest: false }));
    l.computeLineDistances(); l.renderOrder = 11;
    this.helpers.add(l);
  }

  _onClick(e) {
    if (this.mode === 'walk' && !this.walkEdit) { this.tryLockPointer(); return; }
    if (this.tool === 'measure') return this._measureClick(e);
    if (this.tool === 'place') return this._placeCommit(e);
    const p = this.pick(e);
    if (p && ['framing', 'run', 'bores', 'panel'].includes(p.kind)) { this.framingPick = p; this._emit('framingpick', p); return; }
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && (p?.kind === 'object' || !p)) { if (p) this.toggleInSelection(p.id); return; }
    this.select(p ? { kind: p.kind, id: p.id, ...(p.side ? { side: p.side } : {}) } : null);
  }

  /** ids of the selected objects (single or multi) */
  get selectedIds() {
    const s = this.selection;
    return s?.kind === 'multi' ? [...s.ids] : s?.kind === 'object' ? [s.id] : [];
  }
  /** Shift/Ctrl+click: add an object to (or remove it from) the selection */
  toggleInSelection(id) {
    const ids = this.selectedIds; const i = ids.indexOf(id);
    if (i >= 0) ids.splice(i, 1); else ids.push(id);
    this.selectMany(ids);
  }
  selectMany(ids) {
    ids = [...new Set(ids)].filter((id) => this.store.doc.objects.some((o) => o.id === id));
    this.select(ids.length > 1 ? { kind: 'multi', ids } : ids.length ? { kind: 'object', id: ids[0] } : null);
  }

  _onPointerMove(e) {
    if (this.lightView === 'surfaces' && !this.look.drag) {
      const fc = this.probeLight(e.clientX, e.clientY);
      this._emit('lightprobe', { fc, x: e.clientX, y: e.clientY });
    }
    if (this.mode === 'walk' && this.tool === 'select') return;
    const fp = this._floorPoint(e);
    if (fp) this._emit('cursor', { x: fp.x, y: -fp.z });
    if (this.tool === 'measure' && this.measureStart) this._measureMove(e);
    if (this.tool === 'place' && this.ghost) this._placeMove(e);
  }

  // ---------------------------------------------------------------- gizmo
  _onGizmoChange() {
    const node = this.gizmo.object; if (!node) return;
    if (this.snap.enabled && this.gizmoMode === 'translate') {
      const [x, y] = this._snapXY(node.position.x, -node.position.z);
      node.position.x = x; node.position.z = -y;
      const st = Math.min(this.snap.step, 0.25); node.position.y = Math.round(node.position.y / st) * st;
    }
    this._shadowsDirty();
    this._emit('objectmoving', { id: node.userData.id, x: node.position.x, y: -node.position.z, rot: THREE.MathUtils.radToDeg(node.rotation.y) });
  }

  _commitGizmo() {
    const node = this.gizmo.object; if (!node) return;
    const id = node.userData.id;
    const x = round3(node.position.x), y = round3(-node.position.z), z = round3(node.position.y);
    let rot = THREE.MathUtils.radToDeg(node.rotation.y);
    rot = round3(((rot % 360) + 540) % 360 - 180);
    this.store.commit(this.gizmoMode === 'rotate' ? 'Rotate object' : 'Move object', (d) => {
      const o = d.objects.find((q) => q.id === id); if (!o) return;
      const def = FIXTURES[o.type];
      if (def?.mount === 'wall') {
        // slide along / snap onto the nearest wall
        let best = null;
        for (const w of this.R.walls) {
          if (w.kind === 'guard') continue;
          let at = (x - w.a[0]) * w.dir[0] + (y - w.a[1]) * w.dir[1];
          at = Math.max(0.3, Math.min(w.len - 0.3, at));
          const off = (x - w.a[0]) * w.normal[0] + (y - w.a[1]) * w.normal[1];
          const p = this.R.wallPoint(w, at, 0);
          const dist = Math.hypot(p[0] - x, p[1] - y);
          if (!best || dist < best.dist) best = { w, at, side: off >= 0 ? 1 : -1, dist };
        }
        if (this.snap.enabled) best.at = Math.round(best.at / this.snap.step) * this.snap.step;
        Object.assign(o, { wall: best.w.id, at: round3(best.at), side: best.side, x: round3(this.R.wallPoint(best.w, best.at, 0)[0]), y: round3(this.R.wallPoint(best.w, best.at, 0)[1]) });
        if (!node.userData.symbol) { // vertical drag: height (and level, for walls that run down past the main floor)
          const level = z < -0.3 && best.w.base < -0.3 ? 'lower' : 'main';
          o.level = level; o.height = round3(Math.max(0.3, z - (level === 'lower' ? this.R.env.lowerZ : 0)));
        }
      } else if (def?.mount === 'pendant') {
        Object.assign(o, { x, y, rot });
        if (!node.userData.symbol) o.bottom = round3(Math.max(2, z - (o.level === 'lower' ? this.R.env.lowerZ : 0)));
      } else if (def?.mount === 'ceiling') {
        Object.assign(o, { x, y, rot });
      } else {
        Object.assign(o, { x, y, z: node.userData.symbol ? o.z : z, rot });
      }
    });
  }

  // ---------------------------------------------------------------- measure
  _measurePoint(e) {
    const h = this._hits(e, [this.objRoot, this.archRoot])[0];
    let p = h ? h.point.clone() : this._floorPoint(e);
    if (!p) return null;
    if (this.mode === 'plan') { p.y = this.levelZ; if (this.snap.enabled) { const [x, y] = this._snapXY(p.x, -p.z); p.x = x; p.z = -y; } }
    return p;
  }

  _measureClick(e) {
    const p = this._measurePoint(e); if (!p) return;
    if (!this.measureStart) {
      this.measureStart = p;
      this._measurePreview = this._makeMeasure(p, p, true);
      return;
    }
    const end = this._constrain(this.measureStart, p, e.shiftKey);
    this._removeMeasureVis(this._measurePreview); this._measurePreview = null;
    const m = { id: 'm' + Date.now().toString(36), a: this.measureStart, b: end };
    m.vis = this._makeMeasure(m.a, m.b, false);
    this.measurements.push(m);
    this.measureStart = null;
    this._emit('measure', { measurement: m });
  }

  _measureMove(e) {
    const p = this._measurePoint(e); if (!p) return;
    const end = this._constrain(this.measureStart, p, e.shiftKey);
    this._removeMeasureVis(this._measurePreview);
    this._measurePreview = this._makeMeasure(this.measureStart, end, true);
    this._emit('measurepreview', { a: this.measureStart, b: end });
  }

  _constrain(a, b, shift) {
    if (!shift) return b;
    const d = b.clone().sub(a);
    const ax = Math.abs(d.x), ay = Math.abs(d.y), az = Math.abs(d.z);
    const out = a.clone();
    if (ax >= ay && ax >= az) out.x = b.x; else if (az >= ay) out.z = b.z; else out.y = b.y;
    return out;
  }

  _makeMeasure(a, b, preview) {
    const g = new THREE.Group(); g.userData.measure = true;
    const mat = new THREE.LineBasicMaterial({ color: preview ? 0xd9822b : 0xc2410c, depthTest: false, transparent: true });
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), mat); l.renderOrder = 20; g.add(l);
    for (const p of [a, b]) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(this.mode === 'plan' ? 0.18 : 0.12, 12, 8), new THREE.MeshBasicMaterial({ color: 0xc2410c, depthTest: false }));
      s.position.copy(p); s.renderOrder = 21; g.add(s);
    }
    const d = measureText(a, b);
    const div = document.createElement('div'); div.className = 'measure-label' + (preview ? ' preview' : ''); div.innerHTML = d.html;
    const lab = new CSS2DObject(div); lab.position.copy(a.clone().add(b).multiplyScalar(0.5)); g.add(lab);
    this.helpers.add(g);
    return g;
  }

  _removeMeasureVis(g) {
    if (!g) return;
    g.traverse((o) => { if (o.isCSS2DObject) o.element.remove(); });
    this.helpers.remove(g); disposeTree(g);
  }

  deleteMeasurement(id) {
    const i = this.measurements.findIndex((m) => m.id === id);
    if (i < 0) return;
    this._removeMeasureVis(this.measurements[i].vis);
    this.measurements.splice(i, 1);
    this._emit('measure', {});
  }
  clearMeasurements() { for (const m of [...this.measurements]) this.deleteMeasurement(m.id); }

  // ---------------------------------------------------------------- place
  _startPlace(type) {
    this.placeType = type; this.placeRot = 0;
    if (FIXTURES[type]) { this.ghostFixture = null; this.ghost = new THREE.Group(); this.ghost.visible = false; this.helpers.add(this.ghost); return; }
    const o = newObject(type, [0, 0], 'ghost');
    o.z = (o.z || 0) + this.levelZ;
    this.placeType = type; this.placeRot = 0;
    this.ghost = buildObject(o);
    this.ghost.traverse((m) => { if (m.isMesh) { m.material = m.material.clone(); m.material.transparent = true; m.material.opacity = 0.55; m.castShadow = false; } });
    this.ghost.visible = false;
    this.helpers.add(this.ghost);
  }

  rotateGhost(deg = 90) { if (this.ghost) { this.placeRot = (this.placeRot + deg) % 360; this.ghost.rotation.y = THREE.MathUtils.degToRad(this.placeRot); } }

  /** where a fixture of `type` would go under the cursor; returns a newFixture() record or null */
  _fixturePlacement(e, type) {
    const def = FIXTURES[type];
    const level = this.level;
    const base = { level, group: this._activeGroup || null, rot: this.placeRot };
    if (def.mount === 'wall') {
      const h = this._hits(e, [this.archRoot]).find((x) => x.object.userData.kind === 'wall');
      if (!h) return null;
      const w = this.R.wallById[h.object.userData.id];
      const px = h.point.x, py = -h.point.z;
      let at = (px - w.a[0]) * w.dir[0] + (py - w.a[1]) * w.dir[1];
      if (this.snap.enabled) at = Math.round(at / this.snap.step) * this.snap.step;
      at = Math.max(0.3, Math.min(w.len - 0.3, at));
      const side = ((px - w.a[0]) * w.normal[0] + (py - w.a[1]) * w.normal[1]) >= 0 ? 1 : -1;
      const [x, y] = this.R.wallPoint(w, at, 0);
      // height = where you clicked (lights); outlets & switches use standard heights on the clicked level
      const zAbs = h.point.y;
      const level = zAbs < -0.3 && w.base < -0.3 ? 'lower' : 'main';
      const lz = level === 'lower' ? this.R.env.lowerZ : 0;
      let height = def.category === 'light' ? zAbs - lz : def.defaults.height;
      if (def.category === 'light') { const st = this.snap.enabled ? Math.min(this.snap.step, 0.25) : 1 / 12; height = Math.round(height / st) * st; }
      const f = newFixture(type, { ...base, level, x, y, wall: w.id, at, side }, 'ghost');
      f.height = round3(Math.max(0.3, height));
      return f;
    }
    if (def.mount === 'surface') {
      const h = this._hits(e, [this.objRoot]).find((x) => x.face && x.face.normal.y > 0.5 && !this.objectNodes.get(x.object.userData.id)?.userData.fixture);
      const p = h ? h.point : this._floorPoint(e); if (!p) return null;
      const [x, y] = this._snapXY(p.x, -p.z);
      return newFixture(type, { ...base, x, y, z: h ? p.y : this.levelZ }, 'ghost');
    }
    let p = null;
    if (def.mount === 'ceiling' || def.mount === 'pendant') {
      // point at the ceiling (or anything) — use where the cursor ray meets the building
      const h = this._hits(e, [this.archRoot]).find((x) => ['ceiling', 'wall', 'floor', 'roof'].includes(x.object.userData.kind));
      if (h) p = h.point;
    }
    p ||= this._floorPoint(e); if (!p) return null;
    const [x, y] = this._snapXY(p.x, -p.z);
    return newFixture(type, { ...base, x, y, z: this.levelZ }, 'ghost');
  }

  _placeMove(e) {
    if (FIXTURES[this.placeType]) {
      const f = this._fixturePlacement(e, this.placeType);
      this.helpers.remove(this.ghost); disposeTree(this.ghost);
      this.ghostFixture = f;
      this.ghost = f ? buildFixture(f, this.fctx, { ghost: true, preview: true }) : new THREE.Group();
      this.ghost.visible = !!f;
      this.helpers.add(this.ghost);
      return;
    }
    const p = this._floorPoint(e); if (!p) return;
    const [x, y] = this._snapXY(p.x, -p.z);
    this.ghost.position.x = x; this.ghost.position.z = -y; this.ghost.visible = true;
  }

  _placeCommit(e) {
    this._placeMove(e);
    if (FIXTURES[this.placeType]) {
      const f = this.ghostFixture; if (!f) return;
      const id = (FIXTURES[this.placeType].category === 'light' ? 'lt-' : 'el-') + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      f.id = id;
      this.store.commit(`Add ${FIXTURES[this.placeType].name}`, (d) => { (d.objects ||= []).push(f); });
      if (!this._placeRepeat) this.setTool('select');
      this.select({ kind: 'object', id });
      return;
    }
    if (!this.ghost?.visible) return;
    const id = 'obj-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const o = newObject(this.placeType, [this.ghost.position.x, -this.ghost.position.z], id);
    o.z = (o.z || 0) + this.levelZ; o.rot = this.placeRot; o.level = this.level;
    this.store.commit(`Add ${CATALOG[this.placeType].name}`, (d) => { (d.objects ||= []).push(o); });
    this.setTool('select');
    this.select({ kind: 'object', id });
  }

  _cancelTransient() {
    if (this.ghost) { this.helpers.remove(this.ghost); disposeTree(this.ghost); this.ghost = null; this.ghostFixture = null; }
    if (this._measurePreview) { this._removeMeasureVis(this._measurePreview); this._measurePreview = null; }
    this.measureStart = null;
  }

  cancel() {
    if (this.tool !== 'select') { this.setTool('select'); return; }
    this.select(null);
  }

  // ---------------------------------------------------------------- walk
  _enterWalk() {
    const env = this.R.env;
    // spawn in the great room facing south unless already inside
    const p = this.persp.position;
    const inside = p.x > 0 && p.x < env.W && -p.z > 0 && -p.z < env.L && p.y < env.ridgeH;
    if (!inside) {
      const [x, y] = this._clearSpot([env.W / 2, env.yPart * 0.62]);
      this.persp.position.copy(toThree(x, y, EYE));
      this.persp.lookAt(toThree(x, 0, EYE));
    } else {
      this.persp.position.y = EYE;
      const dir = new THREE.Vector3(); this.persp.getWorldDirection(dir); dir.y = 0; dir.normalize();
      this.persp.lookAt(this.persp.position.clone().add(dir));
    }
    this.walkState = { vy: 0, feet: this.persp.position.y - EYE };
    const e = new THREE.Euler().setFromQuaternion(this.persp.quaternion, 'YXZ');
    this.look.yaw = e.y; this.look.pitch = e.x;
  }

  get isWalkLocked() { return this.look.locked; }

  setWalkEdit(on) { this.walkEdit = on; if (!on) { this.select(null); this.setTool('select'); } this._emit('mode', { mode: this.mode }); }

  /** unit model-space axes (x east, y north) for "right" and "forward" as seen from the camera, snapped to the dominant world axis */
  viewAxes() {
    const m = this.camera.matrixWorld.elements;
    const snap = (x, y) => (Math.abs(x) >= Math.abs(y) ? [Math.sign(x) || 1, 0] : [0, Math.sign(y) || 1]);
    const right = snap(m[0], -m[2]);
    let fwd = snap(-m[8], m[10]);
    if (this.mode === 'plan') fwd = [0, 1];
    if (fwd[0] === right[0] && fwd[1] === right[1]) fwd = [-right[1], right[0]];
    return { right, fwd, camRight: [m[0], -m[2]] };
  }

  /** orbit: smoothly move the pivot to a point (double-click) */
  _animateTarget(p) {
    const start = this.orbit.target.clone(), off = this.persp.position.clone().sub(start), t0 = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / 350), k = t * (2 - t);
      this.orbit.target.lerpVectors(start, p, k);
      this.persp.position.copy(this.orbit.target).add(off);
      if (t < 1) requestAnimationFrame(step);
    };
    step();
  }

  /** F: frame the selection */
  focusSelection() {
    const sel = this.selection; if (!sel) return;
    const node = sel.kind === 'object' ? this.objectNodes.get(sel.id) : null;
    const box = new THREE.Box3();
    if (node) box.setFromObject(node); else this.helpers.children.forEach((h) => box.expandByObject(h));
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), r = Math.max(2.5, box.getSize(new THREE.Vector3()).length());
    if (this.mode === 'orbit') {
      const dir = this.persp.position.clone().sub(this.orbit.target).normalize();
      this._animateTarget(c);
      setTimeout(() => { this.persp.position.copy(c).add(dir.multiplyScalar(r * 2.2)); }, 360);
    } else if (this.mode === 'plan') {
      this.plan.target.set(c.x, 0, c.z); this.ortho.position.x = c.x; this.ortho.position.z = c.z;
    }
  }

  /** E in walk mode: toggle the light (or the group a switch controls) under the crosshair */
  interact() {
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.persp);
    this.raycaster.far = 12;
    const h = this.raycaster.intersectObjects([this.objRoot], true).find((x) => x.object.isMesh && visibleDeep(x.object));
    this.raycaster.far = Infinity;
    if (!h) return null;
    const o = this.store.doc.objects.find((q) => q.id === h.object.userData.id);
    if (!o) return null;
    if (o.type === 'switch' && o.controls) {
      const g = this.store.doc.lighting.groups.find((q) => q.id === o.controls);
      this.store.commit(`${g.on === false ? 'Turn on' : 'Turn off'} ${g.name}`, (d) => { const gg = d.lighting.groups.find((q) => q.id === o.controls); gg.on = gg.on === false; });
      return g.name;
    }
    if (isLight(o)) {
      this.store.commit(`${o.on === false ? 'Turn on' : 'Turn off'} ${o.name}`, (d) => { const x = d.objects.find((q) => q.id === o.id); x.on = x.on === false; });
      return o.name;
    }
    return null;
  }

  tryLockPointer() {
    if (this.look.locked || this._lockUnsupported) return;
    try {
      const p = this.renderer.domElement.requestPointerLock?.();
      if (p && p.catch) p.catch(() => { this._lockUnsupported = true; });
    } catch { this._lockUnsupported = true; }
  }

  _lookBy(dx, dy) {
    const k = this.look.locked ? 0.0022 : 0.0045;
    this.look.yaw -= dx * k;
    this.look.pitch = Math.max(-1.45, Math.min(1.45, this.look.pitch - dy * k));
    this.persp.quaternion.setFromEuler(new THREE.Euler(this.look.pitch, this.look.yaw, 0, 'YXZ'));
  }

  /** nearest point to `pref` (model x,y) on the main floor that is clear of furniture and walls */
  _clearSpot(pref, level = 'main') {
    const objs = (this.store.doc.objects || []).filter((o) => (o.level || 'main') === level);
    const R = this.R, lz = levelZOf(R, level);
    const clear = ([x, y]) => {
      if (x < R.env.tExt + 1 || x > R.env.W - R.env.tExt - 1 || y < R.env.tExt + 1 || y > R.env.L - R.env.tExt - 1) return false;
      const fy = this._floorAt(x, y, level);
      if (fy === null || this._headroomAt(x, y, fy) < EYE + 0.6) return false; // real floor on this level, room to stand
      if (R.walls.some((w) => w.kind !== 'exterior' && (w.level || 'main') === level && distToSeg([x, y], w.a, w.b) < RADIUS + w.thickness / 2 + 0.2)) return false;
      return !objs.some((o) => {
        if ((o.z || 0) - lz > EYE || o.type === 'rug') return false;
        const r = THREE.MathUtils.degToRad(-(o.rot || 0)), dx = x - o.x, dy = y - o.y;
        const lx = dx * Math.cos(r) - dy * Math.sin(r), ly = dx * Math.sin(r) + dy * Math.cos(r);
        return Math.abs(lx) < o.w / 2 + RADIUS + 0.3 && Math.abs(ly) < o.d / 2 + RADIUS + 0.3;
      });
    };
    for (let rad = 0; rad < 12; rad += 0.5) {
      for (let a = 0; a < 16; a++) {
        const p = [pref[0] + Math.cos(a * Math.PI / 8) * rad, pref[1] + Math.sin(a * Math.PI / 8) * rad];
        if (clear(p)) return p;
        if (rad === 0) break;
      }
    }
    return pref;
  }

  /** feet height of the walkable surface on `level` at plan point (x, y), or null if there is no floor there (stairwell, open to below, outside the loft) */
  _floorAt(x, y, level) {
    const lz = levelZOf(this.R, level), rc = this.raycaster;
    rc.set(toThree(x, y, lz + 2.5), new THREE.Vector3(0, -1, 0)); rc.far = 4.2;
    const h = rc.intersectObjects(this._groundColliders().filter((r) => r !== this.objRoot), true).find((i) => i.object.isMesh && visibleDeep(i.object));
    rc.far = Infinity;
    return h && Math.abs(h.point.y - lz) < 1.3 ? h.point.y : null;
  }
  _headroomAt(x, y, feet) {
    const rc = this.raycaster; rc.set(toThree(x, y, feet + 0.3), new THREE.Vector3(0, 1, 0)); rc.far = 30;
    const g = this.archGroups, roots = ['mainFloor', 'roof', 'ceilings', 'stairs', 'lowerLevel'].map((k) => g[k]).filter(Boolean);
    const h = rc.intersectObjects(roots, true).find((i) => i.object.isMesh && visibleDeep(i.object));
    rc.far = Infinity;
    return h ? h.point.y - feet : 99;
  }
  /** Walk: travel to another floor, landing on its floor (same spot if that spot has floor and headroom, else the middle of its largest room) */
  goToFloor(level) {
    if (this.mode !== 'walk') return this.setLevel(level);
    const R = this.R, p = this.persp.position;
    if (this.fly) this.fly = false;
    let pt = [p.x, -p.z];
    const room = R.rooms.filter((r) => r.level === level).sort((a, b) => b.area - a.area)[0];
    const pref = level === 'main' ? [R.env.W / 2, R.env.yPart * 0.62]
      : room ? room.polygon.reduce((a, q) => [a[0] + q[0] / room.polygon.length, a[1] + q[1] / room.polygon.length], [0, 0]) : pt;
    const here = this._clearSpot(pt, level);
    pt = this._floorAt(here[0], here[1], level) !== null && Math.hypot(here[0] - pt[0], here[1] - pt[1]) < 3 ? here : this._clearSpot(pref, level);
    const fy = this._floorAt(pt[0], pt[1], level) ?? levelZOf(R, level);
    const dir = new THREE.Vector3(); this.persp.getWorldDirection(dir); dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1); dir.normalize();
    this.persp.position.copy(toThree(pt[0], pt[1], fy + EYE));
    this.persp.lookAt(this.persp.position.clone().add(dir));
    const e = new THREE.Euler().setFromQuaternion(this.persp.quaternion, 'YXZ');
    this.look.yaw = e.y; this.look.pitch = e.x;
    this.walkState = { vy: 0, feet: fy };
    if (this.level !== level) this.setLevel(level);
    this._emit('walkpos', { x: pt[0], y: pt[1], feet: fy });
    this._wake = performance.now();
  }
  /** keep the active floor in step with where the walker actually is (stairs, fly) */
  _trackLevel(feet) {
    const lz = this.R.env.loftZ ?? 99;
    const lvl = feet > lz - 1.5 ? 'loft' : feet > -3 ? 'main' : 'lower';
    if (lvl !== this.level) this.setLevel(lvl);
  }
  _walkColliders() {
    const out = [];
    const g = this.archGroups;
    for (const k of ['exteriorWalls', 'interiorWalls', 'glazing', 'stairs']) if (g[k]) out.push(g[k]);
    out.push(this.objRoot);
    return out;
  }
  _groundColliders() {
    const g = this.archGroups; const out = [];
    for (const k of ['mainFloor', 'lowerLevel', 'stairs', 'site']) if (g[k]) out.push(g[k]);
    out.push(this.objRoot);
    return out;
  }

  setFly(on) {
    this.fly = on;
    if (!on) { this.walkState.vy = 0; this.walkState.feet = this.persp.position.y - EYE; } // gravity takes over again
    this._emit('mode', { mode: this.mode });
  }

  _updateFly(dt) {
    const k = this.keys, cam = this.persp;
    const fast = k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1;
    const v = this.flySpeed * fast * dt;
    const fwd = new THREE.Vector3(); cam.getWorldDirection(fwd);
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const mv = new THREE.Vector3();
    if (k.has('KeyW') || k.has('ArrowUp')) mv.add(fwd);
    if (k.has('KeyS') || k.has('ArrowDown')) mv.sub(fwd);
    if (k.has('KeyD') || k.has('ArrowRight')) mv.add(right);
    if (k.has('KeyA') || k.has('ArrowLeft')) mv.sub(right);
    if (k.has('KeyE') || k.has('Space')) mv.y += 1;
    if (k.has('KeyQ') || k.has('KeyC')) mv.y -= 1;
    let mag = 1; const st = this.stick;
    if (mv.lengthSq() === 0 && (st.f || st.s)) { mv.addScaledVector(fwd, st.f).addScaledVector(right, st.s); mag = Math.min(1, Math.hypot(st.f, st.s)); }
    if (mv.lengthSq() > 0) cam.position.add(mv.normalize().multiplyScalar(v * mag));
    this.walkState.feet = cam.position.y - EYE;
    if (mv.lengthSq() > 0) this._trackLevel(this.walkState.feet);
    if (mv.lengthSq() > 0) this._emit('walkpos', { x: cam.position.x, y: -cam.position.z, feet: this.walkState.feet, fly: true });
  }

  _updateWalk(dt) {
    if (this.fly) return this._updateFly(dt);
    const k = this.keys;
    const speed = (k.has('ShiftLeft') || k.has('ShiftRight') ? 11 : 5.5) * dt;
    let f = 0, s = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) s += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) s -= 1;
    let mag = 1; const st = this.stick;
    if (!f && !s && (st.f || st.s)) { f = st.f; s = st.s; mag = Math.min(1, Math.hypot(f, s)); }
    const cam = this.persp;
    const fwd = new THREE.Vector3(); cam.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const move = fwd.multiplyScalar(f).add(right.multiplyScalar(s));
    if (move.lengthSq() > 0) move.normalize().multiplyScalar(speed * mag);
    const feet = this.walkState.feet;
    const colliders = this._walkColliders();
    const blocked = (dx, dz) => {
      const len = Math.hypot(dx, dz); if (len < 1e-6) return false;
      const dir = new THREE.Vector3(dx / len, 0, dz / len);
      for (const hgt of [STEP_UP + 0.15, 3.0, 5.0]) {
        this.raycaster.set(new THREE.Vector3(cam.position.x, feet + hgt, cam.position.z), dir);
        this.raycaster.far = RADIUS + len;
        // stairs are climbed via ground-following; only the higher rays treat them as obstacles
        const h = this.raycaster.intersectObjects(colliders, true).find((x) => x.object.isMesh && visibleDeep(x.object) && !(hgt < 2 && x.object.userData.kind === 'stair'));
        if (h) return true;
      }
      return false;
    };
    this.raycaster.far = Infinity;
    if (!blocked(move.x, 0)) cam.position.x += move.x;
    if (!blocked(0, move.z)) cam.position.z += move.z;
    this.raycaster.far = Infinity;
    // ground follow
    this.raycaster.set(new THREE.Vector3(cam.position.x, feet + STEP_UP, cam.position.z), new THREE.Vector3(0, -1, 0));
    this.raycaster.far = 60;
    const gh = this.raycaster.intersectObjects(this._groundColliders(), true).find((x) => x.object.isMesh && visibleDeep(x.object));
    this.raycaster.far = Infinity;
    const groundY = gh ? gh.point.y : this.R.env.lowerZ - 0.34;
    let nf = feet;
    if (groundY >= feet - 0.05) { nf = groundY; this.walkState.vy = 0; }
    else { this.walkState.vy -= 32 * dt; nf = Math.max(groundY, feet + this.walkState.vy * dt); }
    this.walkState.feet = nf;
    this._trackLevel(nf);
    cam.position.y += (nf + EYE - cam.position.y) * Math.min(1, dt * 14);
    this._emit('walkpos', { x: cam.position.x, y: -cam.position.z, feet: nf });
  }

  // ---------------------------------------------------------------- 3D light map (illuminance on every surface)
  setLightView(v) {
    this.lightView = v;
    this._emit('lightview', { view: v });
  }

  _ensureLightViewResources() {
    const r = this.renderer, size = r.getDrawingBufferSize(new THREE.Vector2());
    if (!this._lmRT || this._lmRT.width !== size.x || this._lmRT.height !== size.y) {
      this._lmRT?.dispose();
      this._lmRT = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.FloatType, depthBuffer: true });
    }
    if (!this._lmQuad) {
      // ramp: fc on a log scale 0…150
      const N = 256, data = new Uint8Array(N * 4);
      for (let i = 0; i < N; i++) { const fc = Math.exp((i / (N - 1)) * Math.log(151)) - 1; const c = fcColor(fc); data.set([c[0], c[1], c[2], 255], i * 4); }
      const ramp = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat); ramp.needsUpdate = true; ramp.colorSpace = THREE.SRGBColorSpace; ramp.magFilter = THREE.LinearFilter;
      this._lmQuad = new FullScreenQuad(new THREE.ShaderMaterial({
        uniforms: { tLight: { value: null }, ramp: { value: ramp }, scale: { value: Math.PI / LIGHT_SCALE } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `uniform sampler2D tLight; uniform sampler2D ramp; uniform float scale; varying vec2 vUv;
          void main(){
            vec4 t = texture2D(tLight, vUv);
            if (t.a < 0.5) { gl_FragColor = vec4(0.13, 0.15, 0.18, 1.0); return; }
            float lum = dot(t.rgb, vec3(0.2126, 0.7152, 0.0722));
            float fc = lum * scale;
            float k = clamp(log(1.0 + fc) / log(151.0), 0.0, 1.0);
            vec3 col = texture2D(ramp, vec2(k, 0.5)).rgb;
            // iso-lines at 1, 2, 5, 10, 20, 50, 100 fc for reading levels at a glance
            float lg = log(max(fc, 0.01)) / log(10.0);
            float band = abs(fract(lg * 3.0 + 0.5) - 0.5);
            float line = 1.0 - smoothstep(0.0, fwidth(lg * 3.0) * 1.2, band);
            col = mix(col, col * 0.55, line * 0.8);
            gl_FragColor = vec4(col, 1.0);
          }`,
        depthTest: false, depthWrite: false,
      }));
      this._lmWhite = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, side: THREE.DoubleSide });
    }
  }

  _renderLightView() {
    this._ensureLightViewResources();
    const r = this.renderer, sc = this.scene;
    const hide = [this.sky, this.landscape, this.archGroups?.glazing, this.helpers, this.gizmo.getHelper(), this.llMesh, this.planOverlay, this.symRoot].filter(Boolean);
    const vis = hide.map((o) => o.visible);
    const bg = sc.background, tm = r.toneMapping;
    hide.forEach((o) => { o.visible = false; });
    sc.background = null; sc.overrideMaterial = this._lmWhite; r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this._lmRT); r.setClearColor(0x000000, 0); r.clear(); r.render(sc, this.camera); r.setRenderTarget(null);
    sc.overrideMaterial = null; sc.background = bg; r.toneMapping = tm;
    hide.forEach((o, i) => { o.visible = vis[i]; });
    this._lmQuad.material.uniforms.tLight.value = this._lmRT.texture;
    this._lmQuad.render(r);
  }

  /** foot-candles at a client (screen) position in the 3D light map, or null */
  probeLight(clientX, clientY) {
    if (this.lightView !== 'surfaces' || !this._lmRT) return null;
    const rect = this.renderer.domElement.getBoundingClientRect(), pr = this.renderer.getPixelRatio();
    const x = Math.floor((clientX - rect.left) * pr), y = Math.floor((rect.bottom - clientY) * pr);
    if (x < 0 || y < 0 || x >= this._lmRT.width || y >= this._lmRT.height) return null;
    const buf = new Float32Array(4);
    this.renderer.readRenderTargetPixels(this._lmRT, x, y, 1, 1, buf);
    if (buf[3] < 0.5) return null;
    return (0.2126 * buf[0] + 0.7152 * buf[1] + 0.0722 * buf[2]) * Math.PI / LIGHT_SCALE;
  }

  // ---------------------------------------------------------------- photoreal (path traced) render
  /** Render quality presets: samples per pixel at which the render is considered finished. */
  static PHOTO_TARGETS = { draft: 64, good: 256, final: 640 };

  /** user activity: postpones the automatic photoreal pass and ends one that is running */
  _activity() {
    this._lastActivity = performance.now();
    if (this.photo.active && this.photo.auto) this.stopPhoto();
  }
  setAutoPhoto(on) {
    this.autoPhoto = on; try { localStorage.setItem('hp.autoPhoto.v2', on ? '1' : '0'); } catch { /* ignore */ }
    if (!on && this.photo.active && this.photo.auto) this.stopPhoto();
    this._lastActivity = performance.now(); this._emit('toggles');
  }
  _autoEligible() {
    return this.mode !== 'plan' && this.lightView !== 'surfaces' && this.tool === 'select' && !this.selection && !this.look?.drag
      && !this.gizmo.dragging && !this.measureStart && document.visibilityState === 'visible' && !this.photo.failed && !document.querySelector('.modal-wrap');
  }

  async startPhoto({ auto = false } = {}) {
    if (this.photo.preparing) return;
    if (this.photo.active) { if (!auto && this.photo.auto) { this.photo.auto = false; this._emit('photo', { state: this.photo.done ? 'done' : 'on' }); } return; }
    if (this.mode === 'plan') this.setMode('orbit');
    this.photo.preparing = true; this.photo.auto = auto; this._emit('photo', { state: 'preparing', auto });
    await new Promise((r) => setTimeout(r, auto ? 0 : 30));
    try {
      const { WebGLPathTracer } = await import('@hp/vendor/three-gpu-pathtracer.module.js');
      if (auto && performance.now() - this._lastActivity < 1000) return; // the user moved while we were getting ready
      if (!this.photo.pt) {
        const pt = new WebGLPathTracer(this.renderer);
        pt.bounces = 5; pt.transmissiveBounces = 4; pt.minSamples = 1; pt.renderScale = 1;
        pt.dynamicLowRes = true; pt.lowResScale = 0.35; pt.filterGlossyFactor = 0.6; pt.fadeDuration = 250;
        pt.tiles.set(2, 2);
        // guided denoise on the way to the screen (the accumulated image itself is untouched)
        const gd = new GuidedDenoiser(); this.photo.gd = gd;
        const base = pt.renderToCanvasCallback;
        pt.renderToCanvasCallback = (target, renderer, quad) => {
          if (!this.photo.denoise || pt.samples < 2) return base(target, renderer, quad);
          gd.setSize(target.width, target.height);
          if (gd.dirty) gd.updateGBuffer(renderer, this.scene, this.camera);
          gd.render(renderer, target.texture, { samples: pt.samples, opacity: quad.material.opacity, blending: quad.material.blending });
        };
        this.photo.pt = pt;
      }
      if (!auto) this.select(null);
      const dayNow = this.envState?.day ?? 0;
      this._photoHidden = [this.sky, this.landscape, this.helpers, this.gizmo.getHelper(), dayNow > 0.05 ? null : this.windowLights, this.llMesh, this.planOverlay, this.symRoot, this.labels].filter(Boolean).map((o) => [o, o.visible]);
      this._photoHidden.forEach(([o]) => { o.visible = false; });
      this._photoEnv = [this.scene.environment, this.scene.background, this.scene.environmentIntensity, this.hemi.visible, this.scene.backgroundIntensity];
      // trees/mountains are excluded from path tracing (they'd dominate the BVH); keep them as a backdrop-only sky
      const skyKey = JSON.stringify(this.envState);
      if (this._skyKey !== skyKey || !this._skyTex) { this._skyTex?.dispose?.(); this._skyBg?.dispose?.(); this._skyTex = makeSkyEquirect(this.envState); this._skyBg = makeSkyEquirect(this.envState); this._skyKey = skyKey; }
      const sky = this._skyTex;
      // physical daylight: fixtures are in real units (cd·LIGHT_SCALE), so the sky and sun must be too —
      // clear-sky luminance ≈ 3,000–8,000 cd/m², direct sun ≈ 9,000 fc. Exposure then adapts like a camera.
      const day = this.envState?.day ?? 0;
      this._photoSun = this.sun ? this.sun.intensity : 0;
      // Light portals: the window openings emit the daylight as area lights (sampled directly → little noise),
      // so the sky's own indirect contribution is kept low; camera rays still see the full-brightness sky.
      this.scene.environment = sky; this.scene.background = this._skyBg; this.hemi.visible = false;
      this.scene.environmentIntensity = 1 + 5 * day; this.scene.backgroundIntensity = 1 + 44 * day;
      if (this.sun) this.sun.intensity = this._photoSun * (1 + 150 * day);
      for (const l of this.windowLights.children) { l.visible = day > 0.05; l.intensity = 30 * day; }
      this.renderer.shadowMap.needsUpdate = true;
      this.scene.updateMatrixWorld(true);
      this._photoCullLights();
      if (this._ptVersion !== this._sceneVersion) { this.photo.pt.setScene(this.scene, this.camera); this._ptVersion = this._sceneVersion; }
      else { this.photo.pt.updateCamera(); this.photo.pt.updateEnvironment(); this.photo.pt.updateLights(); this.photo.pt.reset(); }
      if (this.photo.gd) this.photo.gd.dirty = true;
      this._photoExposure = this.renderer.toneMappingExposure;
      this.renderer.toneMappingExposure = this._photoExposure * 1.15 * (1 - 0.9 * Math.pow(day, 0.6));
      Object.assign(this.photo, { active: true, samples: 0, done: false, t0: performance.now(), elapsed: 0, rate: 0 });
      this.photo.pt.pausePathTracing = false;
      this._photoCamKey = '';
      this._emit('photo', { state: 'on' });
    } catch (e) {
      console.error(e);
      if (auto) this.photo.failed = true;
      this._emit('photo', { state: 'error', message: e.message, auto });
      this.stopPhoto();
    } finally { this.photo.preparing = false; }
  }

  /**
   * Path tracing samples one random light per bounce, so lights that can't reach anything in view only add
   * noise. Estimate each light's contribution to the visible surfaces (inverse-square, occluded by the
   * architecture) and leave out the negligible ones — and any that are switched off.
   */
  _photoCullLights() {
    const rc = new THREE.Raycaster(); rc.firstHitOnly = true; const pts = [];
    const occ = [this.archRoot];
    this.archRoot.traverse((m) => { if (m.isMesh && !m.geometry.boundsTree && m.geometry.attributes.position) m.geometry.computeBoundsTree(); });
    for (let i = 0; i < 9; i++) for (let j = 0; j < 6; j++) {
      rc.setFromCamera(new THREE.Vector2(-0.94 + (i * 1.88) / 8, -0.92 + (j * 1.84) / 5), this.camera);
      rc.far = Infinity; rc.firstHitOnly = false;
      const h = rc.intersectObjects([this.archRoot, this.objRoot], true).find((x) => x.object.visible);
      rc.firstHitOnly = true;
      if (h) pts.push(h.point.clone().addScaledVector(h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(), 0.08));
    }
    const lights = [];
    this.scene.traverse((o) => { if ((o.isPointLight || o.isSpotLight || o.isRectAreaLight || o.isDirectionalLight) && o !== this.hemi) lights.push(o); });
    const scored = lights.map((l) => {
      if (!(l.intensity > 0)) return [l, 0];
      if (l.isDirectionalLight) return [l, Infinity];
      const lp = l.getWorldPosition(new THREE.Vector3()); let s = 0;
      for (const p of pts) {
        const dir = lp.clone().sub(p); const d = dir.length(); if (d < 1e-3) continue;
        rc.set(p, dir.divideScalar(d)); rc.far = d - 0.4;
        if (rc.far > 0 && rc.intersectObjects(occ, true).some((x) => x.object.visible)) continue;
        s += l.intensity / Math.max(1, d * d);
      }
      return [l, s];
    });
    const max = Math.max(1e-9, ...scored.filter(([, s]) => s !== Infinity).map(([, s]) => s));
    const keep = new Set(scored.filter(([, s]) => s === Infinity || s >= max * 0.012).map(([l]) => l));
    if (!keep.size && scored.length) keep.add(scored.sort((a, b) => b[1] - a[1])[0][0]);
    this._photoLightVis ||= new Map();
    for (const l of lights) { if (!this._photoLightVis.has(l)) this._photoLightVis.set(l, l.visible); l.visible = keep.has(l); }
    this.photo.lightsUsed = keep.size; this.photo.lightsTotal = lights.filter((l) => l.intensity > 0).length;
  }
  _photoRestoreLights() { (this._photoLightVis || new Map()).forEach((v, l) => { l.visible = v; }); this._photoLightVis = null; }

  setPhotoQuality(q) {
    if (!Viewer.PHOTO_TARGETS[q]) return;
    this.photo.quality = q;
    try { localStorage.setItem('hp.photoQuality', q); } catch { /* ignore */ }
    if (this.photo.active && this.photo.done && this.photo.samples < this.photo.target) this._resumePhoto();
    this._emit('photo', { state: this.photo.active ? (this.photo.done ? 'done' : 'on') : 'off' });
  }
  get photoTarget() { return Viewer.PHOTO_TARGETS[this.photo.quality] || Viewer.PHOTO_TARGETS.good; }
  _resumePhoto() { this.photo.done = false; this.photo.pt.pausePathTracing = false; this.photo.t0 = performance.now() - this.photo.elapsed * 1000; }
  /** keep refining past the target (the user asked for more) */
  refineMore() { if (!this.photo.active) return; this.photo.extra = (this.photo.extra || 0) + this.photoTarget; this._resumePhoto(); this._emit('photo', { state: 'on' }); }

  stopPhoto() {
    if (!this.photo.active && !this._photoHidden) return;
    this.photo.active = false; this.photo.done = false; this.photo.extra = 0; this.photo.savedKey = null;
    this._photoRestoreLights();
    if (this.photo.pt) this.photo.pt.pausePathTracing = false;
    if (this._photoExposure) { this.renderer.toneMappingExposure = this._photoExposure; this._photoExposure = null; }
    (this._photoHidden || []).forEach(([o, v]) => { o.visible = v; });
    this._photoHidden = null;
    if (this._photoEnv) { [this.scene.environment, this.scene.background, this.scene.environmentIntensity, this.hemi.visible, this.scene.backgroundIntensity] = this._photoEnv; this._photoEnv = null; }
    this._applyEnvironment();
    this._emit('photo', { state: 'off' });
  }

  _photoTick() {
    const pt = this.photo.pt, P = this.photo;
    const c = this.camera; const key = c.position.toArray().map((v) => v.toFixed(3)).join() + c.quaternion.toArray().map((v) => v.toFixed(4)).join();
    if (key !== this._photoCamKey) {
      const first = !this._photoCamKey;
      if (!first && P.auto) { this._lastActivity = performance.now(); this.stopPhoto(); return; }
      this._photoCamKey = key; c.updateMatrixWorld(); pt.updateCamera(); if (P.gd) P.gd.dirty = true;
      P.done = false; P.extra = 0; pt.pausePathTracing = false; P.t0 = performance.now(); P.elapsed = 0;
      if (!first) { this._emit('photo', { state: 'on', samples: 0 }); P.recull = performance.now(); }
    } else if (P.recull && performance.now() - P.recull > 350) {
      P.recull = 0;
      const before = [...(this._photoLightVis?.keys() || [])].map((l) => l.visible).join();
      this._photoCullLights();
      if ([...this._photoLightVis.keys()].map((l) => l.visible).join() !== before) { pt.updateLights(); P.t0 = performance.now(); }
    }
    pt.renderSample();
    P.samples = Math.floor(pt.samples);
    if (!P.done) {
      P.elapsed = (performance.now() - P.t0) / 1000;
      P.rate = P.samples / Math.max(P.elapsed, 0.001);
      if (P.samples >= this.photoTarget + (P.extra || 0)) {
        P.done = true; pt.pausePathTracing = true;
        this._emit('photo', { state: 'done', samples: P.samples });
        return;
      }
    }
    if ((this._photoFrame = (this._photoFrame || 0) + 1) % 10 === 0 && !P.done) this._emit('photo', { state: 'on', samples: P.samples });
  }

  // ---------------------------------------------------------------- loop
  _tick() {
    const dtRaw = this.clock.getDelta(), dt = Math.min(dtRaw, 0.05), now = performance.now();
    if (this.mode === 'walk') this._updateWalk(dt);
    else if (this.mode === 'orbit') this.orbit.update();
    else if (this.mode === 'plan') this.plan.update();
    for (const h of this.helpers.children) if (h.userData.follow) h.update();
    if (!this.photo.active) {
      const c = this.camera, ck = c.position.toArray().map((x) => x.toFixed(3)).join() + c.quaternion.toArray().map((x) => x.toFixed(4)).join();
      if (ck !== this._camKeyLast) { this._camKeyLast = ck; this._lastActivity = performance.now(); }
      else if (this.autoPhoto && !this.photo.preparing && performance.now() - this._lastActivity > 1400 && this._autoEligible()) this.startPhoto({ auto: true });
    }
    if (this.photo.active) { this._photoTick(); this.labelRenderer.render(this.scene, this.camera); this._flushCaptures(); return; }
    // Nothing moving and nothing changed for a moment → don't redraw an identical frame. Keeps a weak GPU
    // free for the rest of the page (panels, sliders). A slow heartbeat redraw covers anything not tracked.
    if (this._camKeyLast !== this._idleCamKey) { this._idleCamKey = this._camKeyLast; this._wake = now; }
    const busy = this.keys.size || this.stick.f || this.stick.s || this.look.drag || this._gizmoDragging || this._captureQ.length || this.mode === 'walk' && this.walkState.vy;
    if (!busy && now - this._wake > 1200 && now - (this._lastDraw || 0) < 1000) return;
    this._lastDraw = now;
    this._adaptPerf(dtRaw, now);
    if (this.lightView === 'surfaces' && this.mode !== 'plan') { this._renderLightView(); this.labelRenderer.render(this.scene, this.camera); this._flushCaptures(); return; }
    const post = this.quality === 'high' && this.mode !== 'plan';
    if (post) {
      this.renderPass.camera = this.camera; this.gtao.camera = this.camera;
      this.gtao.enabled = !this.toggles.section;
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.labelRenderer.render(this.scene, this.camera);
    this._flushCaptures();
  }

  /** PNG of exactly what is on screen (taken right after a frame is drawn, so the drawing buffer is intact). */
  capture() { return new Promise((resolve) => this._captureQ.push(resolve)); }
  _flushCaptures() {
    if (!this._captureQ.length) return;
    const c = this.renderer.domElement;
    const url = c.toDataURL('image/png');
    this._captureQ.splice(0).forEach((r) => r({ url, w: c.width, h: c.height }));
  }
  screenshot() { return this.renderer.domElement.toDataURL('image/png'); }
}

// ---------------------------------------------------------------- helpers
function flatQuad(R, w, s0, s1, o0, o1, y, material) {
  const pts = [R.wallPoint(w, s0, o0), R.wallPoint(w, s1, o0), R.wallPoint(w, s1, o1), R.wallPoint(w, s0, o1)];
  const shape = new THREE.Shape(pts.map(([x, yy]) => new THREE.Vector2(x, yy)));
  const g = new THREE.ShapeGeometry(shape); g.rotateX(-Math.PI / 2); g.translate(0, y, 0);
  // rotateX(-90°) maps shape (x, y) → (x, 0, -y) which matches model→three
  const m = new THREE.Mesh(g, material); m.renderOrder = 5;
  return m;
}

export function measureText(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const total = Math.hypot(dx, dy, dz), horiz = Math.hypot(dx, dz);
  let html = `<b>${ftIn(total)}</b>`;
  if (Math.abs(dy) > 0.04 && horiz > 0.04) html += `<span>↔ ${ftIn(horiz)} · ↕ ${ftIn(Math.abs(dy))}</span>`;
  return { total, horiz, vert: Math.abs(dy), html };
}

/** HDR equirectangular sky (gradient + sun glow) for the path tracer, from the current sun state */
function makeSkyEquirect(st = {}) {
  const W = 256, H = 128, data = new Float32Array(W * H * 4);
  const day = st.day ?? 1, golden = st.golden ?? 0, v = st.sunV || [0, -0.5, 0.8];
  const sun = new THREE.Vector3(v[0], v[2], -v[1]).normalize();
  const zen = new THREE.Color(0.18, 0.36, 0.75).multiplyScalar(0.9 * day).add(new THREE.Color(0.002, 0.003, 0.008));
  const hor = new THREE.Color(0.75, 0.8, 0.86).lerp(new THREE.Color(1.0, 0.62, 0.35), golden * 0.7).multiplyScalar(1.1 * day).add(new THREE.Color(0.006, 0.008, 0.014));
  const gnd = new THREE.Color(0.16, 0.17, 0.13).multiplyScalar(day * 0.9).add(new THREE.Color(0.002, 0.002, 0.003));
  const d = new THREE.Vector3(), c = new THREE.Color();
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const phi = ((i + 0.5) / W - 0.5) * Math.PI * 2, th = ((j + 0.5) / H - 0.5) * Math.PI;
    d.set(Math.cos(th) * Math.cos(phi), Math.sin(th), Math.cos(th) * Math.sin(phi));
    if (d.y >= 0) { c.copy(hor).lerp(zen, Math.pow(d.y, 0.55)); const g = Math.max(0, d.dot(sun)); c.add(new THREE.Color(1, 0.9, 0.75).multiplyScalar(Math.pow(g, 24) * 3 * day)); }
    else c.copy(gnd);
    data.set([c.r, c.g, c.b, 1], (j * W + i) * 4);
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

// Context scenery (not part of the surveyed model): a distant mountain ridge and a band of forest,
// so window views read like the site (forested hills; mountains to the east and south).
function buildLandscape() {
  const g = new THREE.Group(); g.name = 'landscape';
  const noise = (a, k) => Math.sin(a * 3 + k) * 0.5 + Math.sin(a * 7.3 + k * 2.1) * 0.3 + Math.sin(a * 17.1 + k * 0.7) * 0.2;
  const ring = (radius, base, amp, color, seed, snow) => {
    const seg = 360, pos = [], col = [], idx = [];
    const c0 = new THREE.Color(color), cs = new THREE.Color(0xe9edf1);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      // higher to the east & south (as seen from the site), lower to the north-west
      const bias = 0.55 + 0.45 * Math.max(0, Math.cos(a - Math.PI * 0.15));
      const h = base + amp * bias * (0.55 + 0.45 * noise(a, seed));
      const x = Math.cos(a) * radius + 13, z = Math.sin(a) * radius - 18;
      pos.push(x, -30, z, x, h, z);
      const top = snow && h > base + amp * 0.62 ? cs : c0;
      col.push(c0.r, c0.g, c0.b, top.r, top.g, top.b);
      if (i < seg) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false }));
    m.userData.scenery = true;
    g.add(m);
  };
  ring(2600, 120, 820, 0x8c9aac, 1, true);   // far range (hazy blue)
  ring(1700, 60, 420, 0x5d6c63, 4, false);   // nearer forested hills
  // forest band (instanced conifers + deciduous blobs)
  const cone = new THREE.ConeGeometry(1, 1, 7); cone.translate(0, 0.5, 0);
  const n = 1600, tm = new THREE.InstancedMesh(cone, new THREE.MeshBasicMaterial({ color: 0x3e5240, fog: false }), n);
  const rng = (() => { let t = 7; return () => { t = (t * 16807) % 2147483647; return t / 2147483647; }; })();
  const mtx = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2, r = 260 + Math.pow(rng(), 0.7) * 700;
    const hgt = 30 + rng() * 32, w = hgt * (0.2 + rng() * 0.1);
    mtx.compose(new THREE.Vector3(Math.cos(a) * r + 13, -10.5, Math.sin(a) * r - 18), new THREE.Quaternion(), new THREE.Vector3(w, hgt, w));
    tm.setMatrixAt(i, mtx);
  }
  tm.castShadow = false; tm.receiveShadow = false;
  g.add(tm);
  return g;
}

function smooth01(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }
function distToSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function visibleDeep(o) { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; }
function disposeTree(root, filter = () => true) {
  for (const c of [...root.children]) {
    if (!filter(c)) continue;
    c.traverse((o) => {
      if (o.isCSS2DObject) o.element.remove();
      if (o.geometry) o.geometry.dispose();
    });
    root.remove(c);
  }
}
function polyCentroid(P) { return [P.reduce((s, p) => s + p[0], 0) / P.length, P.reduce((s, p) => s + p[1], 0) / P.length]; }
export function pointInPoly([x, y], P) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const round3 = (v) => Math.round(v * 1000) / 1000;
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Rough GPU class from the WebGL renderer string, used only to pick a starting render quality.
 * Older Intel integrated graphics (HD / UHD 4th–10th gen) and software renderers get 'low';
 * Intel Iris Xe gets 'standard'; anything else starts at 'high' (and drops on its own if it struggles).
 */
function detectGPU() {
  let name = '';
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch { /* ignore */ }
  let tier = 'high';
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(name)) tier = 'low';
  else if (/intel/i.test(name) && !/\barc\b/i.test(name)) tier = /iris.*xe|xe graphics/i.test(name) ? 'standard' : 'low';
  return { name, tier };
}
