# Changelog

## [1.0.0] — Optimización, Blender GLB, CLI y Arquitectura Modular
### Añadido
- Botón visible **Descargar para Blender** (`src/ui/BlenderExportModal.tsx` + `src/engine/blenderExport.ts`) con `GLTFExporter`, nodo `Body` en metros y pose base, opciones para incluir prenda actual (`Garment_<id>_<talla>`), anclajes (nodos vacíos y polilíneas) y *shape keys* editables, más `extras` en el nodo raíz y nombre `cuerpo_<sexo>_<altura>m_<peso>kg.glb`.
- Registro de plantillas de prenda (`src/garments/registry.ts`) y función pura `recommendSize(profile, garment)`.
- CLI en Node sin DOM ni WebGL (`npm run fit:cli` → `scripts/fit-cli.ts`).
- Configuración declarativa de controles (`config/controls.json` + `src/ui/controlsConfig.ts`).
- Validación estricta de `bodyModelVersion` (`"1.0.0"`) en motor, activos, anclajes y CLI (`src/engine/version.ts`).
- Documentación modular: `README.md`, `AGENTS.md`, `docs/API.md`, `docs/GARMENTS.md`, `docs/MEASUREMENTS.md`, `docs/PIPELINE.md`, `docs/EXTENDING.md`, `CHANGELOG.md`.

### Cambiado
- Reorganización de `src/anny/` → `src/engine/` y separación de `src/ui/` (barra `?debug=1` en carga diferida).
- Compresión GLB sin pérdidas mediante `EXT_meshopt_compression` (`EncoderMethod.FILTER`, error `0.0000 mm`) y minificación de JSONs (`scripts/anny/optimize-assets.mjs`).
- Catálogo de anclajes separado por sexo (`public/anny/anchors-male.json`, `anchors-female.json`) con carga perezosa en lugar de importación estática en el bundle JS.
- División de chunks en Vite (`react-vendor`, `three-core`, `three-addons`, `meshopt`) y memoización en `solveAnnyPca`, `applyState` y reconstrucción de prendas.
- Eliminadas dependencias sin uso (`@google/genai`, `express`, `dotenv`, `@types/express`).

## [0.2.0] — Camiseta Procedural
- Contrato `config/garments/camiseta.json`, generador de cascarón con recorte exacto, suavizado Taubin, mapa de holgura, clasificación y visibilidad `DoubleSide` (`#2f5fd0`).

## [0.1.0] — Cuerpo 3D, Poses y Anclajes
- Modelos PCA masculino y femenino basados en Anny (`7,002` verts, `14,000` tris), 14 slots, 3 poses (`Base`, `Natural`, `Cadera`), 17 medidas ISO en vivo, piel PBR y ojos anclados, más catálogo de 29 puntos / 18 anillos / 8 líneas.
