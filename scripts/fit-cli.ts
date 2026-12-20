/**
 * CLI Node (sin DOM ni WebGL) para evaluar el ajuste de una prenda sobre un perfil corporal JSON.
 *
 * Uso:
 *   npm run fit:cli
 *   npm run fit:cli -- --profile config/examples/profile-default.json --garment config/garments/camiseta.json --size M
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BodyProfileJson } from '../src/engine/types';
import type { GarmentContract, GarmentSizeId } from '../src/garments/types';
import { GARMENT_SIZE_ORDER } from '../src/garments/types';

// Shims mínimos para cargar GLB/JSON locales con GLTFLoader en Node sin DOM ni WebGL.
function installNodeShims(): void {
  const publicDir = path.resolve(process.cwd(), 'public');
  const g = globalThis as Record<string, unknown>;

  if (typeof g.ProgressEvent === 'undefined') {
    g.ProgressEvent = class ProgressEvent {
      type: string;
      lengthComputable: boolean;
      loaded: number;
      total: number;
      constructor(type: string, init: { lengthComputable?: boolean; loaded?: number; total?: number } = {}) {
        this.type = type;
        this.lengthComputable = Boolean(init.lengthComputable);
        this.loaded = init.loaded ?? 0;
        this.total = init.total ?? 0;
      }
    };
  }

  g.Request = class NodeLocalRequest {
    url: string;
    constructor(input: string | URL) {
      this.url = String(input);
    }
  };

  g.fetch = async (input: string | URL | { url: string }): Promise<Response> => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const rel = raw.replace(/^\.\//, '');
    const filePath = path.resolve(publicDir, rel);
    const buf = fs.readFileSync(filePath);
    const contentType = filePath.endsWith('.json')
      ? 'application/json'
      : 'model/gltf-binary';
    return new Response(new Uint8Array(buf), {
      status: 200,
      statusText: 'OK',
      headers: {
        'content-type': contentType,
        'content-length': String(buf.byteLength),
      },
    });
  };
}

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

async function main(): Promise<void> {
  installNodeShims();
  const args = process.argv.slice(2);
  const profilePath = path.resolve(parseArg(args, '--profile') ?? 'config/examples/profile-default.json');
  const garmentPath = path.resolve(parseArg(args, '--garment') ?? 'config/garments/camiseta.json');
  const requestedSize = parseArg(args, '--size') as GarmentSizeId | undefined;

  if (!fs.existsSync(profilePath)) {
    throw new Error(`No existe el perfil: ${profilePath}`);
  }
  if (!fs.existsSync(garmentPath)) {
    throw new Error(`No existe la prenda: ${garmentPath}`);
  }

  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8')) as BodyProfileJson;
  const garment = JSON.parse(fs.readFileSync(garmentPath, 'utf8')) as GarmentContract;

  const { buildBodyWithContext } = await import('../src/engine/buildBody');
  const { recommendSize } = await import('../src/garments/fitEvaluator');
  const { getGarmentTemplate } = await import('../src/garments/registry');

  const { snapshot, garmentContext } = await buildBodyWithContext({
    bodyModelVersion: profile.bodyModelVersion,
    gender: profile.gender,
    poseId: profile.poseId,
    heightM: profile.heightM,
    weightKg: profile.weightKg,
    muscle: profile.muscle,
    footSizeEu: profile.footSizeEu,
    bustSize: profile.bustSize,
    proportions: profile.proportions,
  });

  const recommended = recommendSize(snapshot, garment);
  const sizeId: GarmentSizeId =
    requestedSize && GARMENT_SIZE_ORDER.includes(requestedSize) ? requestedSize : recommended;

  const template = getGarmentTemplate(garment.id);
  const res = template.build(garmentContext, sizeId, false, garment);

  const output = {
    bodyModelVersion: snapshot.bodyModelVersion,
    profile: {
      gender: snapshot.gender,
      poseId: snapshot.poseId,
      heightCm: snapshot.measurements.heightCm,
      weightKg: +snapshot.state.weightKg.toFixed(1),
      muscle: snapshot.state.muscle,
      footSizeEu: snapshot.state.footSizeEu,
    },
    measurements: snapshot.measurements,
    garment: {
      id: garment.id,
      name: garment.name,
      sizeEvaluated: sizeId,
      recommendedSize: recommended,
    },
    fit: {
      chest: {
        pbCm: res.fit.chest.pbCm,
        pgTargetCm: res.fit.chest.pgTargetCm,
        pgMeasuredCm: res.fit.chest.pgMeasuredCm,
        easeCm: +res.fit.chest.easeCm.toFixed(1),
        status: res.fit.chest.status,
      },
      waist: {
        pbCm: res.fit.waist.pbCm,
        pgTargetCm: res.fit.waist.pgTargetCm,
        pgMeasuredCm: res.fit.waist.pgMeasuredCm,
        easeCm: +res.fit.waist.easeCm.toFixed(1),
        status: res.fit.waist.status,
      },
      biceps: {
        pbCm: res.fit.biceps.pbCm,
        pgTargetCm: res.fit.biceps.pgTargetCm,
        pgMeasuredCm: res.fit.biceps.pgMeasuredCm,
        easeCm: +res.fit.biceps.easeCm.toFixed(1),
        status: res.fit.biceps.status,
      },
      shoulders: {
        bodyCm: res.fit.shoulders.bodyShoulderCm,
        garmentCm: res.fit.shoulders.garmentShoulderCm,
        deltaCm: +res.fit.shoulders.deltaCm.toFixed(1),
        status: res.fit.shoulders.status,
      },
      hemLimited: res.lengths.hemLimited,
    },
    geometry: res.geometry,
  };

  console.log(JSON.stringify(output, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
