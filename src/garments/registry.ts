import type { BodyGarmentContext } from '../engine/types';
import { CAMISETA_CONTRACT, FIT_THRESHOLDS, recommendSize } from './fitEvaluator';
import { buildTShirtShell } from './tshirtBuilder';
import type {
  FitThresholdsConfig,
  GarmentContract,
  GarmentSizeId,
  TShirtBuildResult,
} from './types';

export interface GarmentTemplateEntry {
  id: string;
  tipo: GarmentContract['tipo'];
  contract: GarmentContract;
  build: (
    ctx: BodyGarmentContext,
    sizeId: GarmentSizeId,
    fitMapEnabled: boolean,
    garment?: GarmentContract,
    thresholds?: FitThresholdsConfig
  ) => TShirtBuildResult;
  recommend: (
    ctx: BodyGarmentContext,
    garment?: GarmentContract,
    thresholds?: FitThresholdsConfig
  ) => GarmentSizeId;
}

const registryMap = new Map<string, GarmentTemplateEntry>();

export function registerGarmentTemplate(entry: GarmentTemplateEntry): void {
  registryMap.set(entry.id, entry);
}

registerGarmentTemplate({
  id: CAMISETA_CONTRACT.id,
  tipo: CAMISETA_CONTRACT.tipo,
  contract: CAMISETA_CONTRACT,
  build: (ctx, sizeId, fitMapEnabled, garment = CAMISETA_CONTRACT, thresholds = FIT_THRESHOLDS) =>
    buildTShirtShell(ctx, sizeId, fitMapEnabled, garment, thresholds),
  recommend: (ctx, garment = CAMISETA_CONTRACT, thresholds = FIT_THRESHOLDS) =>
    recommendSize(ctx.measurements, garment, thresholds),
});

export function getGarmentTemplate(id: string): GarmentTemplateEntry {
  const entry = registryMap.get(id);
  if (!entry) {
    throw new Error(`Plantilla de prenda no registrada: "${id}".`);
  }
  return entry;
}

export function listGarmentTemplates(): GarmentTemplateEntry[] {
  return Array.from(registryMap.values());
}

export const DEFAULT_GARMENT_ID = CAMISETA_CONTRACT.id;
export const GARMENT_REGISTRY = registryMap;
