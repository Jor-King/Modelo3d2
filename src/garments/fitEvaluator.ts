import rawCamiseta from '../../config/garments/camiseta.json';
import rawThresholds from '../../config/garments/fit-thresholds.json';
import type { AnnyMeasurementsCm } from '../engine/types';
import {
  GARMENT_SIZE_ORDER,
  type CircumferenceFitClass,
  type CircumferenceThreshold,
  type FitHeatCategory,
  type FitThresholdsConfig,
  type GarmentContract,
  type GarmentSizeId,
  type ShoulderFitClass,
  type ShoulderZoneEval,
  type TShirtSizeFitSummary,
  type ZoneCircumferenceEval,
} from './types';

export const CAMISETA_CONTRACT = rawCamiseta as unknown as GarmentContract;
export const FIT_THRESHOLDS = rawThresholds as unknown as FitThresholdsConfig;

export const MIN_RADIAL_CLEARANCE_CM = 0.3;
export const MAX_RADIAL_CLEARANCE_CM = 10.0;

export function clampClearanceCm(dCm: number): number {
  return Math.max(MIN_RADIAL_CLEARANCE_CM, Math.min(MAX_RADIAL_CLEARANCE_CM, dCm));
}

export function computeRadialClearanceCm(
  pbCm: number,
  pgCm: number,
  elasticity: number
): { dCm: number; stretched: boolean; doesNotFit: boolean } {
  if (pbCm > pgCm * (1 + elasticity)) {
    return { dCm: MIN_RADIAL_CLEARANCE_CM, stretched: true, doesNotFit: true };
  }
  if (pbCm > pgCm) {
    return { dCm: MIN_RADIAL_CLEARANCE_CM, stretched: true, doesNotFit: false };
  }
  const rawD = (pgCm - pbCm) / (2 * Math.PI);
  return {
    dCm: clampClearanceCm(rawD),
    stretched: false,
    doesNotFit: false,
  };
}

export function classifyCircumference(
  pbCm: number,
  pgCm: number,
  elasticity: number,
  threshold: CircumferenceThreshold
): {
  status: CircumferenceFitClass;
  statusLabel: string;
  heat: FitHeatCategory;
  easeCm: number;
  stretchPct: number;
} {
  const easeCm = pgCm - pbCm;
  const stretchPct = pbCm > pgCm && pgCm > 0 ? ((pbCm - pgCm) / pgCm) * 100 : 0;

  if (pbCm > pgCm * (1 + elasticity)) {
    return {
      status: 'no_cabe',
      statusLabel: 'No cabe',
      heat: 'red',
      easeCm,
      stretchPct,
    };
  }
  if (easeCm < 0) {
    return {
      status: 'estirada',
      statusLabel: 'Estirada',
      heat: 'red',
      easeCm,
      stretchPct,
    };
  }
  if (easeCm < threshold.tightMaxCm) {
    return {
      status: 'ajustada',
      statusLabel: 'Ajustada',
      heat: 'orange',
      easeCm,
      stretchPct: 0,
    };
  }
  if (easeCm <= threshold.goodMaxCm) {
    return {
      status: 'justa',
      statusLabel: 'Justa',
      heat: 'green',
      easeCm,
      stretchPct: 0,
    };
  }
  return {
    status: 'holgada',
    statusLabel: 'Holgada',
    heat: 'blue',
    easeCm,
    stretchPct: 0,
  };
}

export function classifyShoulders(
  bodyBiacromialCm: number,
  garmentShoulderCm: number,
  thresholds: FitThresholdsConfig = FIT_THRESHOLDS
): ShoulderZoneEval {
  const deltaCm = garmentShoulderCm - bodyBiacromialCm;
  let status: ShoulderFitClass;
  let statusLabel: string;
  let heat: FitHeatCategory;

  if (deltaCm < thresholds.shoulders.narrowMinDeltaCm) {
    status = 'estrecha';
    statusLabel = 'Estrecha';
    heat = 'orange';
  } else if (deltaCm <= thresholds.shoulders.goodMaxDeltaCm) {
    status = 'justa';
    statusLabel = 'Justa';
    heat = 'green';
  } else {
    status = 'caida';
    statusLabel = 'Caída';
    heat = 'blue';
  }

  return {
    bodyShoulderCm: bodyBiacromialCm,
    garmentShoulderCm,
    deltaCm,
    status,
    statusLabel,
    heat,
  };
}

