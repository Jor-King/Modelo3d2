/**
 * Clasifica de forma determinista y anatómica cada triángulo de public/anny/anny_male_pca.glb
 * en 14 slots de visibilidad corporal pensados para oclusión/optimización de prendas:
 *   - Cabeza y cuello: head, neck
 *   - Tronco: chest, abdomen, pelvis
 *   - Brazos: shoulder, upperArm, forearm, wrist, hand
 *   - Piernas y pies: thigh, calf, ankle, foot
 *
 * Además guarda la lateralidad de cada triángulo (0=centro, 1=izq., 2=der.)
 * para facilitar en el futuro ocultaciones asimétricas (ej. reloj en muñeca izquierda).
 *
 * Salida: public/anny/anny-body-slots.json
 */
import { NodeIO } from '@gltf-transform/core';
import fs from 'node:fs';
import path from 'node:path';

const GENDER_ARG = process.argv.find((a) => a.startsWith('--gender='));
const GENDER = GENDER_ARG ? GENDER_ARG.split('=')[1].trim().toLowerCase() : 'male';
const IS_FEMALE = GENDER === 'female';

const GLB_PATH = path.resolve(IS_FEMALE ? 'public/anny/anny_female_pca.glb' : 'public/anny/anny_male_pca.glb');
const OUT_JSON = path.resolve(IS_FEMALE ? 'public/anny/anny-female-body-slots.json' : 'public/anny/anny-body-slots.json');
const ANNY_DATA_DIR = process.env.ANNY_DATA_DIR || '/tmp/anny/src/anny/data/mpfb2';

const SLOTS = [
  { id: 'head',     index: 0,  label: 'Cabeza',            group: 'head',  sideAware: false },
  { id: 'neck',     index: 1,  label: 'Cuello',            group: 'head',  sideAware: false },
  { id: 'chest',    index: 2,  label: 'Pecho y espalda',   group: 'torso', sideAware: false },
  { id: 'abdomen',  index: 3,  label: 'Abdomen y cintura', group: 'torso', sideAware: false },
  { id: 'pelvis',   index: 4,  label: 'Cadera y pelvis',   group: 'torso', sideAware: false },
  { id: 'shoulder', index: 5,  label: 'Hombros',           group: 'arms',  sideAware: true },
  { id: 'upperArm', index: 6,  label: 'Brazo alto',        group: 'arms',  sideAware: true },
  { id: 'forearm',  index: 7,  label: 'Antebrazo',         group: 'arms',  sideAware: true },
  { id: 'wrist',    index: 8,  label: 'Muñeca',            group: 'arms',  sideAware: true },
  { id: 'hand',     index: 9,  label: 'Manos',             group: 'arms',  sideAware: true },
  { id: 'thigh',    index: 10, label: 'Muslos',            group: 'legs',  sideAware: true },
  { id: 'calf',     index: 11, label: 'Pantorrillas',      group: 'legs',  sideAware: true },
  { id: 'ankle',    index: 12, label: 'Tobillos',          group: 'legs',  sideAware: true },
  { id: 'foot',     index: 13, label: 'Pies',              group: 'legs',  sideAware: true },
];

const SLOT_IDX = Object.fromEntries(SLOTS.map((s) => [s.id, s.index]));

