import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createHumanEyesRig, type HumanEyesRig } from './eyeAssets';
import { LiveBodyMeasurer } from './bodyMeasurements';
import { euToFootLengthCm, solveAnnyPca } from './pcaSolver';
import {
  createRealisticSkinMaterial,
  DEFAULT_SKIN_TONE_VALUE,
  DEFAULT_SKIN_UNDERTONE_ID,
  type RealisticSkinMaterialHandle,
} from './skinMaterial';
import type {
  AnnyCameraPreset,
  AnnyInputState,
  AnnyMeasurementsCm,
  AnnyPcaConfig,
  BodySlotsData,
  BodySlotVisibility,
  SkinUndertoneId,
} from './types';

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

const CAMERA_PRESETS: Record<AnnyCameraPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  front: { pos: [0, 1.05, 3.15], target: [0, 0.92, 0] },
  threeQuarter: { pos: [1.95, 1.28, 2.55], target: [0, 0.92, 0] },
  side: { pos: [3.15, 1.05, 0], target: [0, 0.92, 0] },
  back: { pos: [0, 1.05, -3.15], target: [0, 0.92, 0] },
  feet: { pos: [0.85, 0.42, 0.92], target: [0, 0.08, 0.06] },
};

const _targetCamPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface AnnyEngineCallbacks {
  onLoaded?: () => void;
  onMeasurements?: (m: AnnyMeasurementsCm) => void;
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
  private keyLightDirWorld = new THREE.Vector3(2.4, 3.8, 3.2).normalize();
  private skinToneValue = DEFAULT_SKIN_TONE_VALUE;
  private skinUndertoneId: SkinUndertoneId = DEFAULT_SKIN_UNDERTONE_ID;
  private basePos: Float32Array | null = null;
  private allIndices: Uint32Array | null = null;
  private indexScratch: Uint32Array | null = null;
  private normalScratch: Float32Array | null = null;
  private bodySlots: BodySlotsData | null = null;
  private slotVisibility: BodySlotVisibility | null = null;
  private measurer: LiveBodyMeasurer | null = null;
  private morphDeltas: Array<{ name: string; data: Float32Array }> = [];
  private footMorphDelta: Float32Array | null = null;
  private bustMinMorphDelta: Float32Array | null = null;
  private bustMaxMorphDelta: Float32Array | null = null;
  private loadGeneration = 0;
  private leftFootVerts: Int32Array = new Int32Array(0);
  private deformedPos: Float32Array | null = null;
  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private cameraTransitionActive = false;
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
    this.controls.target.set(0, 0.92, 0);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.07;
    this.controls.enablePan = false;
    this.controls.minDistance = 0.72;
    this.controls.maxDistance = 6.5;
    this.controls.minPolarAngle = 0.15;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.update();

    this.controls.addEventListener('start', () => {
      this.cameraTransitionActive = false;
    });
    this.controls.addEventListener('change', () => {
      this.requestRender();
    });

    this.setupLighting();
    this.setupStudio();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.requestRender();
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
    if (this.modelRoot) {
      this.scene.remove(this.modelRoot);
      this.modelRoot.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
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
    this.allIndices = null;
    this.indexScratch = null;
    this.normalScratch = null;
    this.measurer = null;
    this.morphDeltas = [];
    this.footMorphDelta = null;
    this.bustMinMorphDelta = null;
    this.bustMaxMorphDelta = null;
  }

  setSkinTone(toneValue: number, undertoneId: SkinUndertoneId): void {
    this.skinToneValue = toneValue;
    this.skinUndertoneId = undertoneId;
    if (this.skinHandle) {
      this.skinHandle.applyTone(toneValue, undertoneId);
      this.requestRender();
    }
  }

  async switchModel(
    config: AnnyPcaConfig,
    initialState: AnnyInputState,
    bodySlots?: BodySlotsData,
    initialVisibility?: BodySlotVisibility
  ): Promise<void> {
    this.config = config;
    await this.load(initialState, bodySlots, initialVisibility);
  }

  async load(
    initialState: AnnyInputState,
    bodySlots?: BodySlotsData,
    initialVisibility?: BodySlotVisibility
  ): Promise<void> {
    const gen = ++this.loadGeneration;
    if (bodySlots) this.bodySlots = bodySlots;
    if (initialVisibility) this.slotVisibility = initialVisibility;
    const loader = new GLTFLoader();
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
        this.skinHandle = createRealisticSkinMaterial(
          this.skinToneValue,
          this.skinUndertoneId,
          this.keyLightDirWorld
        );
      } else {
        this.skinHandle.applyTone(this.skinToneValue, this.skinUndertoneId);
      }
      mesh.material = this.skinHandle.material;

      // Snapshot de geometría base y deltas de los morph targets desintercalados (stride 3)
      // GLTFLoader puede entregar InterleavedBufferAttribute (position + normal compartiendo buffer stride 6).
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
      this.deformedPos = new Float32Array(vCount * 3);

      // Cachear vértices del pie izquierdo para medición exacta de largo en cm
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

      // Snapshot de índices completos para culling real en GPU sin perder normales suaves en bordes
      const srcIdx = geo.getIndex();
      if (srcIdx) {
        const fullIdx = new Uint32Array(srcIdx.count);
        for (let i = 0; i < srcIdx.count; i++) fullIdx[i] = srcIdx.getX(i);
        this.allIndices = fullIdx;
        this.indexScratch = new Uint32Array(fullIdx.length);
        geo.setIndex(new THREE.BufferAttribute(new Uint32Array(fullIdx), 1));
      }
      this.normalScratch = new Float32Array(vCount * 3);

      // Reemplazar por BufferAttribute dedicados no intercalados para evitar corromper normales/stride
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.basePos), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
      geo.morphAttributes = {};
      mesh.morphTargetDictionary = undefined;
      mesh.morphTargetInfluences = undefined;

      this.mesh = mesh;
      this.modelRoot = gltf.scene;
      if (this.allIndices && this.bodySlots) {
        this.measurer = new LiveBodyMeasurer(this.basePos, this.allIndices, this.bodySlots);
      } else {
        this.measurer = null;
      }
      if (!this.eyesRig) {
        this.eyesRig = createHumanEyesRig();
        this.scene.add(this.eyesRig.group);
      }
      if (this.allIndices) {
        this.eyesRig.bindMesh(this.basePos, this.allIndices);
      }
      this.scene.add(gltf.scene);

      this.applyState(initialState);
      if (this.slotVisibility) {
        this.applySlotVisibility(this.slotVisibility);
      }
      this.callbacks.onLoaded?.();
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err.message : 'Error cargando el modelo Anny.');
    }
  }

  applyState(state: AnnyInputState): void {
    if (!this.mesh || !this.basePos || !this.deformedPos) return;
    this.lastHeightM = state.heightM;
    this.skinHandle?.setHeightM(state.heightM);

    const solved = solveAnnyPca(this.config, state);
    const out = this.deformedPos;
    out.set(this.basePos);

    for (let m = 0; m < this.morphDeltas.length; m++) {
      const { name, data } = this.morphDeltas[m];
      const w = solved.morphWeights[name] ?? 0;
      if (Math.abs(w) < 1e-6) continue;
      for (let i = 0; i < out.length; i++) out[i] += data[i] * w;
    }

    // Morphs anatómicos aislados de busto/copa (solo presentes en modelo femenino)
    if (this.config.bust) {
      const bustVal = clamp(state.bustSize, 0, 1);
      if (bustVal < 0.5 && this.bustMinMorphDelta) {
        const w = (0.5 - bustVal) * 2;
        const bData = this.bustMinMorphDelta;
        for (let i = 0; i < out.length; i++) out[i] += bData[i] * w;
      } else if (bustVal > 0.5 && this.bustMaxMorphDelta) {
        const w = (bustVal - 0.5) * 2;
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
    if (this.footMorphDelta && this.config.foot) {
      const targetFootLenM = euToFootLengthCm(state.footSizeEu) / 100;
      const currentFootLenM = this.measureLeftFootLengthM(out);
      const deltaPerUnitM = Math.max(1e-4, this.config.foot.deltaLengthCmPerUnit / 100);
      const footWeight = clamp((targetFootLenM - currentFootLenM) / deltaPerUnitM, -1, 1);
      if (Math.abs(footWeight) > 1e-5) {
        const fData = this.footMorphDelta;
        for (let i = 0; i < out.length; i++) out[i] += fData[i] * footWeight;
      }
    }

    const posAttr = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    (posAttr.array as Float32Array).set(out);
    posAttr.needsUpdate = true;
    this.computeFullMeshNormals(out);
    this.eyesRig?.updateFromPositions(out);
    this.mesh.geometry.computeBoundingSphere();
    this.mesh.geometry.computeBoundingBox();

    // Medidas reales en cm calculadas directamente sobre la malla 3D completa (independiente de slots ocultos)
    const measurements: AnnyMeasurementsCm = this.measurer
      ? this.measurer.measure(out)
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

    this.callbacks.onMeasurements?.(measurements);
    this.requestRender();
  }

  private computeFullMeshNormals(positions: Float32Array): void {
    if (!this.mesh || !this.allIndices || !this.normalScratch) {
      this.mesh?.geometry.computeVertexNormals();
      return;
    }
    const normals = this.normalScratch;
    normals.fill(0);
    const indices = this.allIndices;
    for (let t = 0; t < indices.length; t += 3) {
      const ia = indices[t] * 3;
      const ib = indices[t + 1] * 3;
      const ic = indices[t + 2] * 3;
      const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
      const ex1 = positions[ib] - ax, ey1 = positions[ib + 1] - ay, ez1 = positions[ib + 2] - az;
      const ex2 = positions[ic] - ax, ey2 = positions[ic + 1] - ay, ez2 = positions[ic + 2] - az;
      const nx = ey1 * ez2 - ez1 * ey2;
      const ny = ez1 * ex2 - ex1 * ez2;
      const nz = ex1 * ey2 - ey1 * ex2;
      normals[ia] += nx; normals[ia + 1] += ny; normals[ia + 2] += nz;
      normals[ib] += nx; normals[ib + 1] += ny; normals[ib + 2] += nz;
      normals[ic] += nx; normals[ic + 1] += ny; normals[ic + 2] += nz;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    }
    const normAttr = this.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
    (normAttr.array as Float32Array).set(normals);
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
      activeByIndex[slot.index] = visibility[slot.id] ? 1 : 0;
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
    this.eyesRig?.setVisible(Boolean(visibility.head));
    this.requestRender();
  }

  setCameraPreset(preset: AnnyCameraPreset): void {
    const p = CAMERA_PRESETS[preset];
    if (preset === 'feet') {
      _targetCamPos.set(p.pos[0], p.pos[1], p.pos[2]);
      _targetLook.set(p.target[0], p.target[1], p.target[2]);
    } else {
      const centerY = this.lastHeightM * 0.52;
      _targetCamPos.set(p.pos[0], Math.max(0.85, centerY + 0.12), p.pos[2]);
      _targetLook.set(p.target[0], centerY, p.target[2]);
    }

    if (this.isSoftwareGl) {
      this.camera.position.copy(_targetCamPos);
      this.controls.target.copy(_targetLook);
      this.controls.update();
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

      if (this.cameraTransitionActive) {
        const lambda = 7;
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
      }

      this.controls.update();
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
