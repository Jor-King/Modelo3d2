# Medidas Corporales (`src/engine/bodyMeasurements.ts`)

Todas las medidas mostradas se calculan en vivo sobre la **malla 3D completa en A-pose** mediante `LiveBodyMeasurer` (nunca desde las regresiones OLS del solver ni afectadas por slots ocultos o pose activa).

## Estándares aplicados
- **ISO 8559-1 / ASTM D5219:** ubicación anatómica de cada contorno y largo.
- **ISO 20685-1:** simulación de cinta tensada con **envolvente convexa 2D** (*Andrew's monotone chain*).
- **Validación de corte cerrado:** cobertura angular mínima de `7/8` octantes (`≥ 300°`).
- **Peso estimado:** volumen firmado de la malla completa × `1000 kg/m³`.

## Definición de las 17 magnitudes

| Clave | Medida | Definición geométrica |
| --- | --- | --- |
| `heightCm` | Altura | `maxY - minY` escalado exacto al objetivo (`minY = 0`) |
| `chestCm` | Pecho / Busto | Envolvente convexa horizontal máxima bajo la axila |
| `waistCm` | Cintura | Envolvente convexa mínima entre costillas y pelvis |
| `hipCm` | Cadera | Envolvente convexa máxima a nivel glúteo |
| `neckCm` | Cuello | Corte perpendicular al eje `neck_01 → head` |
| `shoulderWidthCm` | Hombros (ancho total) | Ancho bideltoide a la altura de `upperarm_l` |
| `biacromialCm` | Hombros (costura) | Ancho entre puntos acromiales |
| `armCm` | Brazo alto (bíceps) | Corte perpendicular a `upperarm_l → lowerarm_l` |
| `forearmCm` | Antebrazo | Corte perpendicular máximo a `lowerarm_l → hand_l` |
| `wristCm` | Muñeca | Corte perpendicular distal cerca de `hand_l` |
| `thighCm` | Muslo | Envolvente convexa de muslo alto bajo entrepierna |
| `calfCm` | Pantorrilla | Envolvente convexa máxima entre rodilla y tobillo |
| `inseamCm` | Entrepierna | Altura vertical desde el fondo de pelvis al suelo |
| `outseamCm` | Largo exterior | Altura vertical desde cintura lateral al suelo |
| `footLengthCm` | Largo de pie | Longitud `Z` del pie izquierdo (referencia `ISO 9407` EU) |
| `footWidthCm` | Ancho de pie | Ancho `X` del pie izquierdo |
| `estimatedWeightKg` | Peso estimado | `volumen_m³ × 1000` |

## Referencia ANSUR II y tablas de talla

**Hombre (`175 cm / 75 kg`, musculatura `50%`, EU `42`)** vs ANSUR II / tablas reales:
- Altura `175.0` (`175.0`), Pecho `102.0` (`98–102`), Cintura `84.0` (`82–85`), Cadera `100.4` (`100.9`), Cuello `37.4` (`37–39`).
- Hombros total `49.9` (`50.0–51.0`), Costura `43.3` (`41.5–43.3`), Brazo `32.0` (`31–33.5`), Antebrazo `26.1` (`26–28`), Muñeca `16.3` (`16–17.5`).
- Muslo `57.0` (`55–58`), Pantorrilla `38.9` (`38.5–39.2`), Entrepierna `79.7` (`78–81`), Largo exterior `110.0` (`107–111`), Pie `26.5 × 9.9` (EU 42 ≈ `26.5`), Peso `73.8 kg` (`75.0`).

**Mujer (`163 cm / 60 kg`, musculatura `50%`, busto `50%`, EU `38`)** vs ANSUR II (`162.8 cm`):
- Altura `163.0` (`162.8`), Busto `92.3` (`89.8–101.1` con slider; ref `90–94.7`), Cintura `72.3` (`71–76`), Cadera `101.1` (`101.7`), Cuello `30.6` (`31–33.8`).
- Hombros total `44.7` (`44.0–45.0`), Costura `36.2` (`36.5`), Brazo `28.9` (`27–29.5`), Antebrazo `24.0` (`23–25`), Muñeca `14.2` (`14–15`).
- Muslo `55.5` (`53–57`), Pantorrilla `36.4` (`35–37`), Entrepierna `69.9` (`70–74`), Largo exterior `103.7`, Peso `59.5 kg` (`60.0`).
