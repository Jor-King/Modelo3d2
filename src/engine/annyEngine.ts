import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { createAnchorDebugOverlay, type AnchorDebugOverlay } from './anchorDebugOverlay';
import { evaluateAnchors, getCachedAnchorsCatalog, loadAnchorsCatalog } from './anchors';
import { BODY_MODEL_VERSION } from './version';
import { createHumanEyesRig, type HumanEyesRig } from './eyeAssets';
import {
  computeVertexNormalsFromBuffers,
  LiveBodyMeasurer,
  type BodySlicePlanes,
} from './bodyMeasurements';
import { computeSlotVertices } from './bodySlots';
import { euToFootLengthCm, solveAnnyPca } from './pcaSolver';
import {
  applyPoseSkinning,
  computeTargetLocalQuats,
  createPoseWorkspace,
  DEFAULT_POSE_ID,
  extractBodyPoseContext,
  type BodyPoseContext,
  type PoseWorkspace,
  updateRestJoints,
} from './poses';
import {
  createRealisticSkinMaterial,
  DEFAULT_SKIN_TONE_VALUE,
  type RealisticSkinMaterialHandle,
} from './skinMaterial';
import type {
  AnchorsCatalog,
  AnnyCameraZone,
  AnnyGender,
  AnnyInputState,
  AnnyMeasurementsCm,
  AnnyPcaConfig,
  AnnyPoseId,
  AnnyRigData,
  BodyGarmentContext,
  BodySlotId,
  BodySlotsData,
  BodySlotVisibility,
  BuiltBodySnapshot,
  EvaluatedAnchorsCollection,
  MorphTargetExportData,
} from './types';

export interface GarmentMeshOverlayPayload {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  colors: Float32Array;
  colorHex: string;
  fitMapEnabled: boolean;
  hiddenSlots: BodySlotId[];
  bindings?: {
    v0: Uint32Array;
    v1: Uint32Array;
    v2: Uint32Array;
    w0: Float32Array;
    w1: Float32Array;
    w2: Float32Array;
    dMeters: Float32Array;
  };
}

