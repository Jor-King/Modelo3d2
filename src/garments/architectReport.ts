import { buildBodyWithContext } from '../engine/buildBody';
import type { AnnyGender, AnnyPoseId, BodyGarmentContext } from '../engine/types';
import { CAMISETA_CONTRACT } from './fitEvaluator';
import { buildTShirtShell } from './tshirtBuilder';
import type { GarmentSizeId, TShirtBuildResult } from './types';

function poseLabel(poseId: AnnyPoseId): string {
  if (poseId === 'relaxed') return 'Natural';
  if (poseId === 'handsHips') return 'Cadera';
  return 'Base';
}

function genderLabel(gender: AnnyGender): string {
  return gender === 'female' ? 'Mujer' : 'Hombre';
}

function fmtSigned(v: number, decimals = 1): string {
  const s = v.toFixed(decimals);
  return v > 0 ? `+${s}` : s;
}

export function formatArchitectReport(
  ctx: BodyGarmentContext,
  res: TShirtBuildResult,
  avgFps3s: number
): string {
  const m = ctx.measurements;
  const { fit, lengths, geometry } = res;
  const zones = [fit.chest, fit.waist, fit.biceps, fit.hips];

  const lines: string[] = [];
  lines.push('=== REPORTE DE PRENDA (ARQUITECTO) ===');
  lines.push(
    `Cuerpo: ${genderLabel(ctx.gender)} | Pose: ${poseLabel(ctx.poseId)} | Altura: ${m.heightCm.toFixed(1)} cm | Peso: ${ctx.state.weightKg.toFixed(1)} kg | Musculatura: ${Math.round(ctx.state.muscle * 100)}%`
  );
  lines.push(
    `Medidas cuerpo (cm): Pecho ${m.chestCm.toFixed(1)} | Cintura ${m.waistCm.toFixed(1)} | Cadera ${m.hipCm.toFixed(1)} | Hombros costura ${m.biacromialCm.toFixed(1)} | Cuello ${m.neckCm.toFixed(1)} | Bíceps ${m.armCm.toFixed(1)}`
  );
  lines.push(
    `Prenda: ${res.garment.name} (${res.garment.id}) | Talla: ${res.sizeId} | Recomendada: ${res.recommendedSize} | Elasticidad: ${(res.garment.elasticidad * 100).toFixed(0)}%`
  );
  lines.push('');
  lines.push('Zona       | Pb (cm) | Pg obj | Pg med | Err    | e (cm) | Estir.% | Clase');
  lines.push('-----------+---------+--------+--------+--------+--------+---------+-----------');
  for (const z of zones) {
    const pgMed = z.pgMeasuredCm !== null ? z.pgMeasuredCm.toFixed(1) : 'n/a';
    const err = z.errorCm !== null ? fmtSigned(z.errorCm) : 'n/a';
    lines.push(
      `${z.label.padEnd(10)} | ${z.pbCm.toFixed(1).padStart(7)} | ${z.pgTargetCm.toFixed(1).padStart(6)} | ${pgMed.padStart(6)} | ${err.padStart(6)} | ${fmtSigned(z.easeCm).padStart(6)} | ${z.stretchPct.toFixed(1).padStart(7)} | ${z.statusLabel}`
    );
  }
  lines.push(
    `Hombros    | ${fit.shoulders.bodyShoulderCm.toFixed(1).padStart(7)} | ${fit.shoulders.garmentShoulderCm.toFixed(1).padStart(6)} |    n/a |    n/a | ${fmtSigned(fit.shoulders.deltaCm).padStart(6)} |     0.0 | ${fit.shoulders.statusLabel} (Δ costura)`
  );
  lines.push('');
  lines.push(
    `Longitudes: Ruedo obj ${lengths.targetHemYCm.toFixed(1)} cm | Ruedo apl ${lengths.appliedHemYCm.toFixed(1)} cm | Limitado: ${lengths.hemLimited ? 'SÍ (crotch+1cm)' : 'NO'}`
  );
  lines.push(
    `Caída ruedo: ${fmtSigned(lengths.hemBelowWaistCm)} cm bajo cintura | ${fmtSigned(lengths.hemBelowHipCm)} cm bajo cadera`
  );
  lines.push(
    `Manga vs codo: ${fmtSigned(lengths.sleeveRelElbowCm)} cm (manga ${lengths.sleeveLengthCm.toFixed(1)} cm vs brazo ${lengths.upperArmToElbowCm.toFixed(1)} cm) | Δ hombros: ${fmtSigned(fit.shoulders.deltaCm)} cm`
  );
  lines.push(
    `Geometría: ${geometry.vertexCount} verts, ${geometry.triangleCount} tris | d<0.3 tras Taubin: ${geometry.postSmoothMinViolations} (peor ${geometry.worstPostSmoothDCm.toFixed(2)} cm)`
  );
  lines.push(
    `Malla/Rendimiento: deg=${geometry.degenerateTriangles}, inv=${geometry.invertedTriangles} | Gen: ${geometry.generationMs.toFixed(1)} ms | FPS (3s): ${avgFps3s.toFixed(1)}`
  );
  lines.push(`Advertencias: ${res.warnings.length > 0 ? res.warnings.join(' ; ') : 'Ninguna'}`);
  lines.push(`Limitaciones: ${res.limitations.join(' ')}`);

  return lines.slice(0, 60).join('\n');
}

