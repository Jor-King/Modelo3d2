import * as THREE from 'three';
import type { EvaluatedAnchorsCollection } from './types';

const _dummy = new THREE.Object3D();

export interface AnchorDebugOverlay {
  group: THREE.Group;
  setVisible: (visible: boolean) => void;
  update: (anchors: EvaluatedAnchorsCollection) => void;
  dispose: () => void;
}

export function createAnchorDebugOverlay(): AnchorDebugOverlay {
  const group = new THREE.Group();
  group.name = 'anchor-debug-overlay';
  group.visible = false;

  const pointGeo = new THREE.SphereGeometry(0.0075, 10, 8);
  const pointMat = new THREE.MeshBasicMaterial({ color: 0xe11d48 });

  const loopMat = new THREE.LineBasicMaterial({ color: 0x0284c7 });
  const lineMat = new THREE.LineBasicMaterial({ color: 0x059669 });

  let pointsMesh: THREE.InstancedMesh | null = null;
  let pointCapacity = 0;

  const loopEntries = new Map<
    string,
    { line: THREE.LineLoop; buf: Float32Array; count: number }
  >();
  const lineEntries = new Map<
    string,
    { line: THREE.Line; buf: Float32Array; count: number }
  >();

  const clearLoopsAndLines = () => {
    for (const entry of loopEntries.values()) {
      group.remove(entry.line);
      entry.line.geometry.dispose();
    }
    loopEntries.clear();
    for (const entry of lineEntries.values()) {
      group.remove(entry.line);
      entry.line.geometry.dispose();
    }
    lineEntries.clear();
  };

  const ensurePointsMesh = (count: number) => {
    if (pointsMesh && pointCapacity >= count) {
      pointsMesh.count = count;
      return pointsMesh;
    }
    if (pointsMesh) {
      group.remove(pointsMesh);
      pointsMesh.dispose();
    }
    pointCapacity = Math.max(count, 32);
    pointsMesh = new THREE.InstancedMesh(pointGeo, pointMat, pointCapacity);
    pointsMesh.frustumCulled = false;
    pointsMesh.renderOrder = 10;
    pointsMesh.count = count;
    group.add(pointsMesh);
    return pointsMesh;
  };

  return {
    group,
    setVisible(visible: boolean) {
      group.visible = visible;
    },
    update(anchors: EvaluatedAnchorsCollection) {
      const pointList = Object.values(anchors.points);
      const inst = ensurePointsMesh(pointList.length);
      for (let i = 0; i < pointList.length; i++) {
        const [x, y, z] = pointList[i].position;
        _dummy.position.set(x, y, z);
        _dummy.scale.setScalar(1);
        _dummy.updateMatrix();
        inst.setMatrixAt(i, _dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();

      // Anillos cerrados desplazados +1.8 mm radialmente para visibilidad limpia sobre la piel
      const loopList = Object.values(anchors.loops);
      for (const loop of loopList) {
        let entry = loopEntries.get(loop.id);
        if (!entry || entry.count !== loop.points.length) {
          if (entry) {
            group.remove(entry.line);
            entry.line.geometry.dispose();
          }
          const buf = new Float32Array(loop.points.length * 3);
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(buf, 3));
          const obj = new THREE.LineLoop(geo, loopMat);
          obj.frustumCulled = false;
          obj.renderOrder = 11;
          group.add(obj);
          entry = { line: obj, buf, count: loop.points.length };
          loopEntries.set(loop.id, entry);
        }
        const [cx, cy, cz] = loop.center;
        const { buf, line } = entry;
        for (let i = 0; i < loop.points.length; i++) {
          const [px, py, pz] = loop.points[i];
          const dx = px - cx;
          const dy = py - cy;
          const dz = pz - cz;
          const len = Math.hypot(dx, dy, dz) || 1;
          const push = 0.0018 / len;
          buf[i * 3] = px + dx * push;
          buf[i * 3 + 1] = py + dy * push;
          buf[i * 3 + 2] = pz + dz * push;
        }
        (line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
        line.geometry.computeBoundingSphere();
      }

      // Líneas anatómicas desplazadas +2.2 mm desde el eje para evitar z-fighting
      const lineList = Object.values(anchors.lines);
      for (const ln of lineList) {
        let entry = lineEntries.get(ln.id);
        if (!entry || entry.count !== ln.points.length) {
          if (entry) {
            group.remove(entry.line);
            entry.line.geometry.dispose();
          }
          const buf = new Float32Array(ln.points.length * 3);
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(buf, 3));
          const obj = new THREE.Line(geo, lineMat);
          obj.frustumCulled = false;
          obj.renderOrder = 12;
          group.add(obj);
          entry = { line: obj, buf, count: ln.points.length };
          lineEntries.set(ln.id, entry);
        }
        const { buf, line } = entry;
        for (let i = 0; i < ln.points.length; i++) {
          const [px, py, pz] = ln.points[i];
          const len = Math.hypot(px, pz) || 1;
          const push = 0.0022 / len;
          buf[i * 3] = px + px * push;
          buf[i * 3 + 1] = py + 0.001;
          buf[i * 3 + 2] = pz + pz * push;
        }
        (line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
        line.geometry.computeBoundingSphere();
      }
    },
    dispose() {
      if (pointsMesh) {
        group.remove(pointsMesh);
        pointsMesh.dispose();
        pointsMesh = null;
      }
      clearLoopsAndLines();
      pointGeo.dispose();
      pointMat.dispose();
      loopMat.dispose();
      lineMat.dispose();
    },
  };
}
