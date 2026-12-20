export type AnnyGender = 'male' | 'female';

export type AnnyPoseId = 'base' | 'relaxed' | 'handsHips';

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
  bodyModelVersion?: string;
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

export type AnnyCameraZone = 'face' | 'torso' | 'lower' | 'feet';

export interface AnnyRigBone {
  name: string;
  parent: number;
  roll: number;
  baseHead: [number, number, number];
  baseTail: [number, number, number];
  headPc: number[];
  tailPc: number[];
}

export interface AnnyRigData {
  schemaVersion: number;
  bodyModelVersion?: string;
  gender: AnnyGender;
  vertexCount: number;
  boneCount: number;
  jointRmsMm: number;
  bones: AnnyRigBone[];
  skinIndices: Uint8Array;
  skinWeights: Float32Array;
}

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
  bodyModelVersion?: string;
  triangleCount: number;
  vertexCount: number;
  slots: BodySlotMeta[];
  triSlots: Uint8Array;
  triSides: Uint8Array; // 0 = centro, 1 = izquierda, 2 = derecha
}

export type BodySlotVisibility = Record<BodySlotId, boolean>;

export type AnchorType = 'point' | 'loop' | 'line';
export type AnchorSide = 'center' | 'left' | 'right';

export interface BarycentricSample {
  vertices: number[];
  weights: number[];
}

export interface PointAnchorBinding extends BarycentricSample {
  kind: 'barycentric';
  triangleIndex: number;
}

export interface LoopAnchorBinding {
  kind: 'loop';
  samples: BarycentricSample[];
}

export interface LineAnchorBinding {
  kind: 'line';
  waypoints: BarycentricSample[];
}

export type AnchorMeshBinding = PointAnchorBinding | LoopAnchorBinding | LineAnchorBinding;

export interface AnchorDefinition {
  id: string;
  label: string;
  type: AnchorType;
  side: AnchorSide;
  slot: BodySlotId;
  startAnchorId?: string;
  endAnchorId?: string;
  bindings: Record<AnnyGender, AnchorMeshBinding>;
}

export type GarmentTypeId = 'shirt_jacket' | 'pants_skirt' | 'footwear' | 'belt' | 'gloves_watch';

export interface GarmentTypeSpec {
  id: GarmentTypeId;
  label: string;
  slots: BodySlotId[];
  defaultLayers: number[];
  requiredAnchors: string[];
  optionalAnchors: string[];
}

export interface SlotLayerEntry {
  layer: number;
  id: string;
  label: string;
  garmentTypes: GarmentTypeId[];
}

export interface SlotLayerGroupSpec {
  label: string;
  bodySlots: BodySlotId[];
  layers: SlotLayerEntry[];
}

export interface AnchorsCatalog {
  schemaVersion: number;
  version: string;
  bodyModelVersion?: string;
  gender?: AnnyGender;
  coordinateSystem: string;
  anchors: AnchorDefinition[];
  garmentTypes: Record<GarmentTypeId, GarmentTypeSpec>;
  slotLayers: Record<string, SlotLayerGroupSpec>;
}

export type Vec3Tuple = [number, number, number];

export interface EvaluatedPointAnchor {
  id: string;
  label: string;
  type: 'point';
  side: AnchorSide;
  slot: BodySlotId;
  position: Vec3Tuple;
}

export interface EvaluatedLoopAnchor {
  id: string;
  label: string;
  type: 'loop';
  side: AnchorSide;
  slot: BodySlotId;
  center: Vec3Tuple;
  points: Vec3Tuple[];
  perimeterCm: number;
  hullPerimeterCm: number;
}

export interface EvaluatedLineAnchor {
  id: string;
  label: string;
  type: 'line';
  side: AnchorSide;
  slot: BodySlotId;
  startAnchorId: string;
  endAnchorId: string;
  start: Vec3Tuple;
  end: Vec3Tuple;
  points: Vec3Tuple[];
  lengthCm: number;
  straightLengthCm: number;
}

export type EvaluatedAnchor = EvaluatedPointAnchor | EvaluatedLoopAnchor | EvaluatedLineAnchor;

export interface EvaluatedAnchorsCollection {
  byId: Record<string, EvaluatedAnchor>;
  points: Record<string, EvaluatedPointAnchor>;
  loops: Record<string, EvaluatedLoopAnchor>;
  lines: Record<string, EvaluatedLineAnchor>;
}

export interface BodyProfileJson {
  bodyModelVersion: string;
  gender: AnnyGender;
  poseId: AnnyPoseId;
  heightM: number;
  weightKg: number;
  muscle: number;
  footSizeEu: number;
  bustSize: number;
  proportions: AnnyProportionAdjustments;
}

export interface MorphTargetExportData {
  name: string;
  delta: Float32Array;
  weight: number;
}

export interface BuiltBodySnapshot {
  version: string;
  bodyModelVersion: string;
  gender: AnnyGender;
  poseId: AnnyPoseId;
  state: AnnyInputState;
  measurements: AnnyMeasurementsCm;
  anchors: EvaluatedAnchorsCollection;
  garmentTypes: Record<GarmentTypeId, GarmentTypeSpec>;
  slotLayers: Record<string, SlotLayerGroupSpec>;
  vertexCount: number;
  positions: Float32Array;
}

export interface BodyGarmentContext {
  bodyModelVersion: string;
  gender: AnnyGender;
  poseId: AnnyPoseId;
  state: AnnyInputState;
  measurements: AnnyMeasurementsCm;
  restPos: Float32Array;
  posedPos: Float32Array;
  restNormals: Float32Array;
  posedNormals: Float32Array;
  allIndices: Uint32Array;
  bodySlots: BodySlotsData;
  restAnchors: EvaluatedAnchorsCollection;
  posedAnchors: EvaluatedAnchorsCollection;
  slicePlanes: {
    chest: { origin: Vec3Tuple; normal: Vec3Tuple; maxRadiusM: number };
    waist: { origin: Vec3Tuple; normal: Vec3Tuple; maxRadiusM: number };
    biceps: { origin: Vec3Tuple; normal: Vec3Tuple; maxRadiusM: number };
  };
  slotVertices: Record<BodySlotId, Uint32Array>;
}


