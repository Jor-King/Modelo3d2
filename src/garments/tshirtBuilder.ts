import {
  computeVertexNormalsFromBuffers,
  LiveBodyMeasurer,
} from '../engine/bodyMeasurements';
import type {
  BodyGarmentContext,
  BodySlotId,
  EvaluatedLoopAnchor,
  Vec3Tuple,
} from '../engine/types';
import {
  CAMISETA_CONTRACT,
  classifyCircumference,
  clampClearanceCm,
  computeRadialClearanceCm,
  evaluateTShirtSize,
  FIT_THRESHOLDS,
  MIN_RADIAL_CLEARANCE_CM,
  recommendTShirtSize,
} from './fitEvaluator';
import type {
  FitHeatCategory,
  FitThresholdsConfig,
  GarmentContract,
  GarmentSizeId,
  LengthFitClass,
  TShirtBuildResult,
} from './types';

const CANDIDATE_SLOTS = new Set<BodySlotId>([
  'neck',
  'chest',
  'abdomen',
  'pelvis',
  'shoulder',
  'upperArm',
  'forearm',
]);

const HEAT_RGB: Record<FitHeatCategory, [number, number, number]> = {
  red: [0.88, 0.16, 0.16],
  orange: [0.92, 0.46, 0.1],
  green: [0.14, 0.72, 0.36],
  blue: [0.18, 0.46, 0.9],
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (Math.abs(edge1 - edge0) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function vecLen(a: Vec3Tuple, b: Vec3Tuple): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

function normalizeVec(v: Vec3Tuple): Vec3Tuple {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function loopNewellNormal(loop: EvaluatedLoopAnchor): Vec3Tuple {
  const pts = loop.points;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return [0, 1, 0];
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  return [nx / len, ny / len, nz / len];
}

interface ClipVertex {
  id: number;
  origVert: number; // >= 0 si coincide con vértice original del cuerpo
  v0: number;
  v1: number;
  v2: number;
  w0: number;
  w1: number;
  w2: number;
  rx: number;
  ry: number;
  rz: number;
  slotId: BodySlotId;
  side: number; // 0 = centro, 1 = izq, 2 = der
}

interface ClipTri {
  verts: [number, number, number];
  slotId: BodySlotId;
  side: number;
}

function evalRestTriBarycentric(
  restPos: Float32Array,
  v0: number,
  v1: number,
  v2: number,
  w0: number,
  w1: number,
  w2: number
): Vec3Tuple {
  const o0 = v0 * 3;
  const o1 = v1 * 3;
  const o2 = v2 * 3;
  return [
    restPos[o0] * w0 + restPos[o1] * w1 + restPos[o2] * w2,
    restPos[o0 + 1] * w0 + restPos[o1 + 1] * w1 + restPos[o2 + 1] * w2,
    restPos[o0 + 2] * w0 + restPos[o1 + 2] * w1 + restPos[o2 + 2] * w2,
  ];
}

function clipTrianglesByPlane(
  vertices: ClipVertex[],
  tris: ClipTri[],
  restPos: Float32Array,
  planeId: string,
  signedDistFn: (v: ClipVertex) => number,
  shouldClipTri?: (tri: ClipTri) => boolean
): ClipTri[] {
  const splitCache = new Map<string, number>();
  const out: ClipTri[] = [];

  const getOrCreateSplit = (a: ClipVertex, b: ClipVertex, da: number, db: number, slotId: BodySlotId, side: number): number => {
    const f = clamp(da / (da - db), 0, 1);
    const key =
      a.origVert >= 0 && b.origVert >= 0
        ? `E:${planeId}:${Math.min(a.origVert, b.origVert)}_${Math.max(a.origVert, b.origVert)}`
        : `S:${planeId}:${Math.min(a.id, b.id)}_${Math.max(a.id, b.id)}`;
    const existing = splitCache.get(key);
    if (existing !== undefined) return existing;

    // Si ambos vértices tienen peso baricéntrico limpio o son originales, construimos combinación exacta.
    let v0 = a.v0;
    let v1 = a.v1;
    let v2 = a.v2;
    let w0 = 0;
    let w1 = 0;
    let w2 = 0;

    if (a.origVert >= 0 && b.origVert >= 0) {
      v0 = a.origVert;
      v1 = b.origVert;
      v2 = a.origVert;
      w0 = 1 - f;
      w1 = f;
      w2 = 0;
    } else if (a.v0 === b.v0 && a.v1 === b.v1 && a.v2 === b.v2) {
      w0 = a.w0 * (1 - f) + b.w0 * f;
      w1 = a.w1 * (1 - f) + b.w1 * f;
      w2 = a.w2 * (1 - f) + b.w2 * f;
    } else {
      // Mapeo por lista de soportes (máximo 3 no nulos en arista lineal)
      const weights = new Map<number, number>();
      const addSupport = (vi: number, wi: number) => {
        if (wi <= 1e-7) return;
        weights.set(vi, (weights.get(vi) ?? 0) + wi);
      };
      addSupport(a.v0, a.w0 * (1 - f));
      addSupport(a.v1, a.w1 * (1 - f));
      addSupport(a.v2, a.w2 * (1 - f));
      addSupport(b.v0, b.w0 * f);
      addSupport(b.v1, b.w1 * f);
      addSupport(b.v2, b.w2 * f);
      const sorted = Array.from(weights.entries())
        .sort((p, q) => q[1] - p[1])
        .slice(0, 3);
      const total = sorted.reduce((acc, s) => acc + s[1], 0) || 1;
      v0 = sorted[0]?.[0] ?? a.v0;
      v1 = sorted[1]?.[0] ?? v0;
      v2 = sorted[2]?.[0] ?? v0;
      w0 = (sorted[0]?.[1] ?? 1) / total;
      w1 = (sorted[1]?.[1] ?? 0) / total;
      w2 = (sorted[2]?.[1] ?? 0) / total;
    }

    const [rx, ry, rz] = evalRestTriBarycentric(restPos, v0, v1, v2, w0, w1, w2);
    const id = vertices.length;
    vertices.push({
      id,
      origVert: -1,
      v0,
      v1,
      v2,
      w0,
      w1,
      w2,
      rx,
      ry,
      rz,
      slotId,
      side,
    });
    splitCache.set(key, id);
    return id;
  };

  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    if (shouldClipTri && !shouldClipTri(tri)) {
      out.push(tri);
      continue;
    }

    const va = vertices[tri.verts[0]];
    const vb = vertices[tri.verts[1]];
    const vc = vertices[tri.verts[2]];
    const da = signedDistFn(va);
    const db = signedDistFn(vb);
    const dc = signedDistFn(vc);
    const eps = 1e-6;
    const ka = da >= -eps;
    const kb = db >= -eps;
    const kc = dc >= -eps;
    const keepCount = (ka ? 1 : 0) + (kb ? 1 : 0) + (kc ? 1 : 0);

    if (keepCount === 0) continue;
    if (keepCount === 3) {
      out.push(tri);
      continue;
    }

    const pts = [va, vb, vc];
    const dists = [da, db, dc];
    const keeps = [ka, kb, kc];

    if (keepCount === 1) {
      const kIdx = keeps[0] ? 0 : keeps[1] ? 1 : 2;
      const n1 = (kIdx + 1) % 3;
      const n2 = (kIdx + 2) % 3;
      const s1 = getOrCreateSplit(pts[kIdx], pts[n1], dists[kIdx], dists[n1], tri.slotId, tri.side);
      const s2 = getOrCreateSplit(pts[kIdx], pts[n2], dists[kIdx], dists[n2], tri.slotId, tri.side);
      if (pts[kIdx].id !== s1 && s1 !== s2 && s2 !== pts[kIdx].id) {
        out.push({ verts: [pts[kIdx].id, s1, s2], slotId: tri.slotId, side: tri.side });
      }
    } else {
      // keepCount === 2: dividir en 2 triángulos preservando el orden de vértices
      const dIdx = !keeps[0] ? 0 : !keeps[1] ? 1 : 2;
      const k1 = (dIdx + 1) % 3;
      const k2 = (dIdx + 2) % 3;
      const s1 = getOrCreateSplit(pts[k1], pts[dIdx], dists[k1], dists[dIdx], tri.slotId, tri.side);
      const s2 = getOrCreateSplit(pts[k2], pts[dIdx], dists[k2], dists[dIdx], tri.slotId, tri.side);
      if (pts[k1].id !== pts[k2].id && pts[k2].id !== s1) {
        out.push({ verts: [pts[k1].id, pts[k2].id, s1], slotId: tri.slotId, side: tri.side });
      }
      if (s1 !== pts[k2].id && pts[k2].id !== s2 && s2 !== s1) {
        out.push({ verts: [s1, pts[k2].id, s2], slotId: tri.slotId, side: tri.side });
      }
    }
  }

  return out;
}

function compactShellMesh(
  vertices: ClipVertex[],
  tris: ClipTri[]
): { vertices: ClipVertex[]; tris: ClipTri[] } {
  const remap = new Int32Array(vertices.length).fill(-1);
  const compactVerts: ClipVertex[] = [];
  const compactTris: ClipTri[] = [];

  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    const [a, b, c] = t.verts;
    if (a === b || b === c || c === a) continue;
    const mapped: [number, number, number] = [0, 0, 0];
    const src = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const oldId = src[k];
      let newId = remap[oldId];
      if (newId < 0) {
        newId = compactVerts.length;
        remap[oldId] = newId;
        compactVerts.push({ ...vertices[oldId], id: newId });
      }
      mapped[k] = newId;
    }
    compactTris.push({ verts: mapped, slotId: t.slotId, side: t.side });
  }

  return { vertices: compactVerts, tris: compactTris };
}

