/**
 * Generador del espacio de forma PCA basado en Anny (Apache 2.0, datos MPFB2 CC0).
 * Lee directamente los datos de Anny desde Node.js (sin Python/PyTorch/NumPy):
 *   1. Carga base.obj (grupo "body": 13,380 verts, 26,756 tris en A-pose).
 *   2. Genera N=3,000 hombres adultos (1.50-2.00 m, IMC 16 hasta max de Anny,
 *      musculatura 0-1, proporciones ~0.5, variaciones locales moderadas simétricas).
 *   3. Simplifica una única vez a ≈14,000 triángulos (topología compartida exacta).
 *   4. Calcula PCA (24 componentes) con iteración de subespacio exacta y mide el error en mm.
 *   5. Guarda public/anny/anny_male_pca.glb (24 morph targets bipolares ±3σ)
 *      y public/anny/anny-pca.config.json (media, σ, regresiones OLS, rangos).
 */
import { Document, NodeIO } from '@gltf-transform/core';
import { dedup, prune } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const GENDER_ARG = process.argv.find((a) => a.startsWith('--gender='));
const GENDER = GENDER_ARG ? GENDER_ARG.split('=')[1].trim().toLowerCase() : 'male';
if (GENDER !== 'male' && GENDER !== 'female') {
  throw new Error(`--gender inválido: ${GENDER} (usa male o female)`);
}
const IS_FEMALE = GENDER === 'female';
const HEIGHT_MIN = IS_FEMALE ? 1.45 : 1.50;
const HEIGHT_MAX = IS_FEMALE ? 1.90 : 2.00;
const HEIGHT_DEFAULT = IS_FEMALE ? 1.63 : 1.75;

const ANNY_DATA_DIR = process.env.ANNY_DATA_DIR || '/tmp/anny/src/anny/data/mpfb2';
const OUT_DIR = path.resolve('public/anny');
const OUT_GLB = path.join(OUT_DIR, IS_FEMALE ? 'anny_female_pca.glb' : 'anny_male_pca.glb');
const OUT_JSON = path.join(OUT_DIR, IS_FEMALE ? 'anny-female-pca.config.json' : 'anny-pca.config.json');

const NUM_SAMPLES = 3000;
const TARGET_TRIS = 14000;
const NUM_PCS = 24;
const OVERSAMPLE = 16;
const POWER_ITERS = 6;
const BODY_DENSITY_KG_M3 = 1000; // referencia estándar: 1 L = 1 kg

// PRNG determinista (Mulberry32)
function createRng(seed = 20261219) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randNormal(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function loadBaseBody(dataDir) {
  const objText = fs.readFileSync(path.join(dataDir, '3dobjs/base.obj'), 'utf8');
  const rawVerts = [];
  const bodyFaces = [];
  let curGroup = '';
  for (const line of objText.split('\n')) {
    if (line.startsWith('v ')) {
      const p = line.trim().split(/\s+/);
      rawVerts.push([+p[1] * 0.1, +p[2] * 0.1, +p[3] * 0.1]); // decímetros -> metros
    } else if (line.startsWith('g ')) {
      curGroup = line.trim().slice(2).trim();
    } else if (line.startsWith('f ') && curGroup === 'body') {
      const idxs = line.trim().split(/\s+/).slice(1).map((s) => parseInt(s.split('/')[0], 10) - 1);
      bodyFaces.push(idxs);
    }
  }

  const origToCompact = new Int32Array(rawVerts.length).fill(-1);
  const compactToOrig = [];
  const tris = [];
  for (const f of bodyFaces) {
    for (let k = 1; k < f.length - 1; k++) {
      for (const orig of [f[0], f[k], f[k + 1]]) {
        if (origToCompact[orig] === -1) {
          origToCompact[orig] = compactToOrig.length;
          compactToOrig.push(orig);
        }
        tris.push(origToCompact[orig]);
      }
    }
  }

  const nVerts = compactToOrig.length;
  const basePos = new Float32Array(nVerts * 3);
  for (let i = 0; i < nVerts; i++) {
    const v = rawVerts[compactToOrig[i]];
    basePos[i * 3] = v[0];
    basePos[i * 3 + 1] = v[1];
    basePos[i * 3 + 2] = v[2];
  }

  // Verificar orientación (volumen firmado positivo = normales hacia afuera)
  let signedVol = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const ia = tris[t] * 3, ib = tris[t + 1] * 3, ic = tris[t + 2] * 3;
    const ax = basePos[ia], ay = basePos[ia + 1], az = basePos[ia + 2];
    const bx = basePos[ib], by = basePos[ib + 1], bz = basePos[ib + 2];
    const cx = basePos[ic], cy = basePos[ic + 1], cz = basePos[ic + 2];
    signedVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  if (signedVol < 0) {
    for (let t = 0; t < tris.length; t += 3) {
      const tmp = tris[t + 1];
      tris[t + 1] = tris[t + 2];
      tris[t + 2] = tmp;
    }
  }

  // Cargar grupos de vértices (para landmarks anatómicos y exclusión de brazos)
  const rawGroups = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'mesh_metadata/basemesh_vertex_groups.json'), 'utf8')
  );
  const expandGroup = (name) => {
    const g = rawGroups[name];
    if (!g) return [];
    const out = [];
    for (const item of g) {
      if (Array.isArray(item)) {
        for (let i = item[0]; i <= item[1]; i++) {
          const ci = origToCompact[i];
          if (ci >= 0) out.push(ci);
        }
      } else {
        const ci = origToCompact[item];
        if (ci >= 0) out.push(ci);
      }
    }
    return out;
  };

  const rawJointCentroid = (name) => {
    const g = rawGroups[name];
    if (!g) return [0, 0, 0];
    let x = 0, y = 0, z = 0, cnt = 0;
    for (const item of g) {
      if (Array.isArray(item)) {
        for (let i = item[0]; i <= item[1]; i++) {
          x += rawVerts[i][0]; y += rawVerts[i][1]; z += rawVerts[i][2]; cnt++;
        }
      } else {
        x += rawVerts[item][0]; y += rawVerts[item][1]; z += rawVerts[item][2]; cnt++;
      }
    }
    return cnt > 0 ? [x / cnt, y / cnt, z / cnt] : [0, 0, 0];
  };

  const nearestBodyVerts = (pt, k = 10) => {
    const dists = [];
    for (let i = 0; i < nVerts; i++) {
      const dx = basePos[i * 3] - pt[0];
      const dy = basePos[i * 3 + 1] - pt[1];
      const dz = basePos[i * 3 + 2] - pt[2];
      dists.push({ i, d2: dx * dx + dy * dy + dz * dz });
    }
    dists.sort((a, b) => a.d2 - b.d2);
    return dists.slice(0, k).map((e) => e.i);
  };

  // Loop oficial de cintura de Anny (anthropometry.py BASE_MESH_WAIST_VERTICES)
  const rawWaistLoop = [
    4121, 10763, 10760, 10757, 10777, 10776, 10779, 10780, 10778, 10781,
    10771, 10773, 10772, 10775, 10774, 10814, 10834, 10816, 10817, 10818,
    10819, 10820, 10821, 4181, 4180, 4179, 4178, 4177, 4176, 4175, 4196,
    4173, 4131, 4132, 4129, 4130, 4128, 4138, 4135, 4137, 4136, 4133,
    4134, 4108, 4113, 4118,
  ];
  const waistLoop = rawWaistLoop.map((id) => origToCompact[id]).filter((ci) => ci >= 0);

  return {
    basePos,
    tris: new Uint32Array(tris),
    nVerts,
    origToCompact,
    expandGroup,
    rawJointCentroid,
    nearestBodyVerts,
    waistLoop,
  };
}