function detectSoftwareGl(): boolean {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.06, size / 2, size / 2, size * 0.48);
  grad.addColorStop(0, 'rgba(15, 23, 42, 0.34)');
  grad.addColorStop(0.45, 'rgba(15, 23, 42, 0.14)');
  grad.addColorStop(1, 'rgba(15, 23, 42, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createRulerTexture(maxHeightM: number): THREE.CanvasTexture {
  const w = 160;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(71, 85, 105, 0.35)';
  ctx.fillRect(w - 10, 0, 2, h);
  ctx.font = '600 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (let cm = 0; cm <= Math.round(maxHeightM * 100); cm += 5) {
    const y = h - (cm / (maxHeightM * 100)) * h;
    const isMajor = cm % 20 === 0 || cm === 150 || cm === 170 || cm === 190;
    const isKey = cm === 150 || cm === 170 || cm === 190;
    ctx.fillStyle = isKey
      ? 'rgba(13, 148, 136, 0.95)'
      : isMajor
      ? 'rgba(51, 65, 85, 0.65)'
      : 'rgba(100, 116, 139, 0.35)';
    const tickW = isKey ? 34 : isMajor ? 22 : 10;
    const tickH = isKey ? 3 : 2;
    ctx.fillRect(w - 10 - tickW, Math.max(0, Math.min(h - tickH, y - tickH / 2)), tickW, tickH);
    if (isKey || (cm % 20 === 0 && cm > 0)) {
      ctx.fillText(`${(cm / 100).toFixed(2)}m`, w - 50, Math.max(14, Math.min(h - 14, y)));
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const _targetCamPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();
const _fullTarget = new THREE.Vector3();
const _desiredTarget = new THREE.Vector3();
const _deltaTarget = new THREE.Vector3();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function easeOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

function getZoneFraming(
  zone: AnnyCameraZone,
  heightM: number
): { pos: [number, number, number]; target: [number, number, number]; closeDist: number } {
  switch (zone) {
    case 'face':
      return {
        pos: [0.16, heightM * 0.915, 0.62],
        target: [0, heightM * 0.905, 0.045],
        closeDist: 0.60,
      };
    case 'torso':
      return {
        pos: [0.42, heightM * 0.70, 1.18],
        target: [0, heightM * 0.66, 0.02],
        closeDist: 1.24,
      };
    case 'lower':
      return {
        pos: [0.48, heightM * 0.42, 1.28],
        target: [0, heightM * 0.36, 0.01],
        closeDist: 1.36,
      };
    case 'feet':
      return {
        pos: [0.46, 0.32, 0.74],
        target: [0, 0.09, 0.06],
        closeDist: 0.85,
      };
  }
}

export interface AnnyEngineCallbacks {
  onLoaded?: () => void;
  onMeasurements?: (m: AnnyMeasurementsCm) => void;
  onAnchors?: (a: EvaluatedAnchorsCollection) => void;
  onBodyContextReady?: (ctx: BodyGarmentContext) => void;
  onCameraZoneChange?: (zone: AnnyCameraZone | null) => void;
  onError?: (err: string) => void;
}

export class AnnyEngine {
  private readonly container: HTMLElement;
  private config: AnnyPcaConfig;
  private readonly callbacks: AnnyEngineCallbacks;
  private readonly isSoftwareGl: boolean;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly pmremTexture: THREE.Texture;
  private readonly resizeObserver: ResizeObserver;
  private readonly disposables: Array<{ dispose: () => void }> = [];

  private modelRoot: THREE.Object3D | null = null;
  private mesh: THREE.Mesh | null = null;
  private skinHandle: RealisticSkinMaterialHandle | null = null;
  private eyesRig: HumanEyesRig | null = null;
  private anchorDebugOverlay: AnchorDebugOverlay | null = null;
  private debugAnchorsVisible = false;
  private keyLightDirWorld = new THREE.Vector3(2.4, 3.8, 3.2).normalize();
  private skinToneValue = DEFAULT_SKIN_TONE_VALUE;
  private basePos: Float32Array | null = null;
  private restPos: Float32Array | null = null;
  private deformedPos: Float32Array | null = null;
  private allIndices: Uint32Array | null = null;
  private indexScratch: Uint32Array | null = null;
  private normalScratch: Float32Array | null = null;
  private restNormalScratch: Float32Array | null = null;
  private bodySlots: BodySlotsData | null = null;
  private slotVertices: Record<BodySlotId, Uint32Array> | null = null;
  private slotVisibility: BodySlotVisibility | null = null;
  private garmentHiddenSlots: Set<BodySlotId> = new Set();
  private garmentMesh: THREE.Mesh | null = null;
  private garmentMaterial: THREE.MeshStandardMaterial | null = null;
  private garmentTestMaterial: THREE.MeshBasicMaterial | null = null;
  private garmentTestMode = false;
  private garmentBindings: GarmentMeshOverlayPayload['bindings'] | null = null;
  private garmentNormalScratch: Float32Array | null = null;
  private measurer: LiveBodyMeasurer | null = null;
  private rigData: AnnyRigData | null = null;
  private activePoseId: AnnyPoseId = DEFAULT_POSE_ID;
  private readonly poseWorkspace: PoseWorkspace = createPoseWorkspace(24);
  private lastPoseContext: BodyPoseContext | null = null;
  private lastState: AnnyInputState | null = null;
  private lastStateKey: string | null = null;
  private lastMeasurements: AnnyMeasurementsCm | null = null;
  private lastSlicePlanes: BodySlicePlanes | null = null;
  private lastAnchorsCatalog: AnchorsCatalog | null = null;
  private lastRestAnchors: EvaluatedAnchorsCollection | null = null;
  private lastEvaluatedAnchors: EvaluatedAnchorsCollection | null = null;
  private lastSolvedWeights: Record<string, number> = {};
  private lastFootWeight = 0;
  private lastBustMinWeight = 0;
  private lastBustMaxWeight = 0;
  private poseTransitionActive = false;
  private poseBlend = 1;

  private morphDeltas: Array<{ name: string; data: Float32Array }> = [];
  private footMorphDelta: Float32Array | null = null;
  private bustMinMorphDelta: Float32Array | null = null;
  private bustMaxMorphDelta: Float32Array | null = null;
  private loadGeneration = 0;
  private leftFootVerts: Int32Array = new Int32Array(0);
  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private cameraTransitionActive = false;
  private activeCameraZone: AnnyCameraZone | null = null;
  private readonly zoneAnchorTarget = new THREE.Vector3(0, 0.9, 0);
  private zoneCloseDist = 1.2;
  private internalTargetSync = false;
  private lastTickTime = performance.now();
  private lastHeightM = 1.75;
  private disposed = false;

  constructor(container: HTMLElement, config: AnnyPcaConfig, callbacks: AnnyEngineCallbacks = {}) {
    this.container = container;
    this.config = config;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareGl();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#eef1f5');
    this.scene.fog = new THREE.Fog('#eef1f5', 6.5, 18);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmremTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.pmremTexture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(36, width / height, 0.05, 50);
    this.camera.position.set(1.25, 1.15, 2.95);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.88, 0);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.07;
    this.controls.enablePan = false;
    this.controls.minDistance = 0.42;
    this.controls.maxDistance = 6.5;
    this.controls.minPolarAngle = 0.15;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.update();

    this.controls.addEventListener('start', () => {
      this.cameraTransitionActive = false;
    });
    this.controls.addEventListener('change', () => {
      if (!this.internalTargetSync && !this.cameraTransitionActive && this.activeCameraZone !== null) {
        this.syncZoneTargetOnZoomOut();
      }
      this.requestRender();
    });

    this.setupLighting();
    this.setupStudio();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.requestRender();
  }

  /**
   * Al hacer zoom hacia atrás desde una zona (Rostro, Parte central, Parte de abajo, Pies),
   * recentra suavemente el objetivo de cámara hacia el cuerpo completo sin ningún botón adicional.
   */
  private syncZoneTargetOnZoomOut(): void {
    const dist = this.camera.position.distanceTo(this.controls.target);
    const zoomOutStart = Math.max(this.zoneCloseDist + 0.18, 1.10);
    const zoomOutFull = 2.40 * clamp(this.lastHeightM / 1.75, 0.85, 1.15);
    const t = smoothstep01((dist - zoomOutStart) / Math.max(0.25, zoomOutFull - zoomOutStart));
    if (t <= 0.001) return;

    _fullTarget.set(0, this.lastHeightM * 0.50, 0);
    _desiredTarget.copy(this.zoneAnchorTarget).lerp(_fullTarget, t);
    _deltaTarget.copy(_desiredTarget).sub(this.controls.target);

    if (_deltaTarget.lengthSq() > 1e-8) {
      this.internalTargetSync = true;
      this.controls.target.copy(_desiredTarget);
      // Si se aleja desde los pies o la parte baja, eleva suavemente la altura de cámara para encuadre cómodo
      if (_deltaTarget.y > 0) {
        this.camera.position.y += _deltaTarget.y * 0.65;
      }
      this.controls.update();
      this.internalTargetSync = false;
    }

    if (t >= 0.85 && this.activeCameraZone !== null) {
      this.activeCameraZone = null;
      this.callbacks.onCameraZoneChange?.(null);
    }
  }

  private setupLighting(): void {
    this.scene.add(new THREE.HemisphereLight(0xedf2f8, 0xc9beb4, 1.0));

    const key = new THREE.DirectionalLight(0xfff4e6, 1.75);
    key.position.set(2.4, 3.8, 3.2);
    this.keyLightDirWorld.copy(key.position).normalize();
    if (!this.isSoftwareGl) {
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.near = 0.5;
      key.shadow.camera.far = 12;
      key.shadow.camera.left = -1.6;
      key.shadow.camera.right = 1.6;
      key.shadow.camera.top = 2.4;
      key.shadow.camera.bottom = -0.3;
      key.shadow.bias = -0.0005;
      key.shadow.normalBias = 0.02;
    }
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0xdae5f5, 0.65);
    fill.position.set(-2.6, 1.8, 2.0);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xd8e4f5, 0.92);
    rim.position.set(-1.2, 2.8, -3.0);
    this.scene.add(rim);
  }

  private setupStudio(): void {
    const floorGeo = new THREE.PlaneGeometry(36, 36);
    const floorMat = new THREE.MeshStandardMaterial({ color: 0xe6eaef, roughness: 0.92, metalness: 0.0 });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.002;
    floor.receiveShadow = !this.isSoftwareGl;
    this.scene.add(floor);
    this.disposables.push(floorGeo, floorMat);

    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1.15, 1.15);
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.75 });
    const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = 0.001;
    this.scene.add(shadowDisc);
    this.disposables.push(shadowTex, shadowGeo, shadowMat);

    const ringGeo = new THREE.RingGeometry(0.56, 0.572, 64);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.5, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.002;
    this.scene.add(ring);
    this.disposables.push(ringGeo, ringMat);

    const rulerHeight = 2.05;
    const rulerTex = createRulerTexture(rulerHeight);
    rulerTex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const rulerGeo = new THREE.PlaneGeometry(0.32, rulerHeight);
    const rulerMat = new THREE.MeshBasicMaterial({ map: rulerTex, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    const rulerMesh = new THREE.Mesh(rulerGeo, rulerMat);
    rulerMesh.position.set(-0.78, rulerHeight / 2, -0.18);
    this.scene.add(rulerMesh);
    this.disposables.push(rulerTex, rulerGeo, rulerMat);
  }

  private measureLeftFootLengthM(pos: Float32Array): number {
    const verts = this.leftFootVerts;
    if (verts.length === 0) return (this.config.foot?.baseLengthCm ?? 26.6) / 100;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < verts.length; i++) {
      const z = pos[verts[i] * 3 + 2];
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return Math.max(0.1, maxZ - minZ);
  }

  private disposeCurrentModel(): void {
    if (this.garmentMesh) {
      this.garmentMesh.removeFromParent();
    }
    if (this.modelRoot) {
      this.scene.remove(this.modelRoot);
      this.modelRoot.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj !== this.garmentMesh) {
          obj.geometry?.dispose();
          if (obj.material && obj.material !== this.skinHandle?.material) {
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
            else obj.material.dispose();
          }
        }
      });
      this.modelRoot = null;
    }
    this.mesh = null;
    this.basePos = null;
    this.restPos = null;
    this.deformedPos = null;
    this.allIndices = null;
    this.indexScratch = null;
    this.normalScratch = null;
    this.restNormalScratch = null;
    this.slotVertices = null;
    this.lastSlicePlanes = null;
    this.lastRestAnchors = null;
    this.lastEvaluatedAnchors = null;
    this.lastStateKey = null;
    this.lastSolvedWeights = {};
    this.lastFootWeight = 0;
    this.lastBustMinWeight = 0;
    this.lastBustMaxWeight = 0;
    this.measurer = null;
    this.morphDeltas = [];
    this.footMorphDelta = null;
    this.bustMinMorphDelta = null;
    this.bustMaxMorphDelta = null;
  }

  setSkinTone(toneValue: number): void {
    this.skinToneValue = toneValue;
    if (this.skinHandle) {
      this.skinHandle.applyTone(toneValue);
      this.requestRender();
    }
  }

  setDebugAnchorsVisible(visible: boolean): void {
    this.debugAnchorsVisible = visible;
    if (visible && !this.anchorDebugOverlay) {
      this.anchorDebugOverlay = createAnchorDebugOverlay();
      this.scene.add(this.anchorDebugOverlay.group);
    }
    if (this.anchorDebugOverlay) {
      this.anchorDebugOverlay.setVisible(visible);
      if (visible && this.deformedPos) {
        const anchors = this.refreshAnchors();
        if (anchors) this.anchorDebugOverlay.update(anchors);
      }
    }
    this.requestRender();
  }

  private getCurrentGender(): AnnyGender {
    return this.config.gender ?? this.rigData?.gender ?? 'male';
  }

  private getActiveAnchorsCatalog(): AnchorsCatalog | null {
    const gender = this.getCurrentGender();
    if (this.lastAnchorsCatalog && (!this.lastAnchorsCatalog.gender || this.lastAnchorsCatalog.gender === gender)) {
      return this.lastAnchorsCatalog;
    }
    const cached = getCachedAnchorsCatalog(gender);
    if (cached) this.lastAnchorsCatalog = cached;
    return cached;
  }

  private refreshAnchors(): EvaluatedAnchorsCollection | null {
    if (!this.deformedPos) return null;
    const catalog = this.getActiveAnchorsCatalog();
    if (!catalog) return null;
    const anchors = evaluateAnchors(this.getCurrentGender(), this.deformedPos, catalog);
    this.lastEvaluatedAnchors = anchors;
    this.callbacks.onAnchors?.(anchors);
    return anchors;
  }

  buildBody(): BuiltBodySnapshot | null {
    if (!this.deformedPos || !this.lastState || !this.lastMeasurements) return null;
    const catalog = this.getActiveAnchorsCatalog();
    const anchors = this.lastEvaluatedAnchors ?? this.refreshAnchors();
    if (!catalog || !anchors) return null;
    return {
      version: catalog.version,
      bodyModelVersion: catalog.bodyModelVersion ?? BODY_MODEL_VERSION,
      gender: this.getCurrentGender(),
      poseId: this.activePoseId,
      state: this.lastState,
      measurements: this.lastMeasurements,
      anchors,
      garmentTypes: catalog.garmentTypes,
      slotLayers: catalog.slotLayers,
      vertexCount: this.deformedPos.length / 3,
      positions: new Float32Array(this.deformedPos),
    };
  }

  getBodyGarmentContext(): BodyGarmentContext | null {
    if (
      !this.restPos ||
      !this.deformedPos ||
      !this.restNormalScratch ||
      !this.normalScratch ||
      !this.allIndices ||
      !this.bodySlots ||
      !this.slotVertices ||
      !this.lastState ||
      !this.lastMeasurements ||
      !this.lastSlicePlanes
    ) {
      return null;
    }
    const gender = this.getCurrentGender();
    const catalog = this.getActiveAnchorsCatalog();
    if (!catalog) return null;
    const restAnchors = this.lastRestAnchors ?? evaluateAnchors(gender, this.restPos, catalog);
    this.lastRestAnchors = restAnchors;
    const posedAnchors =
      this.activePoseId === 'base'
        ? restAnchors
        : this.lastEvaluatedAnchors ?? this.refreshAnchors() ?? restAnchors;
    return {
      bodyModelVersion: catalog.bodyModelVersion ?? BODY_MODEL_VERSION,
      gender,
      poseId: this.activePoseId,
      state: this.lastState,
      measurements: this.lastMeasurements,
      restPos: this.restPos,
      posedPos: this.deformedPos,
      restNormals: this.restNormalScratch,
      posedNormals: this.normalScratch,
      allIndices: this.allIndices,
      bodySlots: this.bodySlots,
      restAnchors,
      posedAnchors,
      slicePlanes: this.lastSlicePlanes,
      slotVertices: this.slotVertices,
    };
  }

  getMorphTargetsForExport(): { basePositions: Float32Array; targets: MorphTargetExportData[] } | null {
    if (!this.basePos) return null;
    const targets: MorphTargetExportData[] = this.morphDeltas.map((m) => ({
      name: m.name,
      delta: m.data,
      weight: this.lastSolvedWeights[m.name] ?? 0,
    }));
    if (this.footMorphDelta) {
      targets.push({
        name: this.config.foot?.targetName ?? 'foot_size',
        delta: this.footMorphDelta,
        weight: this.lastFootWeight,
      });
    }
    if (this.bustMinMorphDelta) {
      targets.push({
        name: this.config.bust?.minTargetName ?? 'bust_min',
        delta: this.bustMinMorphDelta,
        weight: this.lastBustMinWeight,
      });
    }
    if (this.bustMaxMorphDelta) {
      targets.push({
        name: this.config.bust?.maxTargetName ?? 'bust_max',
        delta: this.bustMaxMorphDelta,
        weight: this.lastBustMaxWeight,
      });
    }
    return {
      basePositions: this.basePos,
      targets,
    };
  }

  setGarmentMesh(payload: GarmentMeshOverlayPayload | null): void {
    if (!payload) {
      if (this.garmentMesh) {
        this.garmentMesh.visible = false;
      }
      this.garmentBindings = null;
      if (this.garmentHiddenSlots.size > 0) {
        this.garmentHiddenSlots.clear();
        if (this.slotVisibility) this.applySlotVisibility(this.slotVisibility);
      }
      this.requestRender();
      return;
    }

    if (!this.garmentMaterial) {
      this.garmentMaterial = new THREE.MeshStandardMaterial({
        color: payload.fitMapEnabled ? '#ffffff' : payload.colorHex,
        roughness: 0.9,
        metalness: 0.0,
        side: THREE.DoubleSide,
        transparent: false,
        opacity: 1,
        depthTest: true,
        depthWrite: true,
        vertexColors: payload.fitMapEnabled,
        polygonOffset: true,
        polygonOffsetFactor: -1.5,
        polygonOffsetUnits: -1.5,
      });
    } else {
      this.garmentMaterial.vertexColors = payload.fitMapEnabled;
      this.garmentMaterial.color.set(payload.fitMapEnabled ? '#ffffff' : payload.colorHex);
      this.garmentMaterial.transparent = false;
      this.garmentMaterial.depthTest = true;
      this.garmentMaterial.depthWrite = true;
      this.garmentMaterial.side = THREE.DoubleSide;
      this.garmentMaterial.needsUpdate = true;
    }

    const activeMat = this.garmentTestMode ? this.ensureGarmentTestMaterial() : this.garmentMaterial;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(payload.positions), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(payload.normals), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(payload.colors), 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(payload.indices), 1));
    geo.setDrawRange(0, payload.indices.length);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    if (!this.garmentMesh) {
      this.garmentMesh = new THREE.Mesh(geo, activeMat);
      this.garmentMesh.name = 'AnnyGarmentMesh';
    } else {
      this.garmentMesh.geometry.dispose();
      this.garmentMesh.geometry = geo;
      this.garmentMesh.material = activeMat;
    }

    const targetParent = this.mesh?.parent ?? this.modelRoot ?? this.scene;
    if (this.garmentMesh.parent !== targetParent) {
      targetParent.add(this.garmentMesh);
    }
    if (this.mesh) {
      this.garmentMesh.position.copy(this.mesh.position);
      this.garmentMesh.quaternion.copy(this.mesh.quaternion);
      this.garmentMesh.scale.copy(this.mesh.scale);
      this.garmentMesh.matrixAutoUpdate = this.mesh.matrixAutoUpdate;
      this.garmentMesh.renderOrder = this.garmentTestMode ? 999 : this.mesh.renderOrder + 1;
    } else {
      this.garmentMesh.renderOrder = this.garmentTestMode ? 999 : 1;
    }

    this.garmentMesh.castShadow = !this.isSoftwareGl && !this.garmentTestMode;
    this.garmentMesh.receiveShadow = !this.isSoftwareGl && !this.garmentTestMode;
    this.garmentMesh.frustumCulled = false;
    this.garmentMesh.visible = true;
    this.garmentBindings = payload.bindings ?? null;
    this.garmentNormalScratch = new Float32Array(payload.positions.length);

    this.garmentHiddenSlots = new Set(payload.hiddenSlots);
    if (this.slotVisibility) {
      this.applySlotVisibility(this.slotVisibility);
    }
    this.requestRender();
  }

  private ensureGarmentTestMaterial(): THREE.MeshBasicMaterial {
    if (!this.garmentTestMaterial) {
      this.garmentTestMaterial = new THREE.MeshBasicMaterial({
        color: '#ff00ff',
        side: THREE.DoubleSide,
        transparent: false,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
    }
    return this.garmentTestMaterial;
  }

  setGarmentDebugTestMode(enabled: boolean): void {
    this.garmentTestMode = enabled;
    if (this.garmentMesh) {
      const mat = enabled ? this.ensureGarmentTestMaterial() : this.garmentMaterial;
      if (mat) this.garmentMesh.material = mat;
      this.garmentMesh.renderOrder = enabled ? 999 : (this.mesh?.renderOrder ?? 0) + 1;
      this.garmentMesh.castShadow = !this.isSoftwareGl && !enabled;
      this.garmentMesh.receiveShadow = !this.isSoftwareGl && !enabled;
    }
    this.requestRender();
  }

  setGarmentFitMapEnabled(enabled: boolean, baseColorHex: string): void {
    if (!this.garmentMaterial) return;
    this.garmentMaterial.vertexColors = enabled;
    this.garmentMaterial.color.set(enabled ? '#ffffff' : baseColorHex);
    this.garmentMaterial.needsUpdate = true;
    this.requestRender();
  }

  async measureAverageFps(durationMs = 3000): Promise<number> {
    if (this.disposed) return 0;
    const start = performance.now();
    let frames = 0;
    return new Promise<number>((resolve) => {
      const step = () => {
        if (this.disposed) {
          resolve(0);
          return;
        }
        this.renderer.render(this.scene, this.camera);
        frames++;
        const elapsed = performance.now() - start;
        if (elapsed >= durationMs) {
          resolve(+(frames / Math.max(0.001, elapsed / 1000)).toFixed(1));
        } else {
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
    });
  }

  setPose(poseId: AnnyPoseId): void {
    if (this.activePoseId === poseId && !this.poseTransitionActive) return;
    this.activePoseId = poseId;
    if (!this.rigData || !this.lastPoseContext) {
      return;
    }

    for (let b = 0; b < this.rigData.boneCount; b++) {
      this.poseWorkspace.fromLocalQuats[b].copy(this.poseWorkspace.localQuats[b]);
    }
    computeTargetLocalQuats(
      this.rigData,
      poseId,
      this.lastPoseContext,
      this.poseWorkspace,
      this.poseWorkspace.targetLocalQuats
    );

    if (this.isSoftwareGl) {
      for (let b = 0; b < this.rigData.boneCount; b++) {
        this.poseWorkspace.localQuats[b].copy(this.poseWorkspace.targetLocalQuats[b]);
      }
      this.poseTransitionActive = false;
      this.poseBlend = 1;
      this.updatePosedMesh();
      return;
    }

    this.poseBlend = 0;
    this.poseTransitionActive = true;
    this.lastTickTime = performance.now();
    this.requestRender();
  }

  async switchModel(
    config: AnnyPcaConfig,
    initialState: AnnyInputState,
    bodySlots?: BodySlotsData,
    initialVisibility?: BodySlotVisibility,
    rigData?: AnnyRigData,
    anchorsCatalog?: AnchorsCatalog
  ): Promise<void> {
    this.config = config;
    await this.load(initialState, bodySlots, initialVisibility, rigData, anchorsCatalog);
  }

  async load(
    initialState: AnnyInputState,
    bodySlots?: BodySlotsData,
    initialVisibility?: BodySlotVisibility,
    rigData?: AnnyRigData,
    anchorsCatalog?: AnchorsCatalog
  ): Promise<void> {
    const gen = ++this.loadGeneration;
    if (bodySlots) this.bodySlots = bodySlots;
    if (initialVisibility) this.slotVisibility = initialVisibility;
    if (rigData) this.rigData = rigData;
    const gender = this.getCurrentGender();
    if (anchorsCatalog) {
      this.lastAnchorsCatalog = anchorsCatalog;
    } else {
      this.lastAnchorsCatalog = await loadAnchorsCatalog(gender);
    }
    const loader = new GLTFLoader();
    await MeshoptDecoder.ready;
    loader.setMeshoptDecoder(MeshoptDecoder);
    try {
      const gltf = await loader.loadAsync(this.config.modelUrl);
      if (this.disposed || gen !== this.loadGeneration) {
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.geometry?.dispose();
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
            else obj.material?.dispose();
          }
        });
        return;
      }

      this.disposeCurrentModel();

      let found: THREE.Mesh | null = null;
      gltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh && !found) {
          found = obj;
        }
      });
      if (!found) {
        throw new Error('No se encontró la malla en el GLB de Anny.');
      }
      const mesh = found as THREE.Mesh;
      mesh.castShadow = !this.isSoftwareGl;
      mesh.receiveShadow = !this.isSoftwareGl;
      if (!this.skinHandle) {
        this.skinHandle = createRealisticSkinMaterial(this.skinToneValue, this.keyLightDirWorld);
      } else {
        this.skinHandle.applyTone(this.skinToneValue);
      }
      mesh.material = this.skinHandle.material;

      const geo = mesh.geometry;
      const posAttr = geo.getAttribute('position');
      const vCount = posAttr.count;
      this.basePos = new Float32Array(vCount * 3);
      let baseMinY = Infinity;
      for (let i = 0; i < vCount; i++) {
        const y = posAttr.getY(i);
        this.basePos[i * 3] = posAttr.getX(i);
        this.basePos[i * 3 + 1] = y;
        this.basePos[i * 3 + 2] = posAttr.getZ(i);
        if (y < baseMinY) baseMinY = y;
      }
      this.restPos = new Float32Array(vCount * 3);
      this.deformedPos = new Float32Array(vCount * 3);

      const footIds: number[] = [];
      for (let i = 0; i < vCount; i++) {
        if (this.basePos[i * 3] > 0 && this.basePos[i * 3 + 1] - baseMinY < 0.06) {
          footIds.push(i);
        }
      }
      this.leftFootVerts = Int32Array.from(footIds);

      const footTargetName = this.config.foot?.targetName ?? 'foot_size';
      const bustMinName = this.config.bust?.minTargetName ?? 'bust_min';
      const bustMaxName = this.config.bust?.maxTargetName ?? 'bust_max';
      const dict = mesh.morphTargetDictionary ?? {};
      const morphAttrs = geo.morphAttributes.position ?? [];
      this.morphDeltas = [];
      this.footMorphDelta = null;
      this.bustMinMorphDelta = null;
      this.bustMaxMorphDelta = null;

      for (const [name, idx] of Object.entries(dict)) {
        const attr = morphAttrs[idx];
        if (!attr) continue;
        const arr = new Float32Array(vCount * 3);
        for (let i = 0; i < vCount; i++) {
          arr[i * 3] = attr.getX(i);
          arr[i * 3 + 1] = attr.getY(i);
          arr[i * 3 + 2] = attr.getZ(i);
        }
        if (name === footTargetName) {
          this.footMorphDelta = arr;
        } else if (name === bustMinName) {
          this.bustMinMorphDelta = arr;
        } else if (name === bustMaxName) {
          this.bustMaxMorphDelta = arr;
        } else {
          this.morphDeltas.push({ name, data: arr });
        }
      }

      const srcIdx = geo.getIndex();
      if (srcIdx) {
        const fullIdx = new Uint32Array(srcIdx.count);
        for (let i = 0; i < srcIdx.count; i++) fullIdx[i] = srcIdx.getX(i);
        this.allIndices = fullIdx;
        this.indexScratch = new Uint32Array(fullIdx.length);
        geo.setIndex(new THREE.BufferAttribute(new Uint32Array(fullIdx), 1));
      }
      this.normalScratch = new Float32Array(vCount * 3);
      this.restNormalScratch = new Float32Array(vCount * 3);

      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.basePos), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
      geo.morphAttributes = {};
      mesh.morphTargetDictionary = undefined;
      mesh.morphTargetInfluences = undefined;

      this.mesh = mesh;
      this.modelRoot = gltf.scene;
      if (this.allIndices && this.bodySlots) {
        this.measurer = new LiveBodyMeasurer(this.basePos, this.allIndices, this.bodySlots);
        this.slotVertices = computeSlotVertices(this.allIndices, this.bodySlots);
      } else {
        this.measurer = null;
        this.slotVertices = null;
      }
      if (!this.eyesRig) {
        this.eyesRig = createHumanEyesRig();
        this.scene.add(this.eyesRig.group);
      }
      if (this.allIndices) {
        this.eyesRig.bindMesh(this.basePos, this.allIndices);
      }
      this.scene.add(gltf.scene);

      this.poseTransitionActive = false;
      this.poseBlend = 1;
      this.applyState(initialState);
      if (this.slotVisibility) {
        this.applySlotVisibility(this.slotVisibility);
      }
      this.callbacks.onLoaded?.();
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err.message : 'Error cargando el modelo Anny.');
    }
  }

  private updatePosedMesh(): void {
    if (!this.mesh || !this.restPos || !this.deformedPos) return;

    if (this.rigData) {
      applyPoseSkinning(
        this.rigData,
        this.restPos,
        this.deformedPos,
        this.poseWorkspace,
        this.poseWorkspace.localQuats
      );
    } else {
      this.deformedPos.set(this.restPos);
      this.poseWorkspace.headQuat.identity();
    }

    const posAttr = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    (posAttr.array as Float32Array).set(this.deformedPos);
    posAttr.needsUpdate = true;
    this.computeFullMeshNormals(this.deformedPos);
    this.eyesRig?.updateFromPositions(this.deformedPos, this.poseWorkspace.headQuat);
    if (this.debugAnchorsVisible || this.callbacks.onAnchors || !this.poseTransitionActive) {
      const anchors = this.refreshAnchors();
      if (anchors && this.debugAnchorsVisible && this.anchorDebugOverlay) {
        this.anchorDebugOverlay.update(anchors);
      }
    } else {
      this.lastEvaluatedAnchors = null;
    }

    // Durante una transición de pose (unos pocos frames), seguir la piel con las coordenadas baricéntricas
    // y al terminar la transición reconstruir el cascarón completo si hay prenda activa.
    if (this.poseTransitionActive && this.garmentMesh?.visible && this.garmentBindings && this.normalScratch) {
      this.updateGarmentBarycentricPreview(this.deformedPos, this.normalScratch);
    }

    this.mesh.geometry.computeBoundingSphere();
    this.mesh.geometry.computeBoundingBox();
    this.requestRender();

    if (!this.poseTransitionActive) {
      const ctx = this.getBodyGarmentContext();
      if (ctx) this.callbacks.onBodyContextReady?.(ctx);
    }
  }

  private updateGarmentBarycentricPreview(bodyPos: Float32Array, bodyNorm: Float32Array): void {
    if (!this.garmentMesh || !this.garmentBindings) return;
    const gPosAttr = this.garmentMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const gNormAttr = this.garmentMesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
    const gIdxAttr = this.garmentMesh.geometry.getIndex();
    if (!gPosAttr || !gNormAttr || !gIdxAttr) return;
    const gPos = gPosAttr.array as Float32Array;
    const { v0, v1, v2, w0, w1, w2, dMeters } = this.garmentBindings;
    const n = v0.length;
    for (let i = 0; i < n; i++) {
      const i0 = v0[i] * 3;
      const i1 = v1[i] * 3;
      const i2 = v2[i] * 3;
      const a0 = w0[i], a1 = w1[i], a2 = w2[i];
      const bx = bodyPos[i0] * a0 + bodyPos[i1] * a1 + bodyPos[i2] * a2;
      const by = bodyPos[i0 + 1] * a0 + bodyPos[i1 + 1] * a1 + bodyPos[i2 + 1] * a2;
      const bz = bodyPos[i0 + 2] * a0 + bodyPos[i1 + 2] * a1 + bodyPos[i2 + 2] * a2;
      let nx = bodyNorm[i0] * a0 + bodyNorm[i1] * a1 + bodyNorm[i2] * a2;
      let ny = bodyNorm[i0 + 1] * a0 + bodyNorm[i1 + 1] * a1 + bodyNorm[i2 + 1] * a2;
      let nz = bodyNorm[i0 + 2] * a0 + bodyNorm[i1 + 2] * a1 + bodyNorm[i2 + 2] * a2;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;
      const d = dMeters[i];
      const o = i * 3;
      gPos[o] = bx + nx * d;
      gPos[o + 1] = by + ny * d;
      gPos[o + 2] = bz + nz * d;
    }
    gPosAttr.needsUpdate = true;
    const gNorms = computeVertexNormalsFromBuffers(
      gPos,
      gIdxAttr.array as Uint32Array,
      this.garmentNormalScratch ?? undefined
    );
    (gNormAttr.array as Float32Array).set(gNorms);
    gNormAttr.needsUpdate = true;
  }

  applyState(state: AnnyInputState): void {
    if (!this.mesh || !this.basePos || !this.restPos || !this.deformedPos) return;
    const p = state.proportions;
    const stateKey = `${this.getCurrentGender()}|${state.heightM.toFixed(4)}|${state.weightKg.toFixed(2)}|${state.muscle.toFixed(3)}|${state.footSizeEu.toFixed(2)}|${state.bustSize.toFixed(3)}|${p.shoulders.toFixed(3)}|${p.chest.toFixed(3)}|${p.waist.toFixed(3)}|${p.hips.toFixed(3)}|${p.legLength.toFixed(3)}|${p.limbs.toFixed(3)}`;
    if (stateKey === this.lastStateKey) return;
    this.lastStateKey = stateKey;
    this.lastState = state;
    this.lastHeightM = state.heightM;
    this.skinHandle?.setHeightM(state.heightM);

    const solved = solveAnnyPca(this.config, state);
    this.lastSolvedWeights = solved.morphWeights;
    const out = this.restPos;
    out.set(this.basePos);

    for (let m = 0; m < this.morphDeltas.length; m++) {
      const { name, data } = this.morphDeltas[m];
      const w = solved.morphWeights[name] ?? 0;
      if (Math.abs(w) < 1e-6) continue;
      for (let i = 0; i < out.length; i++) out[i] += data[i] * w;
    }

    // Morphs anatómicos aislados de busto/copa (solo presentes en modelo femenino)
    this.lastBustMinWeight = 0;
    this.lastBustMaxWeight = 0;
    if (this.config.bust) {
      const bustVal = clamp(state.bustSize, 0, 1);
      if (bustVal < 0.5 && this.bustMinMorphDelta) {
        const w = (0.5 - bustVal) * 2;
        this.lastBustMinWeight = w;
        const bData = this.bustMinMorphDelta;
        for (let i = 0; i < out.length; i++) out[i] += bData[i] * w;
      } else if (bustVal > 0.5 && this.bustMaxMorphDelta) {
        const w = (bustVal - 0.5) * 2;
        this.lastBustMaxWeight = w;
        const bData = this.bustMaxMorphDelta;
        for (let i = 0; i < out.length; i++) out[i] += bData[i] * w;
      }
    }

    // Medir altura real de la malla y anclar pies en Y = 0
    const nVerts = out.length / 3;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const y = out[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const rawH = Math.max(1e-4, maxY - minY);
    const yScale = state.heightM / rawH;
    for (let i = 0; i < nVerts; i++) {
      out[i * 3 + 1] = (out[i * 3 + 1] - minY) * yScale;
    }

    // Aplicar morph aislado de tamaño de pie para alcanzar la talla EU seleccionada sin mover altura ni tobillo
    let footScaleZ = 1;
    let footScaleX = 1;
    this.lastFootWeight = 0;
    if (this.footMorphDelta && this.config.foot) {
      const targetFootLenM = euToFootLengthCm(state.footSizeEu) / 100;
      const currentFootLenM = this.measureLeftFootLengthM(out);
      const deltaPerUnitM = Math.max(1e-4, this.config.foot.deltaLengthCmPerUnit / 100);
      const footWeight = clamp((targetFootLenM - currentFootLenM) / deltaPerUnitM, -1, 1);
      this.lastFootWeight = footWeight;
      if (Math.abs(footWeight) > 1e-5) {
        const fData = this.footMorphDelta;
        for (let i = 0; i < out.length; i++) out[i] += fData[i] * footWeight;
      }
      const baseLenM = Math.max(0.1, this.config.foot.baseLengthCm / 100);
      footScaleZ = 1 + (footWeight * (this.config.foot.deltaLengthCmPerUnit / 100)) / baseLenM;
      const baseW = Math.max(0.05, this.config.foot.baseWidthCm / 100);
      footScaleX = 1 + (footWeight * (this.config.foot.deltaWidthCmPerUnit / 100)) / baseW;
    }

    // Actualizar articulaciones en A-pose antes de medir para anclar cuello, hombros y brazos con exactitud anatómica
    if (this.rigData) {
      const ctx = extractBodyPoseContext(
        out,
        state.heightM,
        this.bodySlots,
        this.allIndices,
        footScaleX,
        footScaleZ,
        this.config.foot?.leftAnkleXZ,
        this.config.foot?.rightAnkleXZ
      );
      this.lastPoseContext = ctx;
      updateRestJoints(this.rigData, solved.morphWeights, yScale, ctx, this.poseWorkspace);
      computeTargetLocalQuats(
        this.rigData,
        this.activePoseId,
        ctx,
        this.poseWorkspace,
        this.poseWorkspace.targetLocalQuats
      );
      if (!this.poseTransitionActive) {
        for (let b = 0; b < this.rigData.boneCount; b++) {
          this.poseWorkspace.localQuats[b].copy(this.poseWorkspace.targetLocalQuats[b]);
        }
      }
    }

    // Medidas reales en cm calculadas siempre sobre la malla A-pose completa (independiente de pose o slots ocultos)
    const measurements: AnnyMeasurementsCm = this.measurer
      ? this.measurer.measure(out, this.rigData, this.poseWorkspace.restHeads)
      : {
          heightCm: +(state.heightM * 100).toFixed(1),
          chestCm: 0,
          waistCm: 0,
          hipCm: 0,
          neckCm: 0,
          shoulderWidthCm: 0,
          biacromialCm: 0,
          armCm: 0,
          forearmCm: 0,
          wristCm: 0,
          thighCm: 0,
          calfCm: 0,
          inseamCm: 0,
          outseamCm: 0,
          footLengthCm: +(this.measureLeftFootLengthM(out) * 100).toFixed(1),
          footWidthCm: 0,
          estimatedWeightKg: 0,
        };

    this.lastMeasurements = measurements;
    this.lastSlicePlanes = this.measurer
      ? this.measurer.getBodySlicePlanes(out, this.rigData, this.poseWorkspace.restHeads)
      : null;
    if (this.allIndices && this.restNormalScratch) {
      computeVertexNormalsFromBuffers(out, this.allIndices, this.restNormalScratch);
    }
    const activeCatalog = this.getActiveAnchorsCatalog();
    this.lastRestAnchors = activeCatalog
      ? evaluateAnchors(this.getCurrentGender(), out, activeCatalog)
      : null;
    this.updatePosedMesh();
    this.callbacks.onMeasurements?.(measurements);
  }

  private computeFullMeshNormals(positions: Float32Array): void {
    if (!this.mesh || !this.allIndices || !this.normalScratch) {
      this.mesh?.geometry.computeVertexNormals();
      return;
    }
    computeVertexNormalsFromBuffers(positions, this.allIndices, this.normalScratch);
    const normAttr = this.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
    (normAttr.array as Float32Array).set(this.normalScratch);
    normAttr.needsUpdate = true;
  }

  /**
   * Filtra en GPU los triángulos visibles según los slots activos, sin duplicar buffers
   * ni recalcular normales parciales (evita costuras oscuras en los bordes).
   */
  applySlotVisibility(visibility: BodySlotVisibility): void {
    this.slotVisibility = visibility;
    if (!this.mesh || !this.allIndices || !this.indexScratch || !this.bodySlots) return;

    const { slots, triSlots, triangleCount } = this.bodySlots;
    if (triangleCount !== this.allIndices.length / 3) return;

    const activeByIndex = new Uint8Array(slots.length);
    for (const slot of slots) {
      const hiddenByGarment = this.garmentHiddenSlots.has(slot.id);
      activeByIndex[slot.index] = visibility[slot.id] && !hiddenByGarment ? 1 : 0;
    }

    const src = this.allIndices;
    const dst = this.indexScratch;
    let write = 0;
    for (let t = 0; t < triangleCount; t++) {
      if (activeByIndex[triSlots[t]]) {
        const off = t * 3;
        dst[write++] = src[off];
        dst[write++] = src[off + 1];
        dst[write++] = src[off + 2];
      }
    }

    const idxAttr = this.mesh.geometry.getIndex() as THREE.BufferAttribute;
    (idxAttr.array as Uint32Array).set(dst.subarray(0, write));
    idxAttr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, write);
    const headVisible = visibility.head && !this.garmentHiddenSlots.has('head');
    this.eyesRig?.setVisible(Boolean(headVisible));
    this.requestRender();
  }

  focusCameraZone(zone: AnnyCameraZone): void {
    const framing = getZoneFraming(zone, this.lastHeightM);
    this.activeCameraZone = zone;
    this.zoneAnchorTarget.set(framing.target[0], framing.target[1], framing.target[2]);
    this.zoneCloseDist = framing.closeDist;

    _targetCamPos.set(framing.pos[0], framing.pos[1], framing.pos[2]);
    _targetLook.copy(this.zoneAnchorTarget);

    if (this.isSoftwareGl) {
      this.internalTargetSync = true;
      this.camera.position.copy(_targetCamPos);
      this.controls.target.copy(_targetLook);
      this.controls.update();
      this.internalTargetSync = false;
      this.cameraTransitionActive = false;
      this.requestRender();
      return;
    }

    this.cameraTransitionActive = true;
    this.lastTickTime = performance.now();
    this.requestRender();
  }

  private handleResize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.9 ? 42 : 35;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  }

  private requestRender(): void {
    if (this.disposed) return;
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;
    this.frameId = requestAnimationFrame(() => {
      if (this.disposed) return;
      this.renderDirty = false;
      const now = performance.now();
      const dt = Math.min(0.1, (now - this.lastTickTime) / 1000);
      this.lastTickTime = now;

      if (this.poseTransitionActive && this.rigData) {
        this.poseBlend = Math.min(1, this.poseBlend + dt * 5.5);
        const eased = easeOutCubic(this.poseBlend);
        for (let b = 0; b < this.rigData.boneCount; b++) {
          this.poseWorkspace.localQuats[b].slerpQuaternions(
            this.poseWorkspace.fromLocalQuats[b],
            this.poseWorkspace.targetLocalQuats[b],
            eased
          );
        }
        if (this.poseBlend >= 1) {
          this.poseTransitionActive = false;
        } else {
          this.renderDirty = true;
        }
        this.updatePosedMesh();
      }

      if (this.cameraTransitionActive) {
        const lambda = 7;
        this.internalTargetSync = true;
        this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, _targetCamPos.x, lambda, dt);
        this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, _targetCamPos.y, lambda, dt);
        this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, _targetCamPos.z, lambda, dt);
        this.controls.target.x = THREE.MathUtils.damp(this.controls.target.x, _targetLook.x, lambda, dt);
        this.controls.target.y = THREE.MathUtils.damp(this.controls.target.y, _targetLook.y, lambda, dt);
        this.controls.target.z = THREE.MathUtils.damp(this.controls.target.z, _targetLook.z, lambda, dt);
        const dist = this.camera.position.distanceTo(_targetCamPos) + this.controls.target.distanceTo(_targetLook);
        if (dist < 0.008) {
          this.camera.position.copy(_targetCamPos);
          this.controls.target.copy(_targetLook);
          this.cameraTransitionActive = false;
        } else {
          this.renderDirty = true;
        }
        this.controls.update();
        this.internalTargetSync = false;
      } else {
        this.internalTargetSync = true;
        this.controls.update();
        this.internalTargetSync = false;
      }

      this.renderer.render(this.scene, this.camera);
      this.renderBusy = false;
      if (this.renderDirty && !this.disposed) this.requestRender();
    });
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.pmremTexture.dispose();
    this.skinHandle?.dispose();
    this.skinHandle = null;
    if (this.eyesRig) {
      this.scene.remove(this.eyesRig.group);
      this.eyesRig.dispose();
      this.eyesRig = null;
    }
    if (this.anchorDebugOverlay) {
      this.scene.remove(this.anchorDebugOverlay.group);
      this.anchorDebugOverlay.dispose();
      this.anchorDebugOverlay = null;
    }
    if (this.garmentMesh) {
      this.garmentMesh.removeFromParent();
      this.garmentMesh.geometry.dispose();
      this.garmentMesh = null;
    }
    if (this.garmentMaterial) {
      this.garmentMaterial.dispose();
      this.garmentMaterial = null;
    }
    if (this.garmentTestMaterial) {
      this.garmentTestMaterial.dispose();
      this.garmentTestMaterial = null;
    }
    for (const d of this.disposables) d.dispose();
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material?.dispose();
      }
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
