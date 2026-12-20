# Pipeline de Regeneración de Activos (`scripts/anny/`)

Cómo regenerar el espacio de forma PCA, morphs aislados, slots, rig, anclajes y compresión sin pérdidas a partir de **Anny** (`naver/anny`, Apache 2.0, datos MPFB2 CC0).

## Requisitos
- Datos MPFB2 en `ANNY_DATA_DIR` (por defecto `/tmp/anny/src/anny/data/mpfb2`).
- Node.js + dependencias del proyecto (`@gltf-transform/*`, `meshoptimizer`).

## Secuencia completa (`npm run build:glb && npm run build:anchors`)

1. **`scripts/anny/build-anny-pca.mjs --gender=male|female`**
   - Muestras: `NUM_SAMPLES = 3000`.
   - Semillas deterministas: `20261219` (`male`), `20261220` (`female`).
   - Simplificación con `MeshoptSimplifier`: `TARGET_TRIS = 14000` (`7,002` vértices, error `0.345 mm` H / `0.334 mm` M).
   - PCA de `24` componentes (`99.99%` varianza, RMS `1.01 mm` H / `1.03 mm` M) + regresiones OLS solo para el solver.
   - En `female` añade morphs aislados `bust_min` y `bust_max`.
2. **`scripts/anny/add-foot-morph.mjs --gender=male|female`**
   - Añade el morph bipolar aislado `foot_size` (`ΔY = 0`, anclado en tobillos, `ISO 9407` EU 35–48 H / 34–44 M).
3. **`scripts/anny/build-body-slots.mjs --gender=male|female`**
   - Clasifica deterministamente los `14,000` triángulos en `14` slots anatómicos + byte de lateralidad.
4. **`scripts/anny/build-rig.mjs --gender=male|female`**
   - Muestras OLS de articulaciones: `NUM_SAMPLES = 1200`.
   - Semillas deterministas: `20261221` (`male`), `20261222` (`female`).
   - Exporta `23` huesos y pesos de *skinning* (`RMS 0.71 mm` H / `0.76 mm` M).
5. **`scripts/anny/optimize-assets.mjs`**
   - Aplica **Meshopt FILTER sin pérdidas** (`EXT_meshopt_compression`, error `0.0000 mm` en posiciones y morphs).
   - Inyecta `bodyModelVersion: "1.0.0"` y minifica los JSONs de config, slots y rig.
6. **`scripts/anny/build-anchors.mjs` (`npm run build:anchors`)**
   - Genera `config/anchors.json` (fuente maestra versionada, minificada) y los subconjuntos por sexo `public/anny/anchors-male.json` y `public/anny/anchors-female.json` para carga perezosa.

## Notas técnicas
- No usar `quantize()` ni `meshopt()` transform completo sobre estos GLB: distorsionan los deltas de los morph targets (`> 100 mm`). Solo `EncoderMethod.FILTER` garantiza `0.0000 mm`.
- Todos los scripts soportan `--gender=male|female` y escriben salidas deterministas.
