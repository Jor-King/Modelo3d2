# AGENTS.md — Contexto Técnico para Colaboradores e IA

## Alcance
- **Etapa actual:** modelador humano adulto en 3D (**Hombre** y **Mujer**) basado exclusivamente en **Anny PCA** (`naver/anny`, Apache 2.0, datos MPFB2 CC0), funcionando 100% en el navegador (React 19 + TypeScript + Vite 8 + Tailwind 4 + Three.js).
- **Personalización activa:** selector **Hombre / Mujer** (con memoria de ajustes por perfil), **barra continua calibrada de tono de piel humana** (sin blanco tiza ni negro empastado, combinable con Cálido/Neutro/Frío), **ojos humanos realistas** anclados dinámicamente a las cuencas, controles principales (altura, peso, musculatura, tamaño de pie EU y **tamaño de busto** exclusivo en mujer) + 6 sliders agrupados desplegables + **14 slots de visibilidad corporal** por modelo.
- **Fuera de alcance por ahora:** prendas/ropa, rig/esqueleto, backend, base de datos, autenticación, llamadas a IA o claves API.
- **Idioma:** toda la interfaz y la documentación están en **español**. No usar jerga técnica (PCA, morphs, `σ`, IMC, tris) en la UI.

## Arquitectura
- **Modelo masculino:** `public/anny/anny_male_pca.glb` (**2.33 MB**, `14,000` tris, `7,002` verts, `25` morphs: `pc_00..pc_23` + `foot_size` EU 35–48), `anny-pca.config.json` y `anny-body-slots.json`.
- **Modelo femenino:** `public/anny/anny_female_pca.glb` (**2.49 MB**, `14,000` tris, `7,002` verts, `27` morphs: `pc_00..pc_23` + `bust_min` + `bust_max` + `foot_size` EU 34–44), `anny-female-pca.config.json` y `anny-female-body-slots.json`.
- **Rangos:** Hombre `1.50–2.00 m` (default `1.75 m`, IMC `16.0–42.5`, pie EU `35–48`). Mujer `1.45–1.90 m` (default `1.63 m`, IMC `16.0–35.2`, pie EU `34–44`, busto aislado sin alterar cintura/cadera).
- **Rutas relativas siempre:** `vite.config.ts` usa `base: './'` y `src/anny/pcaSolver.ts` / `bodySlots.ts` usan `./anny/...`.
- `src/anny/`:
  - `types.ts`: contratos TypeScript del JSON de configuración, ajustes agrupados, slots corporales, estado y medidas.
  - `pcaSolver.ts`: resuelve URLs por género (`getAssetUrlsForGender`), carga el JSON, convierte tallas EU↔cm y resuelve `z ∈ [-3, +3]` en dos etapas. Las regresiones OLS se usan **solo** para el solver, nunca para las medidas mostradas.
  - `bodyMeasurements.ts`: clase `LiveBodyMeasurer` que mide en tiempo real **17 magnitudes reales** directamente sobre la malla 3D deformada siguiendo **ISO 8559-1 / ASTM D5219** e **ISO 20685-1** (envolvente convexa 2D tipo cinta tensada, verificación de contorno cerrado ≥ 7/8 octantes y volumen firmado para el peso estimado).
  - `bodySlots.ts`: carga el mapa de slots por género, decodifica `triSlots`/`triSides` y provee helpers de visibilidad por slot.
  - `skinMaterial.ts`: material PBR de piel humana de una sola pasada (`MeshPhysicalMaterial` + `onBeforeCompile`) con **escala continua calibrada de piel humana** (`#f0cdb3`–`#563222`), 3 matices (`warm`/`neutral`/`cool`), **textura procedural tileable RGBA 256×256** (poros/micro-relieve normal + rugosidad muestreados en triplanar sin UVs ni descargas), `sheen` suave, micro-sombreado anatómico y dispersión subsuperficial (SSS wrap).
  - `eyeAssets.ts`: par de ojos humanos realistas (textura procedural `512×512` con esclerótica, anillo limbal, iris radial y pupila + córnea `clearcoat`) detectados automáticamente y re-anclados en vivo a los vértices de cada cuenca ocular (`head` slot controla su visibilidad).
  - `annyEngine.ts`: escena Three.js con cambio en caliente de modelo (`switchModel` reutilizando el mismo contexto WebGL, material de piel y par de ojos), iluminación de estudio, presets de cámara, deformación CPU desintercalada, ajuste de morphs aislados (`foot_size`, y `bust_min`/`bust_max` en mujer), normales suaves y **medidas en vivo** sobre la **malla completa**, y **culling real en GPU** mediante filtrado del `index` buffer + `setDrawRange` (1 draw call).
- `scripts/anny/`: `build-anny-pca.mjs`, `add-foot-morph.mjs` y `build-body-slots.mjs` parametrizados por `--gender=male|female` (`npm run build:glb:male`, `npm run build:glb:female`, `npm run build:glb`).

## Reglas clave
1. **Desintercalar atributos del GLB:** nunca asumir que `position` o `morphAttributes.position` son buffers planos stride-3; leer siempre vía `getX`/`getY`/`getZ` y usar `BufferAttribute` propios antes de mutar.
2. **Altura exacta y pies en `Y = 0`:** normalizar `minY -> 0`, escalar exactamente al objetivo de altura y mantener `ΔY = 0` en `foot_size`.
3. **Pesos acotados:** mantener los coeficientes PCA dentro de `[-3σ, +3σ]` y `foot_size` dentro de `[-1, +1]`.
4. **Sliders correlacionados y pocos:** no exponer decenas de sliders aislados; mantener grupos anatómicos naturales y anclajes suaves para evitar deformaciones.
5. **Normales y medidas sobre malla completa:** al ocultar slots, filtrar solo el `index` buffer de render (`setDrawRange`), pero calcular normales, altura, los 17 contornos/largos de `LiveBodyMeasurer` y el volumen siempre sobre la topología completa para evitar costuras oscuras o alteraciones de medida.
6. **Historial:** el modelo anterior permanece respaldado en el tag de git `modelo-actual-estable`.

## Normas de trabajo
- Hacer **un cambio por vez** y verificar antes de continuar.
- Antes de entregar cambios en geometría, calibración o motor, ejecutar **`npm run build`** y **`npm run lint`**.
