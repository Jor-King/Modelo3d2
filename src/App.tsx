import { ChevronDown, Eye, EyeOff, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnnyEngine } from './anny/annyEngine';
import {
  BODY_SLOT_GROUPS,
  countHiddenSlots,
  createDefaultSlotVisibility,
  loadBodySlots,
  setAllSlotsVisibility,
} from './anny/bodySlots';
import {
  createDefaultAnnyState,
  createDefaultProportions,
  euToFootLengthCm,
  getAssetUrlsForGender,
  getFootSizeBounds,
  getWeightBoundsForHeight,
  loadAnnyConfig,
} from './anny/pcaSolver';
import {
  DEFAULT_SKIN_TONE_VALUE,
  DEFAULT_SKIN_UNDERTONE_ID,
  getSkinToneGradientCss,
  getSkinToneHex,
  getSkinToneLabel,
  getSkinUndertonePreset,
  SKIN_UNDERTONES,
} from './anny/skinMaterial';
import type {
  AnnyCameraPreset,
  AnnyGender,
  AnnyInputState,
  AnnyMeasurementsCm,
  AnnyPcaConfig,
  AnnyProportionKey,
  BodySlotId,
  BodySlotsData,
  BodySlotVisibility,
  SkinUndertoneId,
} from './anny/types';

const GENDER_OPTIONS: Array<{ id: AnnyGender; label: string }> = [
  { id: 'male', label: 'Hombre' },
  { id: 'female', label: 'Mujer' },
];

const CAMERA_OPTIONS: Array<{ id: AnnyCameraPreset; label: string }> = [
  { id: 'front', label: 'Frente' },
  { id: 'threeQuarter', label: '3/4' },
  { id: 'side', label: 'Perfil' },
  { id: 'back', label: 'Espalda' },
  { id: 'feet', label: 'Pies' },
];

interface GroupedSliderSpec {
  key: AnnyProportionKey;
  label: string;
  helper: string;
  minLabel: string;
  maxLabel: string;
  measureKey: keyof AnnyMeasurementsCm;
}

const GROUPED_SLIDERS: GroupedSliderSpec[] = [
  {
    key: 'shoulders',
    label: 'Hombros',
    helper: 'Hombros y parte alta de la espalda',
    minLabel: 'Estrechos',
    maxLabel: 'Anchos',
    measureKey: 'shoulderWidthCm',
  },
  {
    key: 'chest',
    label: 'Pecho y espalda',
    helper: 'Pectoral, dorsal y contorno superior',
    minLabel: 'Estrecho',
    maxLabel: 'Amplio',
    measureKey: 'chestCm',
  },
  {
    key: 'waist',
    label: 'Cintura y abdomen',
    helper: 'Cintura, abdomen y zona lumbar',
    minLabel: 'Estrecha',
    maxLabel: 'Ancha',
    measureKey: 'waistCm',
  },
  {
    key: 'hips',
    label: 'Cadera y glúteos',
    helper: 'Cadera, glúteos y parte alta del muslo',
    minLabel: 'Estrecha',
    maxLabel: 'Amplia',
    measureKey: 'hipCm',
  },
  {
    key: 'legLength',
    label: 'Largo de piernas',
    helper: 'Proporción entrepierna/torso sin cambiar altura',
    minLabel: 'Cortas',
    maxLabel: 'Largas',
    measureKey: 'inseamCm',
  },
  {
    key: 'limbs',
    label: 'Brazos y muslos',
    helper: 'Brazos, muslos y pantorrillas en conjunto',
    minLabel: 'Delgados',
    maxLabel: 'Gruesos',
    measureKey: 'armCm',
  },
];

function formatEu(eu: number): string {
  return Number.isInteger(eu) ? String(eu) : eu.toFixed(1);
}

interface MeasurementRowSpec {
  key: keyof AnnyMeasurementsCm;
  label: string;
  unit: 'cm' | 'kg';
  decimals?: number;
}

