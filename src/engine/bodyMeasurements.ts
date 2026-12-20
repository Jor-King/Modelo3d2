import type { AnnyMeasurementsCm, AnnyRigData, BodySlotId, BodySlotsData } from './types';

type Vec3 = [number, number, number];
type Vec2 = [number, number];

export interface SliceConvexHullResult {
  hullCm: number;
  widthCm: number;
  isClosed: boolean;
}

export interface BodySlicePlane {
  origin: Vec3;
  normal: Vec3;
  maxRadiusM: number;
}

export interface BodySlicePlanes {
  chest: BodySlicePlane;
  waist: BodySlicePlane;
  biceps: BodySlicePlane;
}

export function computeVertexNormalsFromBuffers(
  positions: Float32Array,
  indices: Uint32Array,
  outNormals?: Float32Array
): Float32Array {
  const normals = outNormals && outNormals.length === positions.length
    ? outNormals
    : new Float32Array(positions.length);
  normals.fill(0);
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
  return normals;
}

/**
 * Motor de antropometría en tiempo real sobre la malla 3D deformada.
 * Sigue ISO 8559-1 / ASTM D5219 e ISO 20685-1:
 *  - Corta la malla completa (independiente de los slots ocultos en pantalla).
 *  - Usa envolvente convexa 2D (Andrew's monotone chain) para simular una cinta
 *    métrica de sastre tensada (puenteando concavidades de columna/esternón/glúteo).
 *  - Verifica cobertura angular ≥ 300° (7/8 octantes) para descartar cortes abiertos.
 *  - Ancla las referencias anatómicas al esqueleto adaptado a la forma (y a las
 *    costuras topológicas entre slots como respaldo) para mantener precisión en
 *    ambos sexos y en todo rango de altura, peso y musculatura.
 */
export class LiveBodyMeasurer {
  private readonly allIndices: Uint32Array;
  private readonly slotTris: Map<BodySlotId, Int32Array> = new Map();
  private readonly slotLeftTris: Map<BodySlotId, Int32Array> = new Map();
  private readonly leftFootVerts: Int32Array;
  private readonly leftShoulderVerts: Int32Array;
  private readonly pelvisMidVerts: Int32Array;
  private readonly neckSet: Int32Array;
  private readonly chestSet: Int32Array;
  private readonly waistSet: Int32Array;
  private readonly hipSet: Int32Array;
  private readonly shoulderSet: Int32Array;
  private readonly shoulderOnlySet: Int32Array;
  private readonly thighLeftSet: Int32Array;
  private readonly calfLeftSet: Int32Array;
  private readonly upperArmLeftSet: Int32Array;
  private readonly forearmLeftSet: Int32Array;
  private readonly wristLeftSet: Int32Array;
  // Costuras topológicas entre slots como respaldo cuando no se pasan huesos del rig
  private readonly shoulderSeamVerts: Int32Array;
  private readonly elbowSeamVerts: Int32Array;
  private readonly wristSeamVerts: Int32Array;
  private readonly neckChestSeamVerts: Int32Array;
  private readonly neckHeadSeamVerts: Int32Array;

  constructor(basePos: Float32Array, allIndices: Uint32Array, bodySlots: BodySlotsData) {
    this.allIndices = allIndices;
    const { slots, triSlots, triSides, triangleCount } = bodySlots;

    for (const s of slots) {
      const all: number[] = [];
      const left: number[] = [];
      for (let t = 0; t < triangleCount; t++) {
        if (triSlots[t] === s.index) {
          all.push(t);
          if (triSides[t] === 1) left.push(t);
        }
      }
      this.slotTris.set(s.id, Int32Array.from(all));
      this.slotLeftTris.set(s.id, Int32Array.from(left));
    }

    const merge = (ids: BodySlotId[], leftOnly = false): Int32Array => {
      const list: number[] = [];
      for (const id of ids) {
        const arr = leftOnly ? this.slotLeftTris.get(id) : this.slotTris.get(id);
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) list.push(arr[i]);
      }
      return Int32Array.from(list);
    };

