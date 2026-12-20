import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import type {
  BodyGarmentContext,
  BodyProfileJson,
  MorphTargetExportData,
} from './types';

export interface BlenderExportOptions {
  includeGarment: boolean;
  includeAnchors: boolean;
  includeMorphTargets: boolean;
  garment?: {
    id: string;
    sizeId: string;
    colorHex: string;
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
  } | null;
  morphExport?: {
    basePositions: Float32Array;
    targets: MorphTargetExportData[];
  } | null;
}

export function buildBlenderFilename(ctx: BodyGarmentContext): string {
  const gLabel = ctx.gender === 'female' ? 'mujer' : 'hombre';
  const h = ctx.state.heightM.toFixed(2);
  const w = ctx.state.weightKg.toFixed(1).replace(/\.0$/, '');
  return `cuerpo_${gLabel}_${h}m_${w}kg.glb`;
}

function buildBodyProfileJson(ctx: BodyGarmentContext): BodyProfileJson {
  return {
    bodyModelVersion: ctx.bodyModelVersion,
    gender: ctx.gender,
    poseId: 'base',
    heightM: ctx.state.heightM,
    weightKg: ctx.state.weightKg,
    muscle: ctx.state.muscle,
    footSizeEu: ctx.state.footSizeEu,
    bustSize: ctx.state.bustSize,
    proportions: { ...ctx.state.proportions },
  };
}

/**
 * Genera y descarga un GLB compatible con Blender (unidades en metros, Y-up, pose base):
 * - Nodo raíz con `extras`: `{ bodyModelVersion, bodyProfile, measurements }`.
 * - Nodo `Body` (forma horneada estática o con shape keys / morph targets editables).
 * - Opcional: `Garment_<id>_<talla>`.
 * - Opcional: anclajes como nodos vacíos (`point`) y polilíneas (`loop`).
 */
export async function exportBodyForBlender(
  ctx: BodyGarmentContext,
  options: BlenderExportOptions
): Promise<{ filename: string; bytes: number }> {
  const root = new THREE.Group();
  root.name = 'AnnyExportRoot';
  root.userData = {
    bodyModelVersion: ctx.bodyModelVersion,
    bodyProfile: buildBodyProfileJson(ctx),
    measurements: ctx.measurements,
    units: 'meters',
    pose: 'base',
  };

  const toDispose: Array<{ dispose: () => void }> = [];

  // 1. Malla Body (pose base en metros)
  const bodyGeo = new THREE.BufferGeometry();
  const bodyPos =
    options.includeMorphTargets && options.morphExport
      ? new Float32Array(options.morphExport.basePositions)
      : new Float32Array(ctx.restPos);

  bodyGeo.setAttribute('position', new THREE.BufferAttribute(bodyPos, 3));
  bodyGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(ctx.restNormals), 3));
  bodyGeo.setIndex(new THREE.BufferAttribute(new Uint32Array(ctx.allIndices), 1));

  const bodyMat = new THREE.MeshStandardMaterial({
    name: 'BodyMaterial',
    color: '#d8a682',
    roughness: 0.58,
    metalness: 0.0,
  });
  toDispose.push(bodyGeo, bodyMat);

  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.name = 'Body';

  if (options.includeMorphTargets && options.morphExport && options.morphExport.targets.length > 0) {
    const morphPositions: THREE.BufferAttribute[] = [];
    const influences: number[] = [];
    const dict: Record<string, number> = {};
    options.morphExport.targets.forEach((t, idx) => {
      const attr = new THREE.BufferAttribute(new Float32Array(t.delta), 3);
      attr.name = t.name;
      morphPositions.push(attr);
      influences.push(t.weight);
      dict[t.name] = idx;
    });
    bodyGeo.morphAttributes.position = morphPositions;
    bodyGeo.morphTargetsRelative = true;
    bodyMesh.morphTargetDictionary = dict;
    bodyMesh.morphTargetInfluences = influences;
  }

  root.add(bodyMesh);

  // 2. Prenda opcional
  if (options.includeGarment && options.garment) {
    const g = options.garment;
    const gGeo = new THREE.BufferGeometry();
    gGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(g.positions), 3));
    gGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(g.normals), 3));
    gGeo.setIndex(new THREE.BufferAttribute(new Uint32Array(g.indices), 1));
    const gMat = new THREE.MeshStandardMaterial({
      name: `Garment_${g.id}_Material`,
      color: g.colorHex,
      roughness: 0.9,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    toDispose.push(gGeo, gMat);
    const gMesh = new THREE.Mesh(gGeo, gMat);
    gMesh.name = `Garment_${g.id}_${g.sizeId}`;
    root.add(gMesh);
  }

  // 3. Anclajes opcionales (puntos = nodos vacíos con su id; anillos = polilíneas con su id)
  if (options.includeAnchors) {
    const anchorsGroup = new THREE.Group();
    anchorsGroup.name = 'Anchors';
    const lineMat = new THREE.LineBasicMaterial({ color: '#0284c7' });
    toDispose.push(lineMat);

    for (const pt of Object.values(ctx.restAnchors.points)) {
      const empty = new THREE.Object3D();
      empty.name = pt.id;
      empty.position.set(pt.position[0], pt.position[1], pt.position[2]);
      empty.userData = { anchorType: 'point', label: pt.label, slot: pt.slot };
      anchorsGroup.add(empty);
    }

    for (const loop of Object.values(ctx.restAnchors.loops)) {
      const coords = new Float32Array(loop.points.length * 3);
      for (let i = 0; i < loop.points.length; i++) {
        coords[i * 3] = loop.points[i][0];
        coords[i * 3 + 1] = loop.points[i][1];
        coords[i * 3 + 2] = loop.points[i][2];
      }
      const lGeo = new THREE.BufferGeometry();
      lGeo.setAttribute('position', new THREE.BufferAttribute(coords, 3));
      toDispose.push(lGeo);
      const line = new THREE.LineLoop(lGeo, lineMat);
      line.name = loop.id;
      line.userData = {
        anchorType: 'loop',
        label: loop.label,
        slot: loop.slot,
        perimeterCm: loop.perimeterCm,
        hullPerimeterCm: loop.hullPerimeterCm,
      };
      anchorsGroup.add(line);
    }

    root.add(anchorsGroup);
  }

  const exporter = new GLTFExporter();
  const arrayBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      root,
      (res) => {
        if (res instanceof ArrayBuffer) resolve(res);
        else reject(new Error('GLTFExporter no devolvió un binario GLB.'));
      },
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
      { binary: true }
    );
  });

  // Limpiar geometrías y materiales temporales de exportación
  for (const item of toDispose) item.dispose();

  const filename = buildBlenderFilename(ctx);
  const blob = new Blob([arrayBuffer], { type: 'model/gltf-binary' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return { filename, bytes: arrayBuffer.byteLength };
}