interface ShellTopology {
  neighbors: number[][];
  isBoundary: Uint8Array;
}

function buildShellTopology(tris: ClipTri[], vertexCount: number): ShellTopology {
  const edgeCounts = new Map<string, { a: number; b: number; count: number }>();
  const neighbors: number[][] = Array.from({ length: vertexCount }, () => []);
  const neighborSet: Array<Set<number>> = Array.from({ length: vertexCount }, () => new Set<number>());

  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i].verts;
    const pairs: Array<[number, number]> = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (const [u, v] of pairs) {
      if (!neighborSet[u].has(v)) {
        neighborSet[u].add(v);
        neighbors[u].push(v);
      }
      if (!neighborSet[v].has(u)) {
        neighborSet[v].add(u);
        neighbors[v].push(u);
      }
      const lo = Math.min(u, v);
      const hi = Math.max(u, v);
      const key = `${lo}_${hi}`;
      const rec = edgeCounts.get(key);
      if (rec) rec.count++;
      else edgeCounts.set(key, { a: lo, b: hi, count: 1 });
    }
  }

  const isBoundary = new Uint8Array(vertexCount);
  for (const edge of edgeCounts.values()) {
    if (edge.count === 1) {
      isBoundary[edge.a] = 1;
      isBoundary[edge.b] = 1;
    }
  }
  return { neighbors, isBoundary };
}

