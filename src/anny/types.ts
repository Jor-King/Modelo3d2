export type AnnyGender = 'male' | 'female';

export type SkinUndertoneId = 'warm' | 'neutral' | 'cool';

export interface LinearRegressionModel {
  intercept: number;
  coeffs: number[];
  r2: number;
  rmse: number;
}

export interface AnnyFootConfig {
  targetName: string;
  baseLengthCm: number;
  baseWidthCm: number;
  deltaLengthCmPerUnit: number;
  deltaWidthCmPerUnit: number;
  minEu: number;
  maxEu: number;
  defaultEu: number;
  stepEu: number;
  minLengthCm: number;
  maxLengthCm: number;
  defaultLengthCm: number;
  baseEu: number;
  leftAnkleXZ: [number, number];
  rightAnkleXZ: [number, number];
}

export interface AnnyBustConfig {
  minTargetName: string;
  maxTargetName: string;
  min: number;
  max: number;
  default: number;
  step: number;
}

export interface AnnyPcaConfig {
  schemaVersion: number;
  gender?: AnnyGender;
  source: string;
  modelUrl: string;
  pose: string;
  sampleCount: number;
  densityKgPerM3: number;
  mesh: {
    vertices: number;
    triangles: number;
    fileSizeBytes: number;
    morphTargets: number;
    bipolarMaxSigma: number;
    targetNames: string[];
  };
  pca: {
    components: number;
    explainedVarianceRatio: number[];
    cumulativeExplainedVariance: number;
    mean: number[];
    sigma: number[];
    reconstructionErrorMm: {
      rms: number;
      mean: number;
      p95: number;
    };
  };
  ranges: {
    heightM: { min: number; max: number; default: number; step: number };
    bmi: {
      min: number;
      max: number;
      observedMin: number;
      observedMax: number;
      byMuscle: Array<{ muscle: number; maxBmi: number }>;
    };
    muscle: { min: number; max: number; default: number; step: number };
  };
  foot?: AnnyFootConfig;
  bust?: AnnyBustConfig;
  landmarks: {
    crotchVerts: number[];
    shoulderYRest: number;
    chestYRest: number;
    waistYRest: number;
    hipYRest: number;
    shoulderXAbs: number;
    heightRestM: number;
  };
  regressions: {
    heightCm: LinearRegressionModel;
    weightKg: LinearRegressionModel;
    bmi: LinearRegressionModel;
    muscle: LinearRegressionModel;
    chestCm: LinearRegressionModel;
    waistCm: LinearRegressionModel;
    hipCm: LinearRegressionModel;
    thighCm: LinearRegressionModel;
    armCm: LinearRegressionModel;
    calfCm: LinearRegressionModel;
    inseamCm: LinearRegressionModel;
    shoulderWidthCm: LinearRegressionModel;
  };
}

/**
 * Ajustes de proporción agrupados normalizados en [-1, +1].
 * Cada control mueve de forma correlacionada un grupo anatómico completo.
 */
export interface AnnyProportionAdjustments {
  shoulders: number; // hombros + parte alta de espalda
  chest: number; // pecho + espalda / torso superior
  waist: number; // cintura + abdomen
  hips: number; // cadera + glúteos
  legLength: number; // largo de piernas manteniendo la altura total
  limbs: number; // grosor de brazos, muslos y pantorrillas
}

export type AnnyProportionKey = keyof AnnyProportionAdjustments;

export interface AnnyInputState {
  heightM: number;
  weightKg: number;
  muscle: number;
  footSizeEu: number;
  bustSize: number; // 0..1 (solo aplicado en modelo femenino)
  proportions: AnnyProportionAdjustments;
}

export interface AnnyMeasurementsCm {
  heightCm: number;
  chestCm: number;
  waistCm: number;
  hipCm: number;
  neckCm: number;
  shoulderWidthCm: number;
  biacromialCm: number;
  armCm: number;
  forearmCm: number;
  wristCm: number;
  thighCm: number;
  calfCm: number;
  inseamCm: number;
  outseamCm: number;
  footLengthCm: number;
  footWidthCm: number;
  estimatedWeightKg: number;
}

export type AnnyCameraPreset = 'front' | 'threeQuarter' | 'side' | 'back' | 'feet';

export type BodySlotId =
  | 'head'
  | 'neck'
  | 'chest'
  | 'abdomen'
  | 'pelvis'
  | 'shoulder'
  | 'upperArm'
  | 'forearm'
  | 'wrist'
  | 'hand'
  | 'thigh'
  | 'calf'
  | 'ankle'
  | 'foot';

export type BodySlotGroupId = 'head' | 'torso' | 'arms' | 'legs';

export interface BodySlotMeta {
  id: BodySlotId;
  index: number;
  label: string;
  group: BodySlotGroupId;
  sideAware: boolean;
  triangleCount: number;
  leftCount: number;
  rightCount: number;
}

export interface BodySlotsData {
  schemaVersion: number;
  triangleCount: number;
  vertexCount: number;
  slots: BodySlotMeta[];
  triSlots: Uint8Array;
  triSides: Uint8Array; // 0 = centro, 1 = izquierda, 2 = derecha
}

export type BodySlotVisibility = Record<BodySlotId, boolean>;

