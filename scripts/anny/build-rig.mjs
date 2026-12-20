/**
 * Extrae el esqueleto y pesos de skinning oficiales de Anny (rig.game_engine.json +
 * weights.game_engine.json) mapeados 1:1 a la topología simplificada de 7,002 vértices
 * para Hombre y Mujer.
 *
 * Además ajusta por OLS (sobre 1,200 muestras Anny) la posición de cada articulación
 * (head/tail de cada hueso) respecto a los 24 componentes PCA + escala Y, permitiendo
 * aplicar poses anatómicas en tiempo real sobre cualquier altura, peso, musculatura o género.
 *
 * Salidas:
 *   public/anny/anny-male-rig.json
 *   public/anny/anny-female-rig.json
 */
import { NodeIO } from '@gltf-transform/core';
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
const ANNY_DATA_DIR = process.env.ANNY_DATA_DIR || '/tmp/anny/src/anny/data/mpfb2';
const GLB_PATH = path.resolve(IS_FEMALE ? 'public/anny/anny_female_pca.glb' : 'public/anny/anny_male_pca.glb');
const CFG_PATH = path.resolve(IS_FEMALE ? 'public/anny/anny-female-pca.config.json' : 'public/anny/anny-pca.config.json');
const OUT_JSON = path.resolve(IS_FEMALE ? 'public/anny/anny-female-rig.json' : 'public/anny/anny-male-rig.json');

const FINGER_PREFIXES = ['thumb_', 'index_', 'middle_', 'ring_', 'pinky_'];
const isFingerBone = (name) => FINGER_PREFIXES.some((p) => name.startsWith(p));

