import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const ROOT = process.cwd();
const BODY_MODEL_VERSION = '1.0.0';
const OUTPUT_PATH = path.join(ROOT, 'config', 'anchors.json');

function decodeBase64ToUint8(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function loadSlots(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return {
    ...raw,
    triSlots: decodeBase64ToUint8(raw.triSlotsBase64),
    triSides: decodeBase64ToUint8(raw.triSidesBase64),
  };
}

function loadRig(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const skinIndices = decodeBase64ToUint8(raw.skinIndicesB64);
  const wU8 = decodeBase64ToUint8(raw.skinWeightsB64);
  const skinWeights = new Float32Array(wU8.length);
  for (let i = 0; i < wU8.length; i++) skinWeights[i] = wU8[i] / 255;
  return { ...raw, skinIndices, skinWeights };
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function norm(a) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function r4(n) {
  return Math.round(n * 10000) / 10000;
}

function readVec(pos, vi) {
  const o = vi * 3;
  return [pos[o], pos[o + 1], pos[o + 2]];
}

function evalBary(pos, vertices, weights) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < vertices.length; i++) {
    const o = vertices[i] * 3;
    const w = weights[i];
    x += pos[o] * w;
    y += pos[o + 1] * w;
    z += pos[o + 2] * w;
  }
  return [x, y, z];
}

/**
 * Ray-triangle intersection (Moller-Trumbore).
 * Returns closest or farthest hit along +dir (t >= 0).
 */
function raycastTris(pos, indices, tris, origin, dir, mode = 'farthest') {
  const dNorm = norm(dir);
  let best = null;

  for (let i = 0; i < tris.length; i++) {
    const ti = tris[i];
    const base = ti * 3;
    const v0 = indices[base];
    const v1 = indices[base + 1];
    const v2 = indices[base + 2];

    const p0 = readVec(pos, v0);
    const p1 = readVec(pos, v1);
    const p2 = readVec(pos, v2);

    const e1 = sub(p1, p0);
    const e2 = sub(p2, p0);
    const h = cross(dNorm, e2);
    const a = dot(e1, h);
    if (Math.abs(a) < 1e-8) continue;

    const f = 1 / a;
    const s = sub(origin, p0);
    const u = f * dot(s, h);
    if (u < -1e-4 || u > 1 + 1e-4) continue;

    const q = cross(s, e1);
    const v = f * dot(dNorm, q);
    if (v < -1e-4 || u + v > 1 + 1e-4) continue;

    const t = f * dot(e2, q);
    if (t < 0) continue;

    const w1 = Math.max(0, Math.min(1, u));
    const w2 = Math.max(0, Math.min(1, v));
    const w0 = Math.max(0, 1 - w1 - w2);
    const wSum = w0 + w1 + w2 || 1;
    const weights = [r4(w0 / wSum), r4(w1 / wSum), r4(w2 / wSum)];
    const hitPos = evalBary(pos, [v0, v1, v2], weights);

    if (
      !best ||
      (mode === 'farthest' && t > best.t) ||
      (mode === 'nearest' && t < best.t)
    ) {
      best = {
        t,
        triangleIndex: ti,
        vertices: [v0, v1, v2],
        weights,
        pos: hitPos,
      };
    }
  }
  return best;
}

/**
 * Closest point on any triangle in `tris` to `target`.
 */
function closestPointOnTris(pos, indices, tris, target) {
  let best = null;
  for (let i = 0; i < tris.length; i++) {
    const ti = tris[i];
    const base = ti * 3;
    const v0 = indices[base];
    const v1 = indices[base + 1];
    const v2 = indices[base + 2];

    const a = readVec(pos, v0);
    const b = readVec(pos, v1);
    const c = readVec(pos, v2);

    // Closest point on triangle ABC (Ericson)
    const ab = sub(b, a);
    const ac = sub(c, a);
    const ap = sub(target, a);

    const d1 = dot(ab, ap);
    const d2 = dot(ac, ap);
    let u = 0;
    let v = 0;
    let w = 0;

    if (d1 <= 0 && d2 <= 0) {
      u = 1;
    } else {
      const bp = sub(target, b);
      const d3 = dot(ab, bp);
      const d4 = dot(ac, bp);
      if (d3 >= 0 && d4 <= d3) {
        v = 1;
      } else {
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
          v = d1 / (d1 - d3);
          u = 1 - v;
        } else {
          const cp = sub(target, c);
          const d5 = dot(ab, cp);
          const d6 = dot(ac, cp);
          if (d6 >= 0 && d5 <= d6) {
            w = 1;
          } else {
            const vb = d5 * d2 - d1 * d6;
            if (vb <= 0 && d2 >= 0 && d6 <= 0) {
              w = d2 / (d2 - d6);
              u = 1 - w;
            } else {
              const va = d3 * d6 - d5 * d4;
              if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                const denom = (d4 - d3) + (d5 - d6);
                w = (d4 - d3) / denom;
                v = 1 - w;
              } else {
                const denom = 1 / (va + vb + vc);
                v = vb * denom;
                w = vc * denom;
                u = 1 - v - w;
              }
            }
          }
        }
      }
    }

    const pt = add(add(scale(a, u), scale(b, v)), scale(c, w));
    const d2Target = dot(sub(pt, target), sub(pt, target));
    if (!best || d2Target < best.d2) {
      const weights = [r4(u), r4(v), r4(w)];
      const sum = weights[0] + weights[1] + weights[2] || 1;
      best = {
        d2: d2Target,
        triangleIndex: ti,
        vertices: [v0, v1, v2],
        weights: [r4(weights[0] / sum), r4(weights[1] / sum), r4(weights[2] / sum)],
        pos: pt,
      };
    }
  }
  return best;
}

/**
 * Slices `tris` with plane (origin, normal) and chains edge crossings by triangle-edge adjacency
 * into a single ordered closed loop.
 */
