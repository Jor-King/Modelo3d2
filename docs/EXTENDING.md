# Guía de Extensión (`docs/EXTENDING.md`)

Pasos exactos para añadir controles, plantillas de prenda o poses sin tocar el núcleo del motor.

## 1. Añadir un control de interfaz
1. Abre `config/controls.json` y añade la entrada en `primaryControls`, `proportionControls`, `measurementGroups` o `slotGroups` (incluye `femaleLabel` si cambia en mujer).
2. Si es una nueva barra de proporción:
   - Añade su clave a `AnnyProportionAdjustments` en `src/engine/types.ts`.
   - Inicialízala a `0` en `createDefaultProportions()` y acopla su desplazamiento en `solveAnnyPca()` (`src/engine/pcaSolver.ts`).
3. No modifiques `src/App.tsx` salvo que sea un tipo de control inédito.
4. Verifica `npm run lint && npm run build`.

## 2. Añadir una nueva plantilla de prenda (ej. pantalón)
1. Crea `config/garments/pantalon.json` siguiendo el esquema `{ schemaVersion, id, name, tipo, slot, capa, elasticidad, color, tallas }`.
2. Crea `src/garments/pantsBuilder.ts` usando `BodyGarmentContext` (`restPos`, `posedPos`, `restAnchors`, `posedAnchors`, `slotVertices`) y reutilizando `src/garments/fitEvaluator.ts`.
3. Amplía la unión `tipo` / `slot` en `src/garments/types.ts` si aplica.
4. Registra la plantilla con `registerGarmentTemplate(...)` en `src/garments/registry.ts` (1 entrada nueva).
5. Añade su contrato en `config/anchors.json` (`garmentTypes` / `slotLayers`) si usa slots nuevos.
6. Prueba en CLI sin navegador:
   ```bash
   npm run fit:cli -- --profile config/examples/profile-default.json --garment config/garments/pantalon.json --size M
   ```

## 3. Añadir una nueva pose
1. Añade el identificador a `AnnyPoseId` en `src/engine/types.ts`.
2. Registra el preset en `POSE_PRESETS` y añade la rotación/IK de los huesos en `computeTargetLocalQuats()` dentro de `src/engine/poses.ts`.
3. Declara `{ "id": "nuevaPose", "label": "Etiqueta" }` en `config/controls.json` (`poses`).
4. Verifica que en `src/engine/annyEngine.ts` los pies sigan en `Y = 0` y no haya colisión mano-cadera en pesos altos.
5. Ejecuta `npm run lint && npm run build`.
