export const BODY_MODEL_VERSION = '1.0.0';

/**
 * Valida la compatibilidad estricta de `bodyModelVersion` entre el motor,
 * los activos GLB/JSON y el catálogo de anclajes.
 */
export function assertBodyModelVersion(
  actual: string | undefined,
  source: string,
  expected: string = BODY_MODEL_VERSION
): void {
  if (!actual) {
    throw new Error(
      `Versión de modelo ausente en ${source}. Se esperaba bodyModelVersion="${expected}".`
    );
  }
  if (actual !== expected) {
    throw new Error(
      `Versión incompatible en ${source}: bodyModelVersion="${actual}", se esperaba "${expected}".`
    );
  }
}