function extractOrderedLoop(pos, indices, tris, origin, normal, maxRadius = Infinity) {
  const n = norm(normal);
  const segs = [];
  const adj = new Map();

  const edgeKey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);

  for (let i = 0; i < tris.length; i++) {
    const ti = tris[i];
    const base = ti * 3;
    const vs = [indices[base], indices[base + 1], indices[base + 2]];
    const ds = vs.map((vi) => {
      const p = readVec(pos, vi);
      return (p[0] - origin[0]) * n[0] + (p[1] - origin[1]) * n[1] + (p[2] - origin[2]) * n[2];
    });
    // Avoid exact zeros degenerating two edges
    for (let k = 0; k < 3; k++) {
      if (Math.abs(ds[k]) < 1e-7) ds[k] = ds[k] >= 0 ? 1e-7 : -1e-7;
    }

    const crossings = [];
    for (let e = 0; e < 3; e++) {
      const a = e;
      const b = (e + 1) % 3;
      if ((ds[a] < 0 && ds[b] > 0) || (ds[b] < 0 && ds[a] > 0)) {
        const t = ds[a] / (ds[a] - ds[b]);
        const va = vs[a];
        const vb = vs[b];
        const pa = readVec(pos, va);
        const pb = readVec(pos, vb);
        const pt = [
          pa[0] + (pb[0] - pa[0]) * t,
          pa[1] + (pb[1] - pa[1]) * t,
          pa[2] + (pb[2] - pa[2]) * t,
        ];
        if (dist(pt, origin) <= maxRadius) {
          crossings.push({
            key: edgeKey(va, vb),
            vertices: [va, vb],
            weights: [r4(1 - t), r4(t)],
            pos: pt,
          });
        }
      }
    }

    if (crossings.length === 2) {
      const segIdx = segs.length;
      segs.push(crossings);
      for (const c of crossings) {
        if (!adj.has(c.key)) adj.set(c.key, []);
        adj.get(c.key).push(segIdx);
      }
    }
  }

  if (segs.length < 6) {
    throw new Error(`Loop demasiado corto (${segs.length} segmentos) en ${JSON.stringify(origin)}`);
  }

  const visited = new Uint8Array(segs.length);
  const cycles = [];

  for (let start = 0; start < segs.length; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    const chain = [segs[start][0], segs[start][1]];
    let curKey = segs[start][1].key;
    const startKey = segs[start][0].key;

    while (true) {
      const neighbors = adj.get(curKey) || [];
      let nextSeg = -1;
      for (const sIdx of neighbors) {
        if (!visited[sIdx]) {
          nextSeg = sIdx;
          break;
        }
      }
      if (nextSeg < 0) break;
      visited[nextSeg] = 1;
      const [c0, c1] = segs[nextSeg];
      const nextCross = c0.key === curKey ? c1 : c0;
      if (nextCross.key === startKey) break;
      chain.push(nextCross);
      curKey = nextCross.key;
    }

    let perim = 0;
    for (let k = 0; k < chain.length; k++) {
      perim += dist(chain[k].pos, chain[(k + 1) % chain.length].pos);
    }
    cycles.push({ chain, perim, closed: curKey !== startKey && (adj.get(curKey) || []).some((s) => segs[s].some((c) => c.key === startKey)) });
  }

  cycles.sort((a, b) => b.chain.length - a.chain.length);
  const best = cycles[0];
  return {
    samples: best.chain.map((c) => ({ vertices: c.vertices, weights: c.weights })),
    positions: best.chain.map((c) => c.pos),
    perimeterCm: +(best.perim * 100).toFixed(1),
  };
}