function buildCircumferenceZone(
  zone: ZoneCircumferenceEval['zone'],
  label: string,
  pbCm: number,
  pgTargetCm: number,
  elasticity: number,
  threshold: CircumferenceThreshold
): ZoneCircumferenceEval {
  const cls = classifyCircumference(pbCm, pgTargetCm, elasticity, threshold);
  return {
    zone,
    label,
    pbCm,
    pgTargetCm,
    pgMeasuredCm: null,
    errorCm: null,
    easeCm: cls.easeCm,
    stretchPct: cls.stretchPct,
    status: cls.status,
    statusLabel: cls.statusLabel,
    heat: cls.heat,
  };
}

export function evaluateTShirtSize(
  measurements: AnnyMeasurementsCm,
  sizeId: GarmentSizeId,
  garment: GarmentContract = CAMISETA_CONTRACT,
  thresholds: FitThresholdsConfig = FIT_THRESHOLDS
): TShirtSizeFitSummary {
  const spec = garment.tallas[sizeId];
  const chest = buildCircumferenceZone(
    'chest',
    'Pecho',
    measurements.chestCm,
    spec.pecho * 2,
    garment.elasticidad,
    thresholds.chest
  );
  const biceps = buildCircumferenceZone(
    'biceps',
    'Bíceps',
    measurements.armCm,
    spec.manga_ancho * 2,
    garment.elasticidad,
    thresholds.biceps
  );
  const waist = buildCircumferenceZone(
    'waist',
    'Cintura',
    measurements.waistCm,
    spec.cintura * 2,
    garment.elasticidad,
    thresholds.waist
  );
  const hips = buildCircumferenceZone(
    'hips',
    'Cadera',
    measurements.hipCm,
    spec.cintura * 2,
    garment.elasticidad,
    thresholds.hips
  );
  const shoulders = classifyShoulders(measurements.biacromialCm, spec.hombros, thresholds);

  // En camiseta evaluamos "no cabe" sobre las zonas que cubren el torso superior y manga
  // (pecho, bíceps y cintura; cadera es informativa y no bloquea si la camiseta queda por encima).
  const hasNoCabe =
    chest.status === 'no_cabe' ||
    biceps.status === 'no_cabe' ||
    waist.status === 'no_cabe';

  return {
    sizeId,
    chest,
    biceps,
    waist,
    hips,
    shoulders,
    hasNoCabe,
  };
}

/**
 * Talla recomendada según especificación:
 * 1) La menor con pecho "justa" y sin "no cabe" ni hombros "estrecha".
 * 2) Si ninguna, la menor con pecho "ajustada".
 * 3) Si ninguna, la mayor ("XXL").
 */
export function recommendTShirtSize(
  measurements: AnnyMeasurementsCm,
  garment: GarmentContract = CAMISETA_CONTRACT,
  thresholds: FitThresholdsConfig = FIT_THRESHOLDS
): GarmentSizeId {
  const summaries = GARMENT_SIZE_ORDER.map((id) =>
    evaluateTShirtSize(measurements, id, garment, thresholds)
  );

  for (const s of summaries) {
    if (s.chest.status === 'justa' && !s.hasNoCabe && s.shoulders.status !== 'estrecha') {
      return s.sizeId;
    }
  }
  for (const s of summaries) {
    if (s.chest.status === 'ajustada') {
      return s.sizeId;
    }
  }
  return GARMENT_SIZE_ORDER[GARMENT_SIZE_ORDER.length - 1];
}

export type GarmentSizeProfileInput =
  | AnnyMeasurementsCm
  | { measurements: AnnyMeasurementsCm };

/**
 * Función pura de recomendación de talla a partir de un perfil corporal
 * (o sus medidas en cm) y el contrato de la prenda.
 */
export function recommendSize(
  profile: GarmentSizeProfileInput,
  garment: GarmentContract = CAMISETA_CONTRACT,
  thresholds: FitThresholdsConfig = FIT_THRESHOLDS
): GarmentSizeId {
  const measurements = 'measurements' in profile ? profile.measurements : profile;
  return recommendTShirtSize(measurements, garment, thresholds);
}