function smoothUnitNormals(
  normals: Float32Array,
  topo: ShellTopology,
  vertexCount: number,
  iterations = 5
): void {
  const scratch = new Float32Array(normals.length);
  for (let it = 0; it < iterations; it++) {
    scratch.set(normals);
    for (let v = 0; v < vertexCount; v++) {
      const nbs = topo.neighbors[v];
      if (nbs.length === 0) continue;
      const vo = v * 3;
      let sx = scratch[vo] * 1.5;
      let sy = scratch[vo + 1] * 1.5;
      let sz = scratch[vo + 2] * 1.5;
      for (let k = 0; k < nbs.length; k++) {
        const no = nbs[k] * 3;
        sx += scratch[no];
        sy += scratch[no + 1];
        sz += scratch[no + 2];
      }
      const len = Math.hypot(sx, sy, sz) || 1;
      normals[vo] = sx / len;
      normals[vo + 1] = sy / len;
      normals[vo + 2] = sz / len;
    }
  }
}

function applyTaubinSmoothing(
  pos: Float32Array,
  topo: ShellTopology,
  vertexCount: number,
  iterations = 3
): void {
  const { neighbors, isBoundary } = topo;

  const scratch = new Float32Array(pos.length);
  const laplacianPass = (factor: number) => {
    scratch.set(pos);
    for (let v = 0; v < vertexCount; v++) {
      if (isBoundary[v]) continue;
      const nbs = neighbors[v];
      if (nbs.length === 0) continue;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = 0; k < nbs.length; k++) {
        const no = nbs[k] * 3;
        sx += scratch[no];
        sy += scratch[no + 1];
        sz += scratch[no + 2];
      }
      const inv = 1 / nbs.length;
      const vo = v * 3;
      pos[vo] = scratch[vo] + factor * (sx * inv - scratch[vo]);
      pos[vo + 1] = scratch[vo + 1] + factor * (sy * inv - scratch[vo + 1]);
      pos[vo + 2] = scratch[vo + 2] + factor * (sz * inv - scratch[vo + 2]);
    }
  };

  const lambda = 0.5;
  const mu = -0.53;
  for (let it = 0; it < iterations; it++) {
    laplacianPass(lambda);
    laplacianPass(mu);
  }
}

function untangleInvertedTriangles(
  garmentPos: Float32Array,
  bodyRefPos: Float32Array,
  bodyRefNorm: Float32Array,
  tris: ClipTri[],
  topo: ShellTopology,
  minDM: number,
  maxPasses = 120
): void {
  const vCount = garmentPos.length / 3;
  const flagged = new Uint8Array(vCount);
  const dilated = new Uint8Array(vCount);
  const scratch = new Float32Array(garmentPos.length);

  for (let pass = 0; pass < maxPasses; pass++) {
    flagged.fill(0);
    let invCount = 0;

    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t].verts;
      const ia = a * 3;
      const ib = b * 3;
      const ic = c * 3;
      const ex1 = garmentPos[ib] - garmentPos[ia];
      const ey1 = garmentPos[ib + 1] - garmentPos[ia + 1];
      const ez1 = garmentPos[ib + 2] - garmentPos[ia + 2];
      const ex2 = garmentPos[ic] - garmentPos[ia];
      const ey2 = garmentPos[ic + 1] - garmentPos[ia + 1];
      const ez2 = garmentPos[ic + 2] - garmentPos[ia + 2];
      const fnx = ey1 * ez2 - ez1 * ey2;
      const fny = ez1 * ex2 - ex1 * ez2;
      const fnz = ex1 * ey2 - ey1 * ex2;
      const bnx = bodyRefNorm[ia] + bodyRefNorm[ib] + bodyRefNorm[ic];
      const bny = bodyRefNorm[ia + 1] + bodyRefNorm[ib + 1] + bodyRefNorm[ic + 1];
      const bnz = bodyRefNorm[ia + 2] + bodyRefNorm[ib + 2] + bodyRefNorm[ic + 2];
      if (fnx * bnx + fny * bny + fnz * bnz <= 0) {
        invCount++;
        flagged[a] = 1;
        flagged[b] = 1;
        flagged[c] = 1;
      }
    }

    if (invCount === 0) break;

    dilated.set(flagged);
    for (let ring = 0; ring < 2; ring++) {
      const srcFlags = ring === 0 ? flagged : new Uint8Array(dilated);
      for (let v = 0; v < vCount; v++) {
        if (!srcFlags[v]) continue;
        const nbs = topo.neighbors[v];
        for (let k = 0; k < nbs.length; k++) dilated[nbs[k]] = 1;
      }
    }

    scratch.set(garmentPos);
    for (let v = 0; v < vCount; v++) {
      if (!dilated[v]) continue;
      const nbs = topo.neighbors[v];
      if (nbs.length === 0) continue;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let weightSum = 0;
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        const w = flagged[nb] ? 0.5 : 1.0;
        const no = nb * 3;
        sx += scratch[no] * w;
        sy += scratch[no + 1] * w;
        sz += scratch[no + 2] * w;
        weightSum += w;
      }
      if (weightSum <= 0) continue;
      const vo = v * 3;
      const baseAlpha = flagged[v] ? 0.88 : 0.5;
      const alpha = topo.isBoundary[v] ? baseAlpha * 0.75 : baseAlpha;
      let px = scratch[vo] + alpha * (sx / weightSum - scratch[vo]);
      let py = scratch[vo + 1] + alpha * (sy / weightSum - scratch[vo + 1]);
      let pz = scratch[vo + 2] + alpha * (sz / weightSum - scratch[vo + 2]);

      const nx = bodyRefNorm[vo];
      const ny = bodyRefNorm[vo + 1];
      const nz = bodyRefNorm[vo + 2];
      const dSigned =
        (px - bodyRefPos[vo]) * nx +
        (py - bodyRefPos[vo + 1]) * ny +
        (pz - bodyRefPos[vo + 2]) * nz;
      if (dSigned < minDM) {
        const corr = minDM - dSigned;
        px += nx * corr;
        py += ny * corr;
        pz += nz * corr;
      }
      garmentPos[vo] = px;
      garmentPos[vo + 1] = py;
      garmentPos[vo + 2] = pz;
    }
  }
}