    this.neckSet = merge(['neck', 'head']);
    this.chestSet = merge(['chest', 'abdomen']);
    this.waistSet = merge(['abdomen', 'chest', 'pelvis']);
    this.hipSet = merge(['pelvis', 'abdomen', 'thigh']);
    this.shoulderSet = merge(['shoulder', 'chest', 'upperArm']);
    this.shoulderOnlySet = merge(['shoulder']);
    this.thighLeftSet = merge(['thigh', 'pelvis'], true);
    this.calfLeftSet = merge(['calf', 'ankle'], true);
    this.upperArmLeftSet = merge(['upperArm', 'forearm'], true);
    this.forearmLeftSet = merge(['forearm', 'wrist'], true);
    this.wristLeftSet = merge(['wrist', 'forearm', 'hand'], true);

    const uniqueVertsOf = (tris: Int32Array, filter?: (vi: number) => boolean): Int32Array => {
      const seen = new Set<number>();
      for (let i = 0; i < tris.length; i++) {
        const base = tris[i] * 3;
        for (let k = 0; k < 3; k++) {
          const vi = allIndices[base + k];
          if (!filter || filter(vi)) seen.add(vi);
        }
      }
      return Int32Array.from(seen);
    };

    const nVerts = basePos.length / 3;
    const vertMaskAll = new Int32Array(nVerts);
    const vertMaskLeft = new Int32Array(nVerts);
    for (let t = 0; t < triangleCount; t++) {
      const bit = 1 << triSlots[t];
      const isLeft = triSides[t] === 1;
      const base = t * 3;
      for (let k = 0; k < 3; k++) {
        const vi = allIndices[base + k];
        vertMaskAll[vi] |= bit;
        if (isLeft) vertMaskLeft[vi] |= bit;
      }
    }
    const bitOf = (id: BodySlotId): number => {
      const found = slots.find((s) => s.id === id);
      return found ? 1 << found.index : 0;
    };
    const seamVerts = (a: BodySlotId, b: BodySlotId, leftOnly: boolean): Int32Array => {
      const mask = bitOf(a) | bitOf(b);
      if (mask === 0) return new Int32Array(0);
      const src = leftOnly ? vertMaskLeft : vertMaskAll;
      const out: number[] = [];
      for (let vi = 0; vi < nVerts; vi++) {
        if ((src[vi] & mask) === mask) out.push(vi);
      }
      return Int32Array.from(out);
    };

    this.shoulderSeamVerts = seamVerts('shoulder', 'upperArm', true);
    this.elbowSeamVerts = seamVerts('upperArm', 'forearm', true);
    this.wristSeamVerts = seamVerts('wrist', 'hand', true);
    this.neckChestSeamVerts = seamVerts('neck', 'chest', false);
    this.neckHeadSeamVerts = seamVerts('neck', 'head', false);

