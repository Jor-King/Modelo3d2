import { ClipboardCopy, Grid3X3 } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { AnnyEngine } from '../engine/annyEngine';
import { getGarmentTemplate } from '../garments/registry';
import type { GarmentSizeId, TShirtBuildResult } from '../garments/types';

export interface DebugToolbarProps {
  engineRef: React.RefObject<AnnyEngine | null>;
  showDebugAnchors: boolean;
  onToggleAnchors: () => void;
  garmentTestMode: boolean;
  onToggleGarmentTestMode: () => void;
  garmentId: string;
  garmentSize: GarmentSizeId;
  garmentResult: TShirtBuildResult | null;
  fitMapEnabled: boolean;
  onStatusChange: (status: string | null) => void;
}

export function DebugToolbar({
  engineRef,
  showDebugAnchors,
  onToggleAnchors,
  garmentTestMode,
  onToggleGarmentTestMode,
  garmentId,
  garmentSize,
  garmentResult,
  fitMapEnabled,
  onStatusChange,
}: DebugToolbarProps) {
  const [busy, setBusy] = useState(false);

  const handleCopyReport = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng || busy) return;
    setBusy(true);
    try {
      const ctx = eng.getBodyGarmentContext();
      if (!ctx) throw new Error('Cuerpo aún no disponible.');
      const template = getGarmentTemplate(garmentId);
      const res =
        garmentResult ??
        template.build(ctx, garmentSize, fitMapEnabled, template.contract);
      onStatusChange('Midiendo FPS (3 s)…');
      const [{ formatArchitectReport }, fps] = await Promise.all([
        import('../garments/architectReport'),
        eng.measureAverageFps(3000),
      ]);
      const report = formatArchitectReport(ctx, res, fps);
      await navigator.clipboard.writeText(report);
      onStatusChange('Reporte copiado');
    } catch (err) {
      onStatusChange(err instanceof Error ? err.message : 'No se pudo copiar');
    } finally {
      setBusy(false);
    }
  }, [engineRef, busy, garmentId, garmentResult, garmentSize, fitMapEnabled, onStatusChange]);

  const handleRunMatrix = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    onStatusChange('Ejecutando matriz…');
    try {
      const { runArchitectMatrix } = await import('../garments/architectReport');
      const output = await runArchitectMatrix();
      await navigator.clipboard.writeText(output);
      onStatusChange('Matriz copiada (17 casos)');
    } catch (err) {
      onStatusChange(err instanceof Error ? err.message : 'Error en matriz');
    } finally {
      setBusy(false);
    }
  }, [busy, onStatusChange]);

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={showDebugAnchors}
        onClick={onToggleAnchors}
        className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold shadow-sm transition-colors ${
          showDebugAnchors
            ? 'border-[#0f766e] bg-[#0f766e] text-white'
            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
        }`}
      >
        <span>Anclajes</span>
        <span className="text-[10px] opacity-85">{showDebugAnchors ? 'ON' : 'OFF'}</span>
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={garmentTestMode}
        onClick={onToggleGarmentTestMode}
        className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold shadow-sm transition-colors ${
          garmentTestMode
            ? 'border-fuchsia-700 bg-fuchsia-600 text-white'
            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
        }`}
      >
        <span>Prenda de prueba</span>
        <span className="text-[10px] opacity-85">{garmentTestMode ? 'ON' : 'OFF'}</span>
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={handleCopyReport}
        className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800 shadow-sm transition-colors hover:bg-slate-100 disabled:opacity-50"
      >
        <ClipboardCopy className="h-3.5 w-3.5" />
        <span>Copiar reporte</span>
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={handleRunMatrix}
        className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800 shadow-sm transition-colors hover:bg-slate-100 disabled:opacity-50"
      >
        <Grid3X3 className="h-3.5 w-3.5" />
        <span>Ejecutar matriz</span>
      </button>
    </>
  );
}

export default DebugToolbar;
