# API de Cuerpo 3D, Anclajes y Exportación (`bodyModelVersion: 1.0.0`)

Interfaz pública del motor (`src/engine/`) ejecutable tanto en navegador como en Node.js sin DOM ni WebGL.

## 1. `buildBody(options?)` y `buildBodyWithContext(options?)` (`src/engine/buildBody.ts`)

```ts
import { buildBody, buildBodyWithContext } from './engine/buildBody';

const body = await buildBody({
  bodyModelVersion: '1.0.0', // opcional; si no coincide lanza error claro
  gender: 'female',
  poseId: 'base',
  heightM: 1.65,
  weightKg: 60,
  muscle: 0.5,
  footSizeEu: 38,
  bustSize: 0.5,
  proportions: { shoulders: 0, chest: 0, waist: 0, hips: 0, legLength: 0, limbs: 0 },
});
```

- **Sistema de coordenadas:** metros, `Y-up`, suelo en `Y = 0`, `+X` = izquierda, `+Z` = frente.
- **Determinismo y memoización:** la misma entrada produce exactamente las mismas posiciones, medidas y anclajes. Se cachea por sexo y se memoiza el último resultado; `disposeBodyCache()` libera la memoria.
- **Rechazo de versiones incompatibles:** `assertBodyModelVersion()` valida `options.bodyModelVersion` y todos los JSON cargados (`config`, `slots`, `rig`, `anchors-<gender>.json`).
- **Acceso rápido en navegador:** `await window.buildBody(options?)`.

## 2. Snapshot y contexto

- `BuiltBodySnapshot`: `{ version, bodyModelVersion, gender, poseId, state, measurements, anchors, garmentTypes, slotLayers, vertexCount, positions }`.
- `BodyGarmentContext`: añade `restPos`, `posedPos`, `restNormals`, `posedNormals`, `allIndices`, `bodySlots`, `restAnchors`, `posedAnchors`, `slicePlanes`, `slotVertices`.

## 3. Catálogo de anclajes (`config/anchors.json` → `public/anny/anchors-<gender>.json`)

En tiempo de ejecución solo se carga el JSON del sexo seleccionado mediante `loadAnchorsCatalog(gender)`.
- **29 puntos (`point`):** `crown`, `neck_{front,back,left,right}`, `acromion_{left,right}`, `armpit_{left,right}`, `elbow_{left,right}`, `wrist_{left,right}`, `chest_point`, `waist_{front,back,left,right}`, `hip_{left,right}`, `crotch`, `knee_{left,right}`, `ankle_{left,right}`, `heel_{left,right}`, `toe_{left,right}`.
- **18 anillos (`loop`):** `neck_loop`, `chest_loop`, `waist_loop`, `hip_loop`, `{thigh,knee,calf,ankle,biceps,forearm,wrist}_{left,right}_loop`. Exponen `perimeterCm` y `hullPerimeterCm`.
- **8 líneas (`line`):** `{shoulder,side,sleeve,inseam}_{left,right}_line`. Exponen `lengthCm` y `straightLengthCm`.
- **Mapa de prendas y capas:** `garmentTypes` (`shirt_jacket`, `pants_skirt`, `footwear`, `belt`, `gloves_watch`) y `slotLayers` (`torso`, `arms`, `waist_belt`, `legs`, `wrists_hands`, `feet`).

## 4. Exportación a Blender (`src/engine/blenderExport.ts`)

`exportBodyForBlender(ctx, options)` genera un GLB binario con `GLTFExporter`:
- Nodo raíz `AnnyExportRoot` con `extras`: `{ bodyModelVersion, bodyProfile, measurements, units: "meters", pose: "base" }`.
- Nodo `Body` en **metros** y **pose base** (horneado por defecto, o con *shape keys* editables si `includeMorphTargets: true`).
- Opcional `Garment_<id>_<talla>` en pose base.
- Opcional grupo `Anchors` con puntos como nodos vacíos (`Object3D`) y anillos como polilíneas (`LineLoop`), ambos con su `id`.
- Nombre de archivo: `cuerpo_<hombre|mujer>_<altura>m_<peso>kg.glb`.

## 5. Depuración (`?debug=1`)

El botón **Depuración** (o `?debug=1`) carga de forma diferida `src/ui/DebugToolbar.tsx` con: **Anclajes** (rojo = puntos, azul = anillos, verde = líneas), **Prenda de prueba**, **Copiar reporte** y **Ejecutar matriz**.
