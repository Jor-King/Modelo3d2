/**
 * Añade de forma idempotente el morph target bipolar aislado `foot_size`
 * al archivo public/anny/anny_male_pca.glb y actualiza los metadatos de pie
 * (largo en cm y equivalencia EU Punto París) en public/anny/anny-pca.config.json.
 *
 * Diseño:
 * - Escalado afín suave anclado en el centro real del tobillo de cada pie (L/R),
 *   manteniendo el suelo completamente plano (ΔY = 0) y el tobillo fijo (Δ = 0 sobre 10.5 cm).
 * - Amplitud ±20% en largo (Z) y ±15.6% en ancho (X), cubriendo tallas EU 35–48 sin inversión de triángulos.
 */
import { NodeIO } from '@gltf-transform/core';
import { dedup, prune } from '@gltf-transform/functions';
import fs from 'node:fs';
import path from 'node:path';

const GENDER_ARG = process.argv.find((a) => a.startsWith('--gender='));
const GENDER = GENDER_ARG ? GENDER_ARG.split('=')[1].trim().toLowerCase() : 'male';
const IS_FEMALE = GENDER === 'female';

const GLB_PATH = path.resolve(IS_FEMALE ? 'public/anny/anny_female_pca.glb' : 'public/anny/anny_male_pca.glb');
const CFG_PATH = path.resolve(IS_FEMALE ? 'public/anny/anny-female-pca.config.json' : 'public/anny/anny-pca.config.json');

const FOOT_TARGET_NAME = 'foot_size';
const FOOT_LENGTH_AMP = IS_FEMALE ? 0.25 : 0.20;
const FOOT_WIDTH_RATIO = 0.78;
const FADE_START_M = 0.052;
const FADE_END_M = 0.105;
const EU_MIN = IS_FEMALE ? 34 : 35;
const EU_MAX = IS_FEMALE ? 44 : 48;
const EU_DEFAULT = IS_FEMALE ? 38 : 42;

const smoothstep = (t) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

// Estándar ISO 9407 / Punto París aproximado (holgura estándar de 1.5 cm sobre el largo real del pie)
const footLenCmToEu = (lenCm) => 1.5 * (lenCm + 1.5);
const euToFootLenCm = (eu) => eu / 1.5 - 1.5;

