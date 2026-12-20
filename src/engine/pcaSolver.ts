import { assertBodyModelVersion } from './version';
import type {
  AnnyGender,
  AnnyInputState,
  AnnyPcaConfig,
  AnnyProportionAdjustments,
  LinearRegressionModel,
} from './types';

export function getAssetUrlsForGender(gender: AnnyGender): {
  configUrl: string;
  slotsUrl: string;
  rigUrl: string;
  anchorsUrl: string;
} {
  return gender === 'female'
    ? {
        configUrl: './anny/anny-female-pca.config.json',
        slotsUrl: './anny/anny-female-body-slots.json',
        rigUrl: './anny/anny-female-rig.json',
        anchorsUrl: './anny/anchors-female.json',
      }
    : {
        configUrl: './anny/anny-pca.config.json',
        slotsUrl: './anny/anny-body-slots.json',
        rigUrl: './anny/anny-male-rig.json',
        anchorsUrl: './anny/anchors-male.json',
      };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function euToFootLengthCm(eu: number): number {
  return eu / 1.5 - 1.5;
}

export function footLengthCmToEu(lengthCm: number): number {
  return 1.5 * (lengthCm + 1.5);
}

export function getFootSizeBounds(config: AnnyPcaConfig): {
  minEu: number;
  maxEu: number;
  defaultEu: number;
  stepEu: number;
} {
  return {
    minEu: config.foot?.minEu ?? 35,
    maxEu: config.foot?.maxEu ?? 48,
    defaultEu: config.foot?.defaultEu ?? 42,
    stepEu: config.foot?.stepEu ?? 0.5,
  };
}

export function createDefaultProportions(): AnnyProportionAdjustments {
  return {
    shoulders: 0,
    chest: 0,
    waist: 0,
    hips: 0,
    legLength: 0,
    limbs: 0,
  };
}

export function hasActiveProportions(p: AnnyProportionAdjustments): boolean {
  return (
    Math.abs(p.shoulders) > 1e-4 ||
    Math.abs(p.chest) > 1e-4 ||
    Math.abs(p.waist) > 1e-4 ||
    Math.abs(p.hips) > 1e-4 ||
    Math.abs(p.legLength) > 1e-4 ||
    Math.abs(p.limbs) > 1e-4
  );
}

export async function loadAnnyConfig(url = './anny/anny-pca.config.json'): Promise<AnnyPcaConfig> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`No se pudo cargar la configuración de Anny (${res.status}).`);
  }
  const data = (await res.json()) as AnnyPcaConfig;
  assertBodyModelVersion(data.bodyModelVersion, url);
  if (!data?.pca?.components || !data?.regressions?.heightCm || !data?.regressions?.bmi) {
    throw new Error('La configuración JSON de Anny tiene un formato inválido.');
  }
  return data;
}

export function getWeightBoundsForHeight(config: AnnyPcaConfig, heightM: number): { minKg: number; maxKg: number } {
  const h2 = heightM * heightM;
  const minKg = Math.ceil(config.ranges.bmi.min * h2 * 2) / 2;
  const maxKg = Math.floor(config.ranges.bmi.max * h2 * 2) / 2;
  return { minKg, maxKg: Math.max(minKg + 1, maxKg) };
}

export function createDefaultAnnyState(config: AnnyPcaConfig): AnnyInputState {
  const heightM = clamp(config.ranges.heightM.default, config.ranges.heightM.min, config.ranges.heightM.max);
  const { minKg, maxKg } = getWeightBoundsForHeight(config, heightM);
  const defaultWeight = clamp(Math.round(24.0 * heightM * heightM * 2) / 2, minKg, maxKg);
  const foot = getFootSizeBounds(config);
  return {
    heightM,
    weightKg: defaultWeight,
    muscle: config.ranges.muscle.default,
    footSizeEu: foot.defaultEu,
    bustSize: config.bust?.default ?? 0.5,
    proportions: createDefaultProportions(),
  };
}

export function evaluateRegression(model: LinearRegressionModel, z: Float64Array): number {
  let y = model.intercept;
  const n = Math.min(model.coeffs.length, z.length);
  for (let i = 0; i < n; i++) y += model.coeffs[i] * z[i];
  return y;
}

interface SolverRow {
  model: LinearRegressionModel;
  target: number;
  weight: number;
}

