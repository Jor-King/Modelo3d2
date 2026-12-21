import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Shirt,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnnyEngine } from './engine/annyEngine';
import { loadAnchorsCatalog } from './engine/anchors';
import { buildBody, type BuildBodyOptions } from './engine/buildBody';
import {
  countHiddenSlots,
  createDefaultSlotVisibility,
  loadBodySlots,
  setAllSlotsVisibility,
} from './engine/bodySlots';
import {
  createDefaultAnnyState,
  createDefaultProportions,
  euToFootLengthCm,
  getAssetUrlsForGender,
  getFootSizeBounds,
  getWeightBoundsForHeight,
  loadAnnyConfig,
} from './engine/pcaSolver';
import {
  DEFAULT_POSE_ID,
  loadRigData,
} from './engine/poses';
import {
  DEFAULT_SKIN_TONE_VALUE,
  getSkinToneGradientCss,
  getSkinToneHex,
  getSkinToneLabel,
} from './engine/skinMaterial';
import type {
  AnchorsCatalog,
  AnnyCameraZone,
  AnnyGender,
  AnnyInputState,
  AnnyMeasurementsCm,
  AnnyPcaConfig,
  AnnyPoseId,
  AnnyProportionKey,
  AnnyRigData,
  BodySlotId,
  BodySlotsData,
  BodySlotVisibility,
  BuiltBodySnapshot,
} from './engine/types';
import { DEFAULT_GARMENT_ID, getGarmentTemplate } from './garments/registry';
import {
  GARMENT_SIZE_ORDER,
  type FitHeatCategory,
  type GarmentSizeId,
  type TShirtBuildResult,
} from './garments/types';
import { BlenderExportModal } from './ui/BlenderExportModal';
import { CONTROLS_CONFIG } from './ui/controlsConfig';

const DebugToolbar = lazy(() => import('./ui/DebugToolbar'));
const ACTIVE_GARMENT = getGarmentTemplate(DEFAULT_GARMENT_ID);

