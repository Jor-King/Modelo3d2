import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { evaluateAnchors, loadAnchorsCatalog } from './anchors';
import { computeVertexNormalsFromBuffers, LiveBodyMeasurer } from './bodyMeasurements';
import { computeSlotVertices, loadBodySlots } from './bodySlots';
import {
  createDefaultAnnyState,
  createDefaultProportions,
  euToFootLengthCm,
  getAssetUrlsForGender,
  getWeightBoundsForHeight,
  loadAnnyConfig,
  solveAnnyPca,
} from './pcaSolver';
import {
  applyPoseSkinning,
  computeTargetLocalQuats,
  createPoseWorkspace,
  DEFAULT_POSE_ID,
  extractBodyPoseContext,
  loadRigData,
  updateRestJoints,
} from './poses';
import { assertBodyModelVersion, BODY_MODEL_VERSION } from './version';
import type {
  AnchorsCatalog,
  AnnyGender,
  AnnyInputState,
  AnnyPcaConfig,
  AnnyPoseId,
  AnnyProportionAdjustments,
  AnnyRigData,
  BodyGarmentContext,
  BodySlotId,
  BodySlotsData,
  BuiltBodySnapshot,
} from './types';

export interface BuildBodyOptions {
  bodyModelVersion?: string;
  gender?: AnnyGender;
  poseId?: AnnyPoseId;
  heightM?: number;
  weightKg?: number;
  muscle?: number;
  footSizeEu?: number;
  bustSize?: number;
  proportions?: Partial<AnnyProportionAdjustments>;
}

interface CachedGenderBundle {
  config: AnnyPcaConfig;
  slots: BodySlotsData;
  rig: AnnyRigData;
  anchorsCatalog: AnchorsCatalog;
  measurer: LiveBodyMeasurer;
  basePos: Float32Array;
  allIndices: Uint32Array;
  slotVertices: Record<BodySlotId, Uint32Array>;
  leftFootVerts: Int32Array;
  morphDeltas: Array<{ name: string; data: Float32Array }>;
  footMorphDelta: Float32Array | null;
  bustMinMorphDelta: Float32Array | null;
  bustMaxMorphDelta: Float32Array | null;
}

const bundleCache: Partial<Record<AnnyGender, Promise<CachedGenderBundle>>> = {};
let lastBuildKey = '';
let lastBuildResult: { snapshot: BuiltBodySnapshot; garmentContext: BodyGarmentContext } | null = null;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function disposeBodyCache(): void {
  delete bundleCache.male;
  delete bundleCache.female;
  lastBuildKey = '';
  lastBuildResult = null;
}

async function loadGenderBundle(gender: AnnyGender): Promise<CachedGenderBundle> {
  if (bundleCache[gender]) return bundleCache[gender]!;

  const promise = (async (): Promise<CachedGenderBundle> => {
    await MeshoptDecoder.ready;
    const urls = getAssetUrlsForGender(gender);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    const [config, slots, rig, anchorsCatalog] = await Promise.all([
      loadAnnyConfig(urls.configUrl),
      loadBodySlots(urls.slotsUrl),
      loadRigData(urls.rigUrl),
      loadAnchorsCatalog(gender, urls.anchorsUrl),
    ]);
    assertBodyModelVersion(config.bodyModelVersion, urls.configUrl);
    assertBodyModelVersion(slots.bodyModelVersion, urls.slotsUrl);
    assertBodyModelVersion(rig.bodyModelVersion, urls.rigUrl);
    assertBodyModelVersion(anchorsCatalog.bodyModelVersion, urls.anchorsUrl);

    const gltf = await loader.loadAsync(config.modelUrl);

    let mesh: import('three').Mesh | null = null;
    gltf.scene.traverse((obj) => {
      if ((obj as import('three').Mesh).isMesh && !mesh) {
        mesh = obj as import('three').Mesh;
      }
    });
    if (!mesh) throw new Error('No se encontró la malla en el GLB de Anny.');

    const geo = (mesh as import('three').Mesh).geometry;
    const posAttr = geo.getAttribute('position');
    const vCount = posAttr.count;
    const basePos = new Float32Array(vCount * 3);
    let minY = Infinity;
    for (let i = 0; i < vCount; i++) {
      const y = posAttr.getY(i);
      basePos[i * 3] = posAttr.getX(i);
      basePos[i * 3 + 1] = y;
      basePos[i * 3 + 2] = posAttr.getZ(i);
      if (y < minY) minY = y;
    }

    const srcIdx = geo.getIndex();
    if (!srcIdx) throw new Error('La malla de Anny no tiene índices.');
    const allIndices = new Uint32Array(srcIdx.count);
    for (let i = 0; i < srcIdx.count; i++) allIndices[i] = srcIdx.getX(i);

    const footIds: number[] = [];
    for (let i = 0; i < vCount; i++) {
      if (basePos[i * 3] > 0 && basePos[i * 3 + 1] - minY < 0.06) footIds.push(i);
    }

    const dict = (mesh as import('three').Mesh).morphTargetDictionary ?? {};
    const morphAttrs = geo.morphAttributes.position ?? [];
    const morphDeltas: Array<{ name: string; data: Float32Array }> = [];
    let footMorphDelta: Float32Array | null = null;
    let bustMinMorphDelta: Float32Array | null = null;
    let bustMaxMorphDelta: Float32Array | null = null;

    const footTargetName = config.foot?.targetName ?? 'foot_size';
    const bustMinName = config.bust?.minTargetName ?? 'bust_min';
    const bustMaxName = config.bust?.maxTargetName ?? 'bust_max';

    for (const [name, idx] of Object.entries(dict)) {
      const attr = morphAttrs[idx];
      if (!attr) continue;
      const arr = new Float32Array(vCount * 3);
      for (let i = 0; i < vCount; i++) {
        arr[i * 3] = attr.getX(i);
        arr[i * 3 + 1] = attr.getY(i);
        arr[i * 3 + 2] = attr.getZ(i);
      }
      if (name === footTargetName) footMorphDelta = arr;
      else if (name === bustMinName) bustMinMorphDelta = arr;
      else if (name === bustMaxName) bustMaxMorphDelta = arr;
      else morphDeltas.push({ name, data: arr });
    }

    gltf.scene.traverse((obj) => {
      const m = obj as import('three').Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
        else m.material?.dispose();
      }
    });

    return {
      config,
      slots,
      rig,
      anchorsCatalog,
      measurer: new LiveBodyMeasurer(basePos, allIndices, slots),
      basePos,
      allIndices,
      slotVertices: computeSlotVertices(allIndices, slots),
      leftFootVerts: Int32Array.from(footIds),
      morphDeltas,
      footMorphDelta,
      bustMinMorphDelta,
      bustMaxMorphDelta,
    };
  })();

  bundleCache[gender] = promise;
  return promise;
}

