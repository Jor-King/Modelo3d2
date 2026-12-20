# Documentación Técnica del Modelado 3D (Anny PCA)

## 1. Modelo base y pipeline de generación
- **Origen:** [`naver/anny`](https://github.com/naver/anny) (código Apache 2.0, assets base MakeHuman/MPFB2 CC0).
- **Pose de reposo:** **A-pose** (~48.9° bajo la horizontal en el brazo superior).
- **Topología base:** el grupo `body` de `base.obj` contiene `13,380` vértices y `26,756` triángulos.
- **Pipeline (`npm run build:glb`, 100% Node.js):**
  1. `scripts/anny/build-anny-pca.mjs`: genera 3,000 hombres adultos (`1.50–2.00 m`, IMC `16.0–42.5`, musculatura `0–1`, proporciones cerca de `0.5`, 26 variaciones locales moderadas), simplifica a **14,000 triángulos** (`7,002` vértices, error `0.345 mm`) con `MeshoptSimplifier`, calcula **PCA de 24 componentes** y exporta `anny_male_pca.glb` + `anny-pca.config.json`.
  2. `scripts/anny/add-foot-morph.mjs`: añade de forma idempotente el morph target bipolar aislado `foot_size` (escalado afín suave anclado en el centro real del tobillo de cada pie, `ΔY = 0`, atenuación `smoothstep` entre `5.2 cm` y `10.5 cm`) y registra los metadatos EU↔cm en `anny-pca.config.json`.

## 2. Métricas del GLB final (`public/anny/anny_male_pca.glb`)
- **Tamaño:** **2.33 MB** (`2,446,572` bytes).
- **Geometría:** **7,002 vértices**, **14,000 triángulos**.
- **Morph targets:** **25** (`pc_00`..`pc_23` bipolares `±3σ` + `foot_size` bipolar `±1`).
- **Varianza explicada (24 PCs):** **99.99%**.
- **Error de reconstrucción (24 PCs):** **RMS 1.01 mm**, media **0.63 mm**, P95 **2.28 mm**.
- **Morph `foot_size`:** pie base `26.60 × 9.93 cm` (EU `42.2`), rango `21.28 – 31.92 cm` (`Δ ±5.32 cm`), `1,256` vértices activos, desplazamiento máximo de tobillo (`≥9.5 cm`) **`0.74 mm`** (`0.00 mm` sobre `10.5 cm`), **`0`** triángulos invertidos.

## 3. Rango de IMC y densidad
- Masa estimada a partir del volumen cerrado de la malla con densidad de referencia **`1000 kg/m³`** (`1 L = 1 kg`).
- **IMC observado en las 3,000 muestras:** **`16.0` – `42.5`**.
  - `muscle ≈ 0.0`: hasta **`42.5`**
  - `muscle ≈ 0.5`: hasta **`28.6`**
  - `muscle ≈ 1.0`: hasta **`33.7`**

## 4. Regresiones OLS sobre los 24 coeficientes normalizados (`z = c / σ`)

| Magnitud | `R²` | RMSE |
| --- | ---: | ---: |
| Altura (`heightCm`) | `1.000` | `0.015 cm` |
| Peso (`weightKg`) | `0.991` | `1.882 kg` |
| IMC (`bmi`) | `0.997` | `0.263` |
| Musculatura (`muscle`) | `0.998` | `0.015` |
| Pecho (`chestCm`) | `0.988` | `0.708 cm` |
| Cintura (`waistCm`) | `0.999` | `0.479 cm` |
| Cadera (`hipCm`) | `0.997` | `0.638 cm` |
| Muslo (`thighCm`) | `0.988` | `0.734 cm` |
| Brazo (`armCm`) | `0.951` | `1.446 cm` |
| Pantorrilla (`calfCm`) | `0.991` | `0.439 cm` |
| Entrepierna (`inseamCm`) | `1.000` | `0.055 cm` |
| Hombros (`shoulderWidthCm`) | `0.971` | `0.595 cm` |

## 5. Solver en dos etapas (`src/anny/pcaSolver.ts`)
1. **Línea base macro:** dados **altura**, **peso** y **musculatura**, minimiza `||A·z − objetivos||² + λ·||z||²` con `z ∈ [-3, +3]` (`λ = 0.08`).
2. **Ajustes agrupados correlacionados:** cuando el usuario mueve cualquiera de los 6 sliders desplegables, se anclan suavemente las zonas no editadas a la línea base y se aplican desplazamientos anatómicos acoplados (`λ = 0.14`):
   - **Hombros** (`±3.0 cm` hombros, `±1.5 cm` pecho/espalda).
   - **Pecho y espalda** (`±6.5 cm` pecho/espalda, `±1.5 cm` hombros).
   - **Cintura y abdomen** (`±7.0 cm` cintura, `±1.2 cm` cadera).
   - **Cadera y glúteos** (`±6.5 cm` cadera/glúteos, `±1.6 cm` muslo alto).
   - **Largo de piernas** (`±4.0 cm` entrepierna con altura total fija).
   - **Brazos y muslos** (`±3.5 cm` brazo, `±4.5 cm` muslo, `±2.5 cm` pantorrilla).
3. **Proyección de altura y tamaño de pie:** se proyecta sobre el gradiente de altura, se ancla `minY = 0` escalando exactamente a la altura objetivo y en `src/anny/annyEngine.ts` se ajusta `foot_size` en `[-1, +1]` comparando el largo real del pie deformado frente al objetivo EU (`ISO 9407`: `largoCm = EU / 1.5 - 1.5`).

## 6. Slots corporales de oclusión y optimización (`public/anny/anny-body-slots.json`)
Para preparar la superposición de prendas sin malgastar renderizado en zonas cubiertas, `scripts/anny/build-body-slots.mjs` asigna de forma determinista los **14,000 triángulos** a **14 slots anatómicos simétricos** (`39.4 KB` sin comprimir) más un byte de lateralidad por triángulo (`0 = centro`, `1 = izq.`, `2 = der.`) para futuras ocultaciones asimétricas (por ejemplo, reloj en una sola muñeca):

| Grupo | Slot (`id`) | Etiqueta | Triángulos | Izq. / Der. / Centro |
| --- | --- | --- | ---: | ---: |
| Cabeza y cuello | `head` | Cabeza | `3,189` | `1,433 / 1,423 / 333` |
| Cabeza y cuello | `neck` | Cuello | `388` | `181 / 177 / 30` |
| Tronco | `chest` | Pecho y espalda | `900` | `437 / 431 / 32` |
| Tronco | `abdomen` | Abdomen y cintura | `549` | `255 / 261 / 33` |
| Tronco | `pelvis` | Cadera y pelvis | `643` | `279 / 283 / 81` |
| Brazos | `shoulder` | Hombros | `392` | `199 / 193 / 0` |
| Brazos | `upperArm` | Brazo alto | `452` | `223 / 229 / 0` |
| Brazos | `forearm` | Antebrazo | `555` | `277 / 278 / 0` |
| Brazos | `wrist` | Muñeca | `119` | `59 / 60 / 0` |
| Brazos | `hand` | Manos | `2,666` | `1,367 / 1,299 / 0` |
| Piernas y pies | `thigh` | Muslos | `971` | `490 / 481 / 0` |
| Piernas y pies | `calf` | Pantorrillas | `568` | `286 / 282 / 0` |
| Piernas y pies | `ankle` | Tobillos | `292` | `146 / 146 / 0` |
| Piernas y pies | `foot` | Pies | `2,316` | `1,161 / 1,155 / 0` |

**Implementación en `src/anny/annyEngine.ts`:**
- **Culling real en GPU (1 solo draw call):** al cambiar la visibilidad de un slot, se reconstruye un `index` buffer reutilizado sin asignaciones nuevas y se llama a `geometry.setDrawRange(0, activeIndexCount)`, omitiendo por completo los triángulos ocultos tanto en el pase principal como en el pase de sombras.
- **Sin costuras ni saltos de medida:** las normales suaves (`computeFullMeshNormals`), el anclaje `Y = 0` y todas las mediciones corporales en tiempo real siguen evaluándose siempre sobre la topología completa.

## 7. Sistema de medidas corporales reales (`src/anny/bodyMeasurements.ts`)
Las medidas mostradas al usuario **no provienen de las regresiones OLS** del solver (que subestimaban el contorno de pecho por un recorte estrecho en el script original), sino que se calculan directamente en cada actualización sobre la **malla 3D deformada completa** mediante `LiveBodyMeasurer`.

### Estándares y metodología geométrica
- **ISO 8559-1 / ASTM D5219:** ubicación anatómica de pecho (máximo bajo axila), cintura natural (mínimo entre costillas y pelvis), cadera/asiento (máximo glúteo), cuello (perpendicular a la inclinación cervical anterior), hombros bideltoide y biacromial, bíceps/antebrazo/muñeca (perpendiculares a los ejes articulares hombro→codo y codo→muñeca), muslo, pantorrilla, entrepierna, largo exterior y pie.
- **ISO 20685-1:** simulación de cinta métrica tensada usando **envolvente convexa 2D** (*Andrew's monotone chain*), puenteando concavidades (esternón, columna, pliegue glúteo).
- **Robustez de cortes:** se exige cobertura angular mínima de `7/8` octantes (`≥ 300°`) para descartar cortes abiertos o parciales; los triángulos se pre-indexan por slot para mantener baja latencia (`~15–20 ms` por recálculo incluyendo deformación completa).
- **Independencia de visibilidad:** ocultar cualquiera de los 14 slots no modifica ningún valor medido.
- **Masa por volumen:** integración de volumen firmado de la malla completa multiplicado por `1000 kg/m³`.

### Validación de referencia (`175 cm / 75 kg`, musculatura `50%`, pie EU `42`)

| Medida | Malla 3D en vivo | Referencia ANSUR II (ajustada a 175 cm / 75 kg) |
| --- | ---: | ---: |
| Altura (`heightCm`) | `175.0 cm` | `175.0 cm` |
| Pecho (`chestCm`) | `102.0 cm` | `~95–98.5 cm` (contorno tensado A-pose) |
| Cintura (`waistCm`) | `84.0 cm` | `~80–83.5 cm` |
| Cadera (`hipCm`) | `101.3 cm` | `~96–99 cm` |
| Cuello (`neckCm`) | `37.6 cm` | `~37–38.5 cm` |
| Hombros bideltoide (`shoulderWidthCm`) | `50.5 cm` | `50.0–50.9 cm` |
| Hombros biacromial (`biacromialCm`) | `41.3 cm` | `41.2–41.5 cm` |
| Brazo alto (`armCm`) | `33.0 cm` | `~34–35 cm` |
| Antebrazo (`forearmCm`) | `26.6 cm` | `~26–28 cm` |
| Muñeca (`wristCm`) | `16.5 cm` | `~16–17.5 cm` |
| Muslo (`thighCm`) | `55.7 cm` | `56–57 cm` |
| Pantorrilla (`calfCm`) | `38.9 cm` | `~36–38 cm` |
| Entrepierna (`inseamCm`) | `76.2 cm` | `76–82 cm` |
| Largo exterior (`outseamCm`) | `109.8 cm` | — |
| Largo de pie (`footLengthCm`) | `26.6 cm` | EU 42 ≈ `26.5 cm` |
| Ancho de pie (`footWidthCm`) | `9.9 cm` | `~9.8–10.2 cm` |
| Peso estimado (`estimatedWeightKg`) | `73.8 kg` | `75.0 kg` (objetivo) |

## 8. Modelo femenino (`public/anny/anny_female_pca.glb`)
Generado desde la misma topología base `base.obj` de `naver/anny` (`--gender=female`) con los macrodetalles nativos femeninos (`universal-female-*`, `height/female-*`, `proportions/female-*`, `african/asian/caucasian-female-*`) y los targets anatómicos oficiales de busto MPFB2 (`targets/breast/female-young-averagemuscle-averageweight-{mincup,maxcup}-averagefirmness.target.gz`).

### Métricas del GLB femenino
- **Tamaño:** **2.49 MB** (`2,615,344` bytes).
- **Geometría:** **7,002 vértices**, **14,000 triángulos** (error de simplificación `0.334 mm`).
- **Morph targets:** **27** (`pc_00..pc_23` bipolares `±3σ`, `bust_min` + `bust_max` aislados y `foot_size` aislado).
- **Varianza explicada (24 PCs):** **99.99%**.
- **Error de reconstrucción (24 PCs):** **RMS `1.03 mm`**, media **`0.65 mm`**, P95 **`2.25 mm`**.
- **Rango de altura e IMC:** **`1.45–1.90 m`** (por defecto **`1.63 m`**), IMC observado **`16.0–35.2`** (`m=0: 34.9`, `m=0.5: 24.7`, `m=1: 26.7`).
- **Busto aislado (`bust_min` / `bust_max`):** ajusta el contorno de busto de **`91.4 cm`** a **`102.8 cm`** (`Δ +11.4 cm` en el perfil base `163 cm / 62 kg`) con **`0.0 cm` de cruce** sobre cintura, cadera, hombros, cuello o extremidades.
- **Pie femenino (`foot_size`, amplitud `±25%`):** pie base **`22.55 × 9.43 cm`**, rango **`16.91 – 28.18 cm`** (cubre **EU 34–44**, por defecto EU `38`), desplazamiento máximo de tobillo **`0.45 mm`**, **`0`** triángulos invertidos.
- **Slots corporales (`anny-female-body-slots.json`, `39.4 KB`):** `14,000 / 14,000` triángulos clasificados en los mismos 14 slots simétricos con umbrales escalados a la altura media femenina.

### Validación de referencia femenina (`163 cm / 62 kg`, musculatura `50%`, busto `50%`, pie EU `38`)

| Medida | Malla 3D en vivo | Referencia ANSUR II mujer (media `162.8 cm`) |
| --- | ---: | ---: |
| Altura (`heightCm`) | `163.0 cm` | `162.8 cm` |
| Busto (`chestCm`) | `93.9 cm` (`91.4–102.8 cm` con slider) | `94.7 cm` |
| Cintura (`waistCm`) | `73.6 cm` | `~73–79 cm` (natural vs. ombligo) |
| Cadera (`hipCm`) | `102.2 cm` | `101.8 cm` |
| Cuello (`neckCm`) | `31.2 cm` | `~31–33.8 cm` |
| Hombros bideltoide (`shoulderWidthCm`) | `45.1 cm` | `45.0 cm` |
| Hombros biacromial (`biacromialCm`) | `34.9 cm` | `36.5 cm` |
| Brazo alto (`armCm`) | `29.6 cm` | — |
| Antebrazo (`forearmCm`) | `25.0 cm` | — |
| Muñeca (`wristCm`) | `14.3 cm` | `~14.5–15.0 cm` |
| Muslo (`thighCm`) | `55.6 cm` | `52.9–61.6 cm` (medio–alto) |
| Pantorrilla (`calfCm`) | `37.1 cm` | `37.0 cm` |
| Entrepierna (`inseamCm`) | `68.2 cm` | — |
| Largo exterior (`outseamCm`) | `104.7 cm` | — |
| Peso estimado (`estimatedWeightKg`) | `61.4 kg` | `62.0 kg` (objetivo) |

## 9. Piel realista, textura dérmica y escala humana (`src/anny/skinMaterial.ts`)
- **Textura procedural ligera sin costuras ni descargas:** dado que los GLB no incluyen `TEXCOORD_0`, se genera una sola textura tileable **RGBA `256×256`** (~256 KB en GPU, `0 KB` de descarga de red) con micro-relieve celular dérmico y poros (canales `RGB` = mapa normal tangente, canal `A` = micro-rugosidad). Se muestrea mediante **proyección triplanar** a dos frecuencias dentro de una sola pasada sobre `MeshPhysicalMaterial` (`onBeforeCompile`).
- **Óptica y relieve anatómico:**
  - Base dieléctrica (`metalness: 0`, `ior: 1.4`) con `sheen` cálido suave para simular el vello fino superficial.
  - Perturbación normal triplanar y variación de rugosidad (`0.34–0.78`) para eliminar el aspecto plano o plástico incluso en primer plano.
  - Micro-sombreado hemisférico anatómico, sombra suave de cuencas, tono natural de labios y rubor sutil en mejillas, pecho, rodillas y extremidades distales.
  - Dispersión subsuperficial analítica (**SSS wrap**) en el terminador de la luz principal y contraluz suave en los bordes, conservando relieve facial y muscular tanto en tonos claros como oscuros.
- **Escala continua calibrada de piel humana:** barra continua (`0..1`) interpolada sobre 10 anclas naturales inspiradas en Fitzpatrick I–VI: `#f0cdb3` → `#ebc2a2` → `#e3b18c` → `#d89d74` → `#c9885e` → `#b6724b` → `#9d5d3b` → `#864e32` → `#6d3f29` → `#563222` (sin blanco tiza ni negro empastado bajo ACES Filmic), combinable únicamente con 3 matices humanos (`Cálido`, `Neutro`, `Frío`). El cambio actualiza *uniforms* en tiempo real sin recompilar el shader.

## 10. Ojos humanos realistas anclados a la malla (`src/anny/eyeAssets.ts`)
- **Textura y material:** par de globos oculares (`SphereGeometry` con `rotateY(-PI/2)`) compartiendo una textura procedural `512×512` (esclerótica cálida con finos capilares, anillo limbal, iris castaño avellana con fibras radiales a proporción anatómica `11.7 / 24.2 mm` y pupila nítida) más córnea brillante `MeshPhysicalMaterial` (`clearcoat: 1.0`, `roughness: 0.06`, `ior: 1.38`).
- **Anclaje invariante al tamaño y modelo:** al cargar `anny_male_pca.glb` o `anny_female_pca.glb`, `bindMesh()` detecta automáticamente los vértices del borde palpebral (superior, inferior, comisura interna y externa) y del fondo real de cada cuenca ocular (~30 mm de profundidad en ambos modelos). En cada actualización de altura, peso, musculatura, proporciones o cambio **Hombre / Mujer**, la posición `(x, y, z)` se recalcula sobre los vértices ya deformados y el radio se escala de forma **uniforme** para evitar aplastamientos, flotaciones o penetraciones en la piel.
- **Sincronización con slots:** al ocultar el slot `Cabeza` (`head`), ambos ojos se ocultan automáticamente.
