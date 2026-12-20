# Tu cuerpo en 3D

Configurador web paramétrico de cuerpo humano adulto en 3D (**Hombre** y **Mujer**), construido con React, TypeScript, Three.js y Vite sobre el espacio de forma PCA generado a partir de **Anny** (`naver/anny`, licencia Apache 2.0, datos base MPFB2 CC0). Diseñado como etapa base para un futuro probador virtual de ropa (sin prendas ni backend todavía).

## Inicio rápido

No requiere variables de entorno, claves de API ni servidor externo:

```bash
npm install
npm run dev
```

Abre `http://localhost:3000`.

## Comandos disponibles

| Comando | Descripción |
| --- | --- |
| `npm run dev` | Inicia el servidor de desarrollo en el puerto 3000. |
| `npm run build` | Compila la aplicación con rutas relativas (`base: './'`) en `dist/`. |
| `npm run preview` | Sirve localmente el resultado compilado de `dist/`. |
| `npm run build:glb:male` | Regenera los activos del modelo masculino (`anny_male_pca.glb`, `anny-pca.config.json`, `anny-body-slots.json`). |
| `npm run build:glb:female` | Regenera los activos del modelo femenino (`anny_female_pca.glb`, `anny-female-pca.config.json`, `anny-female-body-slots.json`). |
| `npm run build:glb` | Regenera ambos modelos completos (PCA + morphs aislados + 14 slots corporales). |
| `npm run lint` | Comprobación estricta de tipos con TypeScript (`tsc --noEmit`). |

## Estructura principal

- `public/anny/anny_male_pca.glb` — Modelo masculino en A-pose (**2.33 MB**, **14,000 tris**, **7,002 vértices**, **25 morph targets**: 24 PCA `±3σ` + `foot_size` EU 35–48).
- `public/anny/anny-pca.config.json` y `public/anny/anny-body-slots.json` — Configuración PCA, pie y mapa de 14 slots masculinos.
- `public/anny/anny_female_pca.glb` — Modelo femenino en A-pose (**2.49 MB**, **14,000 tris**, **7,002 vértices**, **27 morph targets**: 24 PCA `±3σ` + `bust_min` + `bust_max` + `foot_size` EU 34–44).
- `public/anny/anny-female-pca.config.json` y `public/anny/anny-female-body-slots.json` — Configuración PCA, busto, pie y mapa de 14 slots femeninos.
- `src/anny/` — Motor 3D con cambio en caliente **Hombre / Mujer**, piel PBR realista con textura procedural de poros (`skinMaterial.ts`), ojos humanos realistas anclados a las cuencas (`eyeAssets.ts`), solver, medidas reales en tiempo real y gestión de slots (`types.ts`, `pcaSolver.ts`, `bodyMeasurements.ts`, `bodySlots.ts`, `annyEngine.ts`).
- `src/App.tsx` — Interfaz móvil primero con selector **Hombre / Mujer**, barra continua calibrada de **tono de piel humana** y **3 matices** (Cálido/Neutro/Frío), controles principales (altura, peso, musculatura, pie y busto en mujer), 6 barras agrupadas desplegables, panel **Todas tus medidas** (17 medidas reales en cm/kg recalculadas sobre la malla) y visibilidad de 14 partes del cuerpo.
- `scripts/anny/` — Pipeline reproducible en Node.js parametrizado por `--gender=male|female` (`build-anny-pca.mjs`, `add-foot-morph.mjs`, `build-body-slots.mjs`).
- `docs/MODELADO.md` — Detalle técnico de ambos modelos PCA, morphs de pie y busto, slots de oclusión corporal, renderizado realista de piel, ojos anclados a la malla y validación ISO 8559-1 / ISO 20685-1 frente a ANSUR II (hombre y mujer).