export function buildTShirtShell(
  ctx: BodyGarmentContext,
  sizeId: GarmentSizeId,
  fitMapEnabled: boolean,
  garment: GarmentContract = CAMISETA_CONTRACT,
  thresholds: FitThresholdsConfig = FIT_THRESHOLDS
): TShirtBuildResult {
  const tStart = performance.now();
  const spec = garment.tallas[sizeId];
  const { measurements, restPos, posedPos, posedNormals, allIndices, bodySlots, restAnchors, posedAnchors } = ctx;

  // 1. Anclajes en pose base para recorte exacto de patrón
  const neckLoop = restAnchors.loops.neck_loop;
  const shLeftLine = restAnchors.lines.shoulder_left_line;
  const shRightLine = restAnchors.lines.shoulder_right_line;
  const crotchPt = restAnchors.points.crotch;
  const acromionL = restAnchors.points.acromion_left.position;
  const acromionR = restAnchors.points.acromion_right.position;
  const elbowL = restAnchors.points.elbow_left.position;
  const elbowR = restAnchors.points.elbow_right.position;
  const wristL = restAnchors.points.wrist_left.position;
  const wristR = restAnchors.points.wrist_right.position;
  const armpitL = restAnchors.points.armpit_left.position;
  const armpitR = restAnchors.points.armpit_right.position;

  const midPointY = (pts: Vec3Tuple[]): number => {
    if (pts.length === 0) return 0;
    return pts[Math.floor(pts.length / 2)][1];
  };
  const hpsY = 0.5 * (midPointY(shLeftLine.points) + midPointY(shRightLine.points));
  const neckCutY = neckLoop.center[1] - 0.01;
  const crotchLimitY = crotchPt.position[1] + 0.01;
  const targetHemY = hpsY - spec.largo / 100;
  const appliedHemY = Math.max(targetHemY, crotchLimitY);
  const hemLimited = targetHemY < crotchLimitY;

  const upperArmLenL = vecLen(acromionL, elbowL);
  const upperArmLenR = vecLen(acromionR, elbowR);
  const upperArmToElbowCm = 0.5 * (upperArmLenL + upperArmLenR) * 100;
  const armDirL = normalizeVec([
    elbowL[0] - acromionL[0],
    elbowL[1] - acromionL[1],
    elbowL[2] - acromionL[2],
  ]);
  const armDirR = normalizeVec([
    elbowR[0] - acromionR[0],
    elbowR[1] - acromionR[1],
    elbowR[2] - acromionR[2],
  ]);
  const forearmDirL = normalizeVec([
    wristL[0] - elbowL[0],
    wristL[1] - elbowL[1],
    wristL[2] - elbowL[2],
  ]);
  const forearmDirR = normalizeVec([
    wristR[0] - elbowR[0],
    wristR[1] - elbowR[1],
    wristR[2] - elbowR[2],
  ]);

  const sleeveLenM = spec.manga_largo / 100;
  const buildSleevePlane = (
    acromion: Vec3Tuple,
    elbow: Vec3Tuple,
    uaDir: Vec3Tuple,
    faDir: Vec3Tuple,
    uaLenM: number
  ): { origin: Vec3Tuple; normal: Vec3Tuple } => {
    if (sleeveLenM <= uaLenM) {
      return {
        origin: [
          acromion[0] + uaDir[0] * sleeveLenM,
          acromion[1] + uaDir[1] * sleeveLenM,
          acromion[2] + uaDir[2] * sleeveLenM,
        ],
        normal: uaDir,
      };
    }
    const extra = sleeveLenM - uaLenM;
    return {
      origin: [
        elbow[0] + faDir[0] * extra,
        elbow[1] + faDir[1] * extra,
        elbow[2] + faDir[2] * extra,
      ],
      normal: faDir,
    };
  };

  const sleevePlaneL = buildSleevePlane(acromionL, elbowL, armDirL, forearmDirL, upperArmLenL);
  const sleevePlaneR = buildSleevePlane(acromionR, elbowR, armDirR, forearmDirR, upperArmLenR);

  // 2. Recoger triángulos candidatos de torso y brazos superiores
  const slotByIdx = new Map<number, BodySlotId>();
  for (const s of bodySlots.slots) slotByIdx.set(s.index, s.id);

  const vertMap = new Map<number, number>();
  const clipVerts: ClipVertex[] = [];
  let clipTris: ClipTri[] = [];

  for (let t = 0; t < bodySlots.triangleCount; t++) {
    const slotId = slotByIdx.get(bodySlots.triSlots[t]);
    if (!slotId || !CANDIDATE_SLOTS.has(slotId)) continue;
    const side = bodySlots.triSides[t];
    const off = t * 3;
    const vIds: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const vi = allIndices[off + k];
      let cid = vertMap.get(vi);
      if (cid === undefined) {
        const vo = vi * 3;
        cid = clipVerts.length;
        vertMap.set(vi, cid);
        clipVerts.push({
          id: cid,
          origVert: vi,
          v0: vi,
          v1: vi,
          v2: vi,
          w0: 1,
          w1: 0,
          w2: 0,
          rx: restPos[vo],
          ry: restPos[vo + 1],
          rz: restPos[vo + 2],
          slotId,
          side,
        });
      }
      vIds[k] = cid;
    }
    clipTris.push({ verts: vIds, slotId, side });
  }

  // 3. Recorte exacto por planos
  clipTris = clipTrianglesByPlane(
    clipVerts,
    clipTris,
    restPos,
    'neck',
    (v) => neckCutY - v.ry
  );
  clipTris = clipTrianglesByPlane(
    clipVerts,
    clipTris,
    restPos,
    'hem',
    (v) => v.ry - appliedHemY
  );
  clipTris = clipTrianglesByPlane(
    clipVerts,
    clipTris,
    restPos,
    'sleeveL',
    (v) =>
      -(
        (v.rx - sleevePlaneL.origin[0]) * sleevePlaneL.normal[0] +
        (v.ry - sleevePlaneL.origin[1]) * sleevePlaneL.normal[1] +
        (v.rz - sleevePlaneL.origin[2]) * sleevePlaneL.normal[2]
      ),
    (tri) => (tri.slotId === 'upperArm' || tri.slotId === 'forearm') && tri.side === 1
  );
  clipTris = clipTrianglesByPlane(
    clipVerts,
    clipTris,
    restPos,
    'sleeveR',
    (v) =>
      -(
        (v.rx - sleevePlaneR.origin[0]) * sleevePlaneR.normal[0] +
        (v.ry - sleevePlaneR.origin[1]) * sleevePlaneR.normal[1] +
        (v.rz - sleevePlaneR.origin[2]) * sleevePlaneR.normal[2]
      ),
    (tri) => (tri.slotId === 'upperArm' || tri.slotId === 'forearm') && tri.side === 2
  );

  const compacted = compactShellMesh(clipVerts, clipTris);
  const finalVerts = compacted.vertices;
  const finalTris = compacted.tris;
  const vCount = finalVerts.length;
  const tCount = finalTris.length;

  // 4. Evaluación de talla recomendada y holgura por zona
  const fitSummary = evaluateTShirtSize(measurements, sizeId, garment, thresholds);
  const recommendedSize = recommendTShirtSize(measurements, garment, thresholds);

  const chestClear = computeRadialClearanceCm(measurements.chestCm, spec.pecho * 2, garment.elasticidad);
  const waistClear = computeRadialClearanceCm(measurements.waistCm, spec.cintura * 2, garment.elasticidad);
  const dShoulderCm = clampClearanceCm((spec.hombros - measurements.biacromialCm) / 2);

  const yChest = ctx.slicePlanes.chest.origin[1];
  const yWaist = ctx.slicePlanes.waist.origin[1];
  const yShoulderStart = Math.min(hpsY - 0.02, yChest + 0.035);

  const projAlongArmCm = (pt: Vec3Tuple, acromion: Vec3Tuple, dir: Vec3Tuple): number =>
    ((pt[0] - acromion[0]) * dir[0] +
      (pt[1] - acromion[1]) * dir[1] +
      (pt[2] - acromion[2]) * dir[2]) *
    100;

  const uBicepsL = projAlongArmCm(restAnchors.loops.biceps_left_loop.center, acromionL, armDirL);
  const uForearmL = projAlongArmCm(restAnchors.loops.forearm_left_loop.center, acromionL, armDirL);
  const uWristL = projAlongArmCm(restAnchors.loops.wrist_left_loop.center, acromionL, armDirL);
  const uBicepsR = projAlongArmCm(restAnchors.loops.biceps_right_loop.center, acromionR, armDirR);
  const uForearmR = projAlongArmCm(restAnchors.loops.forearm_right_loop.center, acromionR, armDirR);
  const uWristR = projAlongArmCm(restAnchors.loops.wrist_right_loop.center, acromionR, armDirR);

  const evalSleeveAt = (uCm: number, uBiceps: number, uForearm: number, uWrist: number) => {
    let pbArmCm = measurements.armCm;
    if (uCm > uBiceps && uCm <= uForearm) {
      const f = clamp((uCm - uBiceps) / Math.max(1, uForearm - uBiceps), 0, 1);
      pbArmCm = measurements.armCm + (measurements.forearmCm - measurements.armCm) * f;
    } else if (uCm > uForearm) {
      const f = clamp((uCm - uForearm) / Math.max(1, uWrist - uForearm), 0, 1);
      pbArmCm = measurements.forearmCm + (measurements.wristCm - measurements.forearmCm) * f;
    }
    const tSleeve = clamp(uCm / Math.max(1, spec.manga_largo), 0, 1);
    const pgSleeveCm = 2 * (spec.manga_ancho + (spec.manga_bajo - spec.manga_ancho) * tSleeve);
    const clr = computeRadialClearanceCm(pbArmCm, pgSleeveCm, garment.elasticidad);
    const cls = classifyCircumference(pbArmCm, pgSleeveCm, garment.elasticidad, thresholds.biceps);
    return { dCm: clr.dCm, heat: cls.heat };
  };

  // 5. Calcular d por vértice, colores de mapa de holgura y posición inicial en la pose activa
  const garmentPos = new Float32Array(vCount * 3);
  const bodyRefPos = new Float32Array(vCount * 3);
  const bodyRefNorm = new Float32Array(vCount * 3);
  const colors = new Float32Array(vCount * 3);
  const v0Arr = new Uint32Array(vCount);
  const v1Arr = new Uint32Array(vCount);
  const v2Arr = new Uint32Array(vCount);
  const w0Arr = new Float32Array(vCount);
  const w1Arr = new Float32Array(vCount);
  const w2Arr = new Float32Array(vCount);
  const dMeters = new Float32Array(vCount);
  const dDesiredMeters = new Float32Array(vCount);

  const armpitAbsX = 0.5 * (Math.abs(armpitL[0]) + Math.abs(armpitR[0]));

  for (let i = 0; i < vCount; i++) {
    const v = finalVerts[i];
    v0Arr[i] = v.v0;
    v1Arr[i] = v.v1;
    v2Arr[i] = v.v2;
    w0Arr[i] = v.w0;
    w1Arr[i] = v.w1;
    w2Arr[i] = v.w2;

    // Torso / hombro en pose base (para interpolación limpia de holgura)
    let dTorso = chestClear.dCm;
    let heatTorso: FitHeatCategory = fitSummary.chest.heat;
    if (v.ry <= yWaist) {
      dTorso = waistClear.dCm;
      heatTorso = fitSummary.waist.heat;
    } else if (v.ry < yChest) {
      const t = smoothstep(yWaist, yChest, v.ry);
      dTorso = waistClear.dCm + (chestClear.dCm - waistClear.dCm) * t;
      heatTorso = t < 0.5 ? fitSummary.waist.heat : fitSummary.chest.heat;
    } else if (v.ry > yShoulderStart) {
      const tSh = smoothstep(yShoulderStart, hpsY, v.ry);
      dTorso = chestClear.dCm + (dShoulderCm - chestClear.dCm) * tSh;
      if (tSh > 0.55) heatTorso = fitSummary.shoulders.heat;
    }

    // Mezcla suave hacia manga si el vértice pertenece al brazo o zona axilar/deltoidea lateral
    let dFinal = dTorso;
    let heatFinal: FitHeatCategory = heatTorso;
    const isArmSlot = v.slotId === 'upperArm' || v.slotId === 'forearm';
    const isLeftSide = v.side === 1 || v.rx > 0;
    const isShoulderSleeveBorder =
      v.slotId === 'shoulder' && Math.abs(v.rx) > armpitAbsX * 0.9 && v.ry < hpsY - 0.015;

    if (isArmSlot || isShoulderSleeveBorder) {
      const uCm = isLeftSide
        ? projAlongArmCm([v.rx, v.ry, v.rz], acromionL, armDirL)
        : projAlongArmCm([v.rx, v.ry, v.rz], acromionR, armDirR);
      const sleeveEval = isLeftSide
        ? evalSleeveAt(uCm, uBicepsL, uForearmL, uWristL)
        : evalSleeveAt(uCm, uBicepsR, uForearmR, uWristR);
      const armWeight = isArmSlot
        ? 0.35 + 0.65 * smoothstep(0.0, 5.5, uCm)
        : 0.35 * smoothstep(-2.0, 2.5, uCm);
      dFinal = dTorso + (sleeveEval.dCm - dTorso) * armWeight;
      if (armWeight >= 0.5) heatFinal = sleeveEval.heat;
    }

    const rgb = HEAT_RGB[heatFinal];
    colors[i * 3] = rgb[0];
    colors[i * 3 + 1] = rgb[1];
    colors[i * 3 + 2] = rgb[2];

    // Evaluar punto y normal del cuerpo en la pose activa usando coordenadas baricéntricas
    const i0 = v.v0 * 3;
    const i1 = v.v1 * 3;
    const i2 = v.v2 * 3;
    const bx = posedPos[i0] * v.w0 + posedPos[i1] * v.w1 + posedPos[i2] * v.w2;
    const by = posedPos[i0 + 1] * v.w0 + posedPos[i1 + 1] * v.w1 + posedPos[i2 + 1] * v.w2;
    const bz = posedPos[i0 + 2] * v.w0 + posedPos[i1 + 2] * v.w1 + posedPos[i2 + 2] * v.w2;
    let nx = posedNormals[i0] * v.w0 + posedNormals[i1] * v.w1 + posedNormals[i2] * v.w2;
    let ny = posedNormals[i0 + 1] * v.w0 + posedNormals[i1 + 1] * v.w1 + posedNormals[i2 + 1] * v.w2;
    let nz = posedNormals[i0 + 2] * v.w0 + posedNormals[i1 + 2] * v.w1 + posedNormals[i2 + 2] * v.w2;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    const vo = i * 3;
    bodyRefPos[vo] = bx;
    bodyRefPos[vo + 1] = by;
    bodyRefPos[vo + 2] = bz;
    bodyRefNorm[vo] = nx;
    bodyRefNorm[vo + 1] = ny;
    bodyRefNorm[vo + 2] = nz;
    dDesiredMeters[i] = clampClearanceCm(dFinal) / 100;
  }

  // Suavizar normales antes de desplazar para evitar cruces en concavidades (p. ej. pliegue lumbar/glúteo)
  const shellTopo = buildShellTopology(finalTris, vCount);
  smoothUnitNormals(bodyRefNorm, shellTopo, vCount, 14);

  for (let i = 0; i < vCount; i++) {
    const vo = i * 3;
    const dM = dDesiredMeters[i];
    garmentPos[vo] = bodyRefPos[vo] + bodyRefNorm[vo] * dM;
    garmentPos[vo + 1] = bodyRefPos[vo + 1] + bodyRefNorm[vo + 1] * dM;
    garmentPos[vo + 2] = bodyRefPos[vo + 2] + bodyRefNorm[vo + 2] * dM;
  }

  // 6. Suavizado Taubin (3 iteraciones, bordes fijos) y reimposición de d mínima (0.3 cm)
  applyTaubinSmoothing(garmentPos, shellTopo, vCount, 3);

  const minDM = MIN_RADIAL_CLEARANCE_CM / 100;
  let postSmoothMinViolations = 0;
  let worstPostSmoothDCm = Infinity;

  for (let i = 0; i < vCount; i++) {
    const vo = i * 3;
    const nx = bodyRefNorm[vo];
    const ny = bodyRefNorm[vo + 1];
    const nz = bodyRefNorm[vo + 2];
    const dSignedM =
      (garmentPos[vo] - bodyRefPos[vo]) * nx +
      (garmentPos[vo + 1] - bodyRefPos[vo + 1]) * ny +
      (garmentPos[vo + 2] - bodyRefPos[vo + 2]) * nz;
    const dSignedCm = dSignedM * 100;
    if (dSignedCm < worstPostSmoothDCm) worstPostSmoothDCm = dSignedCm;
    if (dSignedM < minDM - 1e-6) {
      postSmoothMinViolations++;
      const corr = minDM - dSignedM;
      garmentPos[vo] += nx * corr;
      garmentPos[vo + 1] += ny * corr;
      garmentPos[vo + 2] += nz * corr;
      dMeters[i] = minDM;
    } else {
      dMeters[i] = dSignedM;
    }
  }
  if (!Number.isFinite(worstPostSmoothDCm)) worstPostSmoothDCm = MIN_RADIAL_CLEARANCE_CM;

  // Deshacer cualquier cruce en pliegues cóncavos manteniendo d >= d_min y orientación consistente con el cuerpo
  untangleInvertedTriangles(garmentPos, bodyRefPos, bodyRefNorm, finalTris, shellTopo, minDM);
  for (let i = 0; i < vCount; i++) {
    const vo = i * 3;
    const nx = bodyRefNorm[vo];
    const ny = bodyRefNorm[vo + 1];
    const nz = bodyRefNorm[vo + 2];
    const dSignedM =
      (garmentPos[vo] - bodyRefPos[vo]) * nx +
      (garmentPos[vo + 1] - bodyRefPos[vo + 1]) * ny +
      (garmentPos[vo + 2] - bodyRefPos[vo + 2]) * nz;
    dMeters[i] = Math.max(minDM, dSignedM);
  }

  // 7. Índices, calidad de malla (triángulos degenerados/invertidos) y normales suaves
  const indices = new Uint32Array(tCount * 3);
  const torsoTriIds: number[] = [];
  const leftArmTriIds: number[] = [];
  let degenerateTriangles = 0;
  let invertedTriangles = 0;

  for (let t = 0; t < tCount; t++) {
    const tri = finalTris[t];
    const [a, b, c] = tri.verts;
    indices[t * 3] = a;
    indices[t * 3 + 1] = b;
    indices[t * 3 + 2] = c;

    if (tri.slotId === 'chest' || tri.slotId === 'abdomen' || tri.slotId === 'pelvis') {
      torsoTriIds.push(t);
    } else if ((tri.slotId === 'upperArm' || tri.slotId === 'forearm') && tri.side === 1) {
      leftArmTriIds.push(t);
    }

    const ia = a * 3;
    const ib = b * 3;
    const ic = c * 3;
    const ex1 = garmentPos[ib] - garmentPos[ia];
    const ey1 = garmentPos[ib + 1] - garmentPos[ia + 1];
    const ez1 = garmentPos[ib + 2] - garmentPos[ia + 2];
    const ex2 = garmentPos[ic] - garmentPos[ia];
    const ey2 = garmentPos[ic + 1] - garmentPos[ia + 1];
    const ez2 = garmentPos[ic + 2] - garmentPos[ia + 2];
    const fnx = ey1 * ez2 - ez1 * ey2;
    const fny = ez1 * ex2 - ex1 * ez2;
    const fnz = ex1 * ey2 - ey1 * ex2;
    const area2 = Math.hypot(fnx, fny, fnz);
    if (area2 < 2e-10) {
      degenerateTriangles++;
    } else {
      const bnx = bodyRefNorm[ia] + bodyRefNorm[ib] + bodyRefNorm[ic];
      const bny = bodyRefNorm[ia + 1] + bodyRefNorm[ib + 1] + bodyRefNorm[ic + 1];
      const bnz = bodyRefNorm[ia + 2] + bodyRefNorm[ib + 2] + bodyRefNorm[ic + 2];
      if (fnx * bnx + fny * bny + fnz * bnz <= 0) {
        invertedTriangles++;
      }
    }
  }

  const garmentNormals = computeVertexNormalsFromBuffers(garmentPos, indices);

  // 8. Medición Pg sobre la malla generada usando el mismo slicer del cuerpo
  const torsoTrisArr = Int32Array.from(torsoTriIds);
  const leftArmTrisArr = Int32Array.from(leftArmTriIds);

  const chestPlane =
    ctx.poseId === 'base'
      ? ctx.slicePlanes.chest
      : {
          origin: posedAnchors.loops.chest_loop.center,
          normal: loopNewellNormal(posedAnchors.loops.chest_loop),
          maxRadiusM: ctx.slicePlanes.chest.maxRadiusM,
        };
  const waistPlane =
    ctx.poseId === 'base'
      ? ctx.slicePlanes.waist
      : {
          origin: posedAnchors.loops.waist_loop.center,
          normal: loopNewellNormal(posedAnchors.loops.waist_loop),
          maxRadiusM: ctx.slicePlanes.waist.maxRadiusM,
        };
  const posedAcromionL = posedAnchors.points.acromion_left.position;
  const posedElbowL = posedAnchors.points.elbow_left.position;
  const bicepsPlane =
    ctx.poseId === 'base'
      ? ctx.slicePlanes.biceps
      : {
          origin: posedAnchors.loops.biceps_left_loop.center,
          normal: normalizeVec([
            posedElbowL[0] - posedAcromionL[0],
            posedElbowL[1] - posedAcromionL[1],
            posedElbowL[2] - posedAcromionL[2],
          ]),
          maxRadiusM: ctx.slicePlanes.biceps.maxRadiusM,
        };

  const chestSlice = LiveBodyMeasurer.sliceConvexHullFromBuffers(
    garmentPos,
    indices,
    torsoTrisArr,
    chestPlane.origin,
    chestPlane.normal,
    chestPlane.maxRadiusM
  );
  const waistSlice = LiveBodyMeasurer.sliceConvexHullFromBuffers(
    garmentPos,
    indices,
    torsoTrisArr,
    waistPlane.origin,
    waistPlane.normal,
    waistPlane.maxRadiusM
  );
  const bicepsSlice = LiveBodyMeasurer.sliceConvexHullFromBuffers(
    garmentPos,
    indices,
    leftArmTrisArr,
    bicepsPlane.origin,
    bicepsPlane.normal,
    bicepsPlane.maxRadiusM
  );

  const attachSlice = (
    zone: typeof fitSummary.chest,
    res: { hullCm: number; isClosed: boolean }
  ) => {
    if (res.isClosed && res.hullCm > 0) {
      zone.pgMeasuredCm = +res.hullCm.toFixed(1);
      zone.errorCm = +(res.hullCm - zone.pgTargetCm).toFixed(1);
    }
  };
  attachSlice(fitSummary.chest, chestSlice);
  attachSlice(fitSummary.waist, waistSlice);
  attachSlice(fitSummary.biceps, bicepsSlice);

  const errorsAbs = [
    fitSummary.chest.errorCm,
    fitSummary.waist.errorCm,
    fitSummary.biceps.errorCm,
  ]
    .filter((v): v is number => v !== null)
    .map((v) => Math.abs(v));
  const maxPerimeterErrorCm = errorsAbs.length > 0 ? +Math.max(...errorsAbs).toFixed(1) : 0;

  // 9. Longitudes y slots ocultos
  const waistY = ctx.slicePlanes.waist.origin[1];
  const hipY = restAnchors.loops.hip_loop.center[1];
  const hemBelowWaistCm = +((waistY - appliedHemY) * 100).toFixed(1);
  const hemBelowHipCm = +((hipY - appliedHemY) * 100).toFixed(1);
  const sleeveRelElbowCm = +(spec.manga_largo - upperArmToElbowCm).toFixed(1);

  let lengthStatus: LengthFitClass = 'justo';
  let lengthLabel = 'Largo normal';
  if (hemBelowWaistCm < 10) {
    lengthStatus = 'corto';
    lengthLabel = 'Corto';
  } else if (hemLimited || hemBelowHipCm > 8) {
    lengthStatus = 'largo';
    lengthLabel = hemLimited ? 'Largo (tope)' : 'Largo';
  }

  let abdomenMinY = Infinity;
  const abdVerts = ctx.slotVertices.abdomen;
  for (let i = 0; i < abdVerts.length; i++) {
    const y = restPos[abdVerts[i] * 3 + 1];
    if (y < abdomenMinY) abdomenMinY = y;
  }
  const hiddenBodySlots: BodySlotId[] = ['chest', 'shoulder'];
  if (appliedHemY <= abdomenMinY + 0.03) {
    hiddenBodySlots.push('abdomen');
  }

  const warnings: string[] = [];
  if (hemLimited) {
    warnings.push(
      `Ruedo limitado por entrepierna (+1 cm): objetivo ${(targetHemY * 100).toFixed(1)} cm -> aplicado ${(appliedHemY * 100).toFixed(1)} cm.`
    );
  }
  if (fitSummary.chest.status === 'no_cabe') {
    warnings.push(`Pecho excede la elasticidad (${fitSummary.chest.stretchPct.toFixed(1)}% > ${(garment.elasticidad * 100).toFixed(0)}%).`);
  } else if (fitSummary.chest.status === 'estirada') {
    warnings.push(`Pecho ajustado por elasticidad (+${fitSummary.chest.stretchPct.toFixed(1)}%).`);
  }
  if (fitSummary.biceps.status === 'no_cabe') {
    warnings.push(`Manga (bíceps) excede la elasticidad (${fitSummary.biceps.stretchPct.toFixed(1)}%).`);
  }
  if (fitSummary.shoulders.status === 'estrecha') {
    warnings.push(`Costura de hombros estrecha (${fitSummary.shoulders.deltaCm.toFixed(1)} cm).`);
  }
  if (postSmoothMinViolations > 0) {
    warnings.push(
      `${postSmoothMinViolations} vértices quedaron bajo d_min tras Taubin (peor ${worstPostSmoothDCm.toFixed(2)} cm), reimpuestos a 0.30 cm.`
    );
  }
  if (degenerateTriangles > 0 || invertedTriangles > 0) {
    warnings.push(`Calidad malla: ${degenerateTriangles} deg., ${invertedTriangles} inv.`);
  }

  const generationMs = +(performance.now() - tStart).toFixed(1);

  return {
    garment,
    sizeId,
    recommendedSize,
    fit: fitSummary,
    lengths: {
      hpsYCm: +(hpsY * 100).toFixed(1),
      neckCutYCm: +(neckCutY * 100).toFixed(1),
      crotchLimitYCm: +(crotchLimitY * 100).toFixed(1),
      targetHemYCm: +(targetHemY * 100).toFixed(1),
      appliedHemYCm: +(appliedHemY * 100).toFixed(1),
      hemLimited,
      hemBelowWaistCm,
      hemBelowHipCm,
      sleeveLengthCm: spec.manga_largo,
      upperArmToElbowCm: +upperArmToElbowCm.toFixed(1),
      sleeveRelElbowCm,
      lengthStatus,
      lengthLabel,
    },
    geometry: {
      vertexCount: vCount,
      triangleCount: tCount,
      postSmoothMinViolations,
      worstPostSmoothDCm: +worstPostSmoothDCm.toFixed(2),
      degenerateTriangles,
      invertedTriangles,
      generationMs,
      maxPerimeterErrorCm,
    },
    hiddenBodySlots,
    warnings,
    limitations: [
      'Sin escote (corte horizontal a -1 cm del anillo de cuello).',
      'Sin pliegues ni arrugas por exceso de tela.',
      'Sin caída por gravedad ni separación de tela en concavidades.',
    ],
    overlayPayload: {
      positions: garmentPos,
      normals: garmentNormals,
      indices,
      colors,
      colorHex: garment.color,
      fitMapEnabled,
      hiddenSlots: hiddenBodySlots,
      bindings: {
        v0: v0Arr,
        v1: v1Arr,
        v2: v2Arr,
        w0: w0Arr,
        w1: w1Arr,
        w2: w2Arr,
        dMeters,
      },
    },
  };
}