function solveQuadraticBox(
  rows: SolverRow[],
  k: number,
  maxSigma: number,
  lambda: number,
  maxIters: number
): Float64Array {
  const H = new Float64Array(k * k);
  const b = new Float64Array(k);

  for (let i = 0; i < k; i++) H[i * k + i] = lambda;
  for (const row of rows) {
    const w2 = row.weight * row.weight;
    const c = row.model.coeffs;
    const rhs = row.target - row.model.intercept;
    for (let i = 0; i < k; i++) {
      const ci = c[i];
      b[i] += w2 * ci * rhs;
      for (let j = i; j < k; j++) {
        H[i * k + j] += w2 * ci * c[j];
      }
    }
  }
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < i; j++) {
      H[i * k + j] = H[j * k + i];
    }
  }

  const z = new Float64Array(k);
  for (let iter = 0; iter < maxIters; iter++) {
    let maxDelta = 0;
    for (let i = 0; i < k; i++) {
      let sum = b[i];
      const rowOff = i * k;
      for (let j = 0; j < k; j++) {
        if (j !== i) sum -= H[rowOff + j] * z[j];
      }
      const next = clamp(sum / H[rowOff + i], -maxSigma, maxSigma);
      const d = Math.abs(next - z[i]);
      if (d > maxDelta) maxDelta = d;
      z[i] = next;
    }
    if (maxDelta < 1e-6) break;
  }
  return z;
}

export interface SolvedAnnyPca {
  z: Float64Array; // coeficientes normalizados en [-3, +3]
  morphWeights: Record<string, number>; // pesos glTF en [-1, +1] (solo PCA; foot_size se aplica aparte)
  predictedHeightCm: number;
  predictedBmi: number;
  predictedMuscle: number;
}

let lastSolveKey = '';
let lastSolveResult: SolvedAnnyPca | null = null;

function buildSolveKey(config: AnnyPcaConfig, input: AnnyInputState): string {
  const p = input.proportions;
  return `${config.gender ?? 'm'}|${config.bodyModelVersion ?? ''}|${input.heightM.toFixed(4)}|${input.weightKg.toFixed(3)}|${input.muscle.toFixed(4)}|${p.shoulders.toFixed(3)}|${p.chest.toFixed(3)}|${p.waist.toFixed(3)}|${p.hips.toFixed(3)}|${p.legLength.toFixed(3)}|${p.limbs.toFixed(3)}`;
}

/**
 * Resuelve los coeficientes PCA z (en [-3σ, +3σ]) en dos etapas:
 *  1) Línea base macro (altura, peso, musculatura) minimizando ||A·z − objetivos||² + λ·||z||².
 *  2) Si el usuario mueve ajustes agrupados, ancla suavemente las zonas no editadas a la línea base
 *     y aplica desplazamientos anatómicos correlacionados (p.ej. pecho con hombros/espalda, cintura con
 *     abdomen, cadera con glúteos/muslos, extremidades en conjunto), manteniendo la altura exacta.
 */
