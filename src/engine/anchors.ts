import { assertBodyModelVersion } from './version';
import type {
  AnchorsCatalog,
  AnnyGender,
  BarycentricSample,
  EvaluatedAnchor,
  EvaluatedAnchorsCollection,
  EvaluatedLineAnchor,
  EvaluatedLoopAnchor,
  EvaluatedPointAnchor,
  LineAnchorBinding,
  LoopAnchorBinding,
  PointAnchorBinding,
  Vec3Tuple,
} from './types';

const catalogCache: Partial<Record<AnnyGender, AnchorsCatalog>> = {};
const catalogPromises: Partial<Record<AnnyGender, Promise<AnchorsCatalog>>> = {};

export function getAnchorsUrlForGender(gender: AnnyGender): string {
  return gender === 'female'
    ? './anny/anchors-female.json'
    : './anny/anchors-male.json';
}

export function getCachedAnchorsCatalog(gender: AnnyGender): AnchorsCatalog | null {
  return catalogCache[gender] ?? null;
}

export function setCachedAnchorsCatalog(gender: AnnyGender, catalog: AnchorsCatalog): void {
  assertBodyModelVersion(catalog.bodyModelVersion, `anchors-${gender}.json`);
  catalogCache[gender] = catalog;
}

export async function loadAnchorsCatalog(
  gender: AnnyGender,
  url: string = getAnchorsUrlForGender(gender)
): Promise<AnchorsCatalog> {
  const cached = catalogCache[gender];
  if (cached) return cached;
  const inflight = catalogPromises[gender];
  if (inflight) return inflight;

  const p = (async () => {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`No se pudo cargar el catálogo de anclajes (${res.status}).`);
    }
    const data = (await res.json()) as AnchorsCatalog;
    assertBodyModelVersion(data.bodyModelVersion, url);
    if (!Array.isArray(data.anchors) || data.anchors.length === 0) {
      throw new Error(`El catálogo de anclajes ${url} tiene un formato inválido.`);
    }
    catalogCache[gender] = data;
    return data;
  })();

  catalogPromises[gender] = p;
  try {
    return await p;
  } finally {
    delete catalogPromises[gender];
  }
}

export function clearAnchorsCache(gender?: AnnyGender): void {
  if (gender) {
    delete catalogCache[gender];
    delete catalogPromises[gender];
  } else {
    delete catalogCache.male;
    delete catalogCache.female;
    delete catalogPromises.male;
    delete catalogPromises.female;
  }
}

function evalSample(positions: Float32Array, sample: BarycentricSample): Vec3Tuple {
  let x = 0;
  let y = 0;
  let z = 0;
  const { vertices, weights } = sample;
  for (let i = 0; i < vertices.length; i++) {
    const o = vertices[i] * 3;
    const w = weights[i];
    x += positions[o] * w;
    y += positions[o + 1] * w;
    z += positions[o + 2] * w;
  }
  return [x, y, z];
}

function r1(v: number): number {
  return Math.round(v * 10) / 10;
}

function r4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function roundVec(v: Vec3Tuple): Vec3Tuple {
  return [r4(v[0]), r4(v[1]), r4(v[2])];
}

/**
 * Calcula el perímetro de la envolvente convexa 2D de un anillo cerrado
 * proyectado sobre su plano medio (funciona en cualquier pose).
 */
function computePlanarHullPerimeterCm(pts: Vec3Tuple[], center: Vec3Tuple): number {
  if (pts.length < 3) return 0;

  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-6) return 0;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  const refX = Math.abs(ny) < 0.9 ? 0 : 1;
  const refY = Math.abs(ny) < 0.9 ? 1 : 0;
  let ux = refY * nz;
  let uy = -refX * nz;
  let uz = refX * ny - refY * nx;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const proj: Array<[number, number]> = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i][0] - center[0];
    const dy = pts[i][1] - center[1];
    const dz = pts[i][2] - center[2];
    proj[i] = [dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz];
  }

  proj.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross2 = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: Array<[number, number]> = [];
  for (let i = 0; i < proj.length; i++) {
    const q = proj[i];
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) {
      lower.pop();
    }
    lower.push(q);
  }
  const upper: Array<[number, number]> = [];
  for (let i = proj.length - 1; i >= 0; i--) {
    const q = proj[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) {
      upper.pop();
    }
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  let perim = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return r1(perim * 100);
}

export function evaluateAnchors(
  gender: AnnyGender,
  positions: Float32Array,
  catalog?: AnchorsCatalog
): EvaluatedAnchorsCollection {
  const activeCatalog = catalog ?? catalogCache[gender];
  if (!activeCatalog) {
    throw new Error(
      `Catálogo de anclajes no cargado para "${gender}". Llama a loadAnchorsCatalog("${gender}") antes de evaluar.`
    );
  }

  const byId: Record<string, EvaluatedAnchor> = {};
  const points: Record<string, EvaluatedPointAnchor> = {};
  const loops: Record<string, EvaluatedLoopAnchor> = {};
  const lines: Record<string, EvaluatedLineAnchor> = {};

  for (const def of activeCatalog.anchors) {
    const binding = def.bindings[gender];
    if (!binding) continue;

    if (def.type === 'point') {
      const b = binding as PointAnchorBinding;
      const pos = roundVec(evalSample(positions, b));
      const item: EvaluatedPointAnchor = {
        id: def.id,
        label: def.label,
        type: 'point',
        side: def.side,
        slot: def.slot,
        position: pos,
      };
      byId[def.id] = item;
      points[def.id] = item;
    } else if (def.type === 'loop') {
      const b = binding as LoopAnchorBinding;
      const pts = b.samples.map((s) => roundVec(evalSample(positions, s)));
      let cx = 0;
      let cy = 0;
      let cz = 0;
      let perim = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        cx += p[0];
        cy += p[1];
        cz += p[2];
        perim += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      }
      const n = Math.max(1, pts.length);
      const center: Vec3Tuple = [r4(cx / n), r4(cy / n), r4(cz / n)];
      const item: EvaluatedLoopAnchor = {
        id: def.id,
        label: def.label,
        type: 'loop',
        side: def.side,
        slot: def.slot,
        center,
        points: pts,
        perimeterCm: r1(perim * 100),
        hullPerimeterCm: computePlanarHullPerimeterCm(pts, center),
      };
      byId[def.id] = item;
      loops[def.id] = item;
    } else {
      const b = binding as LineAnchorBinding;
      const pts = b.waypoints.map((s) => roundVec(evalSample(positions, s)));
      let len = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i];
        const q = pts[i + 1];
        len += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      }
      const start = pts[0] ?? ([0, 0, 0] as Vec3Tuple);
      const end = pts[pts.length - 1] ?? ([0, 0, 0] as Vec3Tuple);
      const straight = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
      const item: EvaluatedLineAnchor = {
        id: def.id,
        label: def.label,
        type: 'line',
        side: def.side,
        slot: def.slot,
        startAnchorId: def.startAnchorId ?? '',
        endAnchorId: def.endAnchorId ?? '',
        start,
        end,
        points: pts,
        lengthCm: r1(len * 100),
        straightLengthCm: r1(straight * 100),
      };
      byId[def.id] = item;
      lines[def.id] = item;
    }
  }

  return { byId, points, loops, lines };
}