const NUM_SAMPLES = 1200;
const HEIGHT_MIN = IS_FEMALE ? 1.45 : 1.50;
const HEIGHT_MAX = IS_FEMALE ? 1.90 : 2.00;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function createRng(seed = 20261221) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randNormal(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function loadRawAndBody(dataDir) {
  const objText = fs.readFileSync(path.join(dataDir, '3dobjs/base.obj'), 'utf8');
  const rawVerts = [];
  const bodyFaces = [];
  let curGroup = '';
  for (const line of objText.split('\n')) {
    if (line.startsWith('v ')) {
      const p = line.trim().split(/\s+/);
      rawVerts.push([+p[1] * 0.1, +p[2] * 0.1, +p[3] * 0.1]);
    } else if (line.startsWith('g ')) {
      curGroup = line.trim().slice(2).trim();
    } else if (line.startsWith('f ') && curGroup === 'body') {
      bodyFaces.push(line.trim().split(/\s+/).slice(1).map((s) => parseInt(s.split('/')[0], 10) - 1));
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

  const rawPos = new Float32Array(rawVerts.length * 3);
  for (let i = 0; i < rawVerts.length; i++) {
    rawPos[i * 3] = rawVerts[i][0];
    rawPos[i * 3 + 1] = rawVerts[i][1];
    rawPos[i * 3 + 2] = rawVerts[i][2];
  }

  const bodyPos = new Float32Array(compactToOrig.length * 3);
  for (let i = 0; i < compactToOrig.length; i++) {
    const oi = compactToOrig[i] * 3;
    bodyPos[i * 3] = rawPos[oi];
    bodyPos[i * 3 + 1] = rawPos[oi + 1];
    bodyPos[i * 3 + 2] = rawPos[oi + 2];
  }

  let signedVol = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const ia = tris[t] * 3, ib = tris[t + 1] * 3, ic = tris[t + 2] * 3;
    signedVol += (
      bodyPos[ia] * (bodyPos[ib + 1] * bodyPos[ic + 2] - bodyPos[ib + 2] * bodyPos[ic + 1]) +
      bodyPos[ia + 1] * (bodyPos[ib + 2] * bodyPos[ic] - bodyPos[ib] * bodyPos[ic + 2]) +
      bodyPos[ia + 2] * (bodyPos[ib] * bodyPos[ic + 1] - bodyPos[ib + 1] * bodyPos[ic])
    ) / 6;
  }
  if (signedVol < 0) {
    for (let t = 0; t < tris.length; t += 3) {
      const tmp = tris[t + 1];
      tris[t + 1] = tris[t + 2];
      tris[t + 2] = tmp;
    }
  }

  return { rawPos, nRaw: rawVerts.length, bodyPos, nBody: compactToOrig.length, origToCompact, compactToOrig, tris: new Uint32Array(tris) };
}

function loadRawTarget(fullPath) {
  if (!fs.existsSync(fullPath)) return null;
  const txt = zlib.gunzipSync(fs.readFileSync(fullPath)).toString('utf8');
  const ids = [];
  const deltas = [];
  for (const line of txt.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const p = t.split(/\s+/);
    ids.push(parseInt(p[0], 10));
    deltas.push(+p[1] * 0.1, +p[2] * 0.1, +p[3] * 0.1);
  }
  return { ids: Int32Array.from(ids), deltas: Float32Array.from(deltas) };
}

function addTarget(pos, target, weight) {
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

function solveLinearSystem(A, B) {
  const n = A.length;
  const m = B[0].length;
  const M = A.map((r) => Float64Array.from(r));
  const X = B.map((r) => Float64Array.from(r));
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    [M[col], M[piv]] = [M[piv], M[col]];
    [X[col], X[piv]] = [X[piv], X[col]];
    const diag = M[col][col] || 1e-12;
    for (let c = col; c < n; c++) M[col][c] /= diag;
    for (let c = 0; c < m; c++) X[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-15) continue;
      for (let c = col; c < n; c++) M[r][c] -= f * M[col][c];
      for (let c = 0; c < m; c++) X[r][c] -= f * X[col][c];
    }
  }
  return X;
}

async function main() {
  const t0 = Date.now();
  await MeshoptSimplifier.ready;

  const { rawPos, nRaw, bodyPos, nBody, compactToOrig, tris } = loadRawAndBody(ANNY_DATA_DIR);
  const rawGroups = JSON.parse(fs.readFileSync(path.join(ANNY_DATA_DIR, 'mesh_metadata/basemesh_vertex_groups.json'), 'utf8'));
  const rigJson = JSON.parse(fs.readFileSync(path.join(ANNY_DATA_DIR, 'rigs/standard/rig.game_engine.json'), 'utf8'));
  const weightsJson = JSON.parse(fs.readFileSync(path.join(ANNY_DATA_DIR, 'rigs/standard/weights.game_engine.json'), 'utf8')).weights;
  const config = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));

  // Cargar GLB actual (base + pc_00..pc_23)
  const io = new NodeIO();
  const doc = await io.read(GLB_PATH);
  const mesh = doc.getRoot().listMeshes()[0];
  const prim = mesh.listPrimitives()[0];
  const glbPos = prim.getAttribute('POSITION').getArray();
  const glbIdx = prim.getIndices().getArray();
  const nSimpVerts = glbPos.length / 3;
  const targetNames = mesh.getExtras()?.targetNames ?? config.mesh.targetNames;
  const pcTargets = [];
  for (let p = 0; p < 24; p++) {
    const tName = `pc_${String(p).padStart(2, '0')}`;
    const ti = targetNames.indexOf(tName);
    pcTargets.push(prim.listTargets()[ti].getAttribute('POSITION').getArray());
  }

  // Reconstruir mapeo exacto simpToFull[0..7001] -> origVert[0..19157]
  const meanRefBody = new Float32Array(bodyPos);
  const bodyLoad = (relPath) => {
    const raw = loadRawTarget(relPath);
    if (!raw) return null;
    // Convertir a índices body (0..13379) solo para la simplificación de referencia
    const origToBody = new Int32Array(nRaw).fill(-1);
    for (let i = 0; i < nBody; i++) origToBody[compactToOrig[i]] = i;
    const ids = [];
    const deltas = [];
    for (let k = 0; k < raw.ids.length; k++) {
      const bi = origToBody[raw.ids[k]];
      if (bi < 0) continue;
      ids.push(bi);
      deltas.push(raw.deltas[k * 3], raw.deltas[k * 3 + 1], raw.deltas[k * 3 + 2]);
    }
    return { ids: Int32Array.from(ids), deltas: Float32Array.from(deltas) };
  };

  for (const [age, wa] of [['young', 0.9], ['old', 0.1]]) {
    for (const r of ['african', 'asian', 'caucasian']) {
      addTarget(meanRefBody, bodyLoad(path.join(ANNY_DATA_DIR, `targets/macrodetails/${r}-${GENDER}-${age}.target.gz`)), wa / 3);
    }
    addTarget(meanRefBody, bodyLoad(path.join(ANNY_DATA_DIR, `targets/macrodetails/universal-${GENDER}-${age}-averagemuscle-averageweight.target.gz`)), wa);
  }

  const [simpOrig] = MeshoptSimplifier.simplify(tris, meanRefBody, 3, 14000 * 3, 0.05);
  const fullToSimp = new Int32Array(nBody).fill(-1);
  const simpToOrig = new Int32Array(nSimpVerts);
  const simpTris = new Uint32Array(simpOrig.length);
  let svCount = 0;
  for (let i = 0; i < simpOrig.length; i++) {
    const fi = simpOrig[i];
    if (fullToSimp[fi] === -1) {
      const sv = svCount++;
      fullToSimp[fi] = sv;
      simpToOrig[sv] = compactToOrig[fi];
    }
    simpTris[i] = fullToSimp[fi];
  }
  let mismatch = 0;
  for (let i = 0; i < glbIdx.length; i++) if (glbIdx[i] !== simpTris[i]) mismatch++;
  if (mismatch !== 0) throw new Error(`Desajuste topológico inesperada: ${mismatch}`);

  // 1) Construir jerarquía de 23 huesos principales (colapsando falanges en hand_l / hand_r)
  const rawNames = Object.keys(rigJson);
  const rootName = rawNames.find((b) => !rigJson[b].parent);
  const majorNames = [];
  const majorParents = [];
  function dfs(name, parentId) {
    if (!isFingerBone(name)) {
      const id = majorNames.length;
      majorNames.push(name);
      majorParents.push(parentId);
      for (const cand of rawNames) {
        if (rigJson[cand].parent === name) dfs(cand, id);
      }
    } else {
      for (const cand of rawNames) {
        if (rigJson[cand].parent === name) dfs(cand, parentId);
      }
    }
  }
  dfs(rootName, -1);

  const boneIndexMap = new Map(majorNames.map((n, i) => [n, i]));
  const mapToMajorBone = (name) => {
    let cur = name;
    while (cur && !boneIndexMap.has(cur)) {
      cur = rigJson[cur]?.parent ?? '';
    }
    return boneIndexMap.get(cur) ?? 0;
  };

  // 2) Transferir pesos exactos para los 7,002 vértices (top 4 por vértice, uint8 normalizados a 255)
  const perVertAccum = Array.from({ length: nSimpVerts }, () => new Map());
  const origToSimp = new Int32Array(nRaw).fill(-1);
  for (let sv = 0; sv < nSimpVerts; sv++) origToSimp[simpToOrig[sv]] = sv;

  for (const [rawBone, pairs] of Object.entries(weightsJson)) {
    const majorIdx = mapToMajorBone(rawBone);
    for (const [origIdx, w] of pairs) {
      const sv = origToSimp[origIdx];
      if (sv < 0 || w <= 0) continue;
      perVertAccum[sv].set(majorIdx, (perVertAccum[sv].get(majorIdx) ?? 0) + w);
    }
  }

  const skinIndices = new Uint8Array(nSimpVerts * 4);
  const skinWeightsU8 = new Uint8Array(nSimpVerts * 4);
  for (let sv = 0; sv < nSimpVerts; sv++) {
    const entries = [...perVertAccum[sv].entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = entries.reduce((s, e) => s + e[1], 0) || 1;
    let qSum = 0;
    for (let k = 0; k < entries.length; k++) {
      skinIndices[sv * 4 + k] = entries[k][0];
      const q = Math.round((entries[k][1] / sum) * 255);
      skinWeightsU8[sv * 4 + k] = q;
      qSum += q;
    }
    if (entries.length > 0 && qSum !== 255) {
      skinWeightsU8[sv * 4] = Math.max(0, Math.min(255, skinWeightsU8[sv * 4] + (255 - qSum)));
    }
  }

  // 3) Resolver índices de vértices raw para head & tail de cada hueso
  const expandRawGroup = (name) => {
    const g = rawGroups[name];
    if (!g) return [];
    const out = [];
    for (const it of g) {
      if (Array.isArray(it)) { for (let i = it[0]; i <= it[1]; i++) out.push(i); }
      else out.push(it);
    }
    return out;
  };
  const boneHeadVerts = majorNames.map((n) => {
    const h = rigJson[n].head;
    if (h.strategy === 'CUBE') return expandRawGroup(h.cube_name);
    if (h.strategy === 'MEAN') return h.vertex_indices;
    return [h.vertex_index];
  });
  const boneTailVerts = majorNames.map((n) => {
    const t = rigJson[n].tail;
    if (t.strategy === 'CUBE') return expandRawGroup(t.cube_name);
    if (t.strategy === 'MEAN') return t.vertex_indices;
    return [t.vertex_index];
  });

  // 4) Precalcular norm^2 de cada morph pc_k para proyección rápida exacta (los PCs son ortogonales!)
  const pcNorm2 = new Float64Array(24);
  for (let p = 0; p < 24; p++) {
    const tp = pcTargets[p];
    let n2 = 0;
    for (let i = 0; i < tp.length; i++) n2 += tp[i] * tp[i];
    pcNorm2[p] = n2 || 1;
  }

  // Cargar todos los macrodetails + local targets en espacio RAW (19,158 verts)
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
        macro[key] = loadRawTarget(path.join(macroDir, `universal-${GENDER}-${key}.target.gz`));
        for (const hKey of ['minheight', 'maxheight']) {
          macro[`${key}-${hKey}`] = loadRawTarget(path.join(macroDir, `height/${GENDER}-${key}-${hKey}.target.gz`));
        }
        for (const pKey of ['idealproportions', 'uncommonproportions']) {
          macro[`${key}-${pKey}`] = loadRawTarget(path.join(macroDir, `proportions/${GENDER}-${key}-${pKey}.target.gz`));
        }
      }
    }
    for (const r of races) {
      macro[`race-${r}-${age}`] = loadRawTarget(path.join(macroDir, `${r}-${GENDER}-${age}.target.gz`));
    }
  }

  const localSpecs = [
    { amp: 0.45, neg: ['torso/measure-waist-circ-decr'], pos: ['torso/measure-waist-circ-incr'] },
    { amp: 0.45, neg: ['torso/measure-hips-circ-decr'], pos: ['torso/measure-hips-circ-incr'] },
    { amp: 0.45, neg: ['torso/measure-bust-circ-decr'], pos: ['torso/measure-bust-circ-incr'] },
    { amp: 0.45, neg: ['torso/measure-shoulder-dist-decr'], pos: ['torso/measure-shoulder-dist-incr'] },
    { amp: 0.35, neg: ['torso/torso-scale-depth-decr'], pos: ['torso/torso-scale-depth-incr'] },
    { amp: 0.35, neg: ['torso/torso-scale-horiz-decr'], pos: ['torso/torso-scale-horiz-incr'] },
    { amp: 0.40, neg: ['torso/torso-vshape-decr'], pos: ['torso/torso-vshape-incr'] },
    { amp: 0.40, neg: ['torso/torso-muscle-pectoral-decr'], pos: ['torso/torso-muscle-pectoral-incr'] },
    { amp: 0.40, neg: ['torso/torso-muscle-dorsi-decr'], pos: ['torso/torso-muscle-dorsi-incr'] },
    { amp: 0.40, neg: ['stomach/stomach-tone-decr'], pos: ['stomach/stomach-tone-incr'] },
    { amp: 0.45, neg: ['buttocks/buttocks-volume-decr'], pos: ['buttocks/buttocks-volume-incr'] },
    { amp: 0.35, neg: ['hip/hip-scale-horiz-decr'], pos: ['hip/hip-scale-horiz-incr'] },
    { amp: 0.35, neg: ['hip/hip-scale-depth-decr'], pos: ['hip/hip-scale-depth-incr'] },
    { amp: 0.45, neg: ['legs/measure-thigh-circ-decr'], pos: ['legs/measure-thigh-circ-incr'] },
    { amp: 0.45, neg: ['legs/measure-calf-circ-decr'], pos: ['legs/measure-calf-circ-incr'] },
    { amp: 0.45, neg: ['legs/l-upperleg-fat-decr', 'legs/r-upperleg-fat-decr'], pos: ['legs/l-upperleg-fat-incr', 'legs/r-upperleg-fat-incr'] },
    { amp: 0.45, neg: ['legs/l-upperleg-muscle-decr', 'legs/r-upperleg-muscle-decr'], pos: ['legs/l-upperleg-muscle-incr', 'legs/r-upperleg-muscle-incr'] },
    { amp: 0.45, neg: ['legs/l-lowerleg-fat-decr', 'legs/r-lowerleg-fat-decr'], pos: ['legs/l-lowerleg-fat-incr', 'legs/r-lowerleg-fat-incr'] },
    { amp: 0.45, neg: ['legs/l-lowerleg-muscle-decr', 'legs/r-lowerleg-muscle-decr'], pos: ['legs/l-lowerleg-muscle-incr', 'legs/r-lowerleg-muscle-incr'] },
    { amp: 0.45, neg: ['arms/measure-upperarm-circ-decr'], pos: ['arms/measure-upperarm-circ-incr'] },
    { amp: 0.45, neg: ['arms/l-upperarm-fat-decr', 'arms/r-upperarm-fat-decr'], pos: ['arms/l-upperarm-fat-incr', 'arms/r-upperarm-fat-incr'] },
    { amp: 0.45, neg: ['arms/l-upperarm-muscle-decr', 'arms/r-upperarm-muscle-decr'], pos: ['arms/l-upperarm-muscle-incr', 'arms/r-upperarm-muscle-incr'] },
    { amp: 0.40, neg: ['arms/l-lowerarm-fat-decr', 'arms/r-lowerarm-fat-decr'], pos: ['arms/l-lowerarm-fat-incr', 'arms/r-lowerarm-fat-incr'] },
    { amp: 0.40, neg: ['arms/l-lowerarm-muscle-decr', 'arms/r-lowerarm-muscle-decr'], pos: ['arms/l-lowerarm-muscle-incr', 'arms/r-lowerarm-muscle-incr'] },
    { amp: 0.40, neg: ['arms/l-upperarm-shoulder-muscle-decr', 'arms/r-upperarm-shoulder-muscle-decr'], pos: ['arms/l-upperarm-shoulder-muscle-incr', 'arms/r-upperarm-shoulder-muscle-incr'] },
    { amp: 0.50, neg: ['legs/upperlegs-height-decr', 'legs/lowerlegs-height-decr'], pos: ['legs/upperlegs-height-incr', 'legs/lowerlegs-height-incr'] },
  ];
  const targetsDir = path.join(ANNY_DATA_DIR, 'targets');
  const localGroups = localSpecs.map((s) => ({
    amp: s.amp,
    neg: s.neg.map((p) => loadRawTarget(path.join(targetsDir, `${p}.target.gz`))).filter(Boolean),
    pos: s.pos.map((p) => loadRawTarget(path.join(targetsDir, `${p}.target.gz`))).filter(Boolean),
  }));

  function evalRawBody(out, { ageOldW, muscle, weight, heightParam, proportions, localVals }) {
    out.set(rawPos);
    const ages = [['young', 1 - ageOldW], ['old', ageOldW]];
    const muscles = muscle <= 0.5
      ? [['minmuscle', 1 - 2 * muscle], ['averagemuscle', 2 * muscle]]
      : [['averagemuscle', 2 - 2 * muscle], ['maxmuscle', 2 * muscle - 1]];
    const weights = weight <= 0.5
      ? [['minweight', 1 - 2 * weight], ['averageweight', 2 * weight]]
      : [['averageweight', 2 - 2 * weight], ['maxweight', 2 * weight - 1]];
    const hMinW = heightParam < 0.5 ? 1 - 2 * heightParam : 0;
    const hMaxW = heightParam > 0.5 ? 2 * heightParam - 1 : 0;
    const pIdealW = proportions < 0.5 ? 1 - 2 * proportions : 0;
    const pUncommonW = proportions > 0.5 ? 2 * proportions - 1 : 0;

    for (const [age, wa] of ages) {
      if (wa < 1e-6) continue;
      for (const r of races) addTarget(out, macro[`race-${r}-${age}`], wa / races.length);
      for (const [m, wm] of muscles) {
        if (wm < 1e-6) continue;
        for (const [wt, ww] of weights) {
          if (ww < 1e-6) continue;
          const w = wa * wm * ww;
          const k = `${age}-${m}-${wt}`;
          addTarget(out, macro[k], w);
          if (hMinW > 1e-6) addTarget(out, macro[`${k}-minheight`], w * hMinW);
          if (hMaxW > 1e-6) addTarget(out, macro[`${k}-maxheight`], w * hMaxW);
          if (pIdealW > 1e-6) addTarget(out, macro[`${k}-idealproportions`], w * pIdealW);
          if (pUncommonW > 1e-6) addTarget(out, macro[`${k}-uncommonproportions`], w * pUncommonW);
        }
      }
    }
    for (let g = 0; g < localGroups.length; g++) {
      const val = localVals[g];
      if (Math.abs(val) < 1e-6) continue;
      const list = val > 0 ? localGroups[g].pos : localGroups[g].neg;
      const w = Math.abs(val);
      for (const t of list) addTarget(out, t, w);
    }
  }

  // 5) Muestrear NUM_SAMPLES cuerpos, proyectar sobre los 24 morphs PCA del GLB y ajustar OLS para heads/tails
  const rng = createRng(IS_FEMALE ? 20261222 : 20261221);
  const fullPos = new Float32Array(nRaw * 3);
  const localVals = new Float32Array(localGroups.length);
  const nBones = majorNames.length;
  const nJointDims = nBones * 6; // head xyz + tail xyz

  const XtX = Array.from({ length: 25 }, () => new Float64Array(25));
  const XtY = Array.from({ length: 25 }, () => new Float64Array(nJointDims));
  const YAll = new Float32Array(NUM_SAMPLES * nJointDims);
  const WAll = new Float64Array(NUM_SAMPLES * 25);

  const avgVertGroup = (pos, ids) => {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < ids.length; i++) {
      const o = ids[i] * 3;
      x += pos[o]; y += pos[o + 1]; z += pos[o + 2];
    }
    const n = ids.length || 1;
    return [x / n, y / n, z / n];
  };

  console.log(`Generando ${NUM_SAMPLES} muestras (${GENDER}) para regresión exacta de articulaciones...`);
  for (let s = 0; s < NUM_SAMPLES; s++) {
    const targetH = HEIGHT_MIN + rng() * (HEIGHT_MAX - HEIGHT_MIN);
    const ageOldW = rng() * 0.25;
    const muscle = rng();
    const weight = Math.pow(rng(), 0.72);
    const proportions = clamp(0.5 + randNormal(rng) * 0.14, 0.15, 0.85);
    const hp = clamp((targetH - HEIGHT_MIN) / (HEIGHT_MAX - HEIGHT_MIN), 0, 1);
    for (let g = 0; g < localGroups.length; g++) {
      localVals[g] = clamp(randNormal(rng) * (localGroups[g].amp * 0.55), -localGroups[g].amp, localGroups[g].amp);
    }
    evalRawBody(fullPos, { ageOldW, muscle, weight, heightParam: hp, proportions, localVals });

    // Anclar Y min en 0 sobre vértices body (como hace build-anny-pca)
    let minY = Infinity;
    for (let sv = 0; sv < nSimpVerts; sv++) {
      const y = fullPos[simpToOrig[sv] * 3 + 1];
      if (y < minY) minY = y;
    }
    for (let i = 0; i < nRaw; i++) fullPos[i * 3 + 1] -= minY;

    // Proyectar delta respecto a glbPos sobre los 24 morph targets del GLB
    const xRow = new Float64Array(25);
    xRow[0] = 1;
    for (let p = 0; p < 24; p++) {
      const tp = pcTargets[p];
      let dot = 0;
      for (let sv = 0; sv < nSimpVerts; sv++) {
        const oi = simpToOrig[sv] * 3;
        const gi = sv * 3;
        dot += (fullPos[oi] - glbPos[gi]) * tp[gi]
          + (fullPos[oi + 1] - glbPos[gi + 1]) * tp[gi + 1]
          + (fullPos[oi + 2] - glbPos[gi + 2]) * tp[gi + 2];
      }
      xRow[p + 1] = dot / pcNorm2[p];
    }

    const yRow = new Float64Array(nJointDims);
    for (let b = 0; b < nBones; b++) {
      const h = avgVertGroup(fullPos, boneHeadVerts[b]);
      const t = avgVertGroup(fullPos, boneTailVerts[b]);
      yRow[b * 6 + 0] = h[0]; yRow[b * 6 + 1] = h[1]; yRow[b * 6 + 2] = h[2];
      yRow[b * 6 + 3] = t[0]; yRow[b * 6 + 4] = t[1]; yRow[b * 6 + 5] = t[2];
    }

    WAll.set(xRow, s * 25);
    for (let d = 0; d < nJointDims; d++) YAll[s * nJointDims + d] = yRow[d];
    for (let r = 0; r < 25; r++) {
      for (let c = r; c < 25; c++) XtX[r][c] += xRow[r] * xRow[c];
      for (let d = 0; d < nJointDims; d++) XtY[r][d] += xRow[r] * yRow[d];
    }
  }
  for (let r = 0; r < 25; r++) for (let c = 0; c < r; c++) XtX[r][c] = XtX[c][r];
  for (let r = 1; r < 25; r++) XtX[r][r] += 1e-4;

  const B = solveLinearSystem(XtX, XtY); // 25 x nJointDims

  // Medir error de reconstrucción de articulaciones en mm
  let sumErrSq = 0;
  let maxErrMm = 0;
  for (let s = 0; s < NUM_SAMPLES; s++) {
    for (let b = 0; b < nBones; b++) {
      for (let end = 0; end < 2; end++) {
        const off = b * 6 + end * 3;
        let dx = 0, dy = 0, dz = 0;
        for (let r = 0; r < 25; r++) {
          const w = WAll[s * 25 + r];
          dx += w * B[r][off];
          dy += w * B[r][off + 1];
          dz += w * B[r][off + 2];
        }
        const err = Math.hypot(
          dx - YAll[s * nJointDims + off],
          dy - YAll[s * nJointDims + off + 1],
          dz - YAll[s * nJointDims + off + 2]
        ) * 1000;
        sumErrSq += err * err;
        if (err > maxErrMm) maxErrMm = err;
      }
    }
  }
  const rmsMm = Math.sqrt(sumErrSq / (NUM_SAMPLES * nBones * 2));
  console.log(`Error reconstrucción articulaciones (${GENDER}): RMS=${rmsMm.toFixed(2)} mm, max=${maxErrMm.toFixed(2)} mm (${((Date.now() - t0) / 1000).toFixed(1)} s)`);

  // Empaquetar salida compacta
  const bones = majorNames.map((name, b) => {
    const baseHead = [B[0][b * 6 + 0], B[0][b * 6 + 1], B[0][b * 6 + 2]].map((v) => +v.toFixed(5));
    const baseTail = [B[0][b * 6 + 3], B[0][b * 6 + 4], B[0][b * 6 + 5]].map((v) => +v.toFixed(5));
    const headPc = [];
    const tailPc = [];
    for (let p = 0; p < 24; p++) {
      headPc.push(
        +B[p + 1][b * 6 + 0].toFixed(5),
        +B[p + 1][b * 6 + 1].toFixed(5),
        +B[p + 1][b * 6 + 2].toFixed(5)
      );
      tailPc.push(
        +B[p + 1][b * 6 + 3].toFixed(5),
        +B[p + 1][b * 6 + 4].toFixed(5),
        +B[p + 1][b * 6 + 5].toFixed(5)
      );
    }
    return {
      name,
      parent: majorParents[b],
      roll: +rigJson[name].roll.toFixed(6),
      baseHead,
      baseTail,
      headPc,
      tailPc,
    };
  });

  const payload = {
    schemaVersion: 1,
    gender: GENDER,
    vertexCount: nSimpVerts,
    boneCount: nBones,
    jointRmsMm: +rmsMm.toFixed(2),
    bones,
    skinIndicesB64: Buffer.from(skinIndices.buffer).toString('base64'),
    skinWeightsB64: Buffer.from(skinWeightsU8.buffer).toString('base64'),
  };

  fs.writeFileSync(OUT_JSON, JSON.stringify(payload));
  const kb = (fs.statSync(OUT_JSON).size / 1024).toFixed(1);
  console.log(`Guardado ${path.relative(process.cwd(), OUT_JSON)} (${kb} KB, ${nBones} huesos).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