function buildCacheKey(gender: AnnyGender, poseId: AnnyPoseId, state: AnnyInputState): string {
  const p = state.proportions;
  return `${BODY_MODEL_VERSION}|${gender}|${poseId}|${state.heightM.toFixed(4)}|${state.weightKg.toFixed(3)}|${state.muscle.toFixed(4)}|${state.footSizeEu.toFixed(2)}|${state.bustSize.toFixed(4)}|${p.shoulders.toFixed(3)}|${p.chest.toFixed(3)}|${p.waist.toFixed(3)}|${p.hips.toFixed(3)}|${p.legLength.toFixed(3)}|${p.limbs.toFixed(3)}`;
}

export async function buildBodyWithContext(
  options: BuildBodyOptions = {}
): Promise<{ snapshot: BuiltBodySnapshot; garmentContext: BodyGarmentContext }> {
  if (options.bodyModelVersion !== undefined) {
    assertBodyModelVersion(options.bodyModelVersion, 'perfil corporal');
  }

  const gender: AnnyGender = options.gender ?? 'male';
  const poseId: AnnyPoseId = options.poseId ?? DEFAULT_POSE_ID;
  const bundle = await loadGenderBundle(gender);
  const { config, slots, rig, anchorsCatalog, measurer, basePos, allIndices, slotVertices, leftFootVerts } = bundle;

  const def = createDefaultAnnyState(config);
  const heightM = clamp(options.heightM ?? def.heightM, config.ranges.heightM.min, config.ranges.heightM.max);
  const { minKg, maxKg } = getWeightBoundsForHeight(config, heightM);
  const state: AnnyInputState = {
    heightM,
    weightKg: clamp(options.weightKg ?? def.weightKg, minKg, maxKg),
    muscle: clamp(options.muscle ?? def.muscle, config.ranges.muscle.min, config.ranges.muscle.max),
    footSizeEu: options.footSizeEu ?? def.footSizeEu,
    bustSize: clamp(options.bustSize ?? def.bustSize, 0, 1),
    proportions: { ...createDefaultProportions(), ...options.proportions },
  };

  const cacheKey = buildCacheKey(gender, poseId, state);
  if (lastBuildResult && cacheKey === lastBuildKey) {
    return lastBuildResult;
  }

  const solved = solveAnnyPca(config, state);
  const restPos = new Float32Array(basePos.length);
  restPos.set(basePos);

  for (let m = 0; m < bundle.morphDeltas.length; m++) {
    const { name, data } = bundle.morphDeltas[m];
    const w = solved.morphWeights[name] ?? 0;
    if (Math.abs(w) < 1e-6) continue;
    for (let i = 0; i < restPos.length; i++) restPos[i] += data[i] * w;
  }

  if (config.bust) {
    if (state.bustSize < 0.5 && bundle.bustMinMorphDelta) {
      const w = (0.5 - state.bustSize) * 2;
      for (let i = 0; i < restPos.length; i++) restPos[i] += bundle.bustMinMorphDelta[i] * w;
    } else if (state.bustSize > 0.5 && bundle.bustMaxMorphDelta) {
      const w = (state.bustSize - 0.5) * 2;
      for (let i = 0; i < restPos.length; i++) restPos[i] += bundle.bustMaxMorphDelta[i] * w;
    }
  }

  const nVerts = restPos.length / 3;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const y = restPos[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const yScale = state.heightM / Math.max(1e-4, maxY - minY);
  for (let i = 0; i < nVerts; i++) restPos[i * 3 + 1] = (restPos[i * 3 + 1] - minY) * yScale;

  let footScaleX = 1;
  let footScaleZ = 1;
  if (bundle.footMorphDelta && config.foot) {
    let fMinZ = Infinity;
    let fMaxZ = -Infinity;
    for (let i = 0; i < leftFootVerts.length; i++) {
      const z = restPos[leftFootVerts[i] * 3 + 2];
      if (z < fMinZ) fMinZ = z;
      if (z > fMaxZ) fMaxZ = z;
    }
    const curLenM = Math.max(0.1, fMaxZ - fMinZ);
    const targetLenM = euToFootLengthCm(state.footSizeEu) / 100;
    const deltaM = Math.max(1e-4, config.foot.deltaLengthCmPerUnit / 100);
    const fw = clamp((targetLenM - curLenM) / deltaM, -1, 1);
    if (Math.abs(fw) > 1e-5) {
      for (let i = 0; i < restPos.length; i++) restPos[i] += bundle.footMorphDelta[i] * fw;
    }
    footScaleZ = 1 + (fw * deltaM) / Math.max(0.1, config.foot.baseLengthCm / 100);
    footScaleX =
      1 + (fw * (config.foot.deltaWidthCmPerUnit / 100)) / Math.max(0.05, config.foot.baseWidthCm / 100);
  }

  const ws = createPoseWorkspace(rig.boneCount);
  const ctx = extractBodyPoseContext(
    restPos,
    state.heightM,
    slots,
    allIndices,
    footScaleX,
    footScaleZ,
    config.foot?.leftAnkleXZ,
    config.foot?.rightAnkleXZ
  );
  updateRestJoints(rig, solved.morphWeights, yScale, ctx, ws);
  computeTargetLocalQuats(rig, poseId, ctx, ws, ws.localQuats);

  const measurements = measurer.measure(restPos, rig, ws.restHeads);
  const slicePlanes = measurer.getBodySlicePlanes(restPos, rig, ws.restHeads);
  const posedPos = new Float32Array(restPos.length);
  applyPoseSkinning(rig, restPos, posedPos, ws, ws.localQuats);

  const restNormals = computeVertexNormalsFromBuffers(restPos, allIndices);
  const posedNormals =
    poseId === 'base' ? new Float32Array(restNormals) : computeVertexNormalsFromBuffers(posedPos, allIndices);
  const restAnchors = evaluateAnchors(gender, restPos, anchorsCatalog);
  const posedAnchors = poseId === 'base' ? restAnchors : evaluateAnchors(gender, posedPos, anchorsCatalog);

  const snapshot: BuiltBodySnapshot = {
    version: anchorsCatalog.version,
    bodyModelVersion: BODY_MODEL_VERSION,
    gender,
    poseId,
    state,
    measurements,
    anchors: posedAnchors,
    garmentTypes: anchorsCatalog.garmentTypes,
    slotLayers: anchorsCatalog.slotLayers,
    vertexCount: nVerts,
    positions: posedPos,
  };

  const garmentContext: BodyGarmentContext = {
    bodyModelVersion: BODY_MODEL_VERSION,
    gender,
    poseId,
    state,
    measurements,
    restPos,
    posedPos,
    restNormals,
    posedNormals,
    allIndices,
    bodySlots: slots,
    restAnchors,
    posedAnchors,
    slicePlanes,
    slotVertices,
  };

  lastBuildKey = cacheKey;
  lastBuildResult = { snapshot, garmentContext };
  return lastBuildResult;
}

/**
 * Construye de forma determinista el snapshot del cuerpo 3D con medidas reales ISO,
 * posiciones 3D actuales de cada anclaje y perímetros actualizados tras morphs y pose.
 */
export async function buildBody(options: BuildBodyOptions = {}): Promise<BuiltBodySnapshot> {
  const { snapshot } = await buildBodyWithContext(options);
  return snapshot;
}