function formatEu(eu: number): string {
  return Number.isInteger(eu) ? String(eu) : eu.toFixed(1);
}

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AnnyEngine | null>(null);
  const assetsCacheRef = useRef<
    Partial<
      Record<
        AnnyGender,
        { config: AnnyPcaConfig; slots: BodySlotsData; rig: AnnyRigData; anchors: AnchorsCatalog }
      >
    >
  >({});
  const stateCacheRef = useRef<Partial<Record<AnnyGender, { state: AnnyInputState; visibility: BodySlotVisibility }>>>({});
  const activeGenderRef = useRef<AnnyGender>('male');
  const lastGarmentKeyRef = useRef<string | null>(null);

  const [gender, setGender] = useState<AnnyGender>('male');
  const [poseId, setPoseId] = useState<AnnyPoseId>(DEFAULT_POSE_ID);
  const [skinToneValue, setSkinToneValue] = useState<number>(DEFAULT_SKIN_TONE_VALUE);
  const [switching, setSwitching] = useState(false);
  const [config, setConfig] = useState<AnnyPcaConfig | null>(null);
  const [bodySlots, setBodySlots] = useState<BodySlotsData | null>(null);
  const [slotVisibility, setSlotVisibility] = useState<BodySlotVisibility | null>(null);
  const [state, setState] = useState<AnnyInputState | null>(null);
  const [measurements, setMeasurements] = useState<AnnyMeasurementsCm | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeCameraZone, setActiveCameraZone] = useState<AnnyCameraZone | null>(null);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [measuresOpen, setMeasuresOpen] = useState(true);
  const [slotsOpen, setSlotsOpen] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [activeTab, setActiveTab] = useState<'body' | 'garments'>('body');
  const [tshirtEquipped, setTshirtEquipped] = useState(false);
  const [tshirtSize, setTshirtSize] = useState<GarmentSizeId>('M');
  const [fitMapEnabled, setFitMapEnabled] = useState(false);
  const [tshirtResult, setTshirtResult] = useState<TShirtBuildResult | null>(null);
  const [garmentTestMode, setGarmentTestMode] = useState(false);
  const [debugStatus, setDebugStatus] = useState<string | null>(null);
  const tshirtEquippedRef = useRef(tshirtEquipped);
  tshirtEquippedRef.current = tshirtEquipped;
  const tshirtSizeRef = useRef(tshirtSize);
  tshirtSizeRef.current = tshirtSize;
  const fitMapRef = useRef(fitMapEnabled);
  fitMapRef.current = fitMapEnabled;

  const initialDebug =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1';
  const [debugMode, setDebugMode] = useState(initialDebug);
  const [showDebugAnchors, setShowDebugAnchors] = useState(initialDebug);

  const handleToggleDebugMode = useCallback(() => {
    setDebugMode((prev) => {
      const next = !prev;
      setShowDebugAnchors(next);
      if (!next) setGarmentTestMode(false);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        if (next) url.searchParams.set('debug', '1');
        else url.searchParams.delete('debug');
        window.history.replaceState({}, '', url.toString());
      }
      return next;
    });
  }, []);

  const isFemale = gender === 'female';

  useEffect(() => {
    let cancelled = false;
    let instance: AnnyEngine | null = null;

    async function init() {
      try {
        const urls = getAssetUrlsForGender('male');
        const [cfg, slots, rig, anchors] = await Promise.all([
          loadAnnyConfig(urls.configUrl),
          loadBodySlots(urls.slotsUrl),
          loadRigData(urls.rigUrl),
          loadAnchorsCatalog('male', urls.anchorsUrl),
        ]);
        if (cancelled) return;
        const initial = createDefaultAnnyState(cfg);
        const initialVis = createDefaultSlotVisibility(slots);
        assetsCacheRef.current.male = { config: cfg, slots, rig, anchors };
        stateCacheRef.current.male = { state: initial, visibility: initialVis };
        activeGenderRef.current = 'male';
        setConfig(cfg);
        setBodySlots(slots);
        setSlotVisibility(initialVis);
        setState(initial);
        if (!mountRef.current) return;

        instance = new AnnyEngine(mountRef.current, cfg, {
          onLoaded: () => {
            if (!cancelled) {
              setLoading(false);
              setSwitching(false);
            }
          },
          onMeasurements: (m) => {
            if (!cancelled) setMeasurements(m);
          },
          onBodyContextReady: (ctx) => {
            // Reconstruye el cascarón al finalizar una transición de pose sin recalcular por frame
            if (!cancelled && tshirtEquippedRef.current) {
              const p = ctx.state.proportions;
              const gKey = `${ctx.gender}|${ctx.poseId}|${tshirtSizeRef.current}|${fitMapRef.current ? 1 : 0}|${ctx.state.heightM.toFixed(4)}|${ctx.state.weightKg.toFixed(2)}|${ctx.state.muscle.toFixed(3)}|${ctx.state.footSizeEu.toFixed(2)}|${ctx.state.bustSize.toFixed(3)}|${p.shoulders.toFixed(3)}|${p.chest.toFixed(3)}|${p.waist.toFixed(3)}|${p.hips.toFixed(3)}|${p.legLength.toFixed(3)}|${p.limbs.toFixed(3)}`;
              if (gKey === lastGarmentKeyRef.current) return;
              lastGarmentKeyRef.current = gKey;
              const next = ACTIVE_GARMENT.build(
                ctx,
                tshirtSizeRef.current,
                fitMapRef.current,
                ACTIVE_GARMENT.contract
              );
              instance?.setGarmentMesh(next.overlayPayload);
              setTshirtResult(next);
            }
          },
          onCameraZoneChange: (zone) => {
            if (!cancelled) setActiveCameraZone(zone);
          },
          onError: (err) => {
            if (!cancelled) {
              setError(err);
              setLoading(false);
              setSwitching(false);
            }
          },
        });
        engineRef.current = instance;
        await instance.load(initial, slots, initialVis, rig, anchors);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'No se pudo cargar el modelo 3D.');
          setLoading(false);
        }
      }
    }

    init();
    return () => {
      cancelled = true;
      instance?.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (state && engineRef.current && !switching) {
      engineRef.current.applyState(state);
      const prev = stateCacheRef.current[activeGenderRef.current];
      if (prev) {
        stateCacheRef.current[activeGenderRef.current] = { ...prev, state };
      }
    }
  }, [state, switching]);

  useEffect(() => {
    if (slotVisibility && engineRef.current && !switching) {
      engineRef.current.applySlotVisibility(slotVisibility);
      const prev = stateCacheRef.current[activeGenderRef.current];
      if (prev) {
        stateCacheRef.current[activeGenderRef.current] = { ...prev, visibility: slotVisibility };
      }
    }
  }, [slotVisibility, switching]);

  useEffect(() => {
    if (!switching) {
      engineRef.current?.setPose(poseId);
    }
  }, [poseId, switching]);

  const recomputeGarmentOverlay = useCallback(
    (equipped: boolean, sizeId: GarmentSizeId, heatMap: boolean) => {
      const eng = engineRef.current;
      if (!eng) return;
      if (!equipped) {
        lastGarmentKeyRef.current = null;
        eng.setGarmentMesh(null);
        setTshirtResult(null);
        return;
      }
      const ctx = eng.getBodyGarmentContext();
      if (!ctx) return;
      const p = ctx.state.proportions;
      const gKey = `${ctx.gender}|${ctx.poseId}|${sizeId}|${heatMap ? 1 : 0}|${ctx.state.heightM.toFixed(4)}|${ctx.state.weightKg.toFixed(2)}|${ctx.state.muscle.toFixed(3)}|${ctx.state.footSizeEu.toFixed(2)}|${ctx.state.bustSize.toFixed(3)}|${p.shoulders.toFixed(3)}|${p.chest.toFixed(3)}|${p.waist.toFixed(3)}|${p.hips.toFixed(3)}|${p.legLength.toFixed(3)}|${p.limbs.toFixed(3)}`;
      if (gKey === lastGarmentKeyRef.current) return;
      lastGarmentKeyRef.current = gKey;
      const result = ACTIVE_GARMENT.build(ctx, sizeId, heatMap, ACTIVE_GARMENT.contract);
      setTshirtResult(result);
      eng.setGarmentMesh(result.overlayPayload);
    },
    []
  );

  useEffect(() => {
    if (!switching && !loading) {
      recomputeGarmentOverlay(tshirtEquipped, tshirtSize, fitMapRef.current);
    }
  }, [tshirtEquipped, tshirtSize, gender, state, poseId, switching, loading, recomputeGarmentOverlay]);

  useEffect(() => {
    if (tshirtEquipped) {
      engineRef.current?.setGarmentFitMapEnabled(fitMapEnabled, ACTIVE_GARMENT.contract.color);
    }
  }, [fitMapEnabled, tshirtEquipped]);

  useEffect(() => {
    engineRef.current?.setGarmentDebugTestMode(debugMode && garmentTestMode);
  }, [debugMode, garmentTestMode]);

  useEffect(() => {
    engineRef.current?.setSkinTone(skinToneValue);
  }, [skinToneValue]);

  useEffect(() => {
    engineRef.current?.setDebugAnchorsVisible(debugMode && showDebugAnchors);
  }, [debugMode, showDebugAnchors, switching]);

  useEffect(() => {
    const win = window as unknown as {
      buildBody?: (options?: BuildBodyOptions) => Promise<BuiltBodySnapshot>;
    };
    win.buildBody = async (options?: BuildBodyOptions) => {
      if (!options) {
        const live = engineRef.current?.buildBody();
        if (live) return live;
      }
      return buildBody(options);
    };
    return () => {
      delete win.buildBody;
    };
  }, []);

  const handleGenderSwitch = useCallback(
    async (nextGender: AnnyGender) => {
      if (nextGender === activeGenderRef.current || !engineRef.current) return;
      setSwitching(true);
      setError(null);
      if (state && slotVisibility) {
        stateCacheRef.current[activeGenderRef.current] = { state, visibility: slotVisibility };
      }
      try {
        let cachedAssets = assetsCacheRef.current[nextGender];
        if (!cachedAssets) {
          const urls = getAssetUrlsForGender(nextGender);
          const [cfg, slots, rig, anchors] = await Promise.all([
            loadAnnyConfig(urls.configUrl),
            loadBodySlots(urls.slotsUrl),
            loadRigData(urls.rigUrl),
            loadAnchorsCatalog(nextGender, urls.anchorsUrl),
          ]);
          cachedAssets = { config: cfg, slots, rig, anchors };
          assetsCacheRef.current[nextGender] = cachedAssets;
        }
        const saved = stateCacheRef.current[nextGender];
        const nextState = saved?.state ?? createDefaultAnnyState(cachedAssets.config);
        const nextVis = saved?.visibility ?? createDefaultSlotVisibility(cachedAssets.slots);
        stateCacheRef.current[nextGender] = { state: nextState, visibility: nextVis };
        activeGenderRef.current = nextGender;
        lastGarmentKeyRef.current = null;
        setGender(nextGender);
        setConfig(cachedAssets.config);
        setBodySlots(cachedAssets.slots);
        setSlotVisibility(nextVis);
        setState(nextState);
        await engineRef.current.switchModel(
          cachedAssets.config,
          nextState,
          cachedAssets.slots,
          nextVis,
          cachedAssets.rig,
          cachedAssets.anchors
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No se pudo cambiar el modelo 3D.');
        setSwitching(false);
      }
    },
    [state, slotVisibility]
  );

  const hiddenSlotsCount = useMemo(() => {
    if (!bodySlots || !slotVisibility) return 0;
    return countHiddenSlots(bodySlots, slotVisibility);
  }, [bodySlots, slotVisibility]);

  const weightBounds = useMemo(() => {
    if (!config || !state) return { minKg: 40, maxKg: 140 };
    return getWeightBoundsForHeight(config, state.heightM);
  }, [config, state]);

  const footBounds = useMemo(() => {
    if (!config) return { minEu: 35, maxEu: 48, defaultEu: 42, stepEu: 0.5 };
    return getFootSizeBounds(config);
  }, [config]);

  const activeAdjustCount = useMemo(() => {
    if (!state) return 0;
    return CONTROLS_CONFIG.proportionControls.reduce(
      (count, item) => count + (Math.abs(state.proportions[item.key]) > 0.01 ? 1 : 0),
      0
    );
  }, [state]);

  const handleHeightChange = useCallback(
    (heightM: number) => {
      if (!config) return;
      const { minKg, maxKg } = getWeightBoundsForHeight(config, heightM);
      setState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          heightM,
          weightKg: Math.max(minKg, Math.min(maxKg, prev.weightKg)),
        };
      });
    },
    [config]
  );

  const handleWeightChange = useCallback((weightKg: number) => {
    setState((prev) => (prev ? { ...prev, weightKg } : prev));
  }, []);

  const handleMuscleChange = useCallback((muscle: number) => {
    setState((prev) => (prev ? { ...prev, muscle } : prev));
  }, []);

  const handleFootSizeChange = useCallback((footSizeEu: number) => {
    setState((prev) => (prev ? { ...prev, footSizeEu } : prev));
  }, []);

  const handleBustSizeChange = useCallback((bustSize: number) => {
    setState((prev) => (prev ? { ...prev, bustSize } : prev));
  }, []);

  const handleProportionChange = useCallback((key: AnnyProportionKey, value: number) => {
    setState((prev) =>
      prev
        ? {
            ...prev,
            proportions: {
              ...prev.proportions,
              [key]: value,
            },
          }
        : prev
    );
  }, []);

  const handleResetProportions = useCallback(() => {
    setState((prev) => (prev ? { ...prev, proportions: createDefaultProportions() } : prev));
  }, []);

  const handleToggleSlot = useCallback((id: BodySlotId) => {
    setSlotVisibility((prev) => (prev ? { ...prev, [id]: !prev[id] } : prev));
  }, []);

  const handleSetAllSlots = useCallback(
    (visible: boolean) => {
      if (!bodySlots) return;
      setSlotVisibility(setAllSlotsVisibility(bodySlots, visible));
    },
    [bodySlots]
  );

  const handleReset = useCallback(() => {
    if (!config) return;
    setState(createDefaultAnnyState(config));
    setSkinToneValue(DEFAULT_SKIN_TONE_VALUE);
    setPoseId(DEFAULT_POSE_ID);
    if (bodySlots) {
      setSlotVisibility(createDefaultSlotVisibility(bodySlots));
    }
  }, [config, bodySlots]);

  const skinGradientCss = useMemo(() => getSkinToneGradientCss(), []);
  const activeSkinHex = useMemo(() => getSkinToneHex(skinToneValue), [skinToneValue]);
  const activeSkinLabel = getSkinToneLabel(skinToneValue);

  const handleCameraZone = useCallback((zone: AnnyCameraZone) => {
    setActiveCameraZone(zone);
    engineRef.current?.focusCameraZone(zone);
  }, []);

  const handleOpenBodyTab = useCallback(() => {
    setActiveTab('body');
    setPanelCollapsed(false);
  }, []);

  const handleOpenGarmentsTab = useCallback(() => {
    setActiveTab('garments');
    setPanelCollapsed(false);
  }, []);

  const recommendedSizeForBody = useMemo(() => {
    if (!measurements) return null;
    const ctx = engineRef.current?.getBodyGarmentContext();
    if (ctx) return ACTIVE_GARMENT.recommend(ctx, ACTIVE_GARMENT.contract);
    return ACTIVE_GARMENT.recommend(
      { measurements } as Parameters<typeof ACTIVE_GARMENT.recommend>[0],
      ACTIVE_GARMENT.contract
    );
  }, [measurements]);

  const footLengthDisplayCm = measurements
    ? measurements.footLengthCm
    : state
    ? euToFootLengthCm(state.footSizeEu)
    : 26.5;

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[#eef1f5] text-slate-900 lg:flex-row">
      {/* Visor 3D */}
      <div
        className={`relative flex min-h-0 flex-col overflow-hidden bg-[#eef1f5] lg:h-full lg:flex-1 ${
          panelCollapsed
            ? 'flex-1'
            : 'h-[46dvh] min-h-[210px] shrink-0 sm:h-[48dvh]'
        }`}
      >
        <div className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden">
          <div ref={mountRef} className="relative min-h-0 w-full flex-1 overflow-hidden" />

          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 px-2.5 py-2 lg:px-5 lg:py-3.5">
            <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 sm:gap-2">
              <span className="truncate text-sm font-semibold tracking-tight text-slate-800">
                Tu cuerpo en 3D
              </span>
              <BlenderExportModal
                engineRef={engineRef}
                garmentId={ACTIVE_GARMENT.id}
                garmentSize={tshirtSize}
                garmentEquipped={tshirtEquipped}
                garmentResult={tshirtResult}
                disabled={loading || switching || Boolean(error)}
              />
              <button
                type="button"
                aria-pressed={debugMode}
                onClick={handleToggleDebugMode}
                className={`inline-flex min-h-[30px] items-center rounded-md border px-2.5 text-xs font-medium shadow-sm transition-colors ${
                  debugMode
                    ? 'border-slate-700 bg-slate-800 text-white hover:bg-slate-700'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {debugMode ? 'Salir debug' : 'Depuración'}
              </button>
              {debugMode && (
                <Suspense fallback={null}>
                  <DebugToolbar
                    engineRef={engineRef}
                    showDebugAnchors={showDebugAnchors}
                    onToggleAnchors={() => setShowDebugAnchors((v) => !v)}
                    garmentTestMode={garmentTestMode}
                    onToggleGarmentTestMode={() => {
                      setGarmentTestMode((v) => !v);
                      if (!tshirtEquipped) setTshirtEquipped(true);
                    }}
                    garmentId={ACTIVE_GARMENT.id}
                    garmentSize={tshirtSize}
                    garmentResult={tshirtResult}
                    fitMapEnabled={fitMapEnabled}
                    onStatusChange={setDebugStatus}
                  />
                </Suspense>
              )}
            </div>

            {panelCollapsed && (
              <button
                type="button"
                onClick={() => setPanelCollapsed(false)}
                className="pointer-events-auto hidden min-h-[32px] shrink-0 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800 shadow-sm transition-colors hover:bg-slate-100 lg:inline-flex"
              >
                <PanelRightOpen className="h-3.5 w-3.5 text-[#0f766e]" />
                <span>Mostrar controles</span>
              </button>
            )}
          </div>

          {debugMode && (showDebugAnchors || debugStatus) && !error && (
            <div className="pointer-events-none absolute left-2.5 top-12 z-10 flex flex-wrap items-center gap-3 rounded-md border border-slate-300/80 bg-white/95 px-2.5 py-1 text-[11px] font-medium text-slate-700 shadow-sm lg:left-5 lg:top-14">
              {showDebugAnchors && (
                <>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-rose-600" /> Puntos
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-0.5 w-3 bg-sky-600" /> Anillos
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-0.5 w-3 bg-emerald-600" /> Líneas
                  </span>
                </>
              )}
              {debugStatus && (
                <span className="font-semibold text-[#0f766e]">{debugStatus}</span>
              )}
            </div>
          )}

          {loading && !error && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#eef1f5]">
              <p className="text-sm font-medium text-slate-600">Cargando figura 3D…</p>
            </div>
          )}
          {switching && !loading && !error && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#eef1f5]/60">
              <p className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm">
                Cambiando a {isFemale ? 'mujer' : 'hombre'}…
              </p>
            </div>
          )}
          {error && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#eef1f5] px-6 text-center">
              <p className="max-w-sm text-sm font-medium text-rose-700">{error}</p>
            </div>
          )}
        </div>

        {/* Barra de vistas por zona fuera del modelo 3D (debajo del visor) */}
        {!error && (
          <div className="shrink-0 border-t border-slate-200/80 bg-[#f8fafc] px-2.5 py-1.5 lg:px-5 lg:py-2">
            <div
              role="group"
              aria-label="Enfocar zona del cuerpo"
              className="mx-auto flex w-full max-w-md items-center gap-1 rounded-lg border border-slate-300/70 bg-white p-0.5 shadow-xs"
            >
              {CONTROLS_CONFIG.cameraZones.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={activeCameraZone === opt.id}
                  onClick={() => handleCameraZone(opt.id)}
                  className={`min-h-[30px] flex-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-medium transition-colors sm:px-2.5 sm:text-xs ${
                    activeCameraZone === opt.id
                      ? 'bg-[#0f766e] text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {measurements && !error && (
          <div
            className={`shrink-0 border-t border-slate-200/90 bg-[#f8fafc] px-2.5 py-1.5 sm:px-3 sm:py-2 lg:px-6 lg:py-2 ${
              panelCollapsed ? 'hidden sm:block' : 'block'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-slate-600 sm:text-xs lg:justify-center lg:gap-x-5 lg:text-sm">
              <span className="whitespace-nowrap">
                Altura <strong className="ml-1 font-semibold text-slate-900 tabular-nums">{measurements.heightCm.toFixed(0)} cm</strong>
              </span>
              <span className="hidden text-slate-300 lg:inline">·</span>
              <span className="whitespace-nowrap">
                {isFemale ? 'Busto' : 'Pecho'} <strong className="ml-1 font-semibold text-slate-900 tabular-nums">{measurements.chestCm.toFixed(1)} cm</strong>
              </span>
              <span className="hidden text-slate-300 lg:inline">·</span>
              <span className="whitespace-nowrap">
                Cintura <strong className="ml-1 font-semibold text-slate-900 tabular-nums">{measurements.waistCm.toFixed(1)} cm</strong>
              </span>
              <span className="hidden text-slate-300 lg:inline">·</span>
              <span className="whitespace-nowrap">
                Cadera <strong className="ml-1 font-semibold text-slate-900 tabular-nums">{measurements.hipCm.toFixed(1)} cm</strong>
              </span>
              <span className="hidden text-slate-300 lg:inline">·</span>
              <span className="whitespace-nowrap">
                Hombros <strong className="ml-1 font-semibold text-slate-900 tabular-nums">{measurements.shoulderWidthCm.toFixed(1)} cm</strong>
              </span>
              <span className="hidden text-slate-300 lg:inline">·</span>
              <span className="whitespace-nowrap">
                Entrepierna <strong className="ml-1 font-semibold text-slate-900 tabular-nums">{measurements.inseamCm.toFixed(1)} cm</strong>
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Panel de controles progresivo */}
      <aside
        className={`relative z-10 flex min-h-0 flex-col overflow-hidden border-t border-slate-200 bg-white lg:h-full lg:w-[400px] lg:flex-none lg:border-l lg:border-t-0 xl:w-[420px] ${
          panelCollapsed ? 'shrink-0 lg:hidden' : 'flex-1'
        }`}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-slate-50/80 px-3 py-2 sm:px-4 sm:py-2.5 lg:px-6">
          <div
            role="tablist"
            aria-label="Secciones principales"
            className="grid flex-1 grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-200/60 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'body' && !panelCollapsed}
              onClick={handleOpenBodyTab}
              className={`min-h-[38px] rounded-lg px-3 text-sm font-semibold transition-all ${
                activeTab === 'body' && !panelCollapsed
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Cuerpo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'garments' && !panelCollapsed}
              onClick={handleOpenGarmentsTab}
              className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-all ${
                activeTab === 'garments' && !panelCollapsed
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Shirt className="h-4 w-4" />
              <span>Prendas</span>
            </button>
          </div>
          <button
            type="button"
            aria-expanded={!panelCollapsed}
            aria-label={panelCollapsed ? 'Mostrar parámetros' : 'Minimizar parámetros'}
            title={panelCollapsed ? 'Mostrar parámetros' : 'Minimizar parámetros'}
            onClick={() => setPanelCollapsed((v) => !v)}
            className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 shadow-xs transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <span className="lg:hidden">
              {panelCollapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </span>
            <span className="hidden lg:inline-flex">
              <PanelRightClose className="h-4 w-4" />
            </span>
            <span className="sr-only sm:not-sr-only">
              {panelCollapsed ? 'Mostrar' : 'Minimizar'}
            </span>
          </button>
        </div>

        <div className={`flex-1 overflow-y-auto px-4 pb-6 pt-4 lg:px-6 lg:pt-5 ${panelCollapsed ? 'hidden' : 'block'}`}>
          {config && state && activeTab === 'garments' && (
            <div className="mx-auto max-w-lg space-y-5 lg:max-w-none">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h1 className="text-base font-semibold tracking-tight text-slate-900 lg:text-lg">
                    {ACTIVE_GARMENT.contract.name}
                  </h1>
                  <p className="text-xs text-slate-500">
                    Ajuste calculado sobre tus medidas reales
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={tshirtEquipped}
                  onClick={() => setTshirtEquipped((v) => !v)}
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors ${
                    tshirtEquipped
                      ? 'border-[#0f766e] bg-[#0f766e] text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Shirt className="h-3.5 w-3.5" />
                  <span>Mostrar prenda: {tshirtEquipped ? 'Sí' : 'No'}</span>
                </button>
              </div>

              {/* Selector de talla */}
              <section className="space-y-2.5 border-t border-slate-200 pt-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">Talla</span>
                  {recommendedSizeForBody && (
                    <button
                      type="button"
                      onClick={() => {
                        setTshirtSize(recommendedSizeForBody);
                        if (!tshirtEquipped) setTshirtEquipped(true);
                      }}
                      className="text-xs font-semibold text-[#0f766e] hover:text-[#0d5f59]"
                    >
                      Recomendada: {recommendedSizeForBody}
                    </button>
                  )}
                </div>

                <div
                  role="group"
                  aria-label="Seleccionar talla"
                  className="grid grid-cols-6 gap-1.5"
                >
                  {GARMENT_SIZE_ORDER.map((sz) => {
                    const active = tshirtSize === sz;
                    const isRec = recommendedSizeForBody === sz;
                    return (
                      <button
                        key={sz}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setTshirtSize(sz);
                          if (!tshirtEquipped) setTshirtEquipped(true);
                        }}
                        className={`relative flex min-h-[42px] flex-col items-center justify-center rounded-lg border text-xs font-semibold transition-all ${
                          active
                            ? 'border-[#0f766e] bg-[#0f766e] text-white shadow-sm'
                            : isRec
                            ? 'border-[#0f766e]/50 bg-[#f0fdfa] text-[#0f766e] hover:bg-[#ccfbf1]/50'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span>{sz}</span>
                        {isRec && (
                          <span className={`text-[9px] font-medium leading-none ${active ? 'text-teal-100' : 'text-[#0f766e]'}`}>
                            Ideal
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Interruptor mapa de holgura */}
              <section className="space-y-3 border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-sm font-semibold text-slate-900">Mapa de holgura</span>
                    <p className="text-xs text-slate-500">
                      Muestra dónde queda justa, ajustada o suelta
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={fitMapEnabled}
                    onClick={() => setFitMapEnabled((v) => !v)}
                    className={`inline-flex min-h-[34px] min-w-[60px] items-center justify-center rounded-lg border px-3 text-xs font-semibold transition-colors ${
                      fitMapEnabled
                        ? 'border-[#0f766e] bg-[#0f766e] text-white'
                        : 'border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {fitMapEnabled ? 'Activo' : 'Inactivo'}
                  </button>
                </div>

                {fitMapEnabled && (
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-sm bg-rose-600" /> Muy tirante / No cabe
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-sm bg-orange-500" /> Ajustada
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600" /> Justa (ideal)
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" /> Holgada
                    </span>
                  </div>
                )}
              </section>

              {/* Evaluación por zonas (sin jerga técnica) */}
              {tshirtResult && (
                <section className="space-y-2.5 border-t border-slate-200 pt-4">
                  <div className="flex items-baseline justify-between">
                    <h2 className="text-sm font-semibold text-slate-900">Cómo te queda por zona</h2>
                    <span className="text-xs text-slate-500">Talla {tshirtResult.sizeId}</span>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                    {([
                      {
                        label: 'Pecho',
                        statusLabel: tshirtResult.fit.chest.statusLabel,
                        detail:
                          tshirtResult.fit.chest.easeCm >= 0
                            ? `${tshirtResult.fit.chest.easeCm.toFixed(1)} cm de holgura`
                            : `Estira ${tshirtResult.fit.chest.stretchPct.toFixed(0)}%`,
                        heat: tshirtResult.fit.chest.heat,
                      },
                      {
                        label: 'Hombros',
                        statusLabel: tshirtResult.fit.shoulders.statusLabel,
                        detail:
                          Math.abs(tshirtResult.fit.shoulders.deltaCm) < 0.4
                            ? 'En la línea del hombro'
                            : tshirtResult.fit.shoulders.deltaCm > 0
                            ? `${tshirtResult.fit.shoulders.deltaCm.toFixed(1)} cm más ancha`
                            : `${Math.abs(tshirtResult.fit.shoulders.deltaCm).toFixed(1)} cm más estrecha`,
                        heat: tshirtResult.fit.shoulders.heat,
                      },
                      {
                        label: 'Manga',
                        statusLabel: tshirtResult.fit.biceps.statusLabel,
                        detail: `${Math.abs(tshirtResult.lengths.sleeveRelElbowCm).toFixed(0)} cm ${
                          tshirtResult.lengths.sleeveRelElbowCm <= 0 ? 'sobre el codo' : 'bajo el codo'
                        }`,
                        heat: tshirtResult.fit.biceps.heat,
                      },
                      {
                        label: 'Cintura',
                        statusLabel: tshirtResult.fit.waist.statusLabel,
                        detail:
                          tshirtResult.fit.waist.easeCm >= 0
                            ? `${tshirtResult.fit.waist.easeCm.toFixed(1)} cm de holgura`
                            : `Estira ${tshirtResult.fit.waist.stretchPct.toFixed(0)}%`,
                        heat: tshirtResult.fit.waist.heat,
                      },
                      {
                        label: 'Largo',
                        statusLabel: tshirtResult.lengths.lengthLabel,
                        detail: `${Math.abs(tshirtResult.lengths.hemBelowWaistCm).toFixed(0)} cm ${
                          tshirtResult.lengths.hemBelowWaistCm >= 0 ? 'bajo la cintura' : 'sobre la cintura'
                        }`,
                        heat: (tshirtResult.lengths.hemLimited ? 'orange' : 'green') as FitHeatCategory,
                      },
                    ] as Array<{ label: string; statusLabel: string; detail: string; heat: FitHeatCategory }>).map((chip) => {
                      const toneClasses: Record<FitHeatCategory, string> = {
                        red: 'border-rose-200 bg-rose-50 text-rose-900',
                        orange: 'border-amber-200 bg-amber-50 text-amber-900',
                        green: 'border-emerald-200 bg-emerald-50 text-emerald-900',
                        blue: 'border-sky-200 bg-sky-50 text-sky-900',
                      };
                      const dotClasses: Record<FitHeatCategory, string> = {
                        red: 'bg-rose-600',
                        orange: 'bg-orange-500',
                        green: 'bg-emerald-600',
                        blue: 'bg-blue-600',
                      };
                      return (
                        <div
                          key={chip.label}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 ${toneClasses[chip.heat]}`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold">{chip.label}</div>
                            <div className="truncate text-[11px] opacity-80">{chip.detail}</div>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold">
                            <span className={`h-2 w-2 rounded-full ${dotClasses[chip.heat]}`} />
                            {chip.statusLabel}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {recommendedSizeForBody && recommendedSizeForBody === tshirtResult.sizeId && (
                    <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                      <Check className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span>Esta es tu talla recomendada según tu medida de pecho y hombros.</span>
                    </div>
                  )}
                </section>
              )}

              {/* Acceso rápido a pose dentro de Prendas para comprobar la camiseta en movimiento */}
              <section className="space-y-2 border-t border-slate-200 pt-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">Pose</span>
                  <span className="text-xs text-slate-500">Prueba cómo acompaña al cuerpo</span>
                </div>
                <div
                  role="group"
                  aria-label="Seleccionar pose"
                  className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-slate-100/80 p-1"
                >
                  {CONTROLS_CONFIG.poses.map((pose) => {
                    const active = poseId === pose.id;
                    return (
                      <button
                        key={pose.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setPoseId(pose.id)}
                        className={`min-h-[36px] rounded-lg px-2 text-xs font-semibold transition-all ${
                          active
                            ? 'bg-[#0f766e] text-white shadow-xs'
                            : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                        }`}
                      >
                        {pose.label}
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {config && state && activeTab === 'body' && (
            <div className="mx-auto max-w-lg space-y-5 lg:max-w-none">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h1 className="text-base font-semibold tracking-tight text-slate-900 lg:text-lg">
                    Tus datos
                  </h1>
                  <button
                    type="button"
                    onClick={handleReset}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restablecer
                  </button>
                </div>

                {/* Selector Hombre / Mujer */}
                <div
                  role="group"
                  aria-label="Seleccionar cuerpo"
                  className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100/90 p-1"
                >
                  {CONTROLS_CONFIG.genders.map((opt) => {
                    const active = gender === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        disabled={switching && !active}
                        onClick={() => handleGenderSwitch(opt.id)}
                        className={`min-h-[38px] rounded-lg px-3 text-sm font-semibold transition-all ${
                          active
                            ? 'bg-[#0f766e] text-white shadow-sm'
                            : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Selector de poses compatible con todos los parámetros */}
              <section className="space-y-2 border-t border-slate-200 pt-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">Pose</span>
                  <span className="text-xs text-slate-500">Medidas sin cambios</span>
                </div>
                <div
                  role="group"
                  aria-label="Seleccionar pose"
                  className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-slate-100/80 p-1"
                >
                  {CONTROLS_CONFIG.poses.map((pose) => {
                    const active = poseId === pose.id;
                    return (
                      <button
                        key={pose.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setPoseId(pose.id)}
                        className={`min-h-[36px] rounded-lg px-2 text-xs font-semibold transition-all ${
                          active
                            ? 'bg-[#0f766e] text-white shadow-xs'
                            : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                        }`}
                      >
                        {pose.label}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Selector continuo de tono de piel humana */}
              <section className="space-y-2.5 border-t border-slate-200 pt-4">
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor="skin-tone-range" className="text-sm font-semibold text-slate-900">
                    Tono de piel
                  </label>
                  <span className="truncate text-xs font-medium text-slate-500">
                    {activeSkinLabel}
                  </span>
                </div>
                <div className="space-y-1">
                  <input
                    id="skin-tone-range"
                    type="range"
                    className="skin-slider"
                    min={0}
                    max={1}
                    step={0.01}
                    value={skinToneValue}
                    aria-label="Tono de piel"
                    aria-valuetext={activeSkinLabel}
                    onChange={(e) => setSkinToneValue(parseFloat(e.target.value))}
                    style={{
                      background: skinGradientCss,
                      ['--skin-thumb-color' as string]: activeSkinHex,
                    }}
                  />
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>Muy clara</span>
                    <span>Media</span>
                    <span>Muy oscura</span>
                  </div>
                </div>
              </section>

              {/* Nivel 1: controles principales */}
              <section className="space-y-4 border-t border-slate-200 pt-4">
                <div className="space-y-1">
                  <div className="flex items-baseline justify-between">
                    <label htmlFor="height-range" className="text-sm font-medium text-slate-800">
                      Altura
                    </label>
                    <span className="text-sm font-semibold text-slate-900 tabular-nums">
                      {state.heightM.toFixed(2)} m
                    </span>
                  </div>
                  <input
                    id="height-range"
                    type="range"
                    className="studio-slider"
                    min={config.ranges.heightM.min}
                    max={config.ranges.heightM.max}
                    step={config.ranges.heightM.step}
                    value={state.heightM}
                    onChange={(e) => handleHeightChange(parseFloat(e.target.value))}
                  />
                  <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
                    <span>{config.ranges.heightM.min.toFixed(2)} m</span>
                    <span>{config.ranges.heightM.max.toFixed(2)} m</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-baseline justify-between">
                    <label htmlFor="weight-range" className="text-sm font-medium text-slate-800">
                      Peso
                    </label>
                    <span className="text-sm font-semibold text-slate-900 tabular-nums">
                      {state.weightKg.toFixed(1)} kg
                    </span>
                  </div>
                  <input
                    id="weight-range"
                    type="range"
                    className="studio-slider"
                    min={weightBounds.minKg}
                    max={weightBounds.maxKg}
                    step={0.5}
                    value={state.weightKg}
                    onChange={(e) => handleWeightChange(parseFloat(e.target.value))}
                  />
                  <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
                    <span>{weightBounds.minKg.toFixed(1)} kg</span>
                    <span>{weightBounds.maxKg.toFixed(1)} kg</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-baseline justify-between">
                    <label htmlFor="muscle-range" className="text-sm font-medium text-slate-800">
                      Musculatura
                    </label>
                    <span className="text-sm font-semibold text-slate-900 tabular-nums">
                      {Math.round(state.muscle * 100)}%
                    </span>
                  </div>
                  <input
                    id="muscle-range"
                    type="range"
                    className="studio-slider"
                    min={config.ranges.muscle.min}
                    max={config.ranges.muscle.max}
                    step={config.ranges.muscle.step}
                    value={state.muscle}
                    onChange={(e) => handleMuscleChange(parseFloat(e.target.value))}
                  />
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>Poca</span>
                    <span>Mucha</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-baseline justify-between">
                    <label htmlFor="foot-range" className="text-sm font-medium text-slate-800">
                      Tamaño de pie
                    </label>
                    <span className="text-sm font-semibold text-slate-900 tabular-nums">
                      EU {formatEu(state.footSizeEu)}
                      <span className="ml-1.5 text-xs font-medium text-slate-500">
                        {footLengthDisplayCm.toFixed(1)} cm
                      </span>
                    </span>
                  </div>
                  <input
                    id="foot-range"
                    type="range"
                    className="studio-slider"
                    min={footBounds.minEu}
                    max={footBounds.maxEu}
                    step={footBounds.stepEu}
                    value={state.footSizeEu}
                    onChange={(e) => handleFootSizeChange(parseFloat(e.target.value))}
                  />
                  <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
                    <span>EU {footBounds.minEu}</span>
                    <span>EU {footBounds.maxEu}</span>
                  </div>
                </div>

                {config.bust && (
                  <div className="space-y-1">
                    <div className="flex items-baseline justify-between">
                      <label htmlFor="bust-range" className="text-sm font-medium text-slate-800">
                        Tamaño de busto
                      </label>
                      <span className="text-sm font-semibold text-slate-900 tabular-nums">
                        {measurements ? `${measurements.chestCm.toFixed(1)} cm` : `${Math.round(state.bustSize * 100)}%`}
                      </span>
                    </div>
                    <input
                      id="bust-range"
                      type="range"
                      className="studio-slider"
                      min={config.bust.min}
                      max={config.bust.max}
                      step={config.bust.step}
                      value={state.bustSize}
                      onChange={(e) => handleBustSizeChange(parseFloat(e.target.value))}
                    />
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>Pequeño</span>
                      <span>Grande</span>
                    </div>
                  </div>
                )}
              </section>

              {/* Nivel 2: ajustes agrupados desplegables */}
              <section className="border-t border-slate-200 pt-4">
                <button
                  type="button"
                  aria-expanded={adjustOpen}
                  onClick={() => setAdjustOpen((v) => !v)}
                  className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-1 text-left transition-colors hover:bg-slate-50"
                >
                  <div>
                    <span className="text-sm font-semibold text-slate-900">
                      Ajustar proporciones
                    </span>
                    {activeAdjustCount > 0 && (
                      <span className="ml-2 text-xs font-medium text-[#0f766e]">
                        {activeAdjustCount} {activeAdjustCount === 1 ? 'cambio' : 'cambios'}
                      </span>
                    )}
                    <p className="text-xs text-slate-500">
                      Cada barra adapta todo el grupo del cuerpo
                    </p>
                  </div>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${
                      adjustOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {adjustOpen && (
                  <div className="mt-4 space-y-4">
                    {CONTROLS_CONFIG.proportionControls.map((slider) => {
                      const val = state.proportions[slider.key];
                      const currentCm = measurements?.[slider.measureKey];
                      const displayLabel =
                        isFemale && slider.femaleLabel ? slider.femaleLabel : slider.label;
                      return (
                        <div key={slider.key} className="space-y-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <label
                              htmlFor={`prop-${slider.key}`}
                              className="text-sm font-medium text-slate-800"
                            >
                              {displayLabel}
                            </label>
                            <span className="shrink-0 text-xs font-semibold text-slate-900 tabular-nums">
                              {currentCm !== undefined ? `${currentCm.toFixed(1)} cm` : ''}
                              {Math.abs(val) > 0.01 && (
                                <span className="ml-1.5 font-medium text-[#0f766e]">
                                  {val > 0 ? `+${Math.round(val * 100)}%` : `${Math.round(val * 100)}%`}
                                </span>
                              )}
                            </span>
                          </div>
                          <input
                            id={`prop-${slider.key}`}
                            type="range"
                            className="studio-slider"
                            min={-1}
                            max={1}
                            step={0.05}
                            value={val}
                            onChange={(e) => handleProportionChange(slider.key, parseFloat(e.target.value))}
                          />
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                            <span>{slider.minLabel}</span>
                            <span className="truncate text-center text-[10px] text-slate-400">
                              {slider.helper}
                            </span>
                            <span>{slider.maxLabel}</span>
                          </div>
                        </div>
                      );
                    })}

                    {activeAdjustCount > 0 && (
                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={handleResetProportions}
                          className="text-xs font-medium text-[#0f766e] hover:text-[#0d5f59]"
                        >
                          Restablecer proporciones
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Nivel 3: tabla completa de medidas corporales reales */}
              {measurements && (
                <section className="border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    aria-expanded={measuresOpen}
                    onClick={() => setMeasuresOpen((v) => !v)}
                    className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-1 text-left transition-colors hover:bg-slate-50"
                  >
                    <div>
                      <span className="text-sm font-semibold text-slate-900">
                        Todas tus medidas
                      </span>
                      <p className="text-xs text-slate-500">
                        Se recalculan al momento sobre la figura
                      </p>
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${
                        measuresOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {measuresOpen && (
                    <div className="mt-3 space-y-4">
                      {CONTROLS_CONFIG.measurementGroups.map((group) => (
                        <div key={group.title} className="space-y-1.5">
                          <h2 className="text-xs font-semibold text-slate-500">
                            {group.title}
                          </h2>
                          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200/80 bg-slate-50/60">
                            {group.rows.map((row) => (
                              <div
                                key={row.key}
                                className="flex items-center justify-between px-3 py-2 text-xs"
                              >
                                <span className="text-slate-600">
                                  {isFemale && row.femaleLabel ? row.femaleLabel : row.label}
                                </span>
                                <span className="font-semibold text-slate-900 tabular-nums">
                                  {measurements[row.key].toFixed(row.decimals ?? 1)} {row.unit}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}

                      <div className="flex items-center justify-between border-t border-slate-100 px-1 pt-2 text-xs">
                        <span className="text-slate-500">Peso estimado del cuerpo</span>
                        <span className="font-semibold text-slate-800 tabular-nums">
                          {measurements.estimatedWeightKg.toFixed(1)} kg
                        </span>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Nivel 4: visibilidad por partes del cuerpo */}
              {bodySlots && slotVisibility && (
                <section className="border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    aria-expanded={slotsOpen}
                    onClick={() => setSlotsOpen((v) => !v)}
                    className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-1 text-left transition-colors hover:bg-slate-50"
                  >
                    <div>
                      <span className="text-sm font-semibold text-slate-900">
                        Partes del cuerpo
                      </span>
                      {hiddenSlotsCount > 0 && (
                        <span className="ml-2 text-xs font-medium text-[#0f766e]">
                          {hiddenSlotsCount} {hiddenSlotsCount === 1 ? 'oculta' : 'ocultas'}
                        </span>
                      )}
                      <p className="text-xs text-slate-500">
                        {bodySlots.slots.length - hiddenSlotsCount} de {bodySlots.slots.length} visibles
                      </p>
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${
                        slotsOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {slotsOpen && (
                    <div className="mt-3 space-y-4">
                      <div className="flex items-center justify-end gap-3">
                        <button
                          type="button"
                          onClick={() => handleSetAllSlots(true)}
                          className="text-xs font-medium text-[#0f766e] hover:text-[#0d5f59]"
                        >
                          Mostrar todo
                        </button>
                        <span className="text-slate-300">·</span>
                        <button
                          type="button"
                          onClick={() => handleSetAllSlots(false)}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900"
                        >
                          Ocultar todo
                        </button>
                      </div>

                      {CONTROLS_CONFIG.slotGroups.map((group) => {
                        const groupSlots = bodySlots.slots.filter((s) => s.group === group.id);
                        return (
                          <div key={group.id} className="space-y-2">
                            <h2 className="text-xs font-semibold text-slate-500">
                              {group.label}
                            </h2>
                            <div className="grid grid-cols-2 gap-2">
                              {groupSlots.map((slot) => {
                                const visible = slotVisibility[slot.id];
                                return (
                                  <button
                                    key={slot.id}
                                    type="button"
                                    aria-pressed={visible}
                                    onClick={() => handleToggleSlot(slot.id)}
                                    className={`flex min-h-[38px] items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
                                      visible
                                        ? 'border-[#0f766e]/30 bg-[#f0fdfa] text-slate-900 hover:bg-[#ccfbf1]/50'
                                        : 'border-dashed border-slate-300 bg-slate-50 text-slate-400 hover:border-slate-400 hover:text-slate-600'
                                    }`}
                                  >
                                    <span className="truncate">{slot.label}</span>
                                    {visible ? (
                                      <Eye className="h-3.5 w-3.5 shrink-0 text-[#0f766e]" />
                                    ) : (
                                      <EyeOff className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

export default App;
