# AGENTS.md — Arquitectura, Reglas y Contrato Técnico

## Alcance actual
- Modelador humano adulto 3D (**Hombre** / **Mujer**) + **Camiseta** procedural + **Descargar para Blender** (GLB).
- 100 % local (sin backend, base de datos, auth, IA ni claves API).
- UI y documentación en **español**; sin jerga técnica en la UI principal (PCA, morphs, `σ`, IMC, tris — salvo la casilla explícita de shape keys para Blender).

## Estructura obligatoria
- `src/engine/` — motor WebGL/CPU (`annyEngine.ts`, `buildBody.ts`, `pcaSolver.ts`, `bodyMeasurements.ts`, `bodySlots.ts`, `poses.ts`, `anchors.ts`, `skinMaterial.ts`, `eyeAssets.ts`, `blenderExport.ts`, `version.ts`, `types.ts`).
- `src/garments/` — prendas procedurales (`types.ts`, `fitEvaluator.ts`, `tshirtBuilder.ts`, `registry.ts`, `architectReport.ts`).
- `src/ui/` — `controlsConfig.ts`, `BlenderExportModal.tsx`, `DebugToolbar.tsx` (lazy bajo `?debug=1`).
- `config/` — `controls.json`, `anchors.json`, `garments/*.json`, `examples/profile-default.json`.
- `scripts/` — `anny/*.mjs` y `fit-cli.ts`.

## Elementos congelados (`bodyModelVersion = "1.0.0"`)
No cambiar sin incrementar `BODY_MODEL_VERSION` en `src/engine/version.ts` y regenerar los activos dependientes:
1. **Topología de malla:** `7,002` vértices y `14,000` triángulos por sexo (el orden de vértices e índices vincula rig, slots y coordenadas baricéntricas de anclajes/prendas).
2. **IDs de anclajes (`config/anchors.json`):** 29 puntos, 18 anillos y 8 líneas con sus `id` exactos.
3. **`bodyModelVersion`:** presente y validado estrictamente en `config/controls.json`, `config/anchors.json`, `public/anny/*`, `buildBody()` y perfiles JSON; cualquier versión distinta falla con error explícito.

### Cómo cambiar algo congelado
1. Actualizar `BODY_MODEL_VERSION` en `src/engine/version.ts` (semver: *major* si rompe topología/IDs, *minor* si añade anclajes opcionales).
2. Actualizar `config/controls.json`, `scripts/anny/optimize-assets.mjs` y `scripts/anny/build-anchors.mjs`.
3. Ejecutar `npm run build:glb && npm run build:anchors`.
4. Verificar `npm run lint`, `npm run build` y `npm run fit:cli`.

## Reglas de diseño
1. **Desintercalar atributos del GLB:** leer siempre vía `getX/getY/getZ` y usar `BufferAttribute` propios.
2. **Altura exacta y pies en `Y = 0`:** `minY -> 0`, escala Y exacta, `ΔY = 0` en `foot_size`.
3. **Solver acotado:** `z ∈ [-3σ, +3σ]`, `foot_size ∈ [-1, +1]`.
4. **Medidas y normales sobre malla completa:** ocultar slots solo filtra el `index` buffer (`setDrawRange`).
5. **Carga perezosa y memoización:** nunca importar estáticamente `config/anchors.json` en el bundle del navegador; usar `loadAnchorsCatalog(gender)`.
6. **Depuración aislada:** controles de debug (`Anclajes`, `Prenda de prueba`, `Copiar reporte`, `Ejecutar matriz`) solo bajo `?debug=1`.
7. **Verificación obligatoria antes de entregar:** `npm run lint` (`tsc --noEmit`) y `npm run build` sin errores ni advertencias.
