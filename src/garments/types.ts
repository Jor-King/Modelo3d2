import type { BodySlotId } from '../engine/types';
import type { GarmentMeshOverlayPayload } from '../engine/annyEngine';

export type GarmentSizeId = 'XS' | 'S' | 'M' | 'L' | 'XL' | 'XXL';

export const GARMENT_SIZE_ORDER: GarmentSizeId[] = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];

export interface TShirtSizeMeasurements {
  pecho: number;
  cintura: number;
  largo: number;
  hombros: number;
  manga_largo: number;
  manga_ancho: number;
  manga_bajo: number;
}

export interface GarmentContract {
  schemaVersion: number;
  id: string;
  name: string;
  tipo: 'camiseta';
  slot: 'torso';
  capa: number;
  elasticidad: number;
  color: string;
  tallas: Record<GarmentSizeId, TShirtSizeMeasurements>;
}

export interface CircumferenceThreshold {
  tightMaxCm: number;
  goodMaxCm: number;
}

export interface FitThresholdsConfig {
  schemaVersion: number;
  chest: CircumferenceThreshold;
  biceps: CircumferenceThreshold;
  waist: CircumferenceThreshold;
  hips: CircumferenceThreshold;
  shoulders: {
    narrowMinDeltaCm: number;
    goodMaxDeltaCm: number;
  };
}

export type CircumferenceFitClass = 'no_cabe' | 'estirada' | 'ajustada' | 'justa' | 'holgada';
export type ShoulderFitClass = 'estrecha' | 'justa' | 'caida';
export type LengthFitClass = 'corto' | 'justo' | 'largo';
export type FitHeatCategory = 'red' | 'orange' | 'green' | 'blue';

export interface ZoneCircumferenceEval {
  zone: 'chest' | 'biceps' | 'waist' | 'hips';
  label: string;
  pbCm: number;
  pgTargetCm: number;
  pgMeasuredCm: number | null;
  errorCm: number | null;
  easeCm: number;
  stretchPct: number;
  status: CircumferenceFitClass;
  statusLabel: string;
  heat: FitHeatCategory;
}

export interface ShoulderZoneEval {
  bodyShoulderCm: number;
  garmentShoulderCm: number;
  deltaCm: number;
  status: ShoulderFitClass;
  statusLabel: string;
  heat: FitHeatCategory;
}

export interface TShirtSizeFitSummary {
  sizeId: GarmentSizeId;
  chest: ZoneCircumferenceEval;
  biceps: ZoneCircumferenceEval;
  waist: ZoneCircumferenceEval;
  hips: ZoneCircumferenceEval;
  shoulders: ShoulderZoneEval;
  hasNoCabe: boolean;
}

export interface TShirtLengthMetrics {
  hpsYCm: number;
  neckCutYCm: number;
  crotchLimitYCm: number;
  targetHemYCm: number;
  appliedHemYCm: number;
  hemLimited: boolean;
  hemBelowWaistCm: number;
  hemBelowHipCm: number;
  sleeveLengthCm: number;
  upperArmToElbowCm: number;
  sleeveRelElbowCm: number; // negativo = sobre el codo, positivo = bajo el codo
  lengthStatus: LengthFitClass;
  lengthLabel: string;
}

export interface TShirtGeometryMetrics {
  vertexCount: number;
  triangleCount: number;
  postSmoothMinViolations: number;
  worstPostSmoothDCm: number;
  degenerateTriangles: number;
  invertedTriangles: number;
  generationMs: number;
  maxPerimeterErrorCm: number;
}

export interface TShirtBuildResult {
  garment: GarmentContract;
  sizeId: GarmentSizeId;
  recommendedSize: GarmentSizeId;
  fit: TShirtSizeFitSummary;
  lengths: TShirtLengthMetrics;
  geometry: TShirtGeometryMetrics;
  hiddenBodySlots: BodySlotId[];
  warnings: string[];
  limitations: string[];
  overlayPayload: GarmentMeshOverlayPayload;
}