const MEASUREMENT_GROUPS: Array<{ title: string; rows: MeasurementRowSpec[] }> = [
  {
    title: 'Torso y cuello',
    rows: [
      { key: 'chestCm', label: 'Pecho', unit: 'cm' },
      { key: 'waistCm', label: 'Cintura', unit: 'cm' },
      { key: 'hipCm', label: 'Cadera', unit: 'cm' },
      { key: 'neckCm', label: 'Cuello', unit: 'cm' },
      { key: 'shoulderWidthCm', label: 'Hombros (ancho total)', unit: 'cm' },
      { key: 'biacromialCm', label: 'Hombros (costura)', unit: 'cm' },
    ],
  },
  {
    title: 'Brazos',
    rows: [
      { key: 'armCm', label: 'Brazo alto', unit: 'cm' },
      { key: 'forearmCm', label: 'Antebrazo', unit: 'cm' },
      { key: 'wristCm', label: 'Muñeca', unit: 'cm' },
    ],
  },
  {
    title: 'Piernas y pies',
    rows: [
      { key: 'inseamCm', label: 'Entrepierna', unit: 'cm' },
      { key: 'outseamCm', label: 'Largo exterior', unit: 'cm' },
      { key: 'thighCm', label: 'Muslo', unit: 'cm' },
      { key: 'calfCm', label: 'Pantorrilla', unit: 'cm' },
      { key: 'footLengthCm', label: 'Largo de pie', unit: 'cm' },
      { key: 'footWidthCm', label: 'Ancho de pie', unit: 'cm' },
    ],
  },
];

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AnnyEngine | null>(null);
  const assetsCacheRef = useRef<Partial<Record<AnnyGender, { config: AnnyPcaConfig; slots: BodySlotsData }>>>({});
  const stateCacheRef = useRef<Partial<Record<AnnyGender, { state: AnnyInputState; visibility: BodySlotVisibility }>>>({});
  const activeGenderRef = useRef<AnnyGender>('male');

  const [gender, setGender] = useState<AnnyGender>('male');
  const [skinToneValue, setSkinToneValue] = useState<number>(DEFAULT_SKIN_TONE_VALUE);
  const [skinUndertoneId, setSkinUndertoneId] = useState<SkinUndertoneId>(DEFAULT_SKIN_UNDERTONE_ID);
  const [switching, setSwitching] = useState(false);
  const [config, setConfig] = useState<AnnyPcaConfig | null>(null);
  const [bodySlots, setBodySlots] = useState<BodySlotsData | null>(null);
  const [slotVisibility, setSlotVisibility] = useState<BodySlotVisibility | null>(null);
  const [state, setState] = useState<AnnyInputState | null>(null);
  const [measurements, setMeasurements] = useState<AnnyMeasurementsCm | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeCamera, setActiveCamera] = useState<AnnyCameraPreset>('threeQuarter');
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [measuresOpen, setMeasuresOpen] = useState(true);
  const [slotsOpen, setSlotsOpen] = useState(false);

  const isFemale = gender === 'female';

  useEffect(() => {
    let cancelled = false;
    let instance: AnnyEngine | null = null;

    async function init() {
      try {
        const urls = getAssetUrlsForGender('male');
        const [cfg, slots] = await Promise.all([loadAnnyConfig(urls.configUrl), loadBodySlots(urls.slotsUrl)]);
        if (cancelled) return;
        const initial = createDefaultAnnyState(cfg);
        const initialVis = createDefaultSlotVisibility(slots);
        assetsCacheRef.current.male = { config: cfg, slots };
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
          onError: (err) => {
            if (!cancelled) {
              setError(err);
              setLoading(false);
              setSwitching(false);
            }
          },
        });
        engineRef.current = instance;
        await instance.load(initial, slots, initialVis);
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
    engineRef.current?.setSkinTone(skinToneValue, skinUndertoneId);
  }, [skinToneValue, skinUndertoneId]);

  const handleGenderSwitch = useCallback(
    async (nextGender: AnnyGender) => {
      if (nextGender === activeGenderRef.current || !engineRef.current) return;
      setSwitching(true);
      setError(null);
      // Guardar estado actual del género saliente
      if (state && slotVisibility) {
        stateCacheRef.current[activeGenderRef.current] = { state, visibility: slotVisibility };
      }
      try {
        let cachedAssets = assetsCacheRef.current[nextGender];
        if (!cachedAssets) {
          const urls = getAssetUrlsForGender(nextGender);
          const [cfg, slots] = await Promise.all([
            loadAnnyConfig(urls.configUrl),
            loadBodySlots(urls.slotsUrl),
          ]);
          cachedAssets = { config: cfg, slots };
          assetsCacheRef.current[nextGender] = cachedAssets;
        }
        const saved = stateCacheRef.current[nextGender];
        const nextState = saved?.state ?? createDefaultAnnyState(cachedAssets.config);
        const nextVis = saved?.visibility ?? createDefaultSlotVisibility(cachedAssets.slots);
        stateCacheRef.current[nextGender] = { state: nextState, visibility: nextVis };
        activeGenderRef.current = nextGender;
        setGender(nextGender);
        setConfig(cachedAssets.config);
        setBodySlots(cachedAssets.slots);
        setSlotVisibility(nextVis);
        setState(nextState);
        await engineRef.current.switchModel(cachedAssets.config, nextState, cachedAssets.slots, nextVis);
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
    return GROUPED_SLIDERS.reduce(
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
    setSkinUndertoneId(DEFAULT_SKIN_UNDERTONE_ID);
    if (bodySlots) {
      setSlotVisibility(createDefaultSlotVisibility(bodySlots));
    }
  }, [config, bodySlots]);

  const skinGradientCss = useMemo(() => getSkinToneGradientCss(skinUndertoneId), [skinUndertoneId]);
  const activeSkinHex = useMemo(
    () => getSkinToneHex(skinToneValue, skinUndertoneId),
    [skinToneValue, skinUndertoneId]
  );
  const activeSkinLabel = `${getSkinToneLabel(skinToneValue)} · ${getSkinUndertonePreset(skinUndertoneId).label}`;

  const handleCameraPreset = useCallback((preset: AnnyCameraPreset) => {
    setActiveCamera(preset);
    engineRef.current?.setCameraPreset(preset);
  }, []);

  const footLengthDisplayCm = measurements
    ? measurements.footLengthCm
    : state
    ? euToFootLengthCm(state.footSizeEu)
    : 26.5;

  return (
    <div className="flex h-dvh w-full flex-col bg-[#eef1f5] text-slate-900 lg:flex-row">
      {/* Visor 3D */}
      <div className="relative flex h-[50dvh] min-h-[270px] shrink-0 flex-col bg-[#eef1f5] lg:h-full lg:flex-1">
        <div ref={mountRef} className="relative h-full w-full flex-1" />

        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 px-3 py-3 lg:px-5 lg:py-4">
          <div className="pointer-events-auto truncate text-sm font-semibold tracking-tight text-slate-800">
            Tu cuerpo en 3D
          </div>
          <div className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-slate-300/80 bg-[#f8fafc] p-0.5 shadow-sm">
            {CAMERA_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleCameraPreset(opt.id)}
                className={`min-h-[32px] rounded-md px-2 text-xs font-medium transition-colors sm:px-2.5 ${
                  activeCamera === opt.id
                    ? 'bg-[#0f766e] text-white'
                    : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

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

        {measurements && !error && (
          <div className="border-t border-slate-200/90 bg-[#f8fafc] px-3 py-2 lg:px-6 lg:py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-slate-600 lg:justify-center lg:gap-x-5 lg:text-sm">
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
      <aside className="flex min-h-0 flex-1 flex-col border-t border-slate-200 bg-white lg:h-full lg:w-[400px] lg:flex-none lg:border-l lg:border-t-0 xl:w-[420px]">
        <div className="flex-1 overflow-y-auto px-4 pb-6 pt-4 lg:px-6 lg:pt-6">
          {config && state && (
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
                  {GENDER_OPTIONS.map((opt) => {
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

              {/* Selector continuo de tono y matiz de piel humana */}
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
                <div
                  role="group"
                  aria-label="Seleccionar matiz de piel"
                  className="grid grid-cols-3 gap-1 rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
                >
                  {SKIN_UNDERTONES.map((u) => {
                    const active = skinUndertoneId === u.id;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSkinUndertoneId(u.id)}
                        className={`min-h-[30px] rounded-md px-2 text-xs font-medium transition-colors ${
                          active
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {u.label}
                      </button>
                    );
                  })}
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
                    {GROUPED_SLIDERS.map((slider) => {
                      const val = state.proportions[slider.key];
                      const currentCm = measurements?.[slider.measureKey];
                      const displayLabel =
                        isFemale && slider.key === 'chest' ? 'Busto y espalda' : slider.label;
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
                      {MEASUREMENT_GROUPS.map((group) => (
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
                                  {isFemale && row.key === 'chestCm' ? 'Busto' : row.label}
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

                      {BODY_SLOT_GROUPS.map((group) => {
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
