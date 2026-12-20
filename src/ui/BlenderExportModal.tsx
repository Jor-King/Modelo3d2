import { Download, X } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { AnnyEngine } from '../engine/annyEngine';
import { getGarmentTemplate } from '../garments/registry';
import type { GarmentSizeId, TShirtBuildResult } from '../garments/types';

export interface BlenderExportModalProps {
  engineRef: React.RefObject<AnnyEngine | null>;
  garmentId: string;
  garmentSize: GarmentSizeId;
  garmentEquipped: boolean;
  garmentResult: TShirtBuildResult | null;
  disabled?: boolean;
}

export function BlenderExportModal({
  engineRef,
  garmentId,
  garmentSize,
  garmentEquipped,
  garmentResult,
  disabled = false,
}: BlenderExportModalProps) {
  const [open, setOpen] = useState(false);
  const [includeGarment, setIncludeGarment] = useState(true);
  const [includeAnchors, setIncludeAnchors] = useState(true);
  const [includeMorphTargets, setIncludeMorphTargets] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleExport = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng || busy) return;
    setBusy(true);
    setError(null);
    setStatus('Preparando GLB…');
    try {
      const ctx = eng.getBodyGarmentContext();
      if (!ctx) throw new Error('El cuerpo todavía no está listo.');

      const { exportBodyForBlender } = await import('../engine/blenderExport');

      let garmentPayload: {
        id: string;
        sizeId: string;
        colorHex: string;
        positions: Float32Array;
        normals: Float32Array;
        indices: Uint32Array;
      } | null = null;

      if (includeGarment && garmentEquipped) {
        const template = getGarmentTemplate(garmentId);
        // Exportar siempre en pose base: si la vista actual usa otra pose, reconstruimos en base
        const baseRes =
          ctx.poseId === 'base' && garmentResult
            ? garmentResult
            : template.build({ ...ctx, poseId: 'base' }, garmentSize, false, template.contract);
        garmentPayload = {
          id: baseRes.garment.id,
          sizeId: baseRes.sizeId,
          colorHex: baseRes.garment.color,
          positions: baseRes.overlayPayload.positions,
          normals: baseRes.overlayPayload.normals,
          indices: baseRes.overlayPayload.indices,
        };
      }

      const morphExport = includeMorphTargets ? eng.getMorphTargetsForExport() : null;

      const { filename, bytes } = await exportBodyForBlender(ctx, {
        includeGarment: Boolean(includeGarment && garmentPayload),
        includeAnchors,
        includeMorphTargets,
        garment: garmentPayload,
        morphExport,
      });

      setStatus(`Descargado ${filename} (${(bytes / 1024).toFixed(0)} KB)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo exportar el archivo GLB.');
      setStatus(null);
    } finally {
      setBusy(false);
    }
  }, [
    engineRef,
    busy,
    includeGarment,
    includeAnchors,
    includeMorphTargets,
    garmentEquipped,
    garmentId,
    garmentSize,
    garmentResult,
  ]);

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setError(null);
          setStatus(null);
          setOpen(true);
        }}
        className="inline-flex min-h-[30px] items-center gap-1.5 rounded-md border border-[#0f766e]/40 bg-white px-2.5 text-xs font-semibold text-[#0f766e] shadow-sm transition-colors hover:bg-[#f0fdfa] disabled:opacity-50"
      >
        <Download className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Descargar para Blender</span>
        <span className="sm:hidden">GLB</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="blender-export-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
          onClick={() => !busy && setOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="blender-export-title" className="text-base font-semibold text-slate-900">
                  Descargar para Blender
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Archivo GLB en metros, pose base y datos del perfil incluidos.
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar"
                disabled={busy}
                onClick={() => setOpen(false)}
                className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 text-xs hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={includeGarment && garmentEquipped}
                  disabled={!garmentEquipped || busy}
                  onChange={(e) => setIncludeGarment(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#0f766e]"
                />
                <span>
                  <span className="block font-semibold text-slate-800">
                    Incluir prenda actual
                  </span>
                  <span className="text-slate-500">
                    {garmentEquipped
                      ? `Añade Garment_${garmentId}_${garmentSize} en pose base`
                      : 'Activa la prenda para poder incluirla'}
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 text-xs hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={includeAnchors}
                  disabled={busy}
                  onChange={(e) => setIncludeAnchors(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#0f766e]"
                />
                <span>
                  <span className="block font-semibold text-slate-800">
                    Incluir anclajes
                  </span>
                  <span className="text-slate-500">
                    Puntos como nodos vacíos y anillos como polilíneas con su id
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 text-xs hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={includeMorphTargets}
                  disabled={busy}
                  onChange={(e) => setIncludeMorphTargets(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#0f766e]"
                />
                <span>
                  <span className="block font-semibold text-slate-800">
                    Exportar con morphs editables (shape keys)
                  </span>
                  <span className="text-slate-500">
                    Si está desactivado, exporta la forma ya horneada (malla estática)
                  </span>
                </span>
              </label>
            </div>

            {status && (
              <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                {status}
              </p>
            )}
            {error && (
              <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {error}
              </p>
            )}

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setOpen(false)}
                className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cerrar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleExport}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 text-xs font-semibold text-white shadow-sm hover:bg-[#0d5f59] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{busy ? 'Exportando…' : 'Descargar GLB'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default BlenderExportModal;