export function solveAnnyPca(config: AnnyPcaConfig, input: AnnyInputState): SolvedAnnyPca {
  const cacheKey = buildSolveKey(config, input);
  if (lastSolveResult && cacheKey === lastSolveKey) {
    return lastSolveResult;
  }

  const k = config.pca.components;
  const maxSigma = config.mesh.bipolarMaxSigma || 3;
  const R = config.regressions;

  const targetHeightCm = input.heightM * 100;
  const targetBmi = clamp(
    input.weightKg / (input.heightM * input.heightM),
    config.ranges.bmi.min,
    config.ranges.bmi.max
  );
  const targetMuscle = clamp(input.muscle, config.ranges.muscle.min, config.ranges.muscle.max);

  // Paso 1: solución macro base
  const baseRows: SolverRow[] = [
    { model: R.heightCm, target: targetHeightCm, weight: 8.0 / 0.5 },
    { model: R.bmi, target: targetBmi, weight: 2.5 / 0.8 },
    { model: R.muscle, target: targetMuscle, weight: 1.5 / 0.08 },
  ];
  let z = solveQuadraticBox(baseRows, k, maxSigma, 0.08, 60);

  // Paso 2: refinamiento agrupado y correlacionado alrededor de la línea base
  const p = input.proportions;
  if (hasActiveProportions(p)) {
    const sShoulders = clamp(p.shoulders, -1, 1);
    const sChest = clamp(p.chest, -1, 1);
    const sWaist = clamp(p.waist, -1, 1);
    const sHips = clamp(p.hips, -1, 1);
    const sLegs = clamp(p.legLength, -1, 1);
    const sLimbs = clamp(p.limbs, -1, 1);

    const baseShoulder = evaluateRegression(R.shoulderWidthCm, z);
    const baseChest = evaluateRegression(R.chestCm, z);
    const baseWaist = evaluateRegression(R.waistCm, z);
    const baseHip = evaluateRegression(R.hipCm, z);
    const baseInseam = evaluateRegression(R.inseamCm, z);
    const baseArm = evaluateRegression(R.armCm, z);
    const baseThigh = evaluateRegression(R.thighCm, z);
    const baseCalf = evaluateRegression(R.calfCm, z);

    // Offsets correlacionados por grupo anatómico (cm en espacio realista para evitar deformaciones)
    const dShoulder = 3.0 * sShoulders + 1.5 * sChest;
    const dChest = 6.5 * sChest + 1.5 * sShoulders;
    const dWaist = 7.0 * sWaist;
    const dHip = 6.5 * sHips + 1.2 * sWaist;
    const dInseam = 4.0 * sLegs;
    const dArm = 3.5 * sLimbs;
    const dThigh = 4.5 * sLimbs + 1.6 * sHips;
    const dCalf = 2.5 * sLimbs;

    // Anclas suaves en zonas no tocadas + prioridad alta en zonas activas
    const wShoulder = Math.max(0.55, Math.abs(sShoulders) > 1e-3 ? 1.8 : 0, Math.abs(sChest) > 1e-3 ? 0.9 : 0);
    const wChest = Math.max(0.35, Math.abs(sChest) > 1e-3 ? 1.4 : 0, Math.abs(sShoulders) > 1e-3 ? 0.65 : 0);
    const wWaist = Math.max(0.35, Math.abs(sWaist) > 1e-3 ? 1.3 : 0);
    const wHip = Math.max(0.35, Math.abs(sHips) > 1e-3 ? 1.3 : 0, Math.abs(sWaist) > 1e-3 ? 0.5 : 0);
    const wInseam = Math.max(0.65, Math.abs(sLegs) > 1e-3 ? 2.0 : 0);
    const wArm = Math.max(0.45, Math.abs(sLimbs) > 1e-3 ? 1.3 : 0);
    const wThigh = Math.max(0.35, Math.abs(sLimbs) > 1e-3 ? 1.0 : 0, Math.abs(sHips) > 1e-3 ? 0.5 : 0);
    const wCalf = Math.max(0.45, Math.abs(sLimbs) > 1e-3 ? 1.2 : 0);

    const groupedRows: SolverRow[] = [
      { model: R.heightCm, target: targetHeightCm, weight: 16.0 },
      { model: R.bmi, target: targetBmi, weight: 0.6 },
      { model: R.muscle, target: targetMuscle, weight: 5.0 },
      { model: R.shoulderWidthCm, target: baseShoulder + dShoulder, weight: wShoulder },
      { model: R.chestCm, target: baseChest + dChest, weight: wChest },
      { model: R.waistCm, target: baseWaist + dWaist, weight: wWaist },
      { model: R.hipCm, target: baseHip + dHip, weight: wHip },
      { model: R.inseamCm, target: baseInseam + dInseam, weight: wInseam },
      { model: R.armCm, target: baseArm + dArm, weight: wArm },
      { model: R.thighCm, target: baseThigh + dThigh, weight: wThigh },
      { model: R.calfCm, target: baseCalf + dCalf, weight: wCalf },
    ];
    z = solveQuadraticBox(groupedRows, k, maxSigma, 0.14, 100);
  }

  // Proyección fina sobre el gradiente de altura para exactitud sub-milimétrica
  const hc = R.heightCm.coeffs;
  const hErr = targetHeightCm - evaluateRegression(R.heightCm, z);
  if (Math.abs(hErr) > 1e-3) {
    let norm2 = 0;
    for (let i = 0; i < k; i++) norm2 += hc[i] * hc[i];
    if (norm2 > 1e-9) {
      const step = hErr / norm2;
      for (let i = 0; i < k; i++) {
        z[i] = clamp(z[i] + step * hc[i], -maxSigma, maxSigma);
      }
    }
  }

  const morphWeights: Record<string, number> = {};
  for (let i = 0; i < k; i++) {
    const name = config.mesh.targetNames[i] ?? `pc_${String(i).padStart(2, '0')}`;
    morphWeights[name] = clamp(z[i] / maxSigma, -1, 1);
  }

  const result: SolvedAnnyPca = {
    z,
    morphWeights,
    predictedHeightCm: evaluateRegression(R.heightCm, z),
    predictedBmi: evaluateRegression(R.bmi, z),
    predictedMuscle: evaluateRegression(R.muscle, z),
  };
  lastSolveKey = cacheKey;
  lastSolveResult = result;
  return result;
}