interface MatrixCaseSpec {
  gender: AnnyGender;
  heightM: number;
  weightKg: number;
  poseId: AnnyPoseId;
  sizes: GarmentSizeId[];
}

const MATRIX_CASES: MatrixCaseSpec[] = [
  { gender: 'male', heightM: 1.75, weightKg: 60, poseId: 'base', sizes: ['S', 'M', 'XL'] },
  { gender: 'male', heightM: 1.75, weightKg: 75, poseId: 'base', sizes: ['S', 'M', 'XL'] },
  { gender: 'male', heightM: 1.75, weightKg: 110, poseId: 'base', sizes: ['S', 'M', 'XL'] },
  { gender: 'female', heightM: 1.63, weightKg: 60, poseId: 'base', sizes: ['S', 'M', 'XL'] },
  { gender: 'female', heightM: 1.63, weightKg: 90, poseId: 'base', sizes: ['S', 'M', 'XL'] },
  { gender: 'male', heightM: 1.75, weightKg: 75, poseId: 'relaxed', sizes: ['M'] },
  { gender: 'male', heightM: 1.75, weightKg: 75, poseId: 'handsHips', sizes: ['M'] },
];

export async function runArchitectMatrix(): Promise<string> {
  const rows: string[] = [];
  rows.push(
    'cuerpo | talla | e pecho y clase | e cintura | e bíceps | Δ hombros | ruedo limitado | recomendada | error máx perím | violaciones d_min | ms'
  );

  for (const spec of MATRIX_CASES) {
    const { garmentContext } = await buildBodyWithContext({
      gender: spec.gender,
      heightM: spec.heightM,
      weightKg: spec.weightKg,
      muscle: 0.5,
      poseId: spec.poseId,
    });

    const actualWeight = garmentContext.state.weightKg.toFixed(0);
    const bodyLabel = `${genderLabel(spec.gender)} ${spec.heightM.toFixed(2)}m ${actualWeight}kg ${poseLabel(spec.poseId)}`;

    for (const sizeId of spec.sizes) {
      const res = buildTShirtShell(garmentContext, sizeId, false, CAMISETA_CONTRACT);
      const { fit, lengths, geometry } = res;
      rows.push(
        [
          bodyLabel,
          sizeId,
          `${fmtSigned(fit.chest.easeCm)} cm (${fit.chest.statusLabel})`,
          `${fmtSigned(fit.waist.easeCm)} cm`,
          `${fmtSigned(fit.biceps.easeCm)} cm`,
          `${fmtSigned(fit.shoulders.deltaCm)} cm`,
          lengths.hemLimited ? 'sí' : 'no',
          res.recommendedSize,
          `${geometry.maxPerimeterErrorCm.toFixed(1)} cm`,
          `${geometry.postSmoothMinViolations}`,
          `${geometry.generationMs.toFixed(1)} ms`,
        ].join(' | ')
      );
    }
  }

  return rows.join('\n');
}
