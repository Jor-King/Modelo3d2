import * as THREE from 'three';
import { assertBodyModelVersion } from './version';
import type { AnnyPoseId, AnnyRigData, BodySlotsData } from './types';

export interface PosePresetInfo {
  id: AnnyPoseId;
  label: string;
}

export const POSE_PRESETS: PosePresetInfo[] = [
  { id: 'base', label: 'Base' },
  { id: 'relaxed', label: 'Natural' },
  { id: 'handsHips', label: 'Cadera' },
];

export const DEFAULT_POSE_ID: AnnyPoseId = 'base';

interface RawRigJson {
  schemaVersion: number;
  gender: 'male' | 'female';
  vertexCount: number;
  boneCount: number;
  jointRmsMm: number;
  bones: AnnyRigData['bones'];
  skinIndicesB64: string;
  skinWeightsB64: string;
}

function decodeBase64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function loadRigData(url: string): Promise<AnnyRigData> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`No se pudo cargar el esqueleto de poses (${res.status}).`);
  }
  const raw = (await res.json()) as RawRigJson & { bodyModelVersion?: string };
  assertBodyModelVersion(raw.bodyModelVersion, url);
  const skinIndices = decodeBase64ToUint8(raw.skinIndicesB64);
  const skinWeightsU8 = decodeBase64ToUint8(raw.skinWeightsB64);
  const skinWeights = new Float32Array(skinWeightsU8.length);
  for (let i = 0; i < skinWeightsU8.length; i++) {
    skinWeights[i] = skinWeightsU8[i] / 255;
  }
  return {
    schemaVersion: raw.schemaVersion,
    bodyModelVersion: raw.bodyModelVersion,
    gender: raw.gender,
    vertexCount: raw.vertexCount,
    boneCount: raw.boneCount,
    jointRmsMm: raw.jointRmsMm,
    bones: raw.bones,
    skinIndices,
    skinWeights,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface PoseWorkspace {
  restHeads: Float32Array;
  restTails: Float32Array;
  posedHeads: Float32Array;
  localQuats: THREE.Quaternion[];
  worldQuats: THREE.Quaternion[];
  rotMats: Float32Array; // boneCount * 9 (row-major 3x3)
  transVecs: Float32Array; // boneCount * 3
  fromLocalQuats: THREE.Quaternion[];
  targetLocalQuats: THREE.Quaternion[];
  headQuat: THREE.Quaternion;
}

export function createPoseWorkspace(boneCount = 24): PoseWorkspace {
  return {
    restHeads: new Float32Array(boneCount * 3),
    restTails: new Float32Array(boneCount * 3),
    posedHeads: new Float32Array(boneCount * 3),
    localQuats: Array.from({ length: boneCount }, () => new THREE.Quaternion()),
    worldQuats: Array.from({ length: boneCount }, () => new THREE.Quaternion()),
    rotMats: new Float32Array(boneCount * 9),
    transVecs: new Float32Array(boneCount * 3),
    fromLocalQuats: Array.from({ length: boneCount }, () => new THREE.Quaternion()),
    targetLocalQuats: Array.from({ length: boneCount }, () => new THREE.Quaternion()),
    headQuat: new THREE.Quaternion(),
  };
}

export interface BodyPoseContext {
  heightM: number;
  hipHalfWidthM: number;
  waistHalfWidthM: number;
  chestHalfWidthM: number;
  footScaleZ: number;
  footScaleX: number;
  leftAnkleXZ: [number, number];
  rightAnkleXZ: [number, number];
}

/**
 * Calcula los anchos anatómicos reales de cadera, cintura y pecho sobre la malla A-pose
 * (excluyendo los brazos) para que las poses adapten la posición de brazos y manos sin colisiones.
 */
export function extractBodyPoseContext(
  restPos: Float32Array,
  heightM: number,
  bodySlots: BodySlotsData | null,
  allIndices: Uint32Array | null,
  footScaleX = 1,
  footScaleZ = 1,
  leftAnkleXZ: [number, number] = [0.2, 0.02],
  rightAnkleXZ: [number, number] = [-0.2, 0.02]
): BodyPoseContext {
  let hipHalfWidthM = heightM * 0.105;
  let waistHalfWidthM = heightM * 0.088;
  let chestHalfWidthM = heightM * 0.108;

  if (bodySlots && allIndices) {
    const chestSlotIdx = bodySlots.slots.find((s) => s.id === 'chest')?.index ?? -1;
    const abdSlotIdx = bodySlots.slots.find((s) => s.id === 'abdomen')?.index ?? -1;
    const pelvisSlotIdx = bodySlots.slots.find((s) => s.id === 'pelvis')?.index ?? -1;
    const thighSlotIdx = bodySlots.slots.find((s) => s.id === 'thigh')?.index ?? -1;

    let maxHip = 0;
    let maxWaist = 0;
    let maxChest = 0;
    const { triSlots, triangleCount } = bodySlots;
    for (let t = 0; t < triangleCount; t++) {
      const slot = triSlots[t];
      const isPelvis = slot === pelvisSlotIdx || slot === thighSlotIdx;
      const isWaist = slot === abdSlotIdx;
      const isChest = slot === chestSlotIdx;
      if (!isPelvis && !isWaist && !isChest) continue;
      for (let k = 0; k < 3; k++) {
        const vi = allIndices[t * 3 + k];
        const ax = Math.abs(restPos[vi * 3]);
        const y = restPos[vi * 3 + 1];
        if (isPelvis && y >= heightM * 0.44 && y <= heightM * 0.56 && ax > maxHip) {
          maxHip = ax;
        }
        if (isWaist && y >= heightM * 0.56 && y <= heightM * 0.66 && ax > maxWaist) {
          maxWaist = ax;
        }
        if (isChest && y >= heightM * 0.68 && y <= heightM * 0.79 && ax > maxChest) {
          maxChest = ax;
        }
      }
    }
    if (maxHip > 0.08) hipHalfWidthM = maxHip;
    if (maxWaist > 0.07) waistHalfWidthM = maxWaist;
    if (maxChest > 0.08) chestHalfWidthM = maxChest;
  }

  return {
    heightM,
    hipHalfWidthM,
    waistHalfWidthM,
    chestHalfWidthM,
    footScaleZ,
    footScaleX,
    leftAnkleXZ,
    rightAnkleXZ,
  };
}

/**
 * Reconstruye las posiciones de reposo (head/tail) de los 23 huesos para la forma actual del cuerpo.
 */
export function updateRestJoints(
  rig: AnnyRigData,
  morphWeights: Record<string, number>,
  yScale: number,
  ctx: BodyPoseContext,
  ws: PoseWorkspace
): void {
  const nBones = rig.boneCount;
  const pcWeights = new Float64Array(24);
  for (let p = 0; p < 24; p++) {
    const key = `pc_${String(p).padStart(2, '0')}`;
    pcWeights[p] = morphWeights[key] ?? 0;
  }

  for (let b = 0; b < nBones; b++) {
    const bone = rig.bones[b];
    let hx = bone.baseHead[0];
    let hy = bone.baseHead[1];
    let hz = bone.baseHead[2];
    let tx = bone.baseTail[0];
    let ty = bone.baseTail[1];
    let tz = bone.baseTail[2];

    for (let p = 0; p < 24; p++) {
      const w = pcWeights[p];
      if (Math.abs(w) < 1e-6) continue;
      const o = p * 3;
      hx += bone.headPc[o] * w;
      hy += bone.headPc[o + 1] * w;
      hz += bone.headPc[o + 2] * w;
      tx += bone.tailPc[o] * w;
      ty += bone.tailPc[o + 1] * w;
      tz += bone.tailPc[o + 2] * w;
    }

    hy *= yScale;
    ty *= yScale;

    if (bone.name === 'ball_l' || bone.name === 'ball_r') {
      const [ax, az] = bone.name === 'ball_l' ? ctx.leftAnkleXZ : ctx.rightAnkleXZ;
      hx = ax + (hx - ax) * ctx.footScaleX;
      hz = az + (hz - az) * ctx.footScaleZ;
      tx = ax + (tx - ax) * ctx.footScaleX;
      tz = az + (tz - az) * ctx.footScaleZ;
    }

    const o = b * 3;
    ws.restHeads[o] = hx;
    ws.restHeads[o + 1] = hy;
    ws.restHeads[o + 2] = hz;
    ws.restTails[o] = tx;
    ws.restTails[o + 1] = ty;
    ws.restTails[o + 2] = tz;
  }
}

const _euler = new THREE.Euler();
const _vS = new THREE.Vector3();
const _vE0 = new THREE.Vector3();
const _vW0 = new THREE.Vector3();
const _vW1 = new THREE.Vector3();
const _vE1 = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _vDir1 = new THREE.Vector3();
const _vDir2 = new THREE.Vector3();
const _vPerp = new THREE.Vector3();
const _u0 = new THREE.Vector3();
const _f0 = new THREE.Vector3();
const _u1 = new THREE.Vector3();
const _f1 = new THREE.Vector3();
const _fAfterUpper = new THREE.Vector3();
const _qTemp = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _qUpperWorld = new THREE.Quaternion();
const _qLowerWorld = new THREE.Quaternion();
const _qHandAdjust = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();

function setQuatXYZ(out: THREE.Quaternion, rx: number, ry: number, rz: number): void {
  _euler.set(rx, ry, rz, 'XYZ');
  out.setFromEuler(_euler);
}

/**
 * Resuelve IK analítica de 2 huesos (hombro -> codo -> muñeca) en coordenadas locales de pose,
 * garantizando que brazos y manos sigan exactamente los objetivos sin colisionar ni torcerse.
 */
function solveArm2BoneIK(
  rig: AnnyRigData,
  ws: PoseWorkspace,
  outQuats: THREE.Quaternion[],
  side: 1 | -1,
  wristTargetWorld: THREE.Vector3,
  poleHintWorld: THREE.Vector3,
  handLocalTilt: THREE.Euler | null
): void {
  const suffix = side === 1 ? '_l' : '_r';
  const clavIdx = rig.bones.findIndex((b) => b.name === `clavicle${suffix}`);
  const upperIdx = rig.bones.findIndex((b) => b.name === `upperarm${suffix}`);
  const lowerIdx = rig.bones.findIndex((b) => b.name === `lowerarm${suffix}`);
  const handIdx = rig.bones.findIndex((b) => b.name === `hand${suffix}`);
  if (clavIdx < 0 || upperIdx < 0 || lowerIdx < 0 || handIdx < 0) return;

  // Acumular rotación de pose de la columna hasta la clavícula (sin cambiar aún upperarm/lowerarm)
  const worldQ = ws.worldQuats;
  const posedH = ws.posedHeads;
  for (let b = 0; b <= clavIdx; b++) {
    const parent = rig.bones[b].parent;
    const bo = b * 3;
    if (parent < 0) {
      worldQ[b].copy(outQuats[b]);
      posedH[bo] = ws.restHeads[bo];
      posedH[bo + 1] = ws.restHeads[bo + 1];
      posedH[bo + 2] = ws.restHeads[bo + 2];
    } else {
      const po = parent * 3;
      worldQ[b].copy(worldQ[parent]).multiply(outQuats[b]);
      _vS.set(
        ws.restHeads[bo] - ws.restHeads[po],
        ws.restHeads[bo + 1] - ws.restHeads[po + 1],
        ws.restHeads[bo + 2] - ws.restHeads[po + 2]
      );
      _vS.applyQuaternion(worldQ[parent]);
      posedH[bo] = posedH[po] + _vS.x;
      posedH[bo + 1] = posedH[po + 1] + _vS.y;
      posedH[bo + 2] = posedH[po + 2] + _vS.z;
    }
  }

  // Posición posed actual del hombro S = H_posed[clavIdx] + Q_world[clavIdx] * (H_rest[upper] - H_rest[clav])
  const uo = upperIdx * 3;
  const co = clavIdx * 3;
  const lo = lowerIdx * 3;
  const ho = handIdx * 3;

  _vS.set(
    ws.restHeads[uo] - ws.restHeads[co],
    ws.restHeads[uo + 1] - ws.restHeads[co + 1],
    ws.restHeads[uo + 2] - ws.restHeads[co + 2]
  );
  _vS.applyQuaternion(worldQ[clavIdx]);
  _vS.x += posedH[co];
  _vS.y += posedH[co + 1];
  _vS.z += posedH[co + 2];

  _vE0.set(ws.restHeads[lo], ws.restHeads[lo + 1], ws.restHeads[lo + 2]);
  _vW0.set(ws.restHeads[ho], ws.restHeads[ho + 1], ws.restHeads[ho + 2]);

  _u0.set(
    ws.restHeads[lo] - ws.restHeads[uo],
    ws.restHeads[lo + 1] - ws.restHeads[uo + 1],
    ws.restHeads[lo + 2] - ws.restHeads[uo + 2]
  );
  const L1 = Math.max(0.05, _u0.length());
  _u0.divideScalar(L1);

  _f0.set(
    ws.restHeads[ho] - ws.restHeads[lo],
    ws.restHeads[ho + 1] - ws.restHeads[lo + 1],
    ws.restHeads[ho + 2] - ws.restHeads[lo + 2]
  );
  const L2 = Math.max(0.05, _f0.length());
  _f0.divideScalar(L2);

  _vDir1.copy(wristTargetWorld).sub(_vS);
  const rawDist = _vDir1.length();
  const minDist = Math.abs(L1 - L2) + 0.025;
  const maxDist = L1 + L2 - 0.012;
  const dist = clamp(rawDist, minDist, maxDist);
  if (rawDist > 1e-6) _vDir1.divideScalar(rawDist);
  else _vDir1.set(side * 0.4, -0.9, 0.1).normalize();

  _vW1.copy(_vS).addScaledVector(_vDir1, dist);

  // Proyectar vector pole perpendicular a S->W1 para elegir hacia dónde apunta el codo
  _vPole.copy(poleHintWorld).addScaledVector(_vDir1, -poleHintWorld.dot(_vDir1));
  if (_vPole.lengthSq() < 1e-6) {
    _vPole.set(side, 0, -0.35);
    _vPole.addScaledVector(_vDir1, -_vDir1.dot(_vPole));
  }
  _vPole.normalize();

  const cosAngle = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const sinAngle = Math.sqrt(Math.max(0, 1 - cosAngle * cosAngle));
  _vE1.copy(_vS)
    .addScaledVector(_vDir1, L1 * cosAngle)
    .addScaledVector(_vPole, L1 * sinAngle);

  _u1.copy(_vE1).sub(_vS).normalize();
  _f1.copy(_vW1).sub(_vE1).normalize();

  // Orientación de brazo superior: alinear _u0 -> _u1 y ajustar torsión para mantener plano anatómico del codo
  _qUpperWorld.setFromUnitVectors(_u0, _u1);

  // Normal del plano de flexión del codo antes vs después de la torsión
  _vDir2.copy(_f0).applyQuaternion(_qUpperWorld);
  _vPerp.crossVectors(_u1, _vDir2);
  _vPole.crossVectors(_u1, _f1);
  if (_vPerp.lengthSq() > 1e-5 && _vPole.lengthSq() > 1e-5) {
    _vPerp.normalize();
    _vPole.normalize();
    const twistDot = clamp(_vPerp.dot(_vPole), -1, 1);
    const twistCross = _vDir2.crossVectors(_vPerp, _vPole).dot(_u1);
    const twistAngle = Math.atan2(twistCross, twistDot) * 0.72;
    _qTemp.setFromAxisAngle(_u1, twistAngle);
    _qUpperWorld.premultiply(_qTemp);
  }

  _qParentInv.copy(worldQ[clavIdx]).invert();
  outQuats[upperIdx].copy(_qParentInv).multiply(_qUpperWorld);

  _fAfterUpper.copy(_f0).applyQuaternion(_qUpperWorld).normalize();
  _qTemp.setFromUnitVectors(_fAfterUpper, _f1);
  _qLowerWorld.copy(_qTemp).multiply(_qUpperWorld);

  _qParentInv.copy(_qUpperWorld).invert();
  outQuats[lowerIdx].copy(_qParentInv).multiply(_qLowerWorld);

  if (handLocalTilt) {
    _qHandAdjust.setFromEuler(handLocalTilt);
    outQuats[handIdx].copy(_qHandAdjust);
  } else {
    outQuats[handIdx].identity();
  }
}

/**
 * Calcula las rotaciones locales objetivo de los 23 huesos para una pose y cuerpo dados.
 */
export function computeTargetLocalQuats(
  rig: AnnyRigData,
  poseId: AnnyPoseId,
  ctx: BodyPoseContext,
  ws: PoseWorkspace,
  outQuats: THREE.Quaternion[]
): void {
  for (let b = 0; b < rig.boneCount; b++) {
    outQuats[b].identity();
  }
  if (poseId === 'base') return;

  const idx = new Map(rig.bones.map((b, i) => [b.name, i]));
  const get = (name: string) => idx.get(name) ?? -1;

  const setBone = (name: string, rx: number, ry: number, rz: number) => {
    const i = get(name);
    if (i >= 0) setQuatXYZ(outQuats[i], rx, ry, rz);
  };

  const shIdxL = get('upperarm_l');
  const shIdxR = get('upperarm_r');
  const pelvIdx = get('pelvis');
  const shY = shIdxL >= 0 ? ws.restHeads[shIdxL * 3 + 1] : ctx.heightM * 0.80;
  const pelvY = pelvIdx >= 0 ? ws.restHeads[pelvIdx * 3 + 1] : ctx.heightM * 0.53;
  const shX = shIdxL >= 0 ? Math.abs(ws.restHeads[shIdxL * 3]) : 0.19;
  const shZ = shIdxL >= 0 ? ws.restHeads[shIdxL * 3 + 2] : 0.015;
  const pelvZ = pelvIdx >= 0 ? ws.restHeads[pelvIdx * 3 + 2] : 0.005;

  if (poseId === 'relaxed') {
    // Postura natural erguida y cómoda: columna relajada, rodillas con mínima suavidad y brazos cerca del cuerpo
    setBone('spine_01', 0.02, 0, 0);
    setBone('spine_02', -0.02, 0, 0);
    setBone('spine_03', -0.02, 0, 0);
    setBone('neck_01', 0.02, 0, 0);
    setBone('head', -0.02, 0.02, 0);

    setBone('clavicle_l', 0, 0, -0.05);
    setBone('clavicle_r', 0, 0, 0.05);

    setBone('thigh_l', -0.02, -0.04, 0.01);
    setBone('calf_l', 0.04, 0, 0);
    setBone('foot_l', -0.02, 0, 0);
    setBone('thigh_r', -0.02, 0.04, -0.01);
    setBone('calf_r', 0.04, 0, 0);
    setBone('foot_r', -0.02, 0, 0);

    // Espacio lateral dinámico según cadera/muslo real para no penetrar en cuerpos con sobrepeso
    const wristX = Math.max(ctx.hipHalfWidthM + 0.068, ctx.chestHalfWidthM + 0.055, shX + 0.025);
    const wristY = pelvY - ctx.heightM * 0.035;
    const wristZ = shZ + 0.075;

    solveArm2BoneIK(
      rig,
      ws,
      outQuats,
      1,
      new THREE.Vector3(wristX, wristY, wristZ),
      new THREE.Vector3(0.7, 0.0, -0.7),
      new THREE.Euler(0.05, 0.08, -0.14)
    );
    solveArm2BoneIK(
      rig,
      ws,
      outQuats,
      -1,
      new THREE.Vector3(-wristX, wristY, wristZ),
      new THREE.Vector3(-0.7, 0.0, -0.7),
      new THREE.Euler(0.05, -0.08, 0.14)
    );
    return;
  }

  if (poseId === 'handsHips') {
    // Manos en la cadera/cintura con postura firme y despejada para ver prendas superiores y cintura
    setBone('pelvis', 0.01, -0.03, 0.025);
    setBone('spine_01', -0.02, 0.02, -0.015);
    setBone('spine_02', -0.03, 0.02, -0.01);
    setBone('spine_03', -0.02, 0, 0);
    setBone('neck_01', 0.03, -0.02, 0);
    setBone('head', -0.02, 0.04, 0);

    setBone('clavicle_l', 0, -0.04, -0.03);
    setBone('clavicle_r', 0, 0.04, 0.03);

    setBone('thigh_l', -0.04, -0.05, 0.02);
    setBone('calf_l', 0.06, 0, 0);
    setBone('foot_l', -0.02, 0, 0);
    setBone('thigh_r', 0.01, 0.04, -0.025);
    setBone('calf_r', 0.02, 0, 0);
    setBone('foot_r', -0.03, 0, 0);

    // Las muñecas se colocan justo por fuera de la cresta ilíaca / cintura según el volumen real del modelo
    const hipContactX = Math.max(ctx.hipHalfWidthM, ctx.waistHalfWidthM) + 0.026;
    const hipContactY = pelvY + ctx.heightM * 0.058;
    const hipContactZ = pelvZ + 0.028;

    solveArm2BoneIK(
      rig,
      ws,
      outQuats,
      1,
      new THREE.Vector3(hipContactX, hipContactY, hipContactZ),
      new THREE.Vector3(0.92, -0.08, -0.38),
      new THREE.Euler(0.18, 0.15, -0.35)
    );
    solveArm2BoneIK(
      rig,
      ws,
      outQuats,
      -1,
      new THREE.Vector3(-hipContactX, hipContactY, hipContactZ),
      new THREE.Vector3(-0.92, -0.08, -0.38),
      new THREE.Euler(0.18, -0.15, 0.35)
    );
  }
}

/**
 * Aplica Linear Blend Skinning (LBS) en CPU de restPos -> outPos y planta el punto más bajo en Y = 0.
 * Devuelve true si se aplicó deformación de pose (o false si está en reposo exacto).
 */
export function applyPoseSkinning(
  rig: AnnyRigData,
  restPos: Float32Array,
  outPos: Float32Array,
  ws: PoseWorkspace,
  localQuats: THREE.Quaternion[]
): boolean {
  let maxRot = 0;
  for (let b = 0; b < rig.boneCount; b++) {
    const q = localQuats[b];
    const rotAmt = 1 - Math.abs(q.w);
    if (rotAmt > maxRot) maxRot = rotAmt;
  }

  if (maxRot < 1e-6) {
    outPos.set(restPos);
    ws.headQuat.identity();
    return false;
  }

  const nBones = rig.boneCount;
  const worldQ = ws.worldQuats;
  const posedH = ws.posedHeads;

  for (let b = 0; b < nBones; b++) {
    const parent = rig.bones[b].parent;
    const bo = b * 3;
    if (parent < 0) {
      worldQ[b].copy(localQuats[b]);
      posedH[bo] = ws.restHeads[bo];
      posedH[bo + 1] = ws.restHeads[bo + 1];
      posedH[bo + 2] = ws.restHeads[bo + 2];
    } else {
      const po = parent * 3;
      worldQ[b].copy(worldQ[parent]).multiply(localQuats[b]);
      _vS.set(
        ws.restHeads[bo] - ws.restHeads[po],
        ws.restHeads[bo + 1] - ws.restHeads[po + 1],
        ws.restHeads[bo + 2] - ws.restHeads[po + 2]
      );
      _vS.applyQuaternion(worldQ[parent]);
      posedH[bo] = posedH[po] + _vS.x;
      posedH[bo + 1] = posedH[po + 1] + _vS.y;
      posedH[bo + 2] = posedH[po + 2] + _vS.z;
    }

    _mat4.makeRotationFromQuaternion(worldQ[b]);
    const e = _mat4.elements;
    // Column-major elements -> almacenar fila-mayor 3x3:
    const r00 = e[0], r01 = e[4], r02 = e[8];
    const r10 = e[1], r11 = e[5], r12 = e[9];
    const r20 = e[2], r21 = e[6], r22 = e[10];
    const mo = b * 9;
    ws.rotMats[mo] = r00; ws.rotMats[mo + 1] = r01; ws.rotMats[mo + 2] = r02;
    ws.rotMats[mo + 3] = r10; ws.rotMats[mo + 4] = r11; ws.rotMats[mo + 5] = r12;
    ws.rotMats[mo + 6] = r20; ws.rotMats[mo + 7] = r21; ws.rotMats[mo + 8] = r22;

    const hx = ws.restHeads[bo];
    const hy = ws.restHeads[bo + 1];
    const hz = ws.restHeads[bo + 2];
    ws.transVecs[bo] = posedH[bo] - (r00 * hx + r01 * hy + r02 * hz);
    ws.transVecs[bo + 1] = posedH[bo + 1] - (r10 * hx + r11 * hy + r12 * hz);
    ws.transVecs[bo + 2] = posedH[bo + 2] - (r20 * hx + r21 * hy + r22 * hz);
  }

  const headIdx = rig.bones.findIndex((b) => b.name === 'head');
  if (headIdx >= 0) {
    ws.headQuat.copy(worldQ[headIdx]);
  } else {
    ws.headQuat.identity();
  }

  const nVerts = Math.min(rig.vertexCount, restPos.length / 3);
  const sIdx = rig.skinIndices;
  const sWgt = rig.skinWeights;
  const rotM = ws.rotMats;
  const trV = ws.transVecs;

  let minY = Infinity;
  for (let v = 0; v < nVerts; v++) {
    const vo = v * 3;
    const ko = v * 4;
    const x = restPos[vo];
    const y = restPos[vo + 1];
    const z = restPos[vo + 2];

    let ox = 0;
    let oy = 0;
    let oz = 0;
    for (let k = 0; k < 4; k++) {
      const w = sWgt[ko + k];
      if (w <= 0) continue;
      const b = sIdx[ko + k];
      const mo = b * 9;
      const to = b * 3;
      ox += (rotM[mo] * x + rotM[mo + 1] * y + rotM[mo + 2] * z + trV[to]) * w;
      oy += (rotM[mo + 3] * x + rotM[mo + 4] * y + rotM[mo + 5] * z + trV[to + 1]) * w;
      oz += (rotM[mo + 6] * x + rotM[mo + 7] * y + rotM[mo + 8] * z + trV[to + 2]) * w;
    }

    outPos[vo] = ox;
    outPos[vo + 1] = oy;
    outPos[vo + 2] = oz;
    if (oy < minY) minY = oy;
  }

  // Mantener pies apoyados exactamente en Y = 0 en cualquier pose
  if (Number.isFinite(minY) && Math.abs(minY) > 1e-6) {
    for (let v = 0; v < nVerts; v++) {
      outPos[v * 3 + 1] -= minY;
    }
  }

  return true;
}