    this.leftFootVerts = uniqueVertsOf(this.slotLeftTris.get('foot') ?? new Int32Array(0));
    this.leftShoulderVerts = uniqueVertsOf(this.slotLeftTris.get('shoulder') ?? new Int32Array(0));
    // Banda sagital central anterior/media para evitar el pliegue glúteo posterior o caras laterales del muslo
    this.pelvisMidVerts = uniqueVertsOf(
      this.slotTris.get('pelvis') ?? new Int32Array(0),
      (vi) => Math.abs(basePos[vi * 3]) < 0.022 && basePos[vi * 3 + 2] > -0.01
    );
  }

  private centroidOfVerts(pos: Float32Array, verts: Int32Array): Vec3 {
    let x = 0, y = 0, z = 0;
    const n = verts.length;
    if (n === 0) return [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const o = verts[i] * 3;
      x += pos[o];
      y += pos[o + 1];
      z += pos[o + 2];
    }
    return [x / n, y / n, z / n];
  }

  private yBoundsOfTris(pos: Float32Array, tris: Int32Array): [number, number] {
    let y0 = Infinity;
    let y1 = -Infinity;
    const idx = this.allIndices;
    for (let i = 0; i < tris.length; i++) {
      const base = tris[i] * 3;
      for (let k = 0; k < 3; k++) {
        const y = pos[idx[base + k] * 3 + 1];
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    return [y0, y1];
  }

  private sliceConvexHull(
    pos: Float32Array,
    tris: Int32Array,
    origin: Vec3,
    normal: Vec3,
    maxRadiusM?: number
  ): SliceConvexHullResult {
    return LiveBodyMeasurer.sliceConvexHullFromBuffers(
      pos,
      this.allIndices,
      tris,
      origin,
      normal,
      maxRadiusM
    );
  }

  static sliceConvexHullFromBuffers(
    pos: Float32Array,
    idx: Uint32Array,
    tris: Int32Array | Uint32Array | null,
    origin: Vec3,
    normal: Vec3,
    maxRadiusM?: number
  ): SliceConvexHullResult {
    const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
    const nx = normal[0] / nLen;
    const ny = normal[1] / nLen;
    const nz = normal[2] / nLen;

    const refX = Math.abs(ny) < 0.9 ? 0 : 1;
    const refY = Math.abs(ny) < 0.9 ? 1 : 0;
    let ux = refY * nz;
    let uy = -refX * nz;
    let uz = refX * ny - refY * nx;
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen; uy /= uLen; uz /= uLen;
    const vx = ny * uz - nz * uy;
    const vy = nz * ux - nx * uz;
    const vz = nx * uy - ny * ux;

    const pts: Vec2[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let sumU = 0;
    let sumV = 0;
    const maxR2 = maxRadiusM !== undefined ? maxRadiusM * maxRadiusM : Infinity;
    const triCount = tris ? tris.length : idx.length / 3;

    for (let i = 0; i < triCount; i++) {
      const t = (tris ? tris[i] : i) * 3;
      const i0 = idx[t] * 3;
      const i1 = idx[t + 1] * 3;
      const i2 = idx[t + 2] * 3;

      const d0 = (pos[i0] - origin[0]) * nx + (pos[i0 + 1] - origin[1]) * ny + (pos[i0 + 2] - origin[2]) * nz;
      const d1 = (pos[i1] - origin[0]) * nx + (pos[i1 + 1] - origin[1]) * ny + (pos[i1 + 2] - origin[2]) * nz;
      const d2 = (pos[i2] - origin[0]) * nx + (pos[i2 + 1] - origin[1]) * ny + (pos[i2 + 2] - origin[2]) * nz;
      const s0 = d0 >= 0;
      const s1 = d1 >= 0;
      const s2 = d2 >= 0;
      if (s0 === s1 && s1 === s2) continue;

      const ids = [i0, i1, i2];
      const ds = [d0, d1, d2];
      for (let e = 0; e < 3; e++) {
        const a = e;
        const b = (e + 1) % 3;
        if ((ds[a] < 0 && ds[b] >= 0) || (ds[b] < 0 && ds[a] >= 0)) {
          const f = ds[a] / (ds[a] - ds[b]);
          const px = pos[ids[a]] + (pos[ids[b]] - pos[ids[a]]) * f;
          const py = pos[ids[a] + 1] + (pos[ids[b] + 1] - pos[ids[a] + 1]) * f;
          const pz = pos[ids[a] + 2] + (pos[ids[b] + 2] - pos[ids[a] + 2]) * f;
          const rx = px - origin[0];
          const ry = py - origin[1];
          const rz = pz - origin[2];
          if (maxR2 < Infinity) {
            const r2 = rx * rx + ry * ry + rz * rz;
            if (r2 > maxR2) continue;
          }
          const u = rx * ux + ry * uy + rz * uz;
          const v = rx * vx + ry * vy + rz * vz;
          pts.push([u, v]);
          sumU += u;
          sumV += v;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
        }
      }
    }

    if (pts.length < 10) {
      return { hullCm: 0, widthCm: 0, isClosed: false };
    }

    const cu = sumU / pts.length;
    const cv = sumV / pts.length;
    let octMask = 0;
    for (let i = 0; i < pts.length; i++) {
      const ang = Math.atan2(pts[i][1] - cv, pts[i][0] - cu);
      const bin = Math.min(7, Math.max(0, Math.floor(((ang + Math.PI) / (2 * Math.PI)) * 8)));
      octMask |= 1 << bin;
    }
    let filledOcts = 0;
    for (let b = 0; b < 8; b++) {
      if ((octMask >> b) & 1) filledOcts++;
    }

    // Andrew's monotone chain 2D convex hull
    pts.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
    const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

    const lower: Vec2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i];
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
      lower.push(q);
    }
    const upper: Vec2[] = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const q = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
      upper.push(q);
    }
    lower.pop();
    upper.pop();
    const hull = lower.concat(upper);
    let perim = 0;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % hull.length];
      perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }

    return {
      hullCm: perim * 100,
      widthCm: (maxX - minX) * 100,
      isClosed: filledOcts >= 7,
    };
  }

  private measureMeshVolumeKg(pos: Float32Array): number {
    const idx = this.allIndices;
    let vol = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3;
      const b = idx[t + 1] * 3;
      const c = idx[t + 2] * 3;
      vol +=
        (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) +
          pos[a + 1] * (pos[b + 2] * pos[c] - pos[b] * pos[c + 2]) +
          pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) /
        6;
    }
    return Math.abs(vol) * 1000;
  }

  measure(pos: Float32Array, rigData?: AnnyRigData | null, restHeads?: Float32Array): AnnyMeasurementsCm {
    const nVerts = pos.length / 3;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const y = pos[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const H = maxY - minY;
    const heightCm = H * 100;
    const scaleH = Math.max(0.7, H / 1.75);

    const readBoneHead = (name: string): Vec3 | null => {
      if (!rigData || !restHeads) return null;
      const bIdx = rigData.bones.findIndex((b) => b.name === name);
      if (bIdx < 0) return null;
      const o = bIdx * 3;
      return [restHeads[o], restHeads[o + 1], restHeads[o + 2]];
    };

    const chestTris = this.slotTris.get('chest') ?? new Int32Array(0);
    const abdomenTris = this.slotTris.get('abdomen') ?? new Int32Array(0);
    const pelvisTris = this.slotTris.get('pelvis') ?? new Int32Array(0);
    const calfTris = this.slotLeftTris.get('calf') ?? new Int32Array(0);

    const [cY0, cY1] = this.yBoundsOfTris(pos, chestTris);
    const [aY0, aY1] = this.yBoundsOfTris(pos, abdomenTris);
    const [, pY1] = this.yBoundsOfTris(pos, pelvisTris);
    const [caY0, caY1] = this.yBoundsOfTris(pos, calfTris);

    // Entrepierna real (punto sagital central más bajo de la pelvis, sin pliegue glúteo posterior)
    let crotchY = Infinity;
    for (let i = 0; i < this.pelvisMidVerts.length; i++) {
      const y = pos[this.pelvisMidVerts[i] * 3 + 1];
      if (y < crotchY) crotchY = y;
    }
    if (!Number.isFinite(crotchY)) crotchY = minY + H * 0.45;

    // 1. Pecho / Busto (ISO 8559-1): máximo contorno convexo bajo la axila en el bloque pectoral
    let chestCm = 0;
    const chestLo = cY0 + 0.04 * scaleH;
    const chestHi = Math.min(cY1 - 0.10 * scaleH, chestLo + 0.16 * scaleH);
    for (let i = 0; i <= 7; i++) {
      const y = chestLo + (i / 7) * Math.max(0.04, chestHi - chestLo);
      const s = this.sliceConvexHull(pos, this.chestSet, [0, y, 0], [0, 1, 0], 0.30 * scaleH);
      if (s.isClosed && s.hullCm > chestCm) chestCm = s.hullCm;
    }

    // 2. Cintura natural (ISO 8559-1): mínimo contorno convexo entre cresta ilíaca y zona costal baja
    let waistCm = Infinity;
    let waistY = (aY0 + aY1) * 0.5;
    const waistLo = aY0 - 0.01 * scaleH;
    const waistHi = aY0 + Math.max(0.05, (aY1 - aY0) * 0.72);
    for (let i = 0; i <= 8; i++) {
      const y = waistLo + (i / 8) * Math.max(0.04, waistHi - waistLo);
      const s = this.sliceConvexHull(pos, this.waistSet, [0, y, 0], [0, 1, 0], 0.30 * scaleH);
      if (s.isClosed && s.hullCm < waistCm) {
        waistCm = s.hullCm;
        waistY = y;
      }
    }
    if (!Number.isFinite(waistCm)) waistCm = 0;

    // 3. Cadera / asiento (ISO 8559-1): máximo contorno convexo en la zona glútea
    let hipCm = 0;
    const hipLo = crotchY + 0.03 * scaleH;
    const hipHi = Math.max(hipLo + 0.05, pY1 + 0.01 * scaleH);
    for (let i = 0; i <= 8; i++) {
      const y = hipLo + (i / 8) * (hipHi - hipLo);
      const s = this.sliceConvexHull(pos, this.hipSet, [0, y, 0], [0, 1, 0], 0.32 * scaleH);
      if (s.isClosed && s.hullCm > hipCm) hipCm = s.hullCm;
    }

    // 4. Cuello (ISO 8559-1): mínimo contorno cerrado perpendicular al eje cervical real (neck_01 -> head)
    const nkBone = readBoneHead('neck_01');
    const hdBone = readBoneHead('head');
    let neckCm = Infinity;
    if (nkBone && hdBone) {
      const nkAxis: Vec3 = [hdBone[0] - nkBone[0], hdBone[1] - nkBone[1], hdBone[2] - nkBone[2]];
      for (const f of [0.24, 0.29, 0.34, 0.39]) {
        const o: Vec3 = [nkBone[0] + nkAxis[0] * f, nkBone[1] + nkAxis[1] * f, nkBone[2] + nkAxis[2] * f];
        const s = this.sliceConvexHull(pos, this.neckSet, o, nkAxis, 0.11 * scaleH);
        if (s.isClosed && s.hullCm > 24 && s.hullCm < neckCm) neckCm = s.hullCm;
      }
    } else {
      const nk0 = this.centroidOfVerts(pos, this.neckChestSeamVerts);
      const nk1 = this.centroidOfVerts(pos, this.neckHeadSeamVerts);
      const nkAxis: Vec3 = [nk1[0] - nk0[0], nk1[1] - nk0[1], nk1[2] - nk0[2]];
      for (const f of [0.42, 0.50, 0.58, 0.66]) {
        const o: Vec3 = [nk0[0] + nkAxis[0] * f, nk0[1] + nkAxis[1] * f, nk0[2] + nkAxis[2] * f];
        const s = this.sliceConvexHull(pos, this.neckSet, o, nkAxis, 0.11 * scaleH);
        if (s.isClosed && s.hullCm > 24 && s.hullCm < neckCm) neckCm = s.hullCm;
      }
    }
    if (!Number.isFinite(neckCm)) neckCm = 0;

    // 5. Hombros: bideltoide (máximo lateral sobre el deltoides) y biacromial (cresta acromial / costura)
    const shJ = readBoneHead('upperarm_l') ?? this.centroidOfVerts(pos, this.shoulderSeamVerts);
    const elJ = readBoneHead('lowerarm_l') ?? this.centroidOfVerts(pos, this.elbowSeamVerts);
    const wrJ = readBoneHead('hand_l') ?? this.centroidOfVerts(pos, this.wristSeamVerts);

    const bideltoidY = shJ[1] + 0.012 * scaleH;
    const shBideltoid = this.sliceConvexHull(pos, this.shoulderSet, [0, bideltoidY, 0], [0, 1, 0]);
    const shoulderWidthCm = shBideltoid.widthCm;

    let shoulderTopY = -Infinity;
    for (let i = 0; i < this.leftShoulderVerts.length; i++) {
      const vi = this.leftShoulderVerts[i] * 3;
      if (Math.abs(pos[vi] - shJ[0]) < 0.025 * scaleH && pos[vi + 1] > shoulderTopY) {
        shoulderTopY = pos[vi + 1];
      }
    }
    const biacromialY = Number.isFinite(shoulderTopY)
      ? shoulderTopY - 0.017 * scaleH
      : shJ[1] + 0.045 * scaleH;
    const shBiacromial = this.sliceConvexHull(pos, this.shoulderOnlySet, [0, biacromialY, 0], [0, 1, 0]);
    const biacromialCm = shBiacromial.widthCm;

    // 6. Brazo alto / bíceps (perpendicular al eje real hombro -> codo, zona media del húmero)
    const uaAxis: Vec3 = [elJ[0] - shJ[0], elJ[1] - shJ[1], elJ[2] - shJ[2]];
    let armCm = 0;
    for (const f of [0.50, 0.56, 0.62]) {
      const o: Vec3 = [shJ[0] + uaAxis[0] * f, shJ[1] + uaAxis[1] * f, shJ[2] + uaAxis[2] * f];
      const s = this.sliceConvexHull(pos, this.upperArmLeftSet, o, uaAxis, 0.11 * scaleH);
      if (s.isClosed && s.hullCm > armCm) armCm = s.hullCm;
    }

    // 7. Antebrazo (perpendicular al eje real codo -> muñeca, zona muscular bajo el pliegue del codo)
    const faAxis: Vec3 = [wrJ[0] - elJ[0], wrJ[1] - elJ[1], wrJ[2] - elJ[2]];
    let forearmCm = 0;
    for (const f of [0.25, 0.32, 0.38]) {
      const o: Vec3 = [elJ[0] + faAxis[0] * f, elJ[1] + faAxis[1] * f, elJ[2] + faAxis[2] * f];
      const s = this.sliceConvexHull(pos, this.forearmLeftSet, o, faAxis, 0.095 * scaleH);
      if (s.isClosed && s.hullCm > forearmCm) forearmCm = s.hullCm;
    }

    // 8. Muñeca (mínimo contorno cerrado en el pliegue distal sin invadir la palma)
    let wristCm = Infinity;
    for (const f of [0.92, 0.96, 1.0]) {
      const o: Vec3 = [elJ[0] + faAxis[0] * f, elJ[1] + faAxis[1] * f, elJ[2] + faAxis[2] * f];
      const s = this.sliceConvexHull(pos, this.wristLeftSet, o, faAxis, 0.075 * scaleH);
      if (s.isClosed && s.hullCm > 11 && s.hullCm < wristCm) wristCm = s.hullCm;
    }
    if (!Number.isFinite(wristCm)) wristCm = 0;

    // 9. Muslo (ISO 8559-1): máximo contorno horizontal justo bajo el pliegue glúteo
    let thighCm = 0;
    const thighHi = crotchY - 0.015 * scaleH;
    const thighLo = crotchY - 0.14 * scaleH;
    for (let i = 0; i <= 6; i++) {
      const y = thighLo + (i / 6) * (thighHi - thighLo);
      const s = this.sliceConvexHull(pos, this.thighLeftSet, [0, y, 0], [0, 1, 0], 0.30 * scaleH);
      if (s.isClosed && s.hullCm > thighCm) thighCm = s.hullCm;
    }

    // 10. Pantorrilla (ISO 8559-1): máximo contorno horizontal entre rodilla y tobillo
    let calfCm = 0;
    const calfLo = caY0 + 0.04 * scaleH;
    const calfHi = caY1 - 0.04 * scaleH;
    for (let i = 0; i <= 7; i++) {
      const y = calfLo + (i / 7) * Math.max(0.05, calfHi - calfLo);
      const s = this.sliceConvexHull(pos, this.calfLeftSet, [0, y, 0], [0, 1, 0], 0.28 * scaleH);
      if (s.isClosed && s.hullCm > calfCm) calfCm = s.hullCm;
    }

    // 11. Pie izquierdo (largo y ancho reales de la malla)
    let fZ0 = Infinity, fZ1 = -Infinity, fX0 = Infinity, fX1 = -Infinity;
    for (let i = 0; i < this.leftFootVerts.length; i++) {
      const o = this.leftFootVerts[i] * 3;
      const x = pos[o];
      const z = pos[o + 2];
      if (z < fZ0) fZ0 = z;
      if (z > fZ1) fZ1 = z;
      if (x < fX0) fX0 = x;
      if (x > fX1) fX1 = x;
    }

    const r1 = (v: number) => +(Number.isFinite(v) ? v : 0).toFixed(1);
    return {
      heightCm: r1(heightCm),
      chestCm: r1(chestCm),
      waistCm: r1(waistCm),
      hipCm: r1(hipCm),
      neckCm: r1(neckCm),
      shoulderWidthCm: r1(shoulderWidthCm),
      biacromialCm: r1(biacromialCm),
      armCm: r1(armCm),
      forearmCm: r1(forearmCm),
      wristCm: r1(wristCm),
      thighCm: r1(thighCm),
      calfCm: r1(calfCm),
      inseamCm: r1((crotchY - minY) * 100),
      outseamCm: r1((waistY - minY) * 100),
      footLengthCm: r1((fZ1 - fZ0) * 100),
      footWidthCm: r1((fX1 - fX0) * 100),
      estimatedWeightKg: r1(this.measureMeshVolumeKg(pos)),
    };
  }

  /**
   * Devuelve los planos anatómicos exactos (pecho, cintura, bíceps) donde se midió el cuerpo
   * en la pose base para poder reutilizar el mismo slicer sobre prendas generadas.
   */
  getBodySlicePlanes(pos: Float32Array, rigData?: AnnyRigData | null, restHeads?: Float32Array): BodySlicePlanes {
    const nVerts = pos.length / 3;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const y = pos[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const scaleH = Math.max(0.7, (maxY - minY) / 1.75);

    const readBoneHead = (name: string): Vec3 | null => {
      if (!rigData || !restHeads) return null;
      const bIdx = rigData.bones.findIndex((b) => b.name === name);
      if (bIdx < 0) return null;
      const o = bIdx * 3;
      return [restHeads[o], restHeads[o + 1], restHeads[o + 2]];
    };

    const chestTris = this.slotTris.get('chest') ?? new Int32Array(0);
    const abdomenTris = this.slotTris.get('abdomen') ?? new Int32Array(0);
    const [cY0, cY1] = this.yBoundsOfTris(pos, chestTris);
    const [aY0, aY1] = this.yBoundsOfTris(pos, abdomenTris);

    let chestCm = 0;
    let chestY = (cY0 + cY1) * 0.5;
    const chestLo = cY0 + 0.04 * scaleH;
    const chestHi = Math.min(cY1 - 0.10 * scaleH, chestLo + 0.16 * scaleH);
    for (let i = 0; i <= 7; i++) {
      const y = chestLo + (i / 7) * Math.max(0.04, chestHi - chestLo);
      const s = this.sliceConvexHull(pos, this.chestSet, [0, y, 0], [0, 1, 0], 0.30 * scaleH);
      if (s.isClosed && s.hullCm > chestCm) {
        chestCm = s.hullCm;
        chestY = y;
      }
    }

    let waistCm = Infinity;
    let waistY = (aY0 + aY1) * 0.5;
    const waistLo = aY0 - 0.01 * scaleH;
    const waistHi = aY0 + Math.max(0.05, (aY1 - aY0) * 0.72);
    for (let i = 0; i <= 8; i++) {
      const y = waistLo + (i / 8) * Math.max(0.04, waistHi - waistLo);
      const s = this.sliceConvexHull(pos, this.waistSet, [0, y, 0], [0, 1, 0], 0.30 * scaleH);
      if (s.isClosed && s.hullCm < waistCm) {
        waistCm = s.hullCm;
        waistY = y;
      }
    }

    const shJ = readBoneHead('upperarm_l') ?? this.centroidOfVerts(pos, this.shoulderSeamVerts);
    const elJ = readBoneHead('lowerarm_l') ?? this.centroidOfVerts(pos, this.elbowSeamVerts);
    const uaAxis: Vec3 = [elJ[0] - shJ[0], elJ[1] - shJ[1], elJ[2] - shJ[2]];
    let armCm = 0;
    let bestArmOrigin: Vec3 = [
      shJ[0] + uaAxis[0] * 0.56,
      shJ[1] + uaAxis[1] * 0.56,
      shJ[2] + uaAxis[2] * 0.56,
    ];
    for (const f of [0.50, 0.56, 0.62]) {
      const o: Vec3 = [shJ[0] + uaAxis[0] * f, shJ[1] + uaAxis[1] * f, shJ[2] + uaAxis[2] * f];
      const s = this.sliceConvexHull(pos, this.upperArmLeftSet, o, uaAxis, 0.11 * scaleH);
      if (s.isClosed && s.hullCm > armCm) {
        armCm = s.hullCm;
        bestArmOrigin = o;
      }
    }

    return {
      chest: { origin: [0, chestY, 0], normal: [0, 1, 0], maxRadiusM: 0.42 * scaleH },
      waist: { origin: [0, waistY, 0], normal: [0, 1, 0], maxRadiusM: 0.42 * scaleH },
      biceps: { origin: bestArmOrigin, normal: uaAxis, maxRadiusM: 0.20 * scaleH },
    };
  }
}
