# Tu cuerpo en 3D

Configurador paramétrico de cuerpo humano adulto en 3D (**Hombre** y **Mujer**) con generación procedural de prendas (**Camiseta**), evaluación de talla y exportación a **Blender** (GLB). Funciona 100 % en el navegador y también en Node.js sin DOM ni WebGL sobre el espacio de forma **Anny PCA** (`naver/anny`, Apache 2.0, datos MPFB2 CC0).

## Inicio rápido

```bash
npm install
npm run dev
```

Abre `http://localhost:3000`. Añade `?debug=1` (o pulsa **Depuración**) para activar herramientas técnicas.

## Comandos

| Comando | Descripción |
| --- | --- |
| `npm run dev` | Servidor de desarrollo en puerto `3000`. |
| `npm run build` | Compila la app en `dist/` con rutas relativas (`base: './'`) y chunks divididos. |
| `npm run preview` | Sirve `dist/` localmente. |
| `npm run lint` | Comprobación estricta de tipos (`tsc --noEmit`). |
| `npm run fit:cli` | Ejecuta el motor y evaluación de ajuste en Node sin DOM ni WebGL. |
| `npm run build:glb:male` | Regenera GLB, config, slots y rig masculino. |
| `npm run build:glb:female` | Regenera GLB, config, slots y rig femenino. |
| `npm run build:glb` | Regenera ambos modelos y aplica `optimize-assets.mjs` (Meshopt FILTER). |
| `npm run build:anchors` | Regenera `config/anchors.json` y los catálogos ligeros por sexo en `public/anny/`. |

Ejemplo CLI:
```bash
npm run fit:cli -- --profile config/examples/profile-default.json --garment config/garments/camiseta.json --size M
```

## Estructura

- `src/engine/` — Motor 3D, solver PCA memoizado, poses LBS+IK, medidas ISO en vivo, anclajes por sexo, piel/ojos, validación `bodyModelVersion`, `buildBody()` y exportador a Blender (`GLTFExporter`).
- `src/garments/` — Contrato, evaluador de holgura + `recommendSize()` puro, constructor procedural de camiseta, registro de plantillas (`registry.ts`) y reporte de depuración (carga diferida).
- `src/ui/` — Configuración declarativa de controles (`controlsConfig.ts`), modal visible **Descargar para Blender** (`BlenderExportModal.tsx`) y barra `?debug=1` (`DebugToolbar.tsx`).
- `config/` — `controls.json`, `anchors.json`, `garments/camiseta.json`, `garments/fit-thresholds.json`, `examples/profile-default.json`.
- `public/anny/` — GLBs filtrados con Meshopt y JSONs minificados por sexo (carga perezosa).
- `scripts/` — Pipeline de generación (`scripts/anny/*.mjs`) y CLI (`scripts/fit-cli.ts`).
- `docs/` — `API.md`, `GARMENTS.md`, `MEASUREMENTS.md`, `PIPELINE.md`, `EXTENDING.md`.
