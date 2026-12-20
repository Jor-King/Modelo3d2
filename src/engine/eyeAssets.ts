import * as THREE from 'three';

export interface EyeSocketAnchor {
  side: 'left' | 'right';
  rimVerts: Int32Array;
  upperLidVerts: Int32Array;
  lowerLidVerts: Int32Array;
  innerCornerVerts: Int32Array;
  outerCornerVerts: Int32Array;
  backVerts: Int32Array;
}

export interface HumanEyesRig {
  group: THREE.Group;
  leftEye: THREE.Mesh;
  rightEye: THREE.Mesh;
  anchors: { left: EyeSocketAnchor | null; right: EyeSocketAnchor | null };
  bindMesh: (basePos: Float32Array, indices: Uint32Array) => void;
  updateFromPositions: (positions: Float32Array, headQuat?: THREE.Quaternion) => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function centroid(pos: Float32Array, verts: Int32Array): [number, number, number] {
  const n = verts.length;
  if (n === 0) return [0, 0, 0];
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < n; i++) {
    const o = verts[i] * 3;
    x += pos[o];
    y += pos[o + 1];
    z += pos[o + 2];
  }
  return [x / n, y / n, z / n];
}

function vecDist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

const _eyeForward = new THREE.Vector3();
const _rimVec = new THREE.Vector3();
const _backVec = new THREE.Vector3();
const _centerVec = new THREE.Vector3();
const _identityQuat = new THREE.Quaternion();

/**
 * Localiza automáticamente los vértices del contorno de la cuenca ocular y del fondo
 * en cualquier malla Anny (hombre o mujer), sin IDs fijos.
 */
function detectEyeSocketAnchor(
  basePos: Float32Array,
  minY: number,
  height: number,
  side: 'left' | 'right'
): EyeSocketAnchor | null {
  const sign = side === 'left' ? 1 : -1;
  const nVerts = basePos.length / 3;

  // Paso 1: localizar la pared frontal de la cara en la altura de los ojos (~93.5% de la altura)
  const zCandidates: number[] = [];
  for (let i = 0; i < nVerts; i++) {
    const sx = basePos[i * 3] * sign;
    const yn = (basePos[i * 3 + 1] - minY) / height;
    const z = basePos[i * 3 + 2];
    if (sx > 0.014 && sx < 0.048 && yn > 0.928 && yn < 0.944 && z > height * 0.055) {
      zCandidates.push(z);
    }
  }
  if (zCandidates.length < 12) return null;
  zCandidates.sort((a, b) => a - b);
  // Percentil 82 = plano frontal del párpado (inmune a vértices hundidos del fondo)
  const lidZRef = zCandidates[Math.floor(zCandidates.length * 0.82)];

  // Paso 2: separar vértices del fondo de la cuenca (hundidos >14mm) y borde del párpado
  const backVerts: number[] = [];
  const rimVerts: number[] = [];
  for (let i = 0; i < nVerts; i++) {
    const sx = basePos[i * 3] * sign;
    const yn = (basePos[i * 3 + 1] - minY) / height;
    const z = basePos[i * 3 + 2];
    if (sx < 0.015 || sx > 0.049 || yn < 0.929 || yn > 0.943 || z < lidZRef - 0.045) continue;
    const depth = lidZRef - z;
    if (depth > 0.015) {
      backVerts.push(i);
    } else if (depth >= -0.005 && depth <= 0.009) {
      rimVerts.push(i);
    }
  }
  if (backVerts.length < 4 || rimVerts.length < 6) return null;

  // Centroide aproximado de la cuenca usando los vértices más profundos
  const backCentroid = centroid(basePos, Int32Array.from(backVerts));
  const cxAbs = backCentroid[0] * sign;
  const cy = backCentroid[1];

  // Filtrar solo el anillo inmediato alrededor del ojo
  const localRim = rimVerts.filter((i) => {
    const dx = basePos[i * 3] * sign - cxAbs;
    const dy = basePos[i * 3 + 1] - cy;
    return Math.abs(dx) < height * 0.010 && Math.abs(dy) < height * 0.0065;
  });
  const activeRim = localRim.length >= 6 ? localRim : rimVerts;

  const upper = activeRim.filter((i) => basePos[i * 3 + 1] > cy + height * 0.0012);
  const lower = activeRim.filter((i) => basePos[i * 3 + 1] < cy - height * 0.0012);
  const inner = activeRim.filter((i) => basePos[i * 3] * sign < cxAbs - height * 0.003);
  const outer = activeRim.filter((i) => basePos[i * 3] * sign > cxAbs + height * 0.003);

  // Ordenar los 12 vértices del fondo más profundos para estabilidad máxima
  backVerts.sort((a, b) => basePos[a * 3 + 2] - basePos[b * 3 + 2]);
  const deepCore = backVerts.slice(0, Math.min(12, backVerts.length));

  return {
    side,
    rimVerts: Int32Array.from(activeRim),
    upperLidVerts: Int32Array.from(upper.length >= 2 ? upper : activeRim),
    lowerLidVerts: Int32Array.from(lower.length >= 2 ? lower : activeRim),
    innerCornerVerts: Int32Array.from(inner.length >= 2 ? inner : activeRim),
    outerCornerVerts: Int32Array.from(outer.length >= 2 ? outer : activeRim),
    backVerts: Int32Array.from(deepCore),
  };
}