function buildAnchorSetForGender(pos, indices, slots, rig) {
  const nVerts = pos.length / 3;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const y = pos[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const H = maxY - minY;
  const scaleH = H / 1.75;

  const slotIndex = new Map(slots.slots.map((s) => [s.id, s.index]));
  const trisOf = (ids, side = null) => {
    const set = new Set(ids.map((id) => slotIndex.get(id)));
    const out = [];
    for (let t = 0; t < slots.triangleCount; t++) {
      if (!set.has(slots.triSlots[t])) continue;
      if (side !== null && slots.triSides[t] !== side) continue;
      out.push(t);
    }
    return Int32Array.from(out);
  };
  const yBounds = (tris) => {
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < tris.length; i++) {
      const base = tris[i] * 3;
      for (let k = 0; k < 3; k++) {
        const y = pos[indices[base + k] * 3 + 1];
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    return [y0, y1];
  };
  const boneHead = (name) => {
    const b = rig.bones.find((x) => x.name === name);
    return b ? [...b.baseHead] : [0, 0, 0];
  };
  const boneTail = (name) => {
    const b = rig.bones.find((x) => x.name === name);
    return b ? [...b.baseTail] : [0, 0, 0];
  };

  // Vertex slot mask for seams
  const vertMaskAll = new Int32Array(nVerts);
  for (let t = 0; t < slots.triangleCount; t++) {
    const bit = 1 << slots.triSlots[t];
    for (let k = 0; k < 3; k++) vertMaskAll[indices[t * 3 + k]] |= bit;
  }
  const seamVerts = (a, b) => {
    const mask = (1 << slotIndex.get(a)) | (1 << slotIndex.get(b));
    const out = [];
    for (let vi = 0; vi < nVerts; vi++) {
      if ((vertMaskAll[vi] & mask) === mask) out.push(vi);
    }
    return out;
  };

  const headTris = trisOf(['head']);
  const neckChestTris = trisOf(['neck', 'chest']);
  const neckHeadTris = trisOf(['neck', 'head']);
  const chestTris = trisOf(['chest']);
  const chestSetTris = trisOf(['chest', 'abdomen']);
  const waistSetTris = trisOf(['abdomen', 'chest', 'pelvis']);
  const abdomenTris = trisOf(['abdomen']);
  const pelvisTris = trisOf(['pelvis']);
  const hipSetTris = trisOf(['pelvis', 'abdomen', 'thigh']);

  const shTrisL = trisOf(['shoulder'], 1);
  const shTrisR = trisOf(['shoulder'], 2);
  const armpitTrisL = trisOf(['chest', 'shoulder', 'upperArm'], 1);
  const armpitTrisR = trisOf(['chest', 'shoulder', 'upperArm'], 2);
  const upperArmL = trisOf(['upperArm', 'forearm'], 1);
  const upperArmR = trisOf(['upperArm', 'forearm'], 2);
  const forearmL = trisOf(['forearm', 'wrist'], 1);
  const forearmR = trisOf(['forearm', 'wrist'], 2);
  const wristL = trisOf(['wrist', 'forearm', 'hand'], 1);
  const wristR = trisOf(['wrist', 'forearm', 'hand'], 2);
  const thighL = trisOf(['thigh', 'pelvis'], 1);
  const thighR = trisOf(['thigh', 'pelvis'], 2);
  const kneeL = trisOf(['thigh', 'calf'], 1);
  const kneeR = trisOf(['thigh', 'calf'], 2);
  const calfL = trisOf(['calf', 'ankle'], 1);
  const calfR = trisOf(['calf', 'ankle'], 2);
  const ankleL = trisOf(['ankle', 'calf', 'foot'], 1);
  const ankleR = trisOf(['ankle', 'calf', 'foot'], 2);
  const footL = trisOf(['foot'], 1);
  const footR = trisOf(['foot'], 2);

  // Joints
  const nkJ = boneHead('neck_01');
  const hdJ = boneHead('head');
  const hdTail = boneTail('head');
  const uaL = boneHead('upperarm_l');
  const uaR = boneHead('upperarm_r');
  const elL = boneHead('lowerarm_l');
  const elR = boneHead('lowerarm_r');
  const wrL = boneHead('hand_l');
  const wrR = boneHead('hand_r');
  const knL = boneHead('calf_l');
  const knR = boneHead('calf_r');
  const akL = boneHead('foot_l');
  const akR = boneHead('foot_r');

  // Key torso levels matching LiveBodyMeasurer
  const [cY0, cY1] = yBounds(chestTris);
  const [aY0, aY1] = yBounds(abdomenTris);
  const [, pY1] = yBounds(pelvisTris);

  const sliceHullCm = (loop) => {
    const pts = loop.positions.map((p) => [p[0], p[2]]);
    if (pts.length < 3) return loop.perimeterCm;
    pts.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
    const cross2 = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [];
    for (const q of pts) {
      while (lo.length >= 2 && cross2(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
      lo.push(q);
    }
    const hi = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const q = pts[i];
      while (hi.length >= 2 && cross2(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop();
      hi.push(q);
    }
    lo.pop();
    hi.pop();
    const hull = lo.concat(hi);
    let perim = 0;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % hull.length];
      perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return +(perim * 100).toFixed(1);
  };

  // Entrepierna sagital exacta (x = 0)
  let crotchYApprox = Infinity;
  let crotchZApprox = 0.02;
  for (let i = 0; i < pelvisTris.length; i++) {
    const base = pelvisTris[i] * 3;
    for (let k = 0; k < 3; k++) {
      const p = readVec(pos, indices[base + k]);
      if (Math.abs(p[0]) < 0.025 && p[2] > -0.01 && p[1] < crotchYApprox) {
        crotchYApprox = p[1];
        crotchZApprox = p[2];
      }
    }
  }
  const crotchPt =
    raycastTris(pos, indices, pelvisTris, [0, crotchYApprox - 0.12, crotchZApprox], [0, 1, 0], 'nearest') ||
    closestPointOnTris(pos, indices, pelvisTris, [0, crotchYApprox, crotchZApprox]);
  const crotchY = crotchPt.pos[1];

  // Optimal loop levels (same ISO convex hull criteria as LiveBodyMeasurer)
  let bestChestY = cY0 + 0.08 * scaleH;
  let bestChestP = 0;
  const chestLo = cY0 + 0.04 * scaleH;
  const chestHi = Math.min(cY1 - 0.10 * scaleH, chestLo + 0.16 * scaleH);
  for (let i = 0; i <= 7; i++) {
    const y = chestLo + (i / 7) * Math.max(0.04, chestHi - chestLo);
    const l = extractOrderedLoop(pos, indices, chestSetTris, [0, y, 0.02], [0, 1, 0], 0.30 * scaleH);
    const hp = sliceHullCm(l);
    if (hp > bestChestP) {
      bestChestP = hp;
      bestChestY = y;
    }
  }

  let bestWaistY = (aY0 + aY1) * 0.5;
  let bestWaistP = Infinity;
  const waistLo = aY0 - 0.01 * scaleH;
  const waistHi = aY0 + Math.max(0.05, (aY1 - aY0) * 0.72);
  for (let i = 0; i <= 8; i++) {
    const y = waistLo + (i / 8) * Math.max(0.04, waistHi - waistLo);
    const l = extractOrderedLoop(pos, indices, waistSetTris, [0, y, 0.02], [0, 1, 0], 0.30 * scaleH);
    const hp = sliceHullCm(l);
    if (hp < bestWaistP) {
      bestWaistP = hp;
      bestWaistY = y;
    }
  }

  let bestHipY = crotchY + 0.08 * scaleH;
  let bestHipP = 0;
  const hipLo = crotchY + 0.055 * scaleH;
  const hipHi = Math.max(hipLo + 0.05, pY1 + 0.01 * scaleH);
  for (let i = 0; i <= 8; i++) {
    const y = hipLo + (i / 8) * (hipHi - hipLo);
    const l = extractOrderedLoop(pos, indices, hipSetTris, [0, y, 0.0], [0, 1, 0], 0.32 * scaleH);
    const hp = sliceHullCm(l);
    if (hp > bestHipP) {
      bestHipP = hp;
      bestHipY = y;
    }
  }

  // Neck base seam reference (front suprasternal, back C7, left/right collar sides)
  const nkSeam = seamVerts('neck', 'chest');
  const nkFrontVert = nkSeam
    .map((vi) => readVec(pos, vi))
    .filter((p) => Math.abs(p[0]) < 0.025 && p[2] > 0)
    .sort((a, b) => b[2] - a[2])[0];
  const nkFrontHit = raycastTris(pos, indices, neckChestTris, [0, nkFrontVert[1], 0], [0, 0, 1], 'farthest');
  const nkBackHit = raycastTris(
    pos,
    indices,
    neckChestTris,
    [0, nkFrontHit.pos[1] + 0.026 * scaleH, 0],
    [0, 0, -1],
    'farthest'
  );
  const nkBaseMidY = Math.max(nkFrontHit.pos[1] + 0.025 * scaleH, nkJ[1] + 0.008 * scaleH);
  const nkBaseMidZ = (nkFrontHit.pos[2] + nkBackHit.pos[2]) * 0.5;
  const nkOnlyTris = trisOf(['neck']);
  const nkLeftHit =
    raycastTris(pos, indices, nkOnlyTris, [0, nkBaseMidY, nkBaseMidZ], [1, 0, 0], 'nearest') ||
    closestPointOnTris(pos, indices, nkOnlyTris, [0.060 * scaleH, nkBaseMidY, nkBaseMidZ]);
  const nkRightHit =
    raycastTris(pos, indices, nkOnlyTris, [0, nkBaseMidY, nkBaseMidZ], [-1, 0, 0], 'nearest') ||
    closestPointOnTris(pos, indices, nkOnlyTris, [-0.060 * scaleH, nkBaseMidY, nkBaseMidZ]);

  // Neck loop (narrowest perpendicular to neck axis)
  const nkAxis = sub(hdJ, nkJ);
  let bestNeckF = 0.31;
  let bestNeckP = Infinity;
  for (const f of [0.24, 0.29, 0.34, 0.39]) {
    const o = add(nkJ, scale(nkAxis, f));
    const l = extractOrderedLoop(pos, indices, neckHeadTris, o, nkAxis, 0.11 * scaleH);
    if (l.perimeterCm < bestNeckP) {
      bestNeckP = l.perimeterCm;
      bestNeckF = f;
    }
  }
  const neckLoopOrigin = add(nkJ, scale(nkAxis, bestNeckF));

  // Crown (top of head)
  const crownHit = raycastTris(pos, indices, headTris, [0, maxY + 0.05, hdTail[2]], [0, -1, 0], 'nearest');

  // Acromion left/right (skin surface directly above the upperarm joint head)
  const findAcromion = (uaJoint, shTris) => {
    return (
      raycastTris(pos, indices, shTris, [uaJoint[0], maxY, uaJoint[2]], [0, -1, 0], 'nearest') ||
      closestPointOnTris(pos, indices, shTris, [uaJoint[0], uaJoint[1] + 0.055 * scaleH, uaJoint[2]])
    );
  };
  const acromionL = findAcromion(uaL, shTrisL);
  const acromionR = findAcromion(uaR, shTrisR);

  // Armpit left/right (axillary fold: lowest chest-upperArm seam vertex)
  const chestUpperSeam = seamVerts('chest', 'upperArm');
  const findArmpit = (sign, trisSide) => {
    const cand = chestUpperSeam
      .map((vi) => readVec(pos, vi))
      .filter((p) => p[0] * sign > 0.08 * scaleH)
      .sort((a, b) => a[1] - b[1])[0];
    return closestPointOnTris(pos, indices, trisSide, cand);
  };
  const armpitL = findArmpit(1, armpitTrisL);
  const armpitR = findArmpit(-1, armpitTrisR);

  // Elbows (olecranon posterior surface hit from elbow joint)
  const elbowL = raycastTris(pos, indices, trisOf(['upperArm', 'forearm'], 1), elL, [0.35, -0.1, -1], 'farthest');
  const elbowR = raycastTris(pos, indices, trisOf(['upperArm', 'forearm'], 2), elR, [-0.35, -0.1, -1], 'farthest');

  // Forearm axes & loops
  const uaAxisL = sub(elL, uaL);
  const uaAxisR = sub(elR, uaR);
  const faAxisL = sub(wrL, elL);
  const faAxisR = sub(wrR, elR);

  const pickBestArmLoop = (tris, joint, axis, fs, maxR) => {
    let bestF = fs[0];
    let bestP = 0;
    for (const f of fs) {
      const l = extractOrderedLoop(pos, indices, tris, add(joint, scale(axis, f)), axis, maxR);
      if (l.perimeterCm > bestP) {
        bestP = l.perimeterCm;
        bestF = f;
      }
    }
    return add(joint, scale(axis, bestF));
  };
  const pickMinArmLoop = (tris, joint, axis, fs, maxR) => {
    let bestF = fs[0];
    let bestP = Infinity;
    for (const f of fs) {
      const l = extractOrderedLoop(pos, indices, tris, add(joint, scale(axis, f)), axis, maxR);
      if (l.perimeterCm < bestP) {
        bestP = l.perimeterCm;
        bestF = f;
      }
    }
    return add(joint, scale(axis, bestF));
  };

  const bicepsOriginL = pickBestArmLoop(upperArmL, uaL, uaAxisL, [0.50, 0.56, 0.62], 0.11 * scaleH);
  const bicepsOriginR = pickBestArmLoop(upperArmR, uaR, uaAxisR, [0.50, 0.56, 0.62], 0.11 * scaleH);
  const forearmOriginL = pickBestArmLoop(forearmL, elL, faAxisL, [0.25, 0.32, 0.38], 0.095 * scaleH);
  const forearmOriginR = pickBestArmLoop(forearmR, elR, faAxisR, [0.25, 0.32, 0.38], 0.095 * scaleH);
  const wristOriginL = pickMinArmLoop(wristL, elL, faAxisL, [0.92, 0.96, 1.0], 0.075 * scaleH);
  const wristOriginR = pickMinArmLoop(wristR, elR, faAxisR, [0.92, 0.96, 1.0], 0.075 * scaleH);

  // Wrist points (dorsal/outer surface on wrist ring)
  const wristPtL = raycastTris(pos, indices, wristL, wristOriginL, [0.6, 0.8, 0.1], 'farthest');
  const wristPtR = raycastTris(pos, indices, wristR, wristOriginR, [-0.6, 0.8, 0.1], 'farthest');

  // Torso surface points
  const chestPoint = raycastTris(pos, indices, chestSetTris, [0, bestChestY, 0], [0, 0, 1], 'farthest');
  const waistFront = raycastTris(pos, indices, waistSetTris, [0, bestWaistY, 0], [0, 0, 1], 'farthest');
  const waistBack = raycastTris(pos, indices, waistSetTris, [0, bestWaistY, 0], [0, 0, -1], 'farthest');
  const waistCenterZ = (waistFront.pos[2] + waistBack.pos[2]) * 0.5;
  const waistLeft = raycastTris(pos, indices, waistSetTris, [0, bestWaistY, waistCenterZ], [1, 0, 0], 'farthest');
  const waistRight = raycastTris(pos, indices, waistSetTris, [0, bestWaistY, waistCenterZ], [-1, 0, 0], 'farthest');

  const hipFrontTmp = raycastTris(pos, indices, hipSetTris, [0, bestHipY, 0], [0, 0, 1], 'farthest');
  const hipBackTmp = raycastTris(pos, indices, hipSetTris, [0, bestHipY, 0], [0, 0, -1], 'farthest');
  const hipCenterZ = (hipFrontTmp.pos[2] + hipBackTmp.pos[2]) * 0.5;
  const hipLeft = raycastTris(pos, indices, hipSetTris, [0, bestHipY, hipCenterZ], [1, 0, 0], 'farthest');
  const hipRight = raycastTris(pos, indices, hipSetTris, [0, bestHipY, hipCenterZ], [-1, 0, 0], 'farthest');

  // Leg points & loops
  const kneePtL = raycastTris(pos, indices, kneeL, knL, [0, 0, 1], 'farthest');
  const kneePtR = raycastTris(pos, indices, kneeR, knR, [0, 0, 1], 'farthest');

  const ankleLoopY = akL[1] + 0.015 * scaleH;
  const anklePtL = raycastTris(pos, indices, ankleL, akL, [1, 0, 0], 'farthest');
  const anklePtR = raycastTris(pos, indices, ankleR, akR, [-1, 0, 0], 'farthest');

  // Heel & Toe
  const findExtremeFoot = (fTris, cmpSign) => {
    let bestPt = null;
    for (let i = 0; i < fTris.length; i++) {
      const base = fTris[i] * 3;
      for (let k = 0; k < 3; k++) {
        const p = readVec(pos, indices[base + k]);
        if (p[1] > minY + 0.045 * scaleH) continue;
        if (!bestPt || p[2] * cmpSign > bestPt[2] * cmpSign) bestPt = p;
      }
    }
    return closestPointOnTris(pos, indices, fTris, bestPt);
  };
  const heelL = findExtremeFoot(footL, -1);
  const heelR = findExtremeFoot(footR, -1);
  const toeL = findExtremeFoot(footL, 1);
  const toeR = findExtremeFoot(footR, 1);

  // Thigh (max below gluteal fold) & Calf (max between knee & ankle)
  let bestThighY = crotchY - 0.04 * scaleH;
  let bestThighP = 0;
  for (let i = 0; i <= 6; i++) {
    const y = crotchY - 0.14 * scaleH + (i / 6) * (0.125 * scaleH);
    const l = extractOrderedLoop(pos, indices, thighL, [knL[0], y, knL[2]], [0, 1, 0], 0.30 * scaleH);
    if (l.perimeterCm > bestThighP) {
      bestThighP = l.perimeterCm;
      bestThighY = y;
    }
  }

  const [caY0, caY1] = yBounds(calfL);
  let bestCalfY = (caY0 + caY1) * 0.5;
  let bestCalfP = 0;
  for (let i = 0; i <= 7; i++) {
    const y = caY0 + 0.04 * scaleH + (i / 7) * Math.max(0.05, caY1 - caY0 - 0.08 * scaleH);
    const l = extractOrderedLoop(pos, indices, calfL, [knL[0], y, knL[2]], [0, 1, 0], 0.28 * scaleH);
    if (l.perimeterCm > bestCalfP) {
      bestCalfP = l.perimeterCm;
      bestCalfY = y;
    }
  }

  const toPointDef = (hit) => ({
    kind: 'barycentric',
    triangleIndex: hit.triangleIndex,
    vertices: hit.vertices,
    weights: hit.weights,
  });

  const points = {
    crown: toPointDef(crownHit),
    neck_front: toPointDef(nkFrontHit),
    neck_back: toPointDef(nkBackHit),
    neck_left: toPointDef(nkLeftHit),
    neck_right: toPointDef(nkRightHit),
    acromion_left: toPointDef(acromionL),
    acromion_right: toPointDef(acromionR),
    armpit_left: toPointDef(armpitL),
    armpit_right: toPointDef(armpitR),
    elbow_left: toPointDef(elbowL),
    elbow_right: toPointDef(elbowR),
    wrist_left: toPointDef(wristPtL),
    wrist_right: toPointDef(wristPtR),
    chest_point: toPointDef(chestPoint),
    waist_front: toPointDef(waistFront),
    waist_back: toPointDef(waistBack),
    waist_left: toPointDef(waistLeft),
    waist_right: toPointDef(waistRight),
    hip_left: toPointDef(hipLeft),
    hip_right: toPointDef(hipRight),
    crotch: toPointDef(crotchPt),
    knee_left: toPointDef(kneePtL),
    knee_right: toPointDef(kneePtR),
    ankle_left: toPointDef(anklePtL),
    ankle_right: toPointDef(anklePtR),
    heel_left: toPointDef(heelL),
    heel_right: toPointDef(heelR),
    toe_left: toPointDef(toeL),
    toe_right: toPointDef(toeR),
  };

  const toLoopDef = (loop) => ({ kind: 'loop', samples: loop.samples });

  const loops = {
    neck_loop: toLoopDef(extractOrderedLoop(pos, indices, neckHeadTris, neckLoopOrigin, nkAxis, 0.11 * scaleH)),
    chest_loop: toLoopDef(extractOrderedLoop(pos, indices, chestSetTris, [0, bestChestY, 0], [0, 1, 0], 0.30 * scaleH)),
    waist_loop: toLoopDef(extractOrderedLoop(pos, indices, waistSetTris, [0, bestWaistY, 0], [0, 1, 0], 0.30 * scaleH)),
    hip_loop: toLoopDef(extractOrderedLoop(pos, indices, hipSetTris, [0, bestHipY, 0], [0, 1, 0], 0.32 * scaleH)),
    thigh_left_loop: toLoopDef(extractOrderedLoop(pos, indices, thighL, [knL[0], bestThighY, knL[2]], [0, 1, 0], 0.30 * scaleH)),
    thigh_right_loop: toLoopDef(extractOrderedLoop(pos, indices, thighR, [knR[0], bestThighY, knR[2]], [0, 1, 0], 0.30 * scaleH)),
    knee_left_loop: toLoopDef(extractOrderedLoop(pos, indices, kneeL, knL, [0, 1, 0], 0.22 * scaleH)),
    knee_right_loop: toLoopDef(extractOrderedLoop(pos, indices, kneeR, knR, [0, 1, 0], 0.22 * scaleH)),
    calf_left_loop: toLoopDef(extractOrderedLoop(pos, indices, calfL, [knL[0], bestCalfY, knL[2]], [0, 1, 0], 0.28 * scaleH)),
    calf_right_loop: toLoopDef(extractOrderedLoop(pos, indices, calfR, [knR[0], bestCalfY, knR[2]], [0, 1, 0], 0.28 * scaleH)),
    ankle_left_loop: toLoopDef(extractOrderedLoop(pos, indices, ankleL, [akL[0], ankleLoopY, akL[2]], [0, 1, 0], 0.16 * scaleH)),
    ankle_right_loop: toLoopDef(extractOrderedLoop(pos, indices, ankleR, [akR[0], ankleLoopY, akR[2]], [0, 1, 0], 0.16 * scaleH)),
    biceps_left_loop: toLoopDef(extractOrderedLoop(pos, indices, upperArmL, bicepsOriginL, uaAxisL, 0.11 * scaleH)),
    biceps_right_loop: toLoopDef(extractOrderedLoop(pos, indices, upperArmR, bicepsOriginR, uaAxisR, 0.11 * scaleH)),
    forearm_left_loop: toLoopDef(extractOrderedLoop(pos, indices, forearmL, forearmOriginL, faAxisL, 0.095 * scaleH)),
    forearm_right_loop: toLoopDef(extractOrderedLoop(pos, indices, forearmR, forearmOriginR, faAxisR, 0.095 * scaleH)),
    wrist_left_loop: toLoopDef(extractOrderedLoop(pos, indices, wristL, wristOriginL, faAxisL, 0.075 * scaleH)),
    wrist_right_loop: toLoopDef(extractOrderedLoop(pos, indices, wristR, wristOriginR, faAxisR, 0.075 * scaleH)),
  };

  // Surface-hugging line waypoints between start and end anchors
  const buildSurfaceLine = (startDef, startPos, endDef, endPos, tris, steps, pushDir) => {
    const waypoints = [{ vertices: startDef.vertices, weights: startDef.weights }];
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const p = [
        startPos[0] + (endPos[0] - startPos[0]) * t,
        startPos[1] + (endPos[1] - startPos[1]) * t,
        startPos[2] + (endPos[2] - startPos[2]) * t,
      ];
      let hit = null;
      if (pushDir) {
        const origin = [p[0] - pushDir[0] * 0.08, p[1] - pushDir[1] * 0.08, p[2] - pushDir[2] * 0.08];
        hit = raycastTris(pos, indices, tris, origin, pushDir, 'nearest');
      }
      if (!hit) {
        hit = closestPointOnTris(pos, indices, tris, p);
      }
      waypoints.push({ vertices: hit.vertices, weights: hit.weights });
    }
    waypoints.push({ vertices: endDef.vertices, weights: endDef.weights });
    return { kind: 'line', waypoints };
  };

  // Medial ankle target for inseam (inner side of ankle)
  const medialAnkleL = raycastTris(pos, indices, ankleL, akL, [-1, 0, 0], 'farthest');
  const medialAnkleR = raycastTris(pos, indices, ankleR, akR, [1, 0, 0], 'farthest');
  const medialKneeL = raycastTris(pos, indices, kneeL, knL, [-1, 0, 0], 'farthest');
  const medialKneeR = raycastTris(pos, indices, kneeR, knR, [1, 0, 0], 'farthest');

  const lines = {
    shoulder_left_line: buildSurfaceLine(
      points.neck_left,
      nkLeftHit.pos,
      points.acromion_left,
      acromionL.pos,
      trisOf(['neck', 'shoulder', 'chest'], 1),
      4,
      [0, -1, 0]
    ),
    shoulder_right_line: buildSurfaceLine(
      points.neck_right,
      nkRightHit.pos,
      points.acromion_right,
      acromionR.pos,
      trisOf(['neck', 'shoulder', 'chest'], 2),
      4,
      [0, -1, 0]
    ),
    side_left_line: {
      kind: 'line',
      waypoints: [
        ...buildSurfaceLine(
          points.armpit_left,
          armpitL.pos,
          points.waist_left,
          waistLeft.pos,
          trisOf(['chest', 'abdomen'], 1),
          3,
          [-1, 0, 0]
        ).waypoints.slice(0, -1),
        ...buildSurfaceLine(
          points.waist_left,
          waistLeft.pos,
          points.hip_left,
          hipLeft.pos,
          trisOf(['abdomen', 'pelvis'], 1),
          3,
          [-1, 0, 0]
        ).waypoints,
      ],
    },
    side_right_line: {
      kind: 'line',
      waypoints: [
        ...buildSurfaceLine(
          points.armpit_right,
          armpitR.pos,
          points.waist_right,
          waistRight.pos,
          trisOf(['chest', 'abdomen'], 2),
          3,
          [1, 0, 0]
        ).waypoints.slice(0, -1),
        ...buildSurfaceLine(
          points.waist_right,
          waistRight.pos,
          points.hip_right,
          hipRight.pos,
          trisOf(['abdomen', 'pelvis'], 2),
          3,
          [1, 0, 0]
        ).waypoints,
      ],
    },
    sleeve_left_line: {
      kind: 'line',
      waypoints: [
        ...buildSurfaceLine(
          points.acromion_left,
          acromionL.pos,
          points.elbow_left,
          elbowL.pos,
          trisOf(['shoulder', 'upperArm'], 1),
          4,
          null
        ).waypoints.slice(0, -1),
        ...buildSurfaceLine(
          points.elbow_left,
          elbowL.pos,
          points.wrist_left,
          wristPtL.pos,
          trisOf(['forearm', 'wrist'], 1),
          4,
          null
        ).waypoints,
      ],
    },
    sleeve_right_line: {
      kind: 'line',
      waypoints: [
        ...buildSurfaceLine(
          points.acromion_right,
          acromionR.pos,
          points.elbow_right,
          elbowR.pos,
          trisOf(['shoulder', 'upperArm'], 2),
          4,
          null
        ).waypoints.slice(0, -1),
        ...buildSurfaceLine(
          points.elbow_right,
          elbowR.pos,
          points.wrist_right,
          wristPtR.pos,
          trisOf(['forearm', 'wrist'], 2),
          4,
          null
        ).waypoints,
      ],
    },
    inseam_left_line: {
      kind: 'line',
      waypoints: [
        ...buildSurfaceLine(
          points.crotch,
          crotchPt.pos,
          toPointDef(medialKneeL),
          medialKneeL.pos,
          trisOf(['pelvis', 'thigh'], 1),
          4,
          null
        ).waypoints.slice(0, -1),
        ...buildSurfaceLine(
          toPointDef(medialKneeL),
          medialKneeL.pos,
          toPointDef(medialAnkleL),
          medialAnkleL.pos,
          trisOf(['thigh', 'calf', 'ankle'], 1),
          4,
          null
        ).waypoints,
      ],
    },
    inseam_right_line: {
      kind: 'line',
      waypoints: [
        ...buildSurfaceLine(
          points.crotch,
          crotchPt.pos,
          toPointDef(medialKneeR),
          medialKneeR.pos,
          trisOf(['pelvis', 'thigh'], 2),
          4,
          null
        ).waypoints.slice(0, -1),
        ...buildSurfaceLine(
          toPointDef(medialKneeR),
          medialKneeR.pos,
          toPointDef(medialAnkleR),
          medialAnkleR.pos,
          trisOf(['thigh', 'calf', 'ankle'], 2),
          4,
          null
        ).waypoints,
      ],
    },
  };

  return { points, loops, lines };
}

const ANCHOR_META = [
  // Points
  { id: 'crown', label: 'Coronilla', type: 'point', side: 'center', slot: 'head' },
  { id: 'neck_front', label: 'Base del cuello (frente)', type: 'point', side: 'center', slot: 'neck' },
  { id: 'neck_back', label: 'Base del cuello (espalda)', type: 'point', side: 'center', slot: 'neck' },
  { id: 'neck_left', label: 'Base del cuello (izq.)', type: 'point', side: 'left', slot: 'neck' },
  { id: 'neck_right', label: 'Base del cuello (der.)', type: 'point', side: 'right', slot: 'neck' },
  { id: 'acromion_left', label: 'Acromion izquierdo', type: 'point', side: 'left', slot: 'shoulder' },
  { id: 'acromion_right', label: 'Acromion derecho', type: 'point', side: 'right', slot: 'shoulder' },
  { id: 'armpit_left', label: 'Axila izquierda', type: 'point', side: 'left', slot: 'chest' },
  { id: 'armpit_right', label: 'Axila derecha', type: 'point', side: 'right', slot: 'chest' },
  { id: 'elbow_left', label: 'Codo izquierdo', type: 'point', side: 'left', slot: 'forearm' },
  { id: 'elbow_right', label: 'Codo derecho', type: 'point', side: 'right', slot: 'forearm' },
  { id: 'wrist_left', label: 'Muñeca izquierda', type: 'point', side: 'left', slot: 'wrist' },
  { id: 'wrist_right', label: 'Muñeca derecha', type: 'point', side: 'right', slot: 'wrist' },
  { id: 'chest_point', label: 'Punto de pecho', type: 'point', side: 'center', slot: 'chest' },
  { id: 'waist_front', label: 'Cintura (frente)', type: 'point', side: 'center', slot: 'abdomen' },
  { id: 'waist_back', label: 'Cintura (espalda)', type: 'point', side: 'center', slot: 'abdomen' },
  { id: 'waist_left', label: 'Cintura (costado izq.)', type: 'point', side: 'left', slot: 'abdomen' },
  { id: 'waist_right', label: 'Cintura (costado der.)', type: 'point', side: 'right', slot: 'abdomen' },
  { id: 'hip_left', label: 'Cadera lateral izquierda', type: 'point', side: 'left', slot: 'pelvis' },
  { id: 'hip_right', label: 'Cadera lateral derecha', type: 'point', side: 'right', slot: 'pelvis' },
  { id: 'crotch', label: 'Entrepierna', type: 'point', side: 'center', slot: 'pelvis' },
  { id: 'knee_left', label: 'Rodilla izquierda', type: 'point', side: 'left', slot: 'calf' },
  { id: 'knee_right', label: 'Rodilla derecha', type: 'point', side: 'right', slot: 'calf' },
  { id: 'ankle_left', label: 'Tobillo izquierdo', type: 'point', side: 'left', slot: 'ankle' },
  { id: 'ankle_right', label: 'Tobillo derecho', type: 'point', side: 'right', slot: 'ankle' },
  { id: 'heel_left', label: 'Talón izquierdo', type: 'point', side: 'left', slot: 'foot' },
  { id: 'heel_right', label: 'Talón derecho', type: 'point', side: 'right', slot: 'foot' },
  { id: 'toe_left', label: 'Punta del pie izquierdo', type: 'point', side: 'left', slot: 'foot' },
  { id: 'toe_right', label: 'Punta del pie derecho', type: 'point', side: 'right', slot: 'foot' },

  // Loops
  { id: 'neck_loop', label: 'Anillo de cuello', type: 'loop', side: 'center', slot: 'neck' },
  { id: 'chest_loop', label: 'Anillo de pecho', type: 'loop', side: 'center', slot: 'chest' },
  { id: 'waist_loop', label: 'Anillo de cintura', type: 'loop', side: 'center', slot: 'abdomen' },
  { id: 'hip_loop', label: 'Anillo de cadera', type: 'loop', side: 'center', slot: 'pelvis' },
  { id: 'thigh_left_loop', label: 'Anillo muslo alto izq.', type: 'loop', side: 'left', slot: 'thigh' },
  { id: 'thigh_right_loop', label: 'Anillo muslo alto der.', type: 'loop', side: 'right', slot: 'thigh' },
  { id: 'knee_left_loop', label: 'Anillo de rodilla izq.', type: 'loop', side: 'left', slot: 'calf' },
  { id: 'knee_right_loop', label: 'Anillo de rodilla der.', type: 'loop', side: 'right', slot: 'calf' },
  { id: 'calf_left_loop', label: 'Anillo de pantorrilla izq.', type: 'loop', side: 'left', slot: 'calf' },
  { id: 'calf_right_loop', label: 'Anillo de pantorrilla der.', type: 'loop', side: 'right', slot: 'calf' },
  { id: 'ankle_left_loop', label: 'Anillo de tobillo izq.', type: 'loop', side: 'left', slot: 'ankle' },
  { id: 'ankle_right_loop', label: 'Anillo de tobillo der.', type: 'loop', side: 'right', slot: 'ankle' },
  { id: 'biceps_left_loop', label: 'Anillo de bíceps izq.', type: 'loop', side: 'left', slot: 'upperArm' },
  { id: 'biceps_right_loop', label: 'Anillo de bíceps der.', type: 'loop', side: 'right', slot: 'upperArm' },
  { id: 'forearm_left_loop', label: 'Anillo de antebrazo izq.', type: 'loop', side: 'left', slot: 'forearm' },
  { id: 'forearm_right_loop', label: 'Anillo de antebrazo der.', type: 'loop', side: 'right', slot: 'forearm' },
  { id: 'wrist_left_loop', label: 'Anillo de muñeca izq.', type: 'loop', side: 'left', slot: 'wrist' },
  { id: 'wrist_right_loop', label: 'Anillo de muñeca der.', type: 'loop', side: 'right', slot: 'wrist' },

  // Lines
  {
    id: 'shoulder_left_line',
    label: 'Línea de hombro izq.',
    type: 'line',
    side: 'left',
    slot: 'shoulder',
    startAnchorId: 'neck_left',
    endAnchorId: 'acromion_left',
  },
  {
    id: 'shoulder_right_line',
    label: 'Línea de hombro der.',
    type: 'line',
    side: 'right',
    slot: 'shoulder',
    startAnchorId: 'neck_right',
    endAnchorId: 'acromion_right',
  },
  {
    id: 'side_left_line',
    label: 'Línea de costado izq.',
    type: 'line',
    side: 'left',
    slot: 'abdomen',
    startAnchorId: 'armpit_left',
    endAnchorId: 'hip_left',
  },
  {
    id: 'side_right_line',
    label: 'Línea de costado der.',
    type: 'line',
    side: 'right',
    slot: 'abdomen',
    startAnchorId: 'armpit_right',
    endAnchorId: 'hip_right',
  },
  {
    id: 'sleeve_left_line',
    label: 'Línea de manga izq.',
    type: 'line',
    side: 'left',
    slot: 'upperArm',
    startAnchorId: 'acromion_left',
    endAnchorId: 'wrist_left',
  },
  {
    id: 'sleeve_right_line',
    label: 'Línea de manga der.',
    type: 'line',
    side: 'right',
    slot: 'upperArm',
    startAnchorId: 'acromion_right',
    endAnchorId: 'wrist_right',
  },
  {
    id: 'inseam_left_line',
    label: 'Pierna interior izq.',
    type: 'line',
    side: 'left',
    slot: 'thigh',
    startAnchorId: 'crotch',
    endAnchorId: 'ankle_left',
  },
  {
    id: 'inseam_right_line',
    label: 'Pierna interior der.',
    type: 'line',
    side: 'right',
    slot: 'thigh',
    startAnchorId: 'crotch',
    endAnchorId: 'ankle_right',
  },
];

const GARMENT_MAP = {
  shirt_jacket: {
    id: 'shirt_jacket',
    label: 'Camisa / Chaqueta',
    slots: ['chest', 'abdomen', 'shoulder', 'upperArm', 'forearm', 'wrist', 'neck'],
    defaultLayers: [1, 2, 3],
    requiredAnchors: [
      'neck_front',
      'neck_back',
      'neck_left',
      'neck_right',
      'acromion_left',
      'acromion_right',
      'armpit_left',
      'armpit_right',
      'chest_point',
      'waist_front',
      'waist_back',
      'waist_left',
      'waist_right',
      'neck_loop',
      'chest_loop',
      'waist_loop',
      'shoulder_left_line',
      'shoulder_right_line',
      'side_left_line',
      'side_right_line',
    ],
    optionalAnchors: [
      'elbow_left',
      'elbow_right',
      'wrist_left',
      'wrist_right',
      'biceps_left_loop',
      'biceps_right_loop',
      'forearm_left_loop',
      'forearm_right_loop',
      'wrist_left_loop',
      'wrist_right_loop',
      'sleeve_left_line',
      'sleeve_right_line',
      'hip_left',
      'hip_right',
      'hip_loop',
    ],
  },
  pants_skirt: {
    id: 'pants_skirt',
    label: 'Pantalón / Falda',
    slots: ['pelvis', 'thigh', 'calf', 'ankle'],
    defaultLayers: [1],
    requiredAnchors: [
      'waist_front',
      'waist_back',
      'waist_left',
      'waist_right',
      'hip_left',
      'hip_right',
      'crotch',
      'waist_loop',
      'hip_loop',
    ],
    optionalAnchors: [
      'knee_left',
      'knee_right',
      'ankle_left',
      'ankle_right',
      'thigh_left_loop',
      'thigh_right_loop',
      'knee_left_loop',
      'knee_right_loop',
      'calf_left_loop',
      'calf_right_loop',
      'ankle_left_loop',
      'ankle_right_loop',
      'inseam_left_line',
      'inseam_right_line',
    ],
  },
  footwear: {
    id: 'footwear',
    label: 'Calzado',
    slots: ['foot', 'ankle'],
    defaultLayers: [1],
    requiredAnchors: [
      'ankle_left',
      'ankle_right',
      'heel_left',
      'heel_right',
      'toe_left',
      'toe_right',
      'ankle_left_loop',
      'ankle_right_loop',
    ],
    optionalAnchors: ['calf_left_loop', 'calf_right_loop'],
  },
  belt: {
    id: 'belt',
    label: 'Cinturón',
    slots: ['abdomen', 'pelvis'],
    defaultLayers: [4],
    requiredAnchors: ['waist_front', 'waist_back', 'waist_left', 'waist_right', 'waist_loop'],
    optionalAnchors: ['hip_left', 'hip_right', 'hip_loop'],
  },
  gloves_watch: {
    id: 'gloves_watch',
    label: 'Guantes / Reloj',
    slots: ['hand', 'wrist'],
    defaultLayers: [1, 2],
    requiredAnchors: ['wrist_left', 'wrist_right', 'wrist_left_loop', 'wrist_right_loop'],
    optionalAnchors: ['forearm_left_loop', 'forearm_right_loop'],
  },
};

const SLOT_LAYERS = {
  torso: {
    label: 'Torso',
    bodySlots: ['chest', 'abdomen', 'shoulder', 'neck'],
    layers: [
      { layer: 1, id: 'tshirt', label: 'Camiseta', garmentTypes: ['shirt_jacket'] },
      { layer: 2, id: 'jacket', label: 'Chaqueta', garmentTypes: ['shirt_jacket'] },
      { layer: 3, id: 'coat', label: 'Abrigo', garmentTypes: ['shirt_jacket'] },
    ],
  },
  arms: {
    label: 'Brazos y mangas',
    bodySlots: ['upperArm', 'forearm'],
    layers: [
      { layer: 1, id: 'sleeve_base', label: 'Manga base / Camiseta', garmentTypes: ['shirt_jacket'] },
      { layer: 2, id: 'sleeve_jacket', label: 'Manga chaqueta', garmentTypes: ['shirt_jacket'] },
      { layer: 3, id: 'sleeve_coat', label: 'Manga abrigo', garmentTypes: ['shirt_jacket'] },
    ],
  },
  waist_belt: {
    label: 'Cintura / Accesorios',
    bodySlots: ['abdomen', 'pelvis'],
    layers: [{ layer: 4, id: 'belt', label: 'Cinturón', garmentTypes: ['belt'] }],
  },
  legs: {
    label: 'Piernas',
    bodySlots: ['pelvis', 'thigh', 'calf', 'ankle'],
    layers: [
      { layer: 1, id: 'pants_skirt', label: 'Pantalón / Falda', garmentTypes: ['pants_skirt'] },
    ],
  },
  wrists_hands: {
    label: 'Muñecas y manos',
    bodySlots: ['wrist', 'hand'],
    layers: [
      { layer: 1, id: 'gloves', label: 'Guantes', garmentTypes: ['gloves_watch'] },
      { layer: 2, id: 'watch', label: 'Reloj / Pulsera', garmentTypes: ['gloves_watch'] },
    ],
  },
  feet: {
    label: 'Pies',
    bodySlots: ['foot', 'ankle'],
    layers: [
      { layer: 1, id: 'footwear', label: 'Calzado', garmentTypes: ['footwear'] },
    ],
  },
};

async function main() {
  await MeshoptDecoder.ready;
  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression])
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const byGender = {};

  for (const gender of ['male', 'female']) {
    const glbPath = path.join(ROOT, 'public', 'anny', gender === 'male' ? 'anny_male_pca.glb' : 'anny_female_pca.glb');
    const slotsPath = path.join(
      ROOT,
      'public',
      'anny',
      gender === 'male' ? 'anny-body-slots.json' : 'anny-female-body-slots.json'
    );
    const rigPath = path.join(
      ROOT,
      'public',
      'anny',
      gender === 'male' ? 'anny-male-rig.json' : 'anny-female-rig.json'
    );

    const doc = await io.read(glbPath);
    const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
    const pos = new Float32Array(prim.getAttribute('POSITION').getArray());
    const idx = Uint32Array.from(prim.getIndices().getArray());
    const slots = loadSlots(slotsPath);
    const rig = loadRig(rigPath);

    byGender[gender] = buildAnchorSetForGender(pos, idx, slots, rig);
  }

  const anchors = ANCHOR_META.map((meta) => {
    const key = meta.type === 'point' ? 'points' : meta.type === 'loop' ? 'loops' : 'lines';
    const maleDef = byGender.male[key][meta.id];
    const femaleDef = byGender.female[key][meta.id];
    if (!maleDef || !femaleDef) {
      throw new Error(`Falta definición para anclaje ${meta.id}`);
    }
    return {
      ...meta,
      bindings: {
        male: maleDef,
        female: femaleDef,
      },
    };
  });

  const payload = {
    schemaVersion: 1,
    version: '1.0.0',
    bodyModelVersion: BODY_MODEL_VERSION,
    coordinateSystem: 'Anny-GLB meters, Y-up, ground Y=0, +X=left, +Z=front',
    anchors,
    garmentTypes: GARMENT_MAP,
    slotLayers: SLOT_LAYERS,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload));

  for (const gender of ['male', 'female']) {
    const perGenderPayload = {
      schemaVersion: 1,
      version: '1.0.0',
      bodyModelVersion: BODY_MODEL_VERSION,
      gender,
      coordinateSystem: payload.coordinateSystem,
      anchors: anchors.map((a) => ({
        ...a,
        bindings: { [gender]: a.bindings[gender] },
      })),
      garmentTypes: GARMENT_MAP,
      slotLayers: SLOT_LAYERS,
    };
    const outGenderPath = path.join(ROOT, 'public', 'anny', `anchors-${gender}.json`);
    fs.writeFileSync(outGenderPath, JSON.stringify(perGenderPayload));
    console.log(`Generado ${outGenderPath} (${(Buffer.byteLength(JSON.stringify(perGenderPayload)) / 1024).toFixed(1)} KB)`);
  }

  console.log(`Generado ${OUTPUT_PATH} (${(Buffer.byteLength(JSON.stringify(payload)) / 1024).toFixed(1)} KB)`);
  console.log(
    `Total anclajes: ${anchors.length} (${anchors.filter((a) => a.type === 'point').length} puntos, ${
      anchors.filter((a) => a.type === 'loop').length
    } anillos, ${anchors.filter((a) => a.type === 'line').length} líneas)`
  );
}

main();
