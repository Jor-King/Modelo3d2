# Sistema de Prendas (`src/garments/`)

Generación procedural de prendas por código sobre la malla del cuerpo, sus anclajes y anillos.

## 1. Contrato (`config/garments/camiseta.json`)

`{ schemaVersion, id, name, tipo, slot, capa, elasticidad, color, tallas }` con medidas en **cm de ancho plano** (`Pg = 2 × ancho_plano`), excepto `largo` (desde HPS), `hombros` (costura vs `biacromialCm`) y `manga_largo` (desde acromion).

## 2. Registro de plantillas (`src/garments/registry.ts`)

Cada prenda implementa `GarmentTemplateEntry` (`id`, `tipo`, `contract`, `build`, `recommend`) y se registra con `registerGarmentTemplate()`. Añadir un pantalón requiere un archivo constructor y una entrada en el registro.

## 3. Función pura `recommendSize(profile, garment)` (`src/garments/fitEvaluator.ts`)

Acepta `AnnyMeasurementsCm` o `{ measurements: AnnyMeasurementsCm }` (p. ej. `BuiltBodySnapshot`). Reglas configurables en `config/garments/fit-thresholds.json`:
- **Pecho:** `< 0` estirada / no cabe · `0–4` ajustada · `4–14` justa · `> 14` holgada.
- **Bíceps:** `< 0` estirada / no cabe · `0–3` ajustada · `3–10` justa · `> 10` holgada.
- **Cintura / cadera (informativas):** `0–6`, `6–20`, `> 20`.
- **Hombros (`Δ = costura − biacromial`):** `< −2` estrecha · `−2 a +3` justa · `> +3` caída.
- **Criterio:** menor talla con pecho `justa` sin `no cabe` ni hombros `estrecha`; si ninguna, menor con pecho `ajustada`; si ninguna, la mayor (`XXL`).

## 4. Cascarón de camiseta (`src/garments/tshirtBuilder.ts`)

1. Recorta triángulos de `neck`, `chest`, `abdomen`, `pelvis`, `shoulder`, `upperArm`, `forearm` en pose base con planos exactos: cuello (`-1 cm` bajo `neck_loop`), ruedo (`max(y_HPS - largo, y_entrepierna + 1 cm)`) y mangas (perpendicular a `sleeve_*_line`).
2. Cada vértice conserva su triángulo y coordenadas baricéntricas para seguir morphs y poses.
3. Holgura radial `d = clamp((Pg - Pb) / 2π, 0.3, 10)` cm; si `Pb > Pg` marca `estirada` o `no cabe` (`d = 0.3 cm`).
4. Aplica 3 iteraciones de suavizado Taubin con bordes fijos y reimpone `d >= 0.3 cm`.
5. Material mate `DoubleSide` (`#2f5fd0`, `polygonOffset`, `renderOrder > body`), mismo grupo/transformación que `Body`, y mapa de holgura por color de vértice.

## 5. Ejecución sin navegador (`npm run fit:cli`)

```bash
npm run fit:cli -- --profile config/examples/profile-default.json --garment config/garments/camiseta.json --size M
```

Imprime JSON con perfil, medidas, ajuste por zona, talla recomendada y métricas geométricas.

## 6. Limitaciones conocidas

Sin escote en U/V, sin pliegues/arrugas, sin simulación física de gravedad ni caída de tela en axila/costado.
