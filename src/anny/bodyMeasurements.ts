import type { AnnyMeasurementsCm, BodySlotId, BodySlotsData } from './types';

type Vec3 = [number, number, number];
type Vec2 = [number, number];

/**
 * Motor de antropometría en tiempo real sobre la malla 3D deformada.
 * Sigue ISO 8559-1 / ASTM D5219 e ISO 20685-1:
 *  - Corta la malla completa (independiente de los slots ocultos en pantalla).
 *  - Usa envolvente convexa 2D (Andrew's monotone chain) para simular una cinta
 *    métrica de sastre tensada (puenteando concavidades de columna/esternón/glúteo).
 *  - Verifica cobertura angular ≥ 300° (7/8 octantes) para descartar cortes abiertos.
 *  - Pre-indexa los triángulos por slot para ejecutarse en pocos milisegundos.
 */
export class LiveBodyMeasurer {
  private readonly allIndices: Uint32Array;
  private readonly slotTris: Map<BodySlotId, Int32Array> = new Map();
  private readonly slotLeftTris: Map<BodySlotId, Int32Array> = new Map();
  private readonly leftFootVerts: Int32Array;
  private readonly pelvisMidVerts: Int32Array;
  private readonly neckSet: Int32Array;
  private readonly chestSet: Int32Array;
  private readonly waistSet: Int32Array;
  private readonly hipSet: Int32Array;
  private readonly shoulderSet: Int32Array;
  private readonly thighLeftSet: Int32Array;
  private readonly calfLeftSet: Int32Array;
  private readonly upperArmLeftSet: Int32Array;
  private readonly forearmLeftSet: Int32Array;
  private readonly wristLeftSet: Int32Array;
  // Puntos de articulación en reposo (proporciones normalizadas a la malla media 1.75 m)
  private readonly elbowAnchorVerts: Int32Array;
  private readonly wristAnchorVerts: Int32Array;
  private readonly shoulderAnchorVerts: Int32Array;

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

    this.neckSet = merge(['neck', 'head', 'chest']);
    this.chestSet = merge(['chest', 'abdomen']);
    this.waistSet = merge(['abdomen', 'chest', 'pelvis']);
    this.hipSet = merge(['pelvis', 'abdomen', 'thigh']);
    this.shoulderSet = merge(['shoulder', 'chest', 'upperArm']);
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

    let baseMinY = Infinity;
    let baseMaxY = -Infinity;
    for (let i = 0; i < basePos.length; i += 3) {
      const y = basePos[i + 1];
      if (y < baseMinY) baseMinY = y;
      if (y > baseMaxY) baseMaxY = y;
    }
    const baseH = Math.max(0.5, baseMaxY - baseMinY);

    // Anclar vértices cercanos a los centros reales de articulación del brazo izquierdo (Anny)
    // para que el eje del húmero y antebrazo siga exactamente el hueso en cualquier altura/peso/músculo.
    const findNearestVerts = (target: Vec3, k = 12): Int32Array => {
      const dists: Array<{ vi: number; d2: number }> = [];
      const nVerts = basePos.length / 3;
      for (let vi = 0; vi < nVerts; vi++) {
        const x = basePos[vi * 3];
        if (x < 0.05) continue;
        const y = basePos[vi * 3 + 1] - baseMinY;
        const z = basePos[vi * 3 + 2];
        const dx = x - target[0];
        const dy = y - target[1];
        const dz = z - target[2];
        dists.push({ vi, d2: dx * dx + dy * dy + dz * dz });
      }
      dists.sort((a, b) => a.d2 - b.d2);
      return Int32Array.from(dists.slice(0, k).map((e) => e.vi));
    };

    const s = baseH / 1.7519;
    this.shoulderAnchorVerts = findNearestVerts([0.1764 * s, 1.4106 * s, 0.0154 * s], 16);
    this.elbowAnchorVerts = findNearestVerts([0.3291 * s, 1.2263 * s, 0.0139 * s], 16);
    this.wristAnchorVerts = findNearestVerts([0.4534 * s, 1.1168 * s, 0.1847 * s], 16);