function loadSparseTarget(fullPath, origToCompact) {
  if (!fs.existsSync(fullPath)) return null;
  const txt = zlib.gunzipSync(fs.readFileSync(fullPath)).toString('utf8');
  const ids = [];
  const deltas = [];
  for (const line of txt.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const p = t.split(/\s+/);
    const origId = parseInt(p[0], 10);
    const ci = origToCompact[origId];
    if (ci < 0) continue;
    ids.push(ci);
    deltas.push(+p[1] * 0.1, +p[2] * 0.1, +p[3] * 0.1);
  }
  return {
    ids: Int32Array.from(ids),
    deltas: Float32Array.from(deltas),
  };
}

function addSparseTarget(pos, target, weight) {
  if (!target || Math.abs(weight) < 1e-7) return;
  const { ids, deltas } = target;
  for (let k = 0; k < ids.length; k++) {
    const o = ids[k] * 3;
    const d = k * 3;
    pos[o] += deltas[d] * weight;
    pos[o + 1] += deltas[d + 1] * weight;
    pos[o + 2] += deltas[d + 2] * weight;
  }
}

function computeSignedVolumeAndBounds(pos, tris) {
  let vol = 0;
  let minY = Infinity, maxY = -Infinity;
  const nVerts = pos.length / 3;
  for (let i = 0; i < nVerts; i++) {
    const y = pos[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  for (let t = 0; t < tris.length; t += 3) {
    const ia = tris[t] * 3, ib = tris[t + 1] * 3, ic = tris[t + 2] * 3;
    const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
    const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
    const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return { vol: Math.abs(vol), minY, maxY, heightM: maxY - minY };
}

function groupCentroid(pos, groupIds) {
  let x = 0, y = 0, z = 0;
  const n = groupIds.length;
  if (n === 0) return [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const o = groupIds[i] * 3;
    x += pos[o]; y += pos[o + 1]; z += pos[o + 2];
  }
  return [x / n, y / n, z / n];
}

// Perímetro de corte horizontal en Y filtrando opcionalmente por un predicado de vértice
function horizontalSlicePerimeter(pos, tris, yPlane, acceptVert) {
  let perim = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
    if (acceptVert) {
      let ok = 0;
      if (acceptVert[i0]) ok++;
      if (acceptVert[i1]) ok++;
      if (acceptVert[i2]) ok++;
      if (ok < 2) continue;
    }
    const d0 = pos[i0 * 3 + 1] - yPlane;
    const d1 = pos[i1 * 3 + 1] - yPlane;
    const d2 = pos[i2 * 3 + 1] - yPlane;
    const s0 = d0 >= 0, s1 = d1 >= 0, s2 = d2 >= 0;
    if (s0 === s1 && s1 === s2) continue;
    const ids = [i0, i1, i2];
    const ds = [d0, d1, d2];
    let x1 = 0, z1 = 0, x2 = 0, z2 = 0, hit = 0;
    for (let e = 0; e < 3; e++) {
      const a = e, b = (e + 1) % 3;
      if ((ds[a] < 0 && ds[b] >= 0) || (ds[b] < 0 && ds[a] >= 0)) {
        const frac = ds[a] / (ds[a] - ds[b]);
        const ia = ids[a] * 3, ib = ids[b] * 3;
        const ix = pos[ia] + (pos[ib] - pos[ia]) * frac;
        const iz = pos[ia + 2] + (pos[ib + 2] - pos[ia + 2]) * frac;
        if (hit === 0) { x1 = ix; z1 = iz; } else { x2 = ix; z2 = iz; }
        hit++;
      }
    }
    if (hit === 2) perim += Math.hypot(x2 - x1, z2 - z1);
  }
  return perim;
}

// Perímetro de corte en plano perpendicular a un eje (para bíceps)
function perpSlicePerimeter(pos, tris, origin, normal, acceptVert) {
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nLen, ny = normal[1] / nLen, nz = normal[2] / nLen;
  let perim = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
    if (acceptVert) {
      let ok = 0;
      if (acceptVert[i0]) ok++;
      if (acceptVert[i1]) ok++;
      if (acceptVert[i2]) ok++;
      if (ok < 2) continue;
    }
    const d0 = (pos[i0*3]-origin[0])*nx + (pos[i0*3+1]-origin[1])*ny + (pos[i0*3+2]-origin[2])*nz;
    const d1 = (pos[i1*3]-origin[0])*nx + (pos[i1*3+1]-origin[1])*ny + (pos[i1*3+2]-origin[2])*nz;
    const d2 = (pos[i2*3]-origin[0])*nx + (pos[i2*3+1]-origin[1])*ny + (pos[i2*3+2]-origin[2])*nz;
    const s0 = d0 >= 0, s1 = d1 >= 0, s2 = d2 >= 0;
    if (s0 === s1 && s1 === s2) continue;
    const ids = [i0, i1, i2], ds = [d0, d1, d2];
    let x1=0,y1=0,z1=0,x2=0,y2=0,z2=0,hit=0;
    for (let e = 0; e < 3; e++) {
      const a = e, b = (e + 1) % 3;
      if ((ds[a] < 0 && ds[b] >= 0) || (ds[b] < 0 && ds[a] >= 0)) {
        const frac = ds[a] / (ds[a] - ds[b]);
        const ia = ids[a]*3, ib = ids[b]*3;
        const ix = pos[ia] + (pos[ib] - pos[ia]) * frac;
        const iy = pos[ia+1] + (pos[ib+1] - pos[ia+1]) * frac;
        const iz = pos[ia+2] + (pos[ib+2] - pos[ia+2]) * frac;
        if (hit === 0) { x1=ix; y1=iy; z1=iz; } else { x2=ix; y2=iy; z2=iz; }
        hit++;
      }
    }
    if (hit === 2) perim += Math.hypot(x2 - x1, y2 - y1, z2 - z1);
  }
  return perim;
}

// Ancho horizontal (maxX - minX) en altura shoulderY
function horizontalSliceWidth(pos, tris, yPlane) {
  let minX = Infinity, maxX = -Infinity;
  for (let t = 0; t < tris.length; t += 3) {
    const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
    const d0 = pos[i0*3+1] - yPlane, d1 = pos[i1*3+1] - yPlane, d2 = pos[i2*3+1] - yPlane;
    if ((d0 >= 0) === (d1 >= 0) && (d1 >= 0) === (d2 >= 0)) continue;
    const ids = [i0, i1, i2], ds = [d0, d1, d2];
    for (let e = 0; e < 3; e++) {
      const a = e, b = (e + 1) % 3;
      if ((ds[a] < 0 && ds[b] >= 0) || (ds[b] < 0 && ds[a] >= 0)) {
        const frac = ds[a] / (ds[a] - ds[b]);
        const x = pos[ids[a]*3] + (pos[ids[b]*3] - pos[ids[a]*3]) * frac;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  return Number.isFinite(maxX - minX) ? maxX - minX : 0;
}

// Ortogonalización Modified Gram-Schmidt sobre columnas (matriz M x K guardada en Float64Array por columna)
function orthonormalizeColumns(cols, M, K) {
  for (let j = 0; j < K; j++) {
    const colJ = cols[j];
    for (let i = 0; i < j; i++) {
      const colI = cols[i];
      let dot = 0;
      for (let r = 0; r < M; r++) dot += colI[r] * colJ[r];
      for (let r = 0; r < M; r++) colJ[r] -= dot * colI[r];
    }
    let norm = 0;
    for (let r = 0; r < M; r++) norm += colJ[r] * colJ[r];
    norm = Math.sqrt(norm) || 1;
    for (let r = 0; r < M; r++) colJ[r] /= norm;
  }
}

// Eigenvalues/vectors de matriz simétrica K x K (algoritmo Jacobi)
function jacobiEigen(A, K) {
  const M = A.map((row) => Float64Array.from(row));
  const V = Array.from({ length: K }, (_, i) => {
    const r = new Float64Array(K);
    r[i] = 1;
    return r;
  });
  for (let iter = 0; iter < 80 * K; iter++) {
    let maxVal = 0, p = 0, q = 1;
    for (let i = 0; i < K; i++) {
      for (let j = i + 1; j < K; j++) {
        const av = Math.abs(M[i][j]);
        if (av > maxVal) { maxVal = av; p = i; q = j; }
      }
    }
    if (maxVal < 1e-12) break;
    const app = M[p][p], aqq = M[q][q], apq = M[p][q];
    const phi = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(phi), s = Math.sin(phi);
    for (let i = 0; i < K; i++) {
      if (i !== p && i !== q) {
        const mip = M[i][p], miq = M[i][q];
        M[i][p] = M[p][i] = c * mip - s * miq;
        M[i][q] = M[q][i] = s * mip + c * miq;
      }
    }
    M[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    M[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    M[p][q] = M[q][p] = 0;
    for (let i = 0; i < K; i++) {
      const vip = V[i][p], viq = V[i][q];
      V[i][p] = c * vip - s * viq;
      V[i][q] = s * vip + c * viq;
    }
  }
  const order = Array.from({ length: K }, (_, i) => i).sort((a, b) => M[b][b] - M[a][a]);
  return {
    values: order.map((i) => Math.max(0, M[i][i])),
    vectors: order.map((i) => V.map((row) => row[i])),
  };
}

function computeVertexNormals(positions, indices) {
  const nVerts = positions.length / 3;
  const normals = new Float32Array(nVerts * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] * 3, ib = indices[t + 1] * 3, ic = indices[t + 2] * 3;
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
  for (let i = 0; i < nVerts; i++) {
    const o = i * 3;
    const len = Math.hypot(normals[o], normals[o + 1], normals[o + 2]) || 1;
    normals[o] /= len; normals[o + 1] /= len; normals[o + 2] /= len;
  }
  return normals;
}

function fitLinearRegressionOnZ(scoresZ, yValues, nSamples, k) {
  // Como las puntuaciones z = c / σ son ortogonales (media 0, var 1),
  // OLS exacta: b0 = mean(y), b_j = cov(y, z_j) / var(z_j)
  let meanY = 0;
  for (let i = 0; i < nSamples; i++) meanY += yValues[i];
  meanY /= nSamples;

  const coeffs = new Array(k).fill(0);
  for (let j = 0; j < k; j++) {
    let num = 0, den = 0;
    const zj = scoresZ[j];
    for (let i = 0; i < nSamples; i++) {
      num += (yValues[i] - meanY) * zj[i];
      den += zj[i] * zj[i];
    }
    coeffs[j] = den > 1e-12 ? +(num / den).toFixed(6) : 0;
  }

  let ssRes = 0, ssTot = 0;
  for (let i = 0; i < nSamples; i++) {
    let pred = meanY;
    for (let j = 0; j < k; j++) pred += coeffs[j] * scoresZ[j][i];
    const err = yValues[i] - pred;
    ssRes += err * err;
    const dy = yValues[i] - meanY;
    ssTot += dy * dy;
  }
  const r2 = ssTot > 1e-12 ? +(1 - ssRes / ssTot).toFixed(4) : 1;
  const rmse = +Math.sqrt(ssRes / nSamples).toFixed(3);
  return { intercept: +meanY.toFixed(6), coeffs, r2, rmse };
}

async function main() {
  const t0 = Date.now();
  await MeshoptSimplifier.ready;
  fs.mkdirSync(OUT_DIR, { recursive: true });

  if (!fs.existsSync(ANNY_DATA_DIR)) {
    throw new Error(`No existe ANNY_DATA_DIR: ${ANNY_DATA_DIR}`);
  }

  console.log('1) Cargando base.obj y targets de Anny...');
  const { basePos, tris, nVerts, origToCompact, rawJointCentroid, nearestBodyVerts, waistLoop } = loadBaseBody(ANNY_DATA_DIR);
  console.log(`   Malla body: ${nVerts} verts, ${tris.length / 3} tris, waistLoop=${waistLoop.length}`);

  // Cargar macrodetails por género (young y old) + razas + altura + proporciones
  const macroDir = path.join(ANNY_DATA_DIR, 'targets/macrodetails');
  const ageKeys = ['young', 'old'];
  const muscleKeys = ['minmuscle', 'averagemuscle', 'maxmuscle'];
  const weightKeys = ['minweight', 'averageweight', 'maxweight'];
  const races = ['african', 'asian', 'caucasian'];

  const macro = {};
  for (const age of ageKeys) {
    for (const m of muscleKeys) {
      for (const w of weightKeys) {
        const key = `${age}-${m}-${w}`;
        macro[key] = loadSparseTarget(path.join(macroDir, `universal-${GENDER}-${key}.target.gz`), origToCompact);
        for (const hKey of ['minheight', 'maxheight']) {
          const hk = `${key}-${hKey}`;
          macro[hk] = loadSparseTarget(path.join(macroDir, `height/${GENDER}-${hk}.target.gz`), origToCompact);
        }
        for (const pKey of ['idealproportions', 'uncommonproportions']) {
          const pk = `${key}-${pKey}`;
          macro[pk] = loadSparseTarget(path.join(macroDir, `proportions/${GENDER}-${pk}.target.gz`), origToCompact);
        }
      }
    }
    for (const r of races) {
      macro[`race-${r}-${age}`] = loadSparseTarget(path.join(macroDir, `${r}-${GENDER}-${age}.target.gz`), origToCompact);
    }
  }

  // Variaciones locales moderadas simétricas (L+R combinadas como pares bipolares)
  const localGroupsSpec = [
    { id: 'waist_circ', amp: 0.45, neg: ['torso/measure-waist-circ-decr'], pos: ['torso/measure-waist-circ-incr'] },
    { id: 'hip_circ', amp: 0.45, neg: ['torso/measure-hips-circ-decr'], pos: ['torso/measure-hips-circ-incr'] },
    { id: 'bust_circ', amp: 0.45, neg: ['torso/measure-bust-circ-decr'], pos: ['torso/measure-bust-circ-incr'] },
    { id: 'shoulder_dist', amp: 0.45, neg: ['torso/measure-shoulder-dist-decr'], pos: ['torso/measure-shoulder-dist-incr'] },
    { id: 'torso_depth', amp: 0.35, neg: ['torso/torso-scale-depth-decr'], pos: ['torso/torso-scale-depth-incr'] },
    { id: 'torso_horiz', amp: 0.35, neg: ['torso/torso-scale-horiz-decr'], pos: ['torso/torso-scale-horiz-incr'] },
    { id: 'torso_vshape', amp: 0.40, neg: ['torso/torso-vshape-decr'], pos: ['torso/torso-vshape-incr'] },
    { id: 'pectoral', amp: 0.40, neg: ['torso/torso-muscle-pectoral-decr'], pos: ['torso/torso-muscle-pectoral-incr'] },
    { id: 'dorsi', amp: 0.40, neg: ['torso/torso-muscle-dorsi-decr'], pos: ['torso/torso-muscle-dorsi-incr'] },
    { id: 'stomach_tone', amp: 0.40, neg: ['stomach/stomach-tone-decr'], pos: ['stomach/stomach-tone-incr'] },
    { id: 'buttocks_vol', amp: 0.45, neg: ['buttocks/buttocks-volume-decr'], pos: ['buttocks/buttocks-volume-incr'] },
    { id: 'hip_horiz', amp: 0.35, neg: ['hip/hip-scale-horiz-decr'], pos: ['hip/hip-scale-horiz-incr'] },
    { id: 'hip_depth', amp: 0.35, neg: ['hip/hip-scale-depth-decr'], pos: ['hip/hip-scale-depth-incr'] },
    { id: 'thigh_circ', amp: 0.45, neg: ['legs/measure-thigh-circ-decr'], pos: ['legs/measure-thigh-circ-incr'] },
    { id: 'calf_circ', amp: 0.45, neg: ['legs/measure-calf-circ-decr'], pos: ['legs/measure-calf-circ-incr'] },
    { id: 'upperleg_fat', amp: 0.45, neg: ['legs/l-upperleg-fat-decr', 'legs/r-upperleg-fat-decr'], pos: ['legs/l-upperleg-fat-incr', 'legs/r-upperleg-fat-incr'] },
    { id: 'upperleg_muscle', amp: 0.45, neg: ['legs/l-upperleg-muscle-decr', 'legs/r-upperleg-muscle-decr'], pos: ['legs/l-upperleg-muscle-incr', 'legs/r-upperleg-muscle-incr'] },
    { id: 'lowerleg_fat', amp: 0.45, neg: ['legs/l-lowerleg-fat-decr', 'legs/r-lowerleg-fat-decr'], pos: ['legs/l-lowerleg-fat-incr', 'legs/r-lowerleg-fat-incr'] },
    { id: 'lowerleg_muscle', amp: 0.45, neg: ['legs/l-lowerleg-muscle-decr', 'legs/r-lowerleg-muscle-decr'], pos: ['legs/l-lowerleg-muscle-incr', 'legs/r-lowerleg-muscle-incr'] },
    { id: 'upperarm_circ', amp: 0.45, neg: ['arms/measure-upperarm-circ-decr'], pos: ['arms/measure-upperarm-circ-incr'] },
    { id: 'upperarm_fat', amp: 0.45, neg: ['arms/l-upperarm-fat-decr', 'arms/r-upperarm-fat-decr'], pos: ['arms/l-upperarm-fat-incr', 'arms/r-upperarm-fat-incr'] },
    { id: 'upperarm_muscle', amp: 0.45, neg: ['arms/l-upperarm-muscle-decr', 'arms/r-upperarm-muscle-decr'], pos: ['arms/l-upperarm-muscle-incr', 'arms/r-upperarm-muscle-incr'] },
    { id: 'lowerarm_fat', amp: 0.40, neg: ['arms/l-lowerarm-fat-decr', 'arms/r-lowerarm-fat-decr'], pos: ['arms/l-lowerarm-fat-incr', 'arms/r-lowerarm-fat-incr'] },
    { id: 'lowerarm_muscle', amp: 0.40, neg: ['arms/l-lowerarm-muscle-decr', 'arms/r-lowerarm-muscle-decr'], pos: ['arms/l-lowerarm-muscle-incr', 'arms/r-lowerarm-muscle-incr'] },
    { id: 'shoulder_muscle', amp: 0.40, neg: ['arms/l-upperarm-shoulder-muscle-decr', 'arms/r-upperarm-shoulder-muscle-decr'], pos: ['arms/l-upperarm-shoulder-muscle-incr', 'arms/r-upperarm-shoulder-muscle-incr'] },
    { id: 'leg_length', amp: 0.50, neg: ['legs/upperlegs-height-decr', 'legs/lowerlegs-height-decr'], pos: ['legs/upperlegs-height-incr', 'legs/lowerlegs-height-incr'] },
  ];

  const targetsDir = path.join(ANNY_DATA_DIR, 'targets');
  const localGroups = localGroupsSpec.map((spec) => ({
    id: spec.id,
    amp: spec.amp,
    neg: spec.neg.map((p) => loadSparseTarget(path.join(targetsDir, `${p}.target.gz`), origToCompact)).filter(Boolean),
    pos: spec.pos.map((p) => loadSparseTarget(path.join(targetsDir, `${p}.target.gz`), origToCompact)).filter(Boolean),
  }));
  console.log(`   Variaciones locales cargadas: ${localGroups.length}`);

  // Evaluador rápido de un cuerpo Anny en A-pose (sin cambiar altura con un truco: resuelve `height` exacto!)
  function evalAnnyBody(out, { ageOldW, muscle, weight, heightParam, proportions, localVals }) {
    out.set(basePos);
    const ages = [['young', 1 - ageOldW], ['old', ageOldW]];
    const muscles = muscle <= 0.5
      ? [['minmuscle', 1 - 2 * muscle], ['averagemuscle', 2 * muscle]]
      : [['averagemuscle', 2 - 2 * muscle], ['maxmuscle', 2 * muscle - 1]];
    const weights = weight <= 0.5
      ? [['minweight', 1 - 2 * weight], ['averageweight', 2 * weight]]
      : [['averageweight', 2 - 2 * weight], ['maxweight', 2 * weight - 1]];

    const hMinW = heightParam < 0.5 ? 1 - 2 * heightParam : 0;
    const hMaxW = heightParam > 0.5 ? 2 * heightParam - 1 : 0;
    // Anny: 0 = idealproportions, 1 = uncommonproportions (entorno a 0.5 neutro)
    const pIdealW = proportions < 0.5 ? 1 - 2 * proportions : 0;
    const pUncommonW = proportions > 0.5 ? 2 * proportions - 1 : 0;

    for (const [age, wa] of ages) {
      if (wa < 1e-6) continue;
      for (const r of races) {
        addSparseTarget(out, macro[`race-${r}-${age}`], wa / races.length);
      }
      for (const [m, wm] of muscles) {
        if (wm < 1e-6) continue;
        for (const [wt, ww] of weights) {
          if (ww < 1e-6) continue;
          const w = wa * wm * ww;
          const k = `${age}-${m}-${wt}`;
          addSparseTarget(out, macro[k], w);
          if (hMinW > 1e-6) addSparseTarget(out, macro[`${k}-minheight`], w * hMinW);
          if (hMaxW > 1e-6) addSparseTarget(out, macro[`${k}-maxheight`], w * hMaxW);
          if (pIdealW > 1e-6) addSparseTarget(out, macro[`${k}-idealproportions`], w * pIdealW);
          if (pUncommonW > 1e-6) addSparseTarget(out, macro[`${k}-uncommonproportions`], w * pUncommonW);
        }
      }
    }
    for (let g = 0; g < localGroups.length; g++) {
      const val = localVals[g];
      if (Math.abs(val) < 1e-6) continue;
      const list = val > 0 ? localGroups[g].pos : localGroups[g].neg;
      const w = Math.abs(val);
      for (const t of list) addSparseTarget(out, t, w);
    }
  }

  // Resolver `heightParam` exacto para lograr `targetHeightM` (2 evaluaciones de altura por bisección/lineal)
  const tmpBuf = new Float32Array(nVerts * 3);
  function heightOnly(params, hp) {
    evalAnnyBody(tmpBuf, { ...params, heightParam: hp });
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const y = tmpBuf[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return maxY - minY;
  }

  function solveHeightParam(params, targetHeightM) {
    const hMid = heightOnly(params, 0.5);
    if (Math.abs(hMid - targetHeightM) < 0.002) return 0.5;
    if (targetHeightM < hMid) {
      const hLo = heightOnly(params, 0.0);
      const t = clamp((hMid - targetHeightM) / Math.max(1e-4, hMid - hLo), 0, 1);
      return 0.5 * (1 - t);
    } else {
      const hHi = heightOnly(params, 1.0);
      const t = clamp((targetHeightM - hMid) / Math.max(1e-4, hHi - hMid), 0, 1);
      return 0.5 + 0.5 * t;
    }
  }

  // 2) Simplificar topología una sola vez sobre la malla media masculina adulta
  console.log('2) Simplificando malla base a ~14,000 triángulos (topología compartida)...');
  const meanRef = new Float32Array(nVerts * 3);
  evalAnnyBody(meanRef, {
    ageOldW: 0.1,
    muscle: 0.5,
    weight: 0.5,
    heightParam: 0.5,
    proportions: 0.5,
    localVals: new Float32Array(localGroups.length),
  });
  const [simpOrigIndices, simpErr] = MeshoptSimplifier.simplify(
    tris,
    meanRef,
    3,
    TARGET_TRIS * 3,
    0.05
  );
  // Compactar índices simplificados y guardar mapa -> índice en body (13,380)
  const fullToSimp = new Int32Array(nVerts).fill(-1);
  const simpToFull = [];
  const simpTris = new Uint32Array(simpOrigIndices.length);
  for (let i = 0; i < simpOrigIndices.length; i++) {
    const fi = simpOrigIndices[i];
    if (fullToSimp[fi] === -1) {
      fullToSimp[fi] = simpToFull.length;
      simpToFull.push(fi);
    }
    simpTris[i] = fullToSimp[fi];
  }
  const nSimpVerts = simpToFull.length;
  const nSimpTris = simpTris.length / 3;
  const dim = nSimpVerts * 3;
  console.log(`   Topología simplificada: ${nSimpVerts} verts, ${nSimpTris} tris (err=${(simpErr * 1000).toFixed(3)} mm)`);

  // Landmarks mapeados a los 10 vértices "body" más cercanos a cada cubo joint-* en base.obj
  const gPelvis = nearestBodyVerts(rawJointCentroid('joint-pelvis'), 12);
  const gSpine1 = nearestBodyVerts(rawJointCentroid('joint-spine-1'), 12);
  const gSpine3 = nearestBodyVerts(rawJointCentroid('joint-spine-3'), 12);
  const gShoulderL = nearestBodyVerts(rawJointCentroid('joint-l-shoulder'), 12);
  const gElbowL = nearestBodyVerts(rawJointCentroid('joint-l-elbow'), 12);
  const gUpperLegL = nearestBodyVerts(rawJointCentroid('joint-l-upper-leg'), 12);
  const gKneeL = nearestBodyVerts(rawJointCentroid('joint-l-knee'), 12);
  const gAnkleL = nearestBodyVerts(rawJointCentroid('joint-l-ankle'), 12);

  // Máscaras de región sobre la malla media anclada en Y = 0
  const meanInitBounds = computeSignedVolumeAndBounds(meanRef, tris);
  const meanInitMinY = meanInitBounds.minY;
  const chestInit = new Float32Array(nVerts * 3);
  chestInit.set(meanRef);
  for (let i = 0; i < nVerts; i++) chestInit[i * 3 + 1] -= meanInitMinY;

  const refPelvis = groupCentroid(chestInit, gPelvis);
  const refSpine1 = groupCentroid(chestInit, gSpine1);
  const refSpine3 = groupCentroid(chestInit, gSpine3);
  const refShL = groupCentroid(chestInit, gShoulderL);
  const refKneeL = groupCentroid(chestInit, gKneeL);
  const refAnkleL = groupCentroid(chestInit, gAnkleL);
  const refElbL = groupCentroid(chestInit, gElbowL);

  const torsoMask = new Uint8Array(nVerts);
  const chestTorsoMask = new Uint8Array(nVerts);
  const thighLMask = new Uint8Array(nVerts);
  const calfLMask = new Uint8Array(nVerts);
  const armLMask = new Uint8Array(nVerts);
  const crotchCandidates = [];

  for (let i = 0; i < nVerts; i++) {
    const x = chestInit[i * 3], y = chestInit[i * 3 + 1];
    const ax = Math.abs(x);
    // En A-pose, brazos se separan al bajar: usar límite ajustado en pecho y más holgado en cintura/cadera
    const armLimitX = refShL[0] + Math.max(0, (refShL[1] - y)) * 0.45;
    if (ax < Math.min(0.24, armLimitX) && y > refPelvis[1] - 0.14) {
      torsoMask[i] = 1;
    }
    if (ax < refShL[0] + 0.015 && y > refSpine3[1] && y < refShL[1] + 0.02) {
      chestTorsoMask[i] = 1;
    }
    if (x > 0.004 && y <= refPelvis[1] + 0.04 && y >= refKneeL[1] - 0.02) {
      thighLMask[i] = 1;
    }
    if (x > 0.004 && y <= refKneeL[1] + 0.02 && y >= refAnkleL[1] - 0.02) {
      calfLMask[i] = 1;
    }
    if (x > refShL[0] - 0.02 && y <= refShL[1] + 0.04 && y >= refElbL[1] - 0.04) {
      armLMask[i] = 1;
    }
    if (ax < 0.025 && y >= refPelvis[1] - 0.18 && y <= refPelvis[1] - 0.06) {
      crotchCandidates.push({ i, y });
    }
  }
  crotchCandidates.sort((a, b) => a.y - b.y);
  const crotchVerts = crotchCandidates.slice(0, 6).map((c) => c.i);
  console.log(`   Landmarks: pelvisY=${(refPelvis[1]*100).toFixed(1)}, spine1Y=${(refSpine1[1]*100).toFixed(1)}, shY=${(refShL[1]*100).toFixed(1)}, torso=${torsoMask.reduce((a, b) => a + b, 0)}, chest=${chestTorsoMask.reduce((a, b) => a + b, 0)}, thighL=${thighLMask.reduce((a, b) => a + b, 0)}, calfL=${calfLMask.reduce((a, b) => a + b, 0)}, armL=${armLMask.reduce((a, b) => a + b, 0)}, crotch=${crotchVerts.length}`);

  // 3) Generar 3,000 muestras adultas y medirlas
  console.log(`3) Generando y midiendo ${NUM_SAMPLES} muestras (${GENDER}) adultas en A-pose...`);
  const rng = createRng(IS_FEMALE ? 20261220 : 20261219);
  const samples = new Float32Array(NUM_SAMPLES * dim); // compactadas a nSimpVerts * 3
  const meanPos = new Float64Array(dim);

  const mHeightCm = new Float64Array(NUM_SAMPLES);
  const mWeightKg = new Float64Array(NUM_SAMPLES);
  const mBmi = new Float64Array(NUM_SAMPLES);
  const mMuscle = new Float64Array(NUM_SAMPLES);
  const mChestCm = new Float64Array(NUM_SAMPLES);
  const mWaistCm = new Float64Array(NUM_SAMPLES);
  const mHipCm = new Float64Array(NUM_SAMPLES);
  const mThighCm = new Float64Array(NUM_SAMPLES);
  const mArmCm = new Float64Array(NUM_SAMPLES);
  const mCalfCm = new Float64Array(NUM_SAMPLES);
  const mInseamCm = new Float64Array(NUM_SAMPLES);
  const mShoulderCm = new Float64Array(NUM_SAMPLES);

  let maxBmiObserved = 0;
  let minBmiObserved = Infinity;
  let maxBmiAtMuscle1 = 0;
  let maxBmiAtMuscle05 = 0;
  let maxBmiAtMuscle0 = 0;

  let generated = 0;
  let attempts = 0;
  const fullPos = new Float32Array(nVerts * 3);
  const localVals = new Float32Array(localGroups.length);

  while (generated < NUM_SAMPLES) {
    attempts++;
    const targetHeightM = HEIGHT_MIN + rng() * (HEIGHT_MAX - HEIGHT_MIN);
    const ageOldW = rng() * 0.25; // ~25-40 años (centrado en ~30)
    // Enriquecer ligeramente el muestreo de muscle en extremos y weight alto para cubrir todo IMC 16 -> max
    const uM = rng();
    const muscle = uM < 0.2 ? rng() * 0.2 : uM > 0.85 ? 0.8 + rng() * 0.2 : rng();
    const weight = Math.pow(rng(), 0.72); // sesgado suavemente hacia weight alto para cubrir IMC 30-40
    const proportions = clamp(0.5 + randNormal(rng) * 0.14, 0.15, 0.85);

    for (let g = 0; g < localGroups.length; g++) {
      // Variaciones locales moderadas (~gaussiana truncada)
      const val = clamp(randNormal(rng) * (localGroups[g].amp * 0.55), -localGroups[g].amp, localGroups[g].amp);
      localVals[g] = val;
    }

    const params = { ageOldW, muscle, weight, heightParam: 0.5, proportions, localVals };
    const hp = solveHeightParam(params, targetHeightM);
    evalAnnyBody(fullPos, { ...params, heightParam: hp });

    const { vol, minY, heightM } = computeSignedVolumeAndBounds(fullPos, tris);
    const weightKg = vol * BODY_DENSITY_KG_M3;
    const bmi = weightKg / (heightM * heightM);

    // Filtrar cuerpos por debajo de IMC 16 (permitiendo margen hasta max de Anny)
    if (bmi < 16.0 || heightM < HEIGHT_MIN - 0.01 || heightM > HEIGHT_MAX + 0.01) {
      if (attempts > NUM_SAMPLES * 8) {
        // Fallback de seguridad
      } else {
        continue;
      }
    }

    if (bmi > maxBmiObserved) maxBmiObserved = bmi;
    if (bmi < minBmiObserved) minBmiObserved = bmi;
    if (muscle >= 0.9 && bmi > maxBmiAtMuscle1) maxBmiAtMuscle1 = bmi;
    if (muscle >= 0.45 && muscle <= 0.55 && bmi > maxBmiAtMuscle05) maxBmiAtMuscle05 = bmi;
    if (muscle <= 0.1 && bmi > maxBmiAtMuscle0) maxBmiAtMuscle0 = bmi;

    // Anclar pies en Y = 0
    for (let i = 0; i < nVerts; i++) fullPos[i * 3 + 1] -= minY;

    // Copiar vértices simplificados a la matriz de muestras
    const rowOff = generated * dim;
    for (let sv = 0; sv < nSimpVerts; sv++) {
      const fi = simpToFull[sv] * 3;
      const so = rowOff + sv * 3;
      const x = fullPos[fi], y = fullPos[fi + 1], z = fullPos[fi + 2];
      samples[so] = x;
      samples[so + 1] = y;
      samples[so + 2] = z;
      meanPos[sv * 3] += x;
      meanPos[sv * 3 + 1] += y;
      meanPos[sv * 3 + 2] += z;
    }

    // Mediciones reales sobre la malla completa en A-pose (ya anclada en Y=0)
    const pelvis = groupCentroid(fullPos, gPelvis);
    const spine1 = groupCentroid(fullPos, gSpine1);
    const spine3 = groupCentroid(fullPos, gSpine3);
    const shL = groupCentroid(fullPos, gShoulderL);
    const elbL = groupCentroid(fullPos, gElbowL);
    const thighL = groupCentroid(fullPos, gUpperLegL);
    const kneeL = groupCentroid(fullPos, gKneeL);
    const ankleL = groupCentroid(fullPos, gAnkleL);

    // Cintura oficial de Anny (loop cerrado sobre la malla)
    let waistPerimM = 0;
    let waistY = 0;
    for (let k = 0; k < waistLoop.length; k++) {
      const a = waistLoop[k] * 3;
      const b = waistLoop[(k + 1) % waistLoop.length] * 3;
      waistY += fullPos[a + 1];
      waistPerimM += Math.hypot(fullPos[b] - fullPos[a], fullPos[b + 1] - fullPos[a + 1], fullPos[b + 2] - fullPos[a + 2]);
    }
    waistY = waistLoop.length > 0 ? waistY / waistLoop.length : spine3[1];

    const chestY = spine1[1] * 0.72 + shL[1] * 0.28;
    const hipY = pelvis[1] - 0.015;
    const thighMidY = (thighL[1] + kneeL[1]) * 0.5 + 0.06;
    const calfMidY = (kneeL[1] + ankleL[1]) * 0.5 + 0.05;

    let crotchY = Infinity;
    for (let k = 0; k < crotchVerts.length; k++) {
      const y = fullPos[crotchVerts[k] * 3 + 1];
      if (y < crotchY) crotchY = y;
    }
    const inseamM = Number.isFinite(crotchY) ? Math.max(0, crotchY) : Math.max(0, pelvis[1] - 0.12);

    const armOrigin = [(shL[0] + elbL[0]) * 0.5, (shL[1] + elbL[1]) * 0.5, (shL[2] + elbL[2]) * 0.5];
    const armAxis = [elbL[0] - shL[0], elbL[1] - shL[1], elbL[2] - shL[2]];

    mHeightCm[generated] = heightM * 100;
    mWeightKg[generated] = weightKg;
    mBmi[generated] = bmi;
    mMuscle[generated] = muscle;
    mChestCm[generated] = horizontalSlicePerimeter(fullPos, tris, chestY, chestTorsoMask) * 100;
    mWaistCm[generated] = waistPerimM * 100;
    mHipCm[generated] = horizontalSlicePerimeter(fullPos, tris, hipY, torsoMask) * 100;
    mThighCm[generated] = horizontalSlicePerimeter(fullPos, tris, thighMidY, thighLMask) * 100;
    mCalfCm[generated] = horizontalSlicePerimeter(fullPos, tris, calfMidY, calfLMask) * 100;
    mArmCm[generated] = perpSlicePerimeter(fullPos, tris, armOrigin, armAxis, armLMask) * 100;
    mShoulderCm[generated] = horizontalSliceWidth(fullPos, tris, shL[1]) * 100;
    mInseamCm[generated] = inseamM * 100;

    generated++;
    if (generated % 500 === 0) {
      console.log(`   ... ${generated}/${NUM_SAMPLES} muestras (intentos=${attempts}, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    }
  }

  console.log(`   IMC observado: [${minBmiObserved.toFixed(1)}, ${maxBmiObserved.toFixed(1)}] (m=0: ${maxBmiAtMuscle0.toFixed(1)}, m=0.5: ${maxBmiAtMuscle05.toFixed(1)}, m=1: ${maxBmiAtMuscle1.toFixed(1)})`);

  // Centrar muestras restando la media
  const meanF32 = new Float32Array(dim);
  for (let d = 0; d < dim; d++) {
    meanPos[d] /= NUM_SAMPLES;
    meanF32[d] = meanPos[d];
  }
  for (let s = 0; s < NUM_SAMPLES; s++) {
    const o = s * dim;
    for (let d = 0; d < dim; d++) samples[o + d] -= meanF32[d];
  }

  // Varianza total para calcular % explicado
  let totalVar = 0;
  for (let i = 0; i < samples.length; i++) totalVar += samples[i] * samples[i];
  totalVar /= NUM_SAMPLES;

  // 4) PCA exacta mediante iteración de subespacio en el espacio de muestras N (Q: N x K)
  // K = 24 + 16 = 40; como N=3000 << dim=21000, iterar Q -> W=X^T Q -> Q=X W -> GS(Q) es rápido y estable
  const K = NUM_PCS + OVERSAMPLE;
  console.log(`4) Calculando PCA (${NUM_PCS} componentes, subespacio K=${K}, ${POWER_ITERS} iteraciones)...`);
  let Q = Array.from({ length: K }, () => {
    const col = new Float64Array(NUM_SAMPLES);
    for (let i = 0; i < NUM_SAMPLES; i++) col[i] = randNormal(rng);
    return col;
  });
  orthonormalizeColumns(Q, NUM_SAMPLES, K);

  const W = Array.from({ length: K }, () => new Float64Array(dim));
  const nextQ = Array.from({ length: K }, () => new Float64Array(NUM_SAMPLES));

  for (let it = 0; it < POWER_ITERS; it++) {
    // W = X^T * Q  (dim x K)
    for (let k = 0; k < K; k++) W[k].fill(0);
    for (let s = 0; s < NUM_SAMPLES; s++) {
      const o = s * dim;
      for (let k = 0; k < K; k++) {
        const qsk = Q[k][s];
        if (Math.abs(qsk) < 1e-12) continue;
        const wk = W[k];
        for (let d = 0; d < dim; d++) wk[d] += samples[o + d] * qsk;
      }
    }
    // Q = X * W  (N x K)
    for (let k = 0; k < K; k++) nextQ[k].fill(0);
    for (let s = 0; s < NUM_SAMPLES; s++) {
      const o = s * dim;
      for (let k = 0; k < K; k++) {
        const wk = W[k];
        let acc = 0;
        for (let d = 0; d < dim; d++) acc += samples[o + d] * wk[d];
        nextQ[k][s] = acc;
      }
    }
    Q = nextQ.map((c) => Float64Array.from(c));
    orthonormalizeColumns(Q, NUM_SAMPLES, K);
    console.log(`   Iteración ${it + 1}/${POWER_ITERS} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  }

  // Último paso: proyectar W = X^T * Q y obtener Rayleigh-Ritz (M = W^T * W, K x K)
  for (let k = 0; k < K; k++) W[k].fill(0);
  for (let s = 0; s < NUM_SAMPLES; s++) {
    const o = s * dim;
    for (let k = 0; k < K; k++) {
      const qsk = Q[k][s];
      const wk = W[k];
      for (let d = 0; d < dim; d++) wk[d] += samples[o + d] * qsk;
    }
  }
  const M = Array.from({ length: K }, () => new Float64Array(K));
  for (let i = 0; i < K; i++) {
    for (let j = i; j < K; j++) {
      let dot = 0;
      const wi = W[i], wj = W[j];
      for (let d = 0; d < dim; d++) dot += wi[d] * wj[d];
      M[i][j] = M[j][i] = dot;
    }
  }
  const { values: eigVals, vectors: eigVecs } = jacobiEigen(M, K);

  // Construir componentes principales unitarias u_pc (dim), sigmas σ_pc y scores normalizados z_pc = c_pc / σ_pc
  const pcBasis = Array.from({ length: NUM_PCS }, () => new Float32Array(dim));
  const pcSigmas = new Float64Array(NUM_PCS);
  const pcExplained = new Float64Array(NUM_PCS);
  const scoresZ = Array.from({ length: NUM_PCS }, () => new Float64Array(NUM_SAMPLES));

  let cumVar = 0;
  for (let p = 0; p < NUM_PCS; p++) {
    const ev = eigVals[p];
    const sqrtEv = Math.sqrt(Math.max(1e-12, ev));
    const sigma = Math.sqrt(Math.max(1e-12, ev / NUM_SAMPLES));
    pcSigmas[p] = sigma;
    pcExplained[p] = ev / (NUM_SAMPLES * totalVar);
    cumVar += pcExplained[p];

    const u = pcBasis[p];
    const vec = eigVecs[p];
    for (let d = 0; d < dim; d++) {
      let acc = 0;
      for (let k = 0; k < K; k++) acc += W[k][d] * vec[k];
      u[d] = acc / sqrtEv;
    }
    // Puntuación normalizada z = (x · u) / σ
    const zp = scoresZ[p];
    for (let s = 0; s < NUM_SAMPLES; s++) {
      const o = s * dim;
      let dot = 0;
      for (let d = 0; d < dim; d++) dot += samples[o + d] * u[d];
      zp[s] = dot / sigma;
    }
  }
  console.log(`   Varianza explicada por ${NUM_PCS} PCs: ${(cumVar * 100).toFixed(2)}%`);

  // Error de reconstrucción en mm (por vértice, RMS, media y P95) sobre las 3,000 muestras
  let sumSqErr = 0;
  let sumMeanErr = 0;
  const vertErrs = [];
  const recon = new Float32Array(dim);
  for (let s = 0; s < NUM_SAMPLES; s++) {
    recon.fill(0);
    for (let p = 0; p < NUM_PCS; p++) {
      const c = scoresZ[p][s] * pcSigmas[p];
      const u = pcBasis[p];
      for (let d = 0; d < dim; d++) recon[d] += c * u[d];
    }
    const o = s * dim;
    let sampleMeanErr = 0;
    for (let v = 0; v < nSimpVerts; v++) {
      const dv = v * 3;
      const dx = samples[o + dv] - recon[dv];
      const dy = samples[o + dv + 1] - recon[dv + 1];
      const dz = samples[o + dv + 2] - recon[dv + 2];
      const e2 = dx * dx + dy * dy + dz * dz;
      const eMm = Math.sqrt(e2) * 1000;
      sumSqErr += e2;
      sampleMeanErr += eMm;
      if (s % 10 === 0 && v % 5 === 0) vertErrs.push(eMm);
    }
    sumMeanErr += sampleMeanErr / nSimpVerts;
  }
  vertErrs.sort((a, b) => a - b);
  const rmsMm = Math.sqrt(sumSqErr / (NUM_SAMPLES * nSimpVerts)) * 1000;
  const meanMm = sumMeanErr / NUM_SAMPLES;
  const p95Mm = vertErrs[Math.floor(vertErrs.length * 0.95)];
  console.log(`   Error de reconstrucción (24 PCs): RMS=${rmsMm.toFixed(2)} mm, media=${meanMm.toFixed(2)} mm, P95=${p95Mm.toFixed(2)} mm`);

  // Verificar rango real de IMC alcanzable dentro de ±3σ usando las regresiones lineales
  const regressions = {
    heightCm: fitLinearRegressionOnZ(scoresZ, mHeightCm, NUM_SAMPLES, NUM_PCS),
    weightKg: fitLinearRegressionOnZ(scoresZ, mWeightKg, NUM_SAMPLES, NUM_PCS),
    bmi: fitLinearRegressionOnZ(scoresZ, mBmi, NUM_SAMPLES, NUM_PCS),
    muscle: fitLinearRegressionOnZ(scoresZ, mMuscle, NUM_SAMPLES, NUM_PCS),
    chestCm: fitLinearRegressionOnZ(scoresZ, mChestCm, NUM_SAMPLES, NUM_PCS),
    waistCm: fitLinearRegressionOnZ(scoresZ, mWaistCm, NUM_SAMPLES, NUM_PCS),
    hipCm: fitLinearRegressionOnZ(scoresZ, mHipCm, NUM_SAMPLES, NUM_PCS),
    thighCm: fitLinearRegressionOnZ(scoresZ, mThighCm, NUM_SAMPLES, NUM_PCS),
    armCm: fitLinearRegressionOnZ(scoresZ, mArmCm, NUM_SAMPLES, NUM_PCS),
    calfCm: fitLinearRegressionOnZ(scoresZ, mCalfCm, NUM_SAMPLES, NUM_PCS),
    inseamCm: fitLinearRegressionOnZ(scoresZ, mInseamCm, NUM_SAMPLES, NUM_PCS),
    shoulderWidthCm: fitLinearRegressionOnZ(scoresZ, mShoulderCm, NUM_SAMPLES, NUM_PCS),
  };
  for (const [k, r] of Object.entries(regressions)) {
    console.log(`   Regresión ${k.padEnd(16)}: R²=${r.r2.toFixed(3)}, RMSE=${r.rmse}`);
  }

  // 5) Guardar GLB con 24 morph targets bipolares (y para mujer: bust_min/bust_max aislados exactos de Anny)
  console.log(`5) Empaquetando ${path.relative(process.cwd(), OUT_GLB)}...`);
  const doc = new Document();
  const buffer = doc.createBuffer('anny_pca_buf');
  const normals = computeVertexNormals(meanF32, simpTris);

  const posAcc = doc.createAccessor('base_pos').setType('VEC3').setArray(meanF32).setBuffer(buffer);
  const normAcc = doc.createAccessor('base_norm').setType('VEC3').setArray(normals).setBuffer(buffer);
  const idxAcc = doc.createAccessor('base_idx').setType('SCALAR').setArray(simpTris).setBuffer(buffer);

  const mat = doc.createMaterial('AnnyMannequin')
    .setBaseColorFactor([0.847, 0.827, 0.796, 1.0])
    .setRoughnessFactor(0.62)
    .setMetallicFactor(0.02);

  const prim = doc.createPrimitive()
    .setAttribute('POSITION', posAcc)
    .setAttribute('NORMAL', normAcc)
    .setIndices(idxAcc)
    .setMaterial(mat);

  const targetNames = [];
  for (let p = 0; p < NUM_PCS; p++) {
    const tName = `pc_${String(p).padStart(2, '0')}`;
    targetNames.push(tName);
    const scale = 3 * pcSigmas[p]; // w ∈ [-1, +1] => z ∈ [-3, +3]
    const delta = new Float32Array(dim);
    const u = pcBasis[p];
    for (let d = 0; d < dim; d++) delta[d] = u[d] * scale;
    const tPosAcc = doc.createAccessor(`t_${tName}`).setType('VEC3').setArray(delta).setBuffer(buffer);
    const target = doc.createPrimitiveTarget(tName).setAttribute('POSITION', tPosAcc);
    prim.addTarget(target);
  }

  let bustConfig = undefined;
  if (IS_FEMALE) {
    const bustMinSparse = loadSparseTarget(
      path.join(targetsDir, 'breast/female-young-averagemuscle-averageweight-mincup-averagefirmness.target.gz'),
      origToCompact
    );
    const bustMaxSparse = loadSparseTarget(
      path.join(targetsDir, 'breast/female-young-averagemuscle-averageweight-maxcup-averagefirmness.target.gz'),
      origToCompact
    );
    const packSparseToSimp = (sparse, name) => {
      const delta = new Float32Array(dim);
      if (sparse) {
        const { ids, deltas } = sparse;
        for (let k = 0; k < ids.length; k++) {
          const sv = fullToSimp[ids[k]];
          if (sv < 0) continue;
          const o = sv * 3;
          const d = k * 3;
          delta[o] = deltas[d];
          delta[o + 1] = deltas[d + 1];
          delta[o + 2] = deltas[d + 2];
        }
      }
      targetNames.push(name);
      const tPosAcc = doc.createAccessor(`t_${name}`).setType('VEC3').setArray(delta).setBuffer(buffer);
      prim.addTarget(doc.createPrimitiveTarget(name).setAttribute('POSITION', tPosAcc));
    };
    packSparseToSimp(bustMinSparse, 'bust_min');
    packSparseToSimp(bustMaxSparse, 'bust_max');
    bustConfig = {
      minTargetName: 'bust_min',
      maxTargetName: 'bust_max',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.02,
    };
  }

  const mesh = doc.createMesh('AnnyBody').addPrimitive(prim);
  mesh.setWeights(new Array(targetNames.length).fill(0));
  mesh.setExtras({ targetNames });

  const node = doc.createNode('AnnyBodyNode').setMesh(mesh);
  const scene = doc.createScene('Scene').addChild(node);
  doc.getRoot().setDefaultScene(scene);

  await doc.transform(dedup(), prune());

  const io = new NodeIO();
  await io.write(OUT_GLB, doc);
  const glbBytes = fs.statSync(OUT_GLB).size;

  // Guardar JSON de configuración PCA + regresiones + métricas
  // Nota: también incluimos la altura min/max de la base y la tabla de IMC máximo real por musculatura
  const muscleBmiBins = [0, 0.25, 0.5, 0.75, 1.0].map((mc) => {
    let maxB = 0;
    for (let i = 0; i < NUM_SAMPLES; i++) {
      if (Math.abs(mMuscle[i] - mc) <= 0.125 && mBmi[i] > maxB) maxB = mBmi[i];
    }
    return { muscle: mc, maxBmi: +maxB.toFixed(1) };
  });

  const meanBounds = computeSignedVolumeAndBounds(meanRef, tris);
  const meanHeightM = meanBounds.heightM;

  // Índices de vértices de la entrepierna mapeados a la malla simplificada (para medición en vivo)
  const simpCrotchCandidates = [];
  for (let sv = 0; sv < nSimpVerts; sv++) {
    const x = Math.abs(meanF32[sv * 3]);
    const y = meanF32[sv * 3 + 1];
    if (x < 0.025 && y >= 0.70 && y <= 0.88) simpCrotchCandidates.push({ sv, y });
  }
  simpCrotchCandidates.sort((a, b) => a.y - b.y);
  const simpCrotchVerts = simpCrotchCandidates.slice(0, 8).map((c) => c.sv);

  // Altura media de cintura en chestInit (ya anclado en Y=0)
  let meanWaistY = 0;
  for (let k = 0; k < waistLoop.length; k++) meanWaistY += chestInit[waistLoop[k] * 3 + 1];
  meanWaistY = waistLoop.length > 0 ? meanWaistY / waistLoop.length : refSpine3[1];

  const config = {
    schemaVersion: 1,
    gender: GENDER,
    source: 'naver/anny (Apache 2.0, datos MPFB2 CC0)',
    modelUrl: IS_FEMALE ? './anny/anny_female_pca.glb' : './anny/anny_male_pca.glb',
    pose: 'A-pose',
    sampleCount: NUM_SAMPLES,
    densityKgPerM3: BODY_DENSITY_KG_M3,
    mesh: {
      vertices: nSimpVerts,
      triangles: nSimpTris,
      fileSizeBytes: glbBytes,
      morphTargets: targetNames.length,
      bipolarMaxSigma: 3,
      targetNames,
    },
    pca: {
      components: NUM_PCS,
      explainedVarianceRatio: Array.from(pcExplained).map((v) => +v.toFixed(6)),
      cumulativeExplainedVariance: +cumVar.toFixed(6),
      mean: Array.from({ length: NUM_PCS }, () => 0),
      sigma: Array.from(pcSigmas).map((v) => +v.toFixed(6)),
      reconstructionErrorMm: {
        rms: +rmsMm.toFixed(2),
        mean: +meanMm.toFixed(2),
        p95: +p95Mm.toFixed(2),
      },
    },
    ranges: {
      heightM: { min: HEIGHT_MIN, max: HEIGHT_MAX, default: HEIGHT_DEFAULT, step: 0.01 },
      bmi: {
        min: 16.0,
        max: +maxBmiObserved.toFixed(1),
        observedMin: +minBmiObserved.toFixed(1),
        observedMax: +maxBmiObserved.toFixed(1),
        byMuscle: muscleBmiBins,
      },
      muscle: { min: 0.0, max: 1.0, default: 0.5, step: 0.02 },
    },
    ...(bustConfig ? { bust: bustConfig } : {}),
    landmarks: {
      crotchVerts: simpCrotchVerts,
      shoulderYRest: +refShL[1].toFixed(4),
      chestYRest: +(refSpine1[1] * 0.72 + refShL[1] * 0.28).toFixed(4),
      waistYRest: +meanWaistY.toFixed(4),
      hipYRest: +(refPelvis[1] - 0.015).toFixed(4),
      shoulderXAbs: +refShL[0].toFixed(4),
      heightRestM: +meanHeightM.toFixed(4),
    },
    regressions,
  };

  fs.writeFileSync(OUT_JSON, JSON.stringify(config, null, 2));
  console.log(`Listo en ${((Date.now() - t0) / 1000).toFixed(1)} s!`);
  console.log(`  GLB: ${(glbBytes / (1024 * 1024)).toFixed(2)} MB (${glbBytes} bytes), ${nSimpTris} tris, ${nSimpVerts} verts, ${NUM_PCS} morphs`);
  console.log(`  JSON: ${OUT_JSON}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