/**
 * Genera una textura procedural realista de ojo humano (512x512 sRGB) con:
 * - Esclerótica blanco cálido con sombreado suave y micro-capilares muy sutiles.
 * - Anillo limbal oscuro realista.
 * - Iris marrón avellana cálido con fibras radiales y borde interior dorado.
 * - Pupila nítida.
 * El polo +Z de la esfera mapea el iris (u=0.5, v=0.5 en SphereGeometry rotada -PI/2 en Y).
 */
function createHumanEyeTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  // Base esclerótica cálida (nunca blanco clínico)
  ctx.fillStyle = '#e7dfd7';
  ctx.fillRect(0, 0, size, size);

  // Sombreado periférico natural y suave tono rosado hacia las esquinas
  const scleraGrad = ctx.createRadialGradient(cx, cy, size * 0.08, cx, cy, size * 0.48);
  scleraGrad.addColorStop(0.0, '#ece5de');
  scleraGrad.addColorStop(0.55, '#e2d7ce');
  scleraGrad.addColorStop(0.85, '#cdb8ad');
  scleraGrad.addColorStop(1.0, '#b99c90');
  ctx.fillStyle = scleraGrad;
  ctx.fillRect(0, 0, size, size);

  // Capilares finos muy discretos en los extremos laterales
  ctx.save();
  ctx.strokeStyle = 'rgba(176, 88, 82, 0.20)';
  ctx.lineWidth = 1.2;
  for (let side = -1; side <= 1; side += 2) {
    for (let k = 0; k < 5; k++) {
      const y0 = cy + (k - 2) * 14;
      ctx.beginPath();
      ctx.moveTo(cx + side * size * 0.44, y0 + (k % 2 === 0 ? -6 : 6));
      ctx.quadraticCurveTo(
        cx + side * size * 0.30,
        y0 + (k - 2) * 2.5,
        cx + side * size * 0.165,
        y0 * 0.35 + cy * 0.65
      );
      ctx.stroke();
    }
  }
  ctx.restore();

  // En equirectangular SphereGeometry el iris ocupa exactamente la proporción humana real:
  // diámetro corneal ~11.7 mm en globo ocular ~24.2 mm => semiángulo ≈ 28.9° (0.080 en U, 0.160 en V)
  const irisRx = size * 0.080;
  const irisRy = size * 0.160;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, irisRy / irisRx);

  // Sombra suave del anillo limbal sobre la esclerótica
  const limbalGlow = ctx.createRadialGradient(0, 0, irisRx * 0.88, 0, 0, irisRx * 1.18);
  limbalGlow.addColorStop(0.0, 'rgba(32, 24, 20, 0.42)');
  limbalGlow.addColorStop(1.0, 'rgba(32, 24, 20, 0.0)');
  ctx.fillStyle = limbalGlow;
  ctx.beginPath();
  ctx.arc(0, 0, irisRx * 1.18, 0, Math.PI * 2);
  ctx.fill();

  // Base del iris (avellana / castaño cálido natural, universal con cualquier tono de piel)
  const irisGrad = ctx.createRadialGradient(0, 0, irisRx * 0.15, 0, 0, irisRx);
  irisGrad.addColorStop(0.0, '#4f3019');
  irisGrad.addColorStop(0.35, '#684020');
  irisGrad.addColorStop(0.72, '#4a2c16');
  irisGrad.addColorStop(0.90, '#2a1a10');
  irisGrad.addColorStop(1.0, '#18110c');
  ctx.fillStyle = irisGrad;
  ctx.beginPath();
  ctx.arc(0, 0, irisRx, 0, Math.PI * 2);
  ctx.fill();

  // Fibras radiales orgánicas del iris
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, irisRx * 0.94, 0, Math.PI * 2);
  ctx.clip();
  for (let i = 0; i < 84; i++) {
    const a = (i / 84) * Math.PI * 2;
    const jitter = Math.sin(i * 12.9898) * 0.18 + 0.82;
    const innerR = irisRx * (0.30 + (i % 3) * 0.04);
    const outerR = irisRx * (0.86 + jitter * 0.09);
    ctx.strokeStyle =
      i % 3 === 0
        ? 'rgba(176, 128, 72, 0.36)'
        : i % 2 === 0
        ? 'rgba(122, 76, 38, 0.30)'
        : 'rgba(26, 14, 8, 0.34)';
    ctx.lineWidth = i % 4 === 0 ? 1.6 : 0.95;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * innerR, Math.sin(a) * innerR);
    ctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
    ctx.stroke();
  }
  ctx.restore();

  // Pupila central nítida
  const pupilR = irisRx * 0.37;
  ctx.fillStyle = '#090808';
  ctx.beginPath();
  ctx.arc(0, 0, pupilR, 0, Math.PI * 2);
  ctx.fill();

  // Sutil reflejo interno cálido para profundidad (el brillo real lo aporta clearcoat PBR)
  ctx.fillStyle = 'rgba(255, 248, 238, 0.16)';
  ctx.beginPath();
  ctx.ellipse(-irisRx * 0.24, -irisRx * 0.24, irisRx * 0.14, irisRx * 0.09, -0.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  // Sombra sutil del párpado superior sobre la parte alta del globo ocular
  const topShade = ctx.createLinearGradient(0, cy - irisRy * 1.15, 0, cy + irisRy * 0.1);
  topShade.addColorStop(0.0, 'rgba(30, 20, 16, 0.38)');
  topShade.addColorStop(0.55, 'rgba(30, 20, 16, 0.10)');
  topShade.addColorStop(1.0, 'rgba(30, 20, 16, 0.0)');
  ctx.fillStyle = topShade;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Crea ambos ojos humanos realistas con córnea brillante (clearcoat) y anclaje dinámico
 * a los vértices reales de cada cuenca ocular (nunca flotan, ni se deforman, ni atraviesan la piel).
 */
export function createHumanEyesRig(): HumanEyesRig {
  const group = new THREE.Group();
  group.name = 'anny-human-eyes';

  const texture = createHumanEyeTexture();
  const geometry = new THREE.SphereGeometry(1, 24, 18);
  // Orientar u=0.5, v=0.5 (iris) hacia +Z
  geometry.rotateY(-Math.PI / 2);

  const material = new THREE.MeshPhysicalMaterial({
    map: texture,
    color: new THREE.Color('#ffffff'),
    roughness: 0.06,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    ior: 1.38,
    envMapIntensity: 0.95,
  });

  const leftEye = new THREE.Mesh(geometry, material);
  leftEye.name = 'anny-eye-left';
  leftEye.castShadow = false;
  leftEye.receiveShadow = false;

  const rightEye = new THREE.Mesh(geometry, material);
  rightEye.name = 'anny-eye-right';
  rightEye.castShadow = false;
  rightEye.receiveShadow = false;

  group.add(leftEye, rightEye);

  const anchors: { left: EyeSocketAnchor | null; right: EyeSocketAnchor | null } = {
    left: null,
    right: null,
  };

  const bindMesh = (basePos: Float32Array, _indices: Uint32Array) => {
    const nVerts = basePos.length / 3;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const y = basePos[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const height = Math.max(0.5, maxY - minY);
    anchors.left = detectEyeSocketAnchor(basePos, minY, height, 'left');
    anchors.right = detectEyeSocketAnchor(basePos, minY, height, 'right');
    leftEye.visible = Boolean(anchors.left);
    rightEye.visible = Boolean(anchors.right);
  };

  const placeEye = (
    eye: THREE.Mesh,
    anchor: EyeSocketAnchor | null,
    pos: Float32Array,
    headQuat: THREE.Quaternion
  ) => {
    if (!anchor) {
      eye.visible = false;
      return;
    }
    const back = centroid(pos, anchor.backVerts);
    const upper = centroid(pos, anchor.upperLidVerts);
    const lower = centroid(pos, anchor.lowerLidVerts);
    const inner = centroid(pos, anchor.innerCornerVerts);
    const outer = centroid(pos, anchor.outerCornerVerts);
    const rim = centroid(pos, anchor.rimVerts);

    _eyeForward.set(0, 0, 1).applyQuaternion(headQuat).normalize();
    _rimVec.set(rim[0], rim[1], rim[2]);
    _backVec.set(back[0], back[1], back[2]);

    const apWidth = Math.max(0.015, vecDist(outer, inner));
    const socketDepth = Math.max(0.020, _rimVec.clone().sub(_backVec).dot(_eyeForward));
    // Radio uniforme basado en la apertura real de los párpados (evita aplastamiento al cambiar altura)
    const radius = clamp(Math.min(apWidth * 0.62, socketDepth * 0.48), 0.0105, 0.0152);

    // Proyectar centro de apertura palpebral en el plano perpendicular a la mirada y ubicar profundidad en la cuenca
    const lidMidX = (inner[0] + outer[0]) * 0.5 * 0.55 + back[0] * 0.45;
    const lidMidY = (upper[1] + lower[1]) * 0.5 * 0.55 + back[1] * 0.45;
    const lidMidZ = ((upper[2] + lower[2] + inner[2] + outer[2]) * 0.25) * 0.55 + back[2] * 0.45;
    _centerVec.set(lidMidX, lidMidY, lidMidZ);

    const backFwd = _backVec.dot(_eyeForward);
    const rimFwd = _rimVec.dot(_eyeForward);
    const desiredFwd = Math.max(backFwd + radius * 1.02, rimFwd - radius * 0.94);
    const currentFwd = _centerVec.dot(_eyeForward);
    _centerVec.addScaledVector(_eyeForward, desiredFwd - currentFwd);

    eye.position.copy(_centerVec);
    eye.quaternion.copy(headQuat);
    eye.scale.setScalar(radius);
    eye.visible = true;
  };

  const updateFromPositions = (positions: Float32Array, headQuat?: THREE.Quaternion) => {
    const q = headQuat ?? _identityQuat;
    placeEye(leftEye, anchors.left, positions, q);
    placeEye(rightEye, anchors.right, positions, q);
  };

  const setVisible = (visible: boolean) => {
    group.visible = visible;
  };

  const dispose = () => {
    geometry.dispose();
    material.dispose();
    texture.dispose();
  };

  return { group, leftEye, rightEye, anchors, bindMesh, updateFromPositions, setVisible, dispose };
}