function loadJointsScaledToGlb(glbHeight) {
  // Referencias calibradas desde base.obj de Anny escaladas al GLB medio (1.7519 m)
  const fallback = {
    head:     [0, 1.5924, 0.0169],
    jaw:      [0, 1.5100, 0.1498],
    neck:     [0, 1.4784, 0.0072],
    spine1:   [0, 1.3141, -0.0075],
    spine2:   [0, 1.1530, 0.0273],
    spine3:   [0, 1.0552, 0.0156],
    spine4:   [0, 0.9837, -0.0101],
    pelvis:   [0, 0.9354, 0.0152],
    shL:      [0.1764, 1.4106, 0.0154],
    elbowL:   [0.3291, 1.2263, 0.0139],
    handL:    [0.4534, 1.1168, 0.1847],
    fingerL:  [0.4846, 1.0573, 0.2607],
    upperLegL:[0.1161, 0.9100, 0.0129],
    kneeL:    [0.1663, 0.4704, 0.0337],
    ankleL:   [0.2310, 0.0757, -0.0010],
  };

  if (!fs.existsSync(ANNY_DATA_DIR)) return fallback;

  try {
    const objText = fs.readFileSync(path.join(ANNY_DATA_DIR, '3dobjs/base.obj'), 'utf8');
    const rawVerts = [];
    let curGroup = '';
    const bodyVerts = new Set();
    for (const line of objText.split('\n')) {
      if (line.startsWith('v ')) {
        const p = line.trim().split(/\s+/);
        rawVerts.push([+p[1] * 0.1, +p[2] * 0.1, +p[3] * 0.1]);
      } else if (line.startsWith('g ')) {
        curGroup = line.trim().slice(2).trim();
      } else if (line.startsWith('f ') && curGroup === 'body') {
        for (const t of line.trim().split(/\s+/).slice(1)) {
          bodyVerts.add(parseInt(t.split('/')[0], 10) - 1);
        }
      }
    }
    let rawMinY = Infinity, rawMaxY = -Infinity;
    for (const i of bodyVerts) {
      if (rawVerts[i][1] < rawMinY) rawMinY = rawVerts[i][1];
      if (rawVerts[i][1] > rawMaxY) rawMaxY = rawVerts[i][1];
    }
    const scale = glbHeight / (rawMaxY - rawMinY);
    const groups = JSON.parse(
      fs.readFileSync(path.join(ANNY_DATA_DIR, 'mesh_metadata/basemesh_vertex_groups.json'), 'utf8')
    );
    const jp = (name) => {
      const g = groups[name];
      if (!g) return null;
      let x = 0, y = 0, z = 0, c = 0;
      for (const item of g) {
        if (Array.isArray(item)) {
          for (let i = item[0]; i <= item[1]; i++) {
            x += rawVerts[i][0]; y += rawVerts[i][1]; z += rawVerts[i][2]; c++;
          }
        } else {
          x += rawVerts[item][0]; y += rawVerts[item][1]; z += rawVerts[item][2]; c++;
        }
      }
      return [(x / c) * scale, (y / c - rawMinY) * scale, (z / c) * scale];
    };
    return {
      head: jp('joint-head') ?? fallback.head,
      jaw: jp('joint-jaw') ?? fallback.jaw,
      neck: jp('joint-neck') ?? fallback.neck,
      spine1: jp('joint-spine-1') ?? fallback.spine1,
      spine2: jp('joint-spine-2') ?? fallback.spine2,
      spine3: jp('joint-spine-3') ?? fallback.spine3,
      spine4: jp('joint-spine-4') ?? fallback.spine4,
      pelvis: jp('joint-pelvis') ?? fallback.pelvis,
      shL: jp('joint-l-shoulder') ?? fallback.shL,
      elbowL: jp('joint-l-elbow') ?? fallback.elbowL,
      handL: jp('joint-l-hand') ?? fallback.handL,
      fingerL: jp('joint-l-finger-3-1') ?? fallback.fingerL,
      upperLegL: jp('joint-l-upper-leg') ?? fallback.upperLegL,
      kneeL: jp('joint-l-knee') ?? fallback.kneeL,
      ankleL: jp('joint-l-ankle') ?? fallback.ankleL,
    };
  } catch {
    return fallback;
  }
}

function dot3(ax, ay, az, bx, by, bz) {
  return ax * bx + ay * by + az * bz;
}

function segDistAndT(px, py, pz, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2];
  const len2 = vx * vx + vy * vy + vz * vz || 1e-9;
  const rawT = dot3(px - a[0], py - a[1], pz - a[2], vx, vy, vz) / len2;
  const t = Math.max(0, Math.min(1, rawT));
  const cx = a[0] + vx * t, cy = a[1] + vy * t, cz = a[2] + vz * t;
  const dist = Math.hypot(px - cx, py - cy, pz - cz);
  return { dist, t, rawT };
}