    this.leftFootVerts = uniqueVertsOf(this.slotLeftTris.get('foot') ?? new Int32Array(0));
    this.pelvisMidVerts = uniqueVertsOf(
      this.slotTris.get('pelvis') ?? new Int32Array(0),
      (vi) => Math.abs(basePos[vi * 3]) < 0.032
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
  ): { hullCm: number; widthCm: number; isClosed: boolean } {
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

    const idx = this.allIndices;
    const pts: Vec2[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let sumU = 0;
    let sumV = 0;
    const maxR2 = maxRadiusM !== undefined ? maxRadiusM * maxRadiusM : Infinity;

    for (let i = 0; i < tris.length; i++) {
      const t = tris[i] * 3;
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

  measure(pos: Float32Array): AnnyMeasurementsCm {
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

    const chestTris = this.slotTris.get('chest') ?? new Int32Array(0);
    const abdomenTris = this.slotTris.get('abdomen') ?? new Int32Array(0);
    const pelvisTris = this.slotTris.get('pelvis') ?? new Int32Array(0);
    const calfTris = this.slotLeftTris.get('calf') ?? new Int32Array(0);

    const [cY0, cY1] = this.yBoundsOfTris(pos, chestTris);
    const [aY0, aY1] = this.yBoundsOfTris(pos, abdomenTris);
    const [, pY1] = this.yBoundsOfTris(pos, pelvisTris);
    const [caY0, caY1] = this.yBoundsOfTris(pos, calfTris);

    // Entrepierna real (vértice central más bajo de la pelvis)
    let crotchY = Infinity;
    for (let i = 0; i < this.pelvisMidVerts.length; i++) {
      const y = pos[this.pelvisMidVerts[i] * 3 + 1];
      if (y < crotchY) crotchY = y;
    }
    if (!Number.isFinite(crotchY)) crotchY = minY + H * 0.45;

    // 1. Pecho (ISO 8559-1): máximo contorno convexo bajo la axila en el bloque pectoral
    let chestCm = 0;
    const chestLo = cY0 + 0.04 * scaleH;
    const chestHi = Math.min(cY1 - 0.10 * scaleH, chestLo + 0.16 * scaleH);
    for (let i = 0; i <= 7; i++) {
      const y = chestLo + (i / 7) * Math.max(0.04, chestHi - chestLo);
      const s = this.sliceConvexHull(pos, this.chestSet, [0, y, 0], [0, 1, 0], 0.30 * scaleH);
      if (s.isClosed && s.hullCm > chestCm) chestCm = s.hullCm;
    }

    // 2. Cintura natural (ISO 8559-1): mínimo contorno convexo entre costillas inferiores y pelvis
    let waistCm = Infinity;
    let waistY = (aY0 + aY1) * 0.5;
    const waistLo = aY0 - 0.02 * scaleH;
    const waistHi = aY1 + 0.03 * scaleH;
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

    // 4. Cuello (talla de camisa): mínimo contorno cerrado perpendicular a la inclinación cervical anterior (+Z)
    let neckCm = Infinity;
    const neckLo = minY + H * (1.50 / 1.75);
    const neckHi = minY + H * (1.56 / 1.75);
    for (let i = 0; i <= 6; i++) {
      const y = neckLo + (i / 6) * (neckHi - neckLo);
      const s = this.sliceConvexHull(pos, this.neckSet, [0, y, 0.015 * scaleH], [0, 0.96, 0.28], 0.13 * scaleH);
      if (s.isClosed && s.hullCm > 25 && s.hullCm < neckCm) {
        neckCm = s.hullCm;
      }
    }
    if (!Number.isFinite(neckCm)) neckCm = 0;

    // 5. Hombros: bideltoide (máximo carne a carne en línea deltoide) y biacromial (cresta acromial)
    const bideltoidY = minY + H * (1.405 / 1.75);
    const biacromialY = minY + H * (1.450 / 1.75);
    const shBideltoid = this.sliceConvexHull(pos, this.shoulderSet, [0, bideltoidY, 0], [0, 1, 0]);
    const shBiacromial = this.sliceConvexHull(pos, this.shoulderSet, [0, biacromialY, 0], [0, 1, 0]);
    const shoulderWidthCm = shBideltoid.widthCm;
    const biacromialCm = shBiacromial.widthCm;

    // 6. Brazo alto / bíceps (perpendicular al eje real hombro -> codo, zona cilíndrica media despejada de axila y codo)
    const shJ = this.centroidOfVerts(pos, this.shoulderAnchorVerts);
    const elJ = this.centroidOfVerts(pos, this.elbowAnchorVerts);
    const wrJ = this.centroidOfVerts(pos, this.wristAnchorVerts);
    const uaAxis: Vec3 = [elJ[0] - shJ[0], elJ[1] - shJ[1], elJ[2] - shJ[2]];
    let armCm = 0;
    for (const f of [0.64, 0.70, 0.76]) {
      const o: Vec3 = [shJ[0] + uaAxis[0] * f, shJ[1] + uaAxis[1] * f, shJ[2] + uaAxis[2] * f];
      const s = this.sliceConvexHull(pos, this.upperArmLeftSet, o, uaAxis, 0.105 * scaleH);
      if (s.isClosed && s.hullCm > armCm) armCm = s.hullCm;
    }

    // 7. Antebrazo (perpendicular al eje real codo -> muñeca, zona muscular bajo el pliegue del codo)
    const faAxis: Vec3 = [wrJ[0] - elJ[0], wrJ[1] - elJ[1], wrJ[2] - elJ[2]];
    let forearmCm = 0;
    for (const f of [0.30, 0.38, 0.46]) {
      const o: Vec3 = [elJ[0] + faAxis[0] * f, elJ[1] + faAxis[1] * f, elJ[2] + faAxis[2] * f];
      const s = this.sliceConvexHull(pos, this.forearmLeftSet, o, faAxis, 0.095 * scaleH);
      if (s.isClosed && s.hullCm > forearmCm) forearmCm = s.hullCm;
    }

    // 8. Muñeca (mínimo contorno cerrado perpendicular al extremo distal del antebrazo)
    let wristCm = Infinity;
    for (const f of [0.90, 0.98, 1.05, 1.12]) {
      const o: Vec3 = [elJ[0] + faAxis[0] * f, elJ[1] + faAxis[1] * f, elJ[2] + faAxis[2] * f];
      const s = this.sliceConvexHull(pos, this.wristLeftSet, o, faAxis, 0.09 * scaleH);
      if (s.isClosed && s.hullCm > 12 && s.hullCm < wristCm) wristCm = s.hullCm;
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
}