async function main() {
  const io = new NodeIO();
  const doc = await io.read(GLB_PATH);
  const config = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));

  const mesh = doc.getRoot().listMeshes()[0];
  const prim = mesh.listPrimitives()[0];
  const posArr = prim.getAttribute('POSITION').getArray();
  const idxArr = prim.getIndices().getArray();
  const nVerts = posArr.length / 3;
  const nTris = idxArr.length / 3;

  // Quitar target previo si existe (idempotencia)
  const existingTargets = prim.listTargets();
  const keptNames = [];
  for (const t of existingTargets) {
    if (t.getName() === FOOT_TARGET_NAME) {
      prim.removeTarget(t);
      t.dispose();
    } else {
      keptNames.push(t.getName());
    }
  }

  let minY = Infinity;
  for (let i = 0; i < nVerts; i++) {
    const y = posArr[i * 3 + 1];
    if (y < minY) minY = y;
  }

  const ankleCenter = (sideSign) => {
    let sx = 0, sz = 0, count = 0;
    for (let i = 0; i < nVerts; i++) {
      const x = posArr[i * 3];
      const y = posArr[i * 3 + 1] - minY;
      const z = posArr[i * 3 + 2];
      if (y >= 0.075 && y <= 0.105 && (sideSign > 0 ? x > 0 : x < 0)) {
        sx += x;
        sz += z;
        count++;
      }
    }
    return count > 0 ? [sx / count, sz / count] : [sideSign * 0.2, 0.02];
  };

  const cL = ankleCenter(1);
  const cR = ankleCenter(-1);

  // Medir pie base izquierdo
  let lMinZ = Infinity, lMaxZ = -Infinity, lMinX = Infinity, lMaxX = -Infinity;
  const leftFootVerts = [];
  for (let i = 0; i < nVerts; i++) {
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1] - minY;
    const z = posArr[i * 3 + 2];
    if (x > 0 && y < 0.06) {
      leftFootVerts.push(i);
      if (z < lMinZ) lMinZ = z;
      if (z > lMaxZ) lMaxZ = z;
      if (x < lMinX) lMinX = x;
      if (x > lMaxX) lMaxX = x;
    }
  }
  const baseLengthCm = (lMaxZ - lMinZ) * 100;
  const baseWidthCm = (lMaxX - lMinX) * 100;

  // Construir delta bipolar aislado
  const delta = new Float32Array(nVerts * 3);
  let activeVerts = 0;
  let maxAnkleDispMm = 0;
  for (let i = 0; i < nVerts; i++) {
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1] - minY;
    const z = posArr[i * 3 + 2];
    if (y >= FADE_END_M) continue;
    const mask = 1 - smoothstep((y - FADE_START_M) / (FADE_END_M - FADE_START_M));
    if (mask <= 1e-6) continue;
    const [cx, cz] = x >= 0 ? cL : cR;
    const dx = (x - cx) * (FOOT_LENGTH_AMP * FOOT_WIDTH_RATIO) * mask;
    const dz = (z - cz) * FOOT_LENGTH_AMP * mask;
    delta[i * 3] = dx;
    delta[i * 3 + 1] = 0;
    delta[i * 3 + 2] = dz;
    activeVerts++;
    if (y >= 0.095) {
      maxAnkleDispMm = Math.max(maxAnkleDispMm, Math.hypot(dx, dz) * 1000);
    }
  }

  // Verificar ausencia de triángulos invertidos en [-1, +1] y medir delta exacto en cm
  let deltaLengthAtMaxCm = 0;
  let deltaWidthAtMaxCm = 0;
  for (const w of [-1, 1]) {
    let minZ = Infinity, maxZ = -Infinity, minX = Infinity, maxX = -Infinity;
    for (const i of leftFootVerts) {
      const x = posArr[i * 3] + delta[i * 3] * w;
      const z = posArr[i * 3 + 2] + delta[i * 3 + 2] * w;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    if (w === 1) {
      deltaLengthAtMaxCm = (maxZ - minZ) * 100 - baseLengthCm;
      deltaWidthAtMaxCm = (maxX - minX) * 100 - baseWidthCm;
    }

    let flipped = 0;
    for (let t = 0; t < nTris; t++) {
      const a = idxArr[t * 3], b = idxArr[t * 3 + 1], c = idxArr[t * 3 + 2];
      if (
        posArr[a * 3 + 1] - minY > 0.12 &&
        posArr[b * 3 + 1] - minY > 0.12 &&
        posArr[c * 3 + 1] - minY > 0.12
      ) {
        continue;
      }
      const ax0 = posArr[a * 3], ay0 = posArr[a * 3 + 1], az0 = posArr[a * 3 + 2];
      const bx0 = posArr[b * 3], by0 = posArr[b * 3 + 1], bz0 = posArr[b * 3 + 2];
      const cx0 = posArr[c * 3], cy0 = posArr[c * 3 + 1], cz0 = posArr[c * 3 + 2];
      const n0x = (by0 - ay0) * (cz0 - az0) - (bz0 - az0) * (cy0 - ay0);
      const n0y = (bz0 - az0) * (cx0 - ax0) - (bx0 - ax0) * (cz0 - az0);
      const n0z = (bx0 - ax0) * (cy0 - ay0) - (by0 - ay0) * (cx0 - ax0);

      const ax = ax0 + delta[a * 3] * w, ay = ay0 + delta[a * 3 + 1] * w, az = az0 + delta[a * 3 + 2] * w;
      const bx = bx0 + delta[b * 3] * w, by = by0 + delta[b * 3 + 1] * w, bz = bz0 + delta[b * 3 + 2] * w;
      const cx = cx0 + delta[c * 3] * w, cy = cy0 + delta[c * 3 + 1] * w, cz = cz0 + delta[c * 3 + 2] * w;
      const n1x = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const n1y = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const n1z = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (n0x * n1x + n0y * n1y + n0z * n1z <= 0) flipped++;
    }
    if (flipped > 0) {
      throw new Error(`Se detectaron ${flipped} triángulos invertidos en foot_size w=${w}`);
    }
  }

  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer('anny_pca_buf');
  const tPosAcc = doc.createAccessor(`t_${FOOT_TARGET_NAME}`).setType('VEC3').setArray(delta).setBuffer(buffer);
  const footTarget = doc.createPrimitiveTarget(FOOT_TARGET_NAME).setAttribute('POSITION', tPosAcc);
  prim.addTarget(footTarget);

  const targetNames = [...keptNames, FOOT_TARGET_NAME];
  mesh.setWeights(new Array(targetNames.length).fill(0));
  mesh.setExtras({ ...mesh.getExtras(), targetNames });

  await doc.transform(dedup(), prune());
  await io.write(GLB_PATH, doc);

  const glbBytes = fs.statSync(GLB_PATH).size;
  config.schemaVersion = 2;
  config.mesh.fileSizeBytes = glbBytes;
  config.mesh.morphTargets = targetNames.length;
  config.mesh.targetNames = targetNames;
  config.foot = {
    targetName: FOOT_TARGET_NAME,
    baseLengthCm: +baseLengthCm.toFixed(2),
    baseWidthCm: +baseWidthCm.toFixed(2),
    deltaLengthCmPerUnit: +deltaLengthAtMaxCm.toFixed(2),
    deltaWidthCmPerUnit: +deltaWidthAtMaxCm.toFixed(2),
    minEu: EU_MIN,
    maxEu: EU_MAX,
    defaultEu: EU_DEFAULT,
    stepEu: 0.5,
    minLengthCm: +euToFootLenCm(EU_MIN).toFixed(2),
    maxLengthCm: +euToFootLenCm(EU_MAX).toFixed(2),
    defaultLengthCm: +euToFootLenCm(EU_DEFAULT).toFixed(2),
    baseEu: +footLenCmToEu(baseLengthCm).toFixed(1),
    leftAnkleXZ: cL.map((v) => +v.toFixed(4)),
    rightAnkleXZ: cR.map((v) => +v.toFixed(4)),
  };

  fs.writeFileSync(CFG_PATH, JSON.stringify(config, null, 2));
  console.log(`Morph target '${FOOT_TARGET_NAME}' añadido.`);
  console.log(`  Pie base: ${baseLengthCm.toFixed(2)} cm × ${baseWidthCm.toFixed(2)} cm (EU ${footLenCmToEu(baseLengthCm).toFixed(1)})`);
  console.log(`  Rango w∈[-1,+1]: ${(baseLengthCm - deltaLengthAtMaxCm).toFixed(2)} – ${(baseLengthCm + deltaLengthAtMaxCm).toFixed(2)} cm (Δ ±${deltaLengthAtMaxCm.toFixed(2)} cm)`);
  console.log(`  Vértices activos: ${activeVerts}, máx despl. tobillo (≥9.5 cm): ${maxAnkleDispMm.toFixed(2)} mm, 0 triángulos invertidos`);
  console.log(`  GLB: ${(glbBytes / (1024 * 1024)).toFixed(2)} MB (${glbBytes} bytes), ${targetNames.length} targets`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