async function main() {
  const io = new NodeIO();
  const doc = await io.read(GLB_PATH);
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const pos = prim.getAttribute('POSITION').getArray();
  const idx = prim.getIndices().getArray();
  const nVerts = pos.length / 3;
  const nTris = idx.length / 3;

  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const y = pos[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const glbHeight = maxY - minY;
  const s = glbHeight / 1.7519;
  const J = loadJointsScaledToGlb(glbHeight);

  // Medir la entrepierna real en la malla media GLB
  let crotchY = J.pelvis[1] - 0.13 * s;
  for (let i = 0; i < nVerts; i++) {
    const x = Math.abs(pos[i * 3]);
    const y = pos[i * 3 + 1] - minY;
    if (x < 0.025 * s && y >= 0.70 * s && y <= 0.88 * s && y < crotchY) {
      crotchY = y;
    }
  }
  // Cota superior del corte muslo/pelvis (ligeramente sobre la entrepierna hacia el exterior)
  const pelvisBotCenterY = crotchY + 0.005 * s;
  const pelvisBotOuterY = J.upperLegL[1] - 0.055 * s;

  const kneeY = J.kneeL[1];
  const ankleTopY = J.ankleL[1] + 0.062 * s;
  const footTopY = 0.068 * s;

  // Ejes de brazo (espejados en X para cubrir L y R de forma simétrica)
  const sh = J.shL;
  const el = J.elbowL;
  const wr = J.handL;
  const fg = J.fingerL;
  const handDir = [fg[0] - wr[0], fg[1] - wr[1], fg[2] - wr[2]];
  const handLen = Math.hypot(handDir[0], handDir[1], handDir[2]) || 1;
  const handUnit = [handDir[0] / handLen, handDir[1] / handLen, handDir[2] / handLen];

  // Clasificar cada triángulo por su centroide en espacio simétrico (ax = |x|, y, z)
  const triSlots = new Uint8Array(nTris);
  const triSides = new Uint8Array(nTris); // 0=centro, 1=izq (x>0), 2=der (x<0)
  const counts = new Array(SLOTS.length).fill(0);
  const sideCounts = SLOTS.map(() => ({ center: 0, left: 0, right: 0 }));

  for (let t = 0; t < nTris; t++) {
    const a = idx[t * 3] * 3;
    const b = idx[t * 3 + 1] * 3;
    const c = idx[t * 3 + 2] * 3;
    const x = (pos[a] + pos[b] + pos[c]) / 3;
    const y = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3 - minY;
    const z = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
    const ax = Math.abs(x);

    const side = ax < 0.008 ? 0 : x > 0 ? 1 : 2;
    triSides[t] = side;

    let slotId = 'chest';

    // 1) Pies y piernas inferiores
    if (y < footTopY) {
      slotId = 'foot';
    } else if (y < ankleTopY) {
      slotId = 'ankle';
    } else if (y < kneeY) {
      slotId = 'calf';
    } else if (y < pelvisBotOuterY && ax < 0.25 * s && y < 0.90 * s) {
      // Corte oblicuo entre pelvis y muslo (más bajo en la entrepierna interior, más alto en el lateral)
      const sideBlend = Math.max(0, Math.min(1, (ax - 0.02 * s) / (0.14 * s)));
      const groinY = pelvisBotCenterY + (pelvisBotOuterY - pelvisBotCenterY) * sideBlend;
      slotId = y < groinY ? 'thigh' : 'pelvis';
    } else {
      // 2) Cabeza y cuello
      // La barbilla baja más por delante (+z) que la nuca por detrás (-z)
      const headCutY = z > 0.03 * s ? 1.522 * s : 1.535 * s;
      const neckCutY = 1.448 * s;
      if (y >= headCutY && ax < 0.14 * s) {
        slotId = 'head';
      } else if (y >= neckCutY && ax < 0.105 * s) {
        slotId = 'neck';
      } else {
        // 3) Cadena del brazo (en A-pose, usando distancia a los segmentos shoulder→elbow→wrist→hand)
        const dUpper = segDistAndT(ax, y, z, sh, el);
        const dFore = segDistAndT(ax, y, z, el, wr);
        const dHand = segDistAndT(ax, y, z, wr, fg);

        // Separación axilar / lateral entre torso y hombro/brazo en A-pose
        const inUpperTorsoBox = y <= 1.38 * s && y >= 1.18 * s && ax < 0.168 * s;
        const alongHand = dot3(ax - wr[0], y - wr[1], z - wr[2], handUnit[0], handUnit[1], handUnit[2]);
        const isDistantArm = ax > 0.26 * s && y >= 0.82 * s && y <= 1.50 * s;
        const armClaim =
          isDistantArm ||
          (!inUpperTorsoBox &&
            (ax >= sh[0] - 0.005 * s ||
              (y >= 1.00 * s && y <= 1.48 * s && (dUpper.dist < 0.095 * s || dFore.dist < 0.085 * s || dHand.dist < 0.095 * s))));

        if (armClaim && (isDistantArm || dHand.dist < 0.11 * s || dFore.dist < 0.10 * s || dUpper.dist < 0.105 * s)) {
          if (alongHand > 0.022 * s || (dHand.rawT > 0.20 && dHand.dist < dFore.dist + 0.03 * s) || (ax > 0.44 * s && z > 0.18 * s && y < 1.13 * s)) {
            slotId = 'hand';
          } else if (dFore.dist <= dUpper.dist + 0.005 * s) {
            // Distal 20% del antebrazo + zona de la muñeca (reloj / puño)
            if (dFore.rawT >= 0.78 && dFore.rawT <= 1.08) {
              slotId = 'wrist';
            } else if (dFore.rawT > 1.08) {
              slotId = 'hand';
            } else {
              slotId = 'forearm';
            }
          } else {
            // Proximal del brazo = hombro (deltoides), resto = brazo alto
            if (dUpper.rawT < 0.30) {
              slotId = 'shoulder';
            } else {
              slotId = 'upperArm';
            }
          }
        } else if (y < J.spine4[1] + 0.012 * s) {
          // 4) Tronco: pelvis / abdomen / pecho
          slotId = 'pelvis';
        } else if (y < J.spine2[1] + 0.015 * s) {
          slotId = 'abdomen';
        } else {
          // Parte superior lateral cerca de la articulación del hombro
          if (ax >= sh[0] - 0.018 * s && y >= 1.34 * s) {
            slotId = 'shoulder';
          } else {
            slotId = 'chest';
          }
        }
      }
    }

    const sIdx = SLOT_IDX[slotId];
    triSlots[t] = sIdx;
    counts[sIdx]++;
    if (side === 0) sideCounts[sIdx].center++;
    else if (side === 1) sideCounts[sIdx].left++;
    else sideCounts[sIdx].right++;
  }

  // Pequeña limpieza de islas aisladas (si un triángulo queda rodeado por 3 vecinos de otro slot)
  const payload = {
    schemaVersion: 1,
    triangleCount: nTris,
    vertexCount: nVerts,
    slots: SLOTS.map((s, i) => ({
      id: s.id,
      index: s.index,
      label: s.label,
      group: s.group,
      sideAware: s.sideAware,
      triangleCount: counts[i],
      leftCount: sideCounts[i].left,
      rightCount: sideCounts[i].right,
    })),
    triSlotsBase64: Buffer.from(triSlots).toString('base64'),
    triSidesBase64: Buffer.from(triSides).toString('base64'),
  };

  fs.writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2));
  const bytes = fs.statSync(OUT_JSON).size;

  console.log(`Slots generados en ${OUT_JSON} (${(bytes / 1024).toFixed(1)} KB, ${nTris} tris totales):`);
  let total = 0;
  for (let i = 0; i < SLOTS.length; i++) {
    const s = SLOTS[i];
    const sc = sideCounts[i];
    total += counts[i];
    console.log(
      `  [${String(i).padStart(2)}] ${s.id.padEnd(10)} ${s.label.padEnd(18)} tris=${String(counts[i]).padStart(5)} (L=${String(sc.left).padStart(4)}, R=${String(sc.right).padStart(4)}, C=${String(sc.center).padStart(3)})`
    );
  }
  console.log(`Suma verificada: ${total} / ${nTris}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
