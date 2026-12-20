import * as THREE from 'three';
import type { SkinUndertoneId } from './types';

export interface SkinToneStop {
  t: number; // 0..1 en el control continuo
  label: string;
  hex: string; // sRGB calibrado para piel humana real bajo ACES Filmic
  roughnessBase: number;
  sssHex: string;
  sssStrength: number;
}

export interface SkinUndertonePreset {
  id: SkinUndertoneId;
  label: string;
  hueShift: number;
  satShift: number;
  sssWarmth: number;
}

/**
 * Escala continua calibrada de piel humana real (inspirada en Fitzpatrick I–VI / tonos naturales).
 * - Evita el blanco tiza / maniquí en el extremo claro (#f0cdb3 conserva calidez viva).
 * - Evita el negro empastado en el extremo oscuro (#522d1d conserva detalle y subtono cálido).
 * No permite colores fuera del rango humano natural.
 */
export const SKIN_TONE_STOPS: SkinToneStop[] = [
  { t: 0.0,  label: 'Muy clara',    hex: '#f0cdb3', roughnessBase: 0.56, sssHex: '#e28f78', sssStrength: 0.27 },
  { t: 0.11, label: 'Clara',        hex: '#ebc2a2', roughnessBase: 0.55, sssHex: '#df8a70', sssStrength: 0.26 },
  { t: 0.22, label: 'Clara cálida', hex: '#e3b18c', roughnessBase: 0.54, sssHex: '#d98466', sssStrength: 0.26 },
  { t: 0.33, label: 'Clara media',  hex: '#d89d74', roughnessBase: 0.53, sssHex: '#cf7b59', sssStrength: 0.25 },
  { t: 0.44, label: 'Media',        hex: '#c9885e', roughnessBase: 0.52, sssHex: '#c26f4c', sssStrength: 0.25 },
  { t: 0.56, label: 'Bronceada',    hex: '#b6724b', roughnessBase: 0.50, sssHex: '#b3613f', sssStrength: 0.26 },
  { t: 0.67, label: 'Morena clara', hex: '#9d5d3b', roughnessBase: 0.49, sssHex: '#a35133', sssStrength: 0.27 },
  { t: 0.78, label: 'Morena',       hex: '#864e32', roughnessBase: 0.47, sssHex: '#95492c', sssStrength: 0.28 },
  { t: 0.89, label: 'Oscura',       hex: '#6d3f29', roughnessBase: 0.46, sssHex: '#843f26', sssStrength: 0.29 },
  { t: 1.0,  label: 'Muy oscura',   hex: '#563222', roughnessBase: 0.44, sssHex: '#733622', sssStrength: 0.30 },
];

export const SKIN_UNDERTONES: SkinUndertonePreset[] = [
  { id: 'warm',    label: 'Cálido', hueShift:  0.014, satShift:  0.05, sssWarmth:  0.08 },
  { id: 'neutral', label: 'Neutro', hueShift:  0.000, satShift:  0.00, sssWarmth:  0.00 },
  { id: 'cool',    label: 'Frío',   hueShift: -0.016, satShift: -0.03, sssWarmth: -0.04 },
];

export const DEFAULT_SKIN_TONE_VALUE = 0.28;
export const DEFAULT_SKIN_UNDERTONE_ID: SkinUndertoneId = 'neutral';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function getSkinUndertonePreset(id: SkinUndertoneId): SkinUndertonePreset {
  return SKIN_UNDERTONES.find((u) => u.id === id) ?? SKIN_UNDERTONES[1];
}

interface InterpolatedSkinStop {
  color: THREE.Color;
  sssColor: THREE.Color;
  roughnessBase: number;
  sssStrength: number;
  label: string;
}

const _tmpA = new THREE.Color();
const _tmpB = new THREE.Color();
const _tmpHsl = { h: 0, s: 0, l: 0 };

function interpolateSkinStop(value: number): InterpolatedSkinStop {
  const t = clamp(value, 0, 1);
  let i = 0;
  while (i < SKIN_TONE_STOPS.length - 2 && t > SKIN_TONE_STOPS[i + 1].t) i++;
  const a = SKIN_TONE_STOPS[i];
  const b = SKIN_TONE_STOPS[i + 1];
  const f = clamp((t - a.t) / Math.max(1e-5, b.t - a.t), 0, 1);

  const color = _tmpA.set(a.hex).clone().lerp(_tmpB.set(b.hex), f);
  const sssColor = _tmpA.set(a.sssHex).clone().lerp(_tmpB.set(b.sssHex), f);
  const nearest = f < 0.5 ? a : b;

  return {
    color,
    sssColor,
    roughnessBase: a.roughnessBase + (b.roughnessBase - a.roughnessBase) * f,
    sssStrength: a.sssStrength + (b.sssStrength - a.sssStrength) * f,
    label: nearest.label,
  };
}

function applyUndertoneToColor(base: THREE.Color, under: SkinUndertonePreset): THREE.Color {
  const out = base.clone();
  out.getHSL(_tmpHsl);
  // Restringe el matiz dentro de la banda realista de piel humana (durazno/oliva/rosado cálido)
  const h = clamp((_tmpHsl.h + under.hueShift + 1) % 1, 0.025, 0.105);
  const s = clamp(_tmpHsl.s + under.satShift, 0.24, 0.62);
  out.setHSL(h, s, _tmpHsl.l);
  return out;
}

export function getSkinToneHex(value: number, undertoneId: SkinUndertoneId): string {
  const base = interpolateSkinStop(value);
  const under = getSkinUndertonePreset(undertoneId);
  return `#${applyUndertoneToColor(base.color, under).getHexString()}`;
}

export function getSkinToneLabel(value: number): string {
  return interpolateSkinStop(value).label;
}

export function getSkinToneGradientCss(undertoneId: SkinUndertoneId): string {
  const stops = SKIN_TONE_STOPS.map((s) => `${getSkinToneHex(s.t, undertoneId)} ${Math.round(s.t * 100)}%`);
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

/**
 * Hash entero rápido determinista y periódicamente envolvente para textura tileable sin costuras.
 */
function tileHash(x: number, y: number, period: number, seed: number): number {
  const wx = ((x % period) + period) % period;
  const wy = ((y % period) + period) % period;
  let h = (wx * 374761393 + wy * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function tileValueNoise(u: number, v: number, freq: number, seed: number): number {
  const px = u * freq;
  const py = v * freq;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = tileHash(ix, iy, freq, seed);
  const n10 = tileHash(ix + 1, iy, freq, seed);
  const n01 = tileHash(ix, iy + 1, freq, seed);
  const n11 = tileHash(ix + 1, iy + 1, freq, seed);
  return (n00 + (n10 - n00) * sx) + ((n01 + (n11 - n01) * sx) - (n00 + (n10 - n00) * sx)) * sy;
}

/**
 * Distancia celular tileable (Worley F1 & F2-F1) para simular micro-relieve dérmico y poros.
 */
function tileCellularRidge(u: number, v: number, freq: number, seed: number): number {
  const px = u * freq;
  const py = v * freq;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  let d1 = 99;
  let d2 = 99;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const jx = tileHash(cx, cy, freq, seed) * 0.78 + 0.11;
      const jy = tileHash(cx, cy, freq, seed + 97) * 0.78 + 0.11;
      const vx = cx + jx - px;
      const vy = cy + jy - py;
      const d = Math.hypot(vx, vy);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  const edge = Math.min(1, (d2 - d1) * 2.1);
  // Crestas finas suaves + centro levemente cóncavo (poro microscópico)
  const pore = Math.max(0, 1 - d1 * 2.6);
  return edge * 0.65 - pore * pore * 0.42;
}

interface ProceduralSkinTextures {
  // RGB = normal tangente (tileable), A = micro-roughness (0..1)
  detailMap: THREE.DataTexture;
}

/**
 * Genera una única textura tileable RGBA de 256x256 (~256 KB VRAM, 0 KB de descarga)
 * que combina micro-relieve dérmico, poros sutiles y variación de rugosidad.
 * Se muestrea con proyección triplanar para cero costuras UV.
 */
function createProceduralSkinDetailTexture(): ProceduralSkinTextures {
  const size = 256;
  const heights = new Float32Array(size * size);
  const roughness = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Red celular dérmica (micro-polígonos de piel real)
      const cellFine = tileCellularRidge(u, v, 24, 11);
      const cellMed = tileCellularRidge(u, v, 12, 37);
      // Variación orgánica multi-octava + finas líneas direccionales
      const nBroad = tileValueNoise(u, v, 6, 71);
      const nMid = tileValueNoise(u, v, 14, 103);
      const nFine = tileValueNoise(u, v, 32, 151);
      const crease = Math.sin((u * 8 + v * 4 + nBroad * 0.65) * Math.PI * 2) * 0.5 + 0.5;

      const idx = y * size + x;
      heights[idx] =
        cellFine * 0.34 +
        cellMed * 0.24 +
        (nMid - 0.5) * 0.28 +
        (nFine - 0.5) * 0.16 +
        (crease - 0.5) * 0.10;

      // Poros y surcos ligeramente más mate; crestas con leve micro-brillo sedoso
      const r = 0.5 + (nBroad - 0.5) * 0.28 + (nFine - 0.5) * 0.22 - cellFine * 0.24;
      roughness[idx] = clamp(r, 0.1, 0.9);
    }
  }

  const data = new Uint8Array(size * size * 4);
  const strength = 2.6;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
      const len = Math.hypot(dx, dy, 1.0);
      const nx = -dx / len;
      const ny = -dy / len;
      const nz = 1.0 / len;
      const out = (y * size + x) * 4;
      data[out] = Math.round((nx * 0.5 + 0.5) * 255);
      data[out + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[out + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[out + 3] = Math.round(roughness[y * size + x] * 255);
    }
  }

  const detailMap = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  detailMap.wrapS = THREE.RepeatWrapping;
  detailMap.wrapT = THREE.RepeatWrapping;
  detailMap.magFilter = THREE.LinearFilter;
  detailMap.minFilter = THREE.LinearMipmapLinearFilter;
  detailMap.generateMipmaps = true;
  detailMap.colorSpace = THREE.NoColorSpace;
  detailMap.needsUpdate = true;

  return { detailMap };
}

export interface RealisticSkinMaterialHandle {
  material: THREE.MeshPhysicalMaterial;
  applyTone: (toneValue: number, undertoneId: SkinUndertoneId) => void;
  setHeightM: (heightM: number) => void;
  dispose: () => void;
}

/**
 * Material PBR de piel humana realista de una sola pasada:
 *  - Textura procedural tileable de poros, micro-relieve y rugosidad (proyección triplanar, 0 costuras UV).
 *  - Escala humana continua calibrada (sin blanco tiza ni negro empastado) + 3 subtonos humanos.
 *  - Dispersión subsuperficial analítica (SSS wrap cálido en sombras + brillo suave en contorno).
 *  - Sombreado suave de cavidades/rubor anatómico para eliminar el aspecto plano en rostro, pecho y extremidades.
 */
export function createRealisticSkinMaterial(
  initialToneValue: number,
  initialUndertone: SkinUndertoneId,
  keyLightDirWorld: THREE.Vector3
): RealisticSkinMaterialHandle {
  const { detailMap } = createProceduralSkinDetailTexture();

  const uniforms = {
    uSkinDetailMap: { value: detailMap },
    uSssColor: { value: new THREE.Color('#cf7b59') },
    uSssStrength: { value: 0.25 },
    uSkinHeightM: { value: 1.75 },
    uKeyLightDirWorld: { value: keyLightDirWorld.clone().normalize() },
    uToneLightness: { value: 0.65 },
  };

  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#dc9f77'),
    metalness: 0.0,
    roughness: 0.53,
    ior: 1.4,
    reflectivity: 0.38,
    envMapIntensity: 0.62,
    sheen: 0.42,
    sheenRoughness: 0.52,
    sheenColor: new THREE.Color('#f4dfd0'),
  });

  material.customProgramCacheKey = () => 'anny-realistic-skin-v2-triplanar';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSkinDetailMap = uniforms.uSkinDetailMap;
    shader.uniforms.uSssColor = uniforms.uSssColor;
    shader.uniforms.uSssStrength = uniforms.uSssStrength;
    shader.uniforms.uSkinHeightM = uniforms.uSkinHeightM;
    shader.uniforms.uKeyLightDirWorld = uniforms.uKeyLightDirWorld;
    shader.uniforms.uToneLightness = uniforms.uToneLightness;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSkinLocalPos;
        varying vec3 vSkinLocalNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vSkinLocalPos = position;
        vSkinLocalNormal = normalize(normal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSkinLocalPos;
        varying vec3 vSkinLocalNormal;
        uniform sampler2D uSkinDetailMap;
        uniform vec3 uSssColor;
        uniform float uSssStrength;
        uniform float uSkinHeightM;
        uniform vec3 uKeyLightDirWorld;
        uniform float uToneLightness;

        float skinHash(vec3 p) {
          p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float skinNoise(vec3 p) {
          vec3 i = floor(p);
          vec3 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float n000 = skinHash(i + vec3(0.0, 0.0, 0.0));
          float n100 = skinHash(i + vec3(1.0, 0.0, 0.0));
          float n010 = skinHash(i + vec3(0.0, 1.0, 0.0));
          float n110 = skinHash(i + vec3(1.0, 1.0, 0.0));
          float n001 = skinHash(i + vec3(0.0, 0.0, 1.0));
          float n101 = skinHash(i + vec3(1.0, 0.0, 1.0));
          float n011 = skinHash(i + vec3(0.0, 1.0, 1.0));
          float n111 = skinHash(i + vec3(1.0, 1.0, 1.0));
          float nx00 = mix(n000, n100, f.x);
          float nx10 = mix(n010, n110, f.x);
          float nx01 = mix(n001, n101, f.x);
          float nx11 = mix(n011, n111, f.x);
          return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
        }

        // Muestreo triplanar rápido de detalle epidérmico (sin UVs ni costuras)
        vec4 sampleSkinTriplanar(vec3 pos, vec3 nrm, float scale) {
          vec3 w = abs(nrm);
          w = w * w * w * w;
          w /= max(w.x + w.y + w.z, 1e-5);
          vec4 tx = texture2D(uSkinDetailMap, pos.zy * scale);
          vec4 ty = texture2D(uSkinDetailMap, pos.xz * scale);
          vec4 tz = texture2D(uSkinDetailMap, pos.xy * scale);
          return tx * w.x + ty * w.y + tz * w.z;
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 nLocal = normalize(vSkinLocalNormal);
        float hNorm = clamp(vSkinLocalPos.y / max(uSkinHeightM, 0.5), 0.0, 1.0);

        // Variación orgánica amplia + micro-detalle de poros (mata el aspecto plano)
        float skinBroad = skinNoise(vSkinLocalPos * 6.5);
        float skinMid   = skinNoise(vSkinLocalPos * 22.0);
        vec4 texFine = sampleSkinTriplanar(vSkinLocalPos, nLocal, 14.5);
        vec4 texMed  = sampleSkinTriplanar(vSkinLocalPos, nLocal, 4.2);
        float poreDark = mix(texFine.a, texMed.a, 0.45) - 0.5;

        // Rubor / irrigación anatómica sutil (mejillas, pecho, hombros, rodillas, pies y manos)
        float dc = (hNorm - 0.78) * 9.5;
        float df = (hNorm - 0.91) * 16.0;
        float dk = (hNorm - 0.28) * 18.0;
        float chestFlush = exp(-(dc * dc)) * smoothstep(-0.04, 0.09, vSkinLocalPos.z);
        float faceFlush  = exp(-(df * df)) * smoothstep(0.01, 0.11, vSkinLocalPos.z);
        float cheekMask  = faceFlush * smoothstep(0.015, 0.045, abs(vSkinLocalPos.x)) * (1.0 - smoothstep(0.065, 0.09, abs(vSkinLocalPos.x)));
        float kneeFlush  = exp(-(dk * dk)) * smoothstep(0.01, 0.08, vSkinLocalPos.z);
        float handsFeet  = smoothstep(0.07, 0.0, hNorm) + smoothstep(0.26, 0.40, abs(vSkinLocalPos.x));
        float flushMask  = clamp(chestFlush * 0.26 + faceFlush * 0.22 + cheekMask * 0.48 + kneeFlush * 0.16 + handsFeet * 0.18, 0.0, 0.52);

        // Oscurecimiento suave de labios y contorno natural de ojos para lectura facial viva
        float dEyeY = (hNorm - 0.9355) * 90.0;
        float dEyeX = (abs(vSkinLocalPos.x) - 0.031) * 58.0;
        float eyeSocketAo = exp(-(dEyeY * dEyeY + dEyeX * dEyeX * 0.55)) * smoothstep(0.075, 0.125, vSkinLocalPos.z);
        float dMouthY = (hNorm - 0.892) * 105.0;
        float dMouthX = vSkinLocalPos.x * 52.0;
        float lipMask = exp(-(dMouthY * dMouthY + dMouthX * dMouthX * 0.8)) * smoothstep(0.105, 0.135, vSkinLocalPos.z);

        // Micro-sombreado hemisférico anatómico (clavículas, cuello, axilas, cara inferior)
        float underShade = smoothstep(0.25, -0.85, nLocal.y) * 0.12;
        float toneMod = 1.0 + (skinBroad - 0.5) * 0.065 + (skinMid - 0.5) * 0.042 - poreDark * 0.085 - underShade - eyeSocketAo * 0.24;
        diffuseColor.rgb *= clamp(toneMod, 0.62, 1.12);

        vec3 flushTint = diffuseColor.rgb * vec3(1.10, 0.90, 0.87);
        diffuseColor.rgb = mix(diffuseColor.rgb, flushTint, flushMask);

        vec3 lipTint = diffuseColor.rgb * vec3(1.14, 0.72, 0.74);
        diffuseColor.rgb = mix(diffuseColor.rgb, lipTint, lipMask * 0.42);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        vec3 rNrm = normalize(vSkinLocalNormal);
        vec4 rFine = sampleSkinTriplanar(vSkinLocalPos, rNrm, 14.5);
        vec4 rMed  = sampleSkinTriplanar(vSkinLocalPos, rNrm, 4.2);
        float rBroad = skinNoise(vSkinLocalPos * 8.0 + vec3(4.1, 1.7, 2.9));
        float rHNorm = clamp(vSkinLocalPos.y / max(uSkinHeightM, 0.5), 0.0, 1.0);
        float dr = (rHNorm - 0.81) * 7.5;
        float zoneSheen = exp(-(dr * dr)) * 0.055; // leve brillo natural en clavícula/hombros/pecho
        float texR = mix(rFine.a, rMed.a, 0.45) - 0.5;
        roughnessFactor = clamp(roughnessFactor + texR * 0.24 + (rBroad - 0.5) * 0.10 - zoneSheen, 0.34, 0.78);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        // Perturbación micro-normal triplanar (poros + relieve dérmico realista sin UVs)
        vec3 bnLocal = normalize(vSkinLocalNormal);
        vec4 nFine = sampleSkinTriplanar(vSkinLocalPos, bnLocal, 14.5);
        vec4 nMed  = sampleSkinTriplanar(vSkinLocalPos, bnLocal, 4.2);
        vec2 bumpXY = ((nFine.xy * 2.0 - 1.0) * 0.68 + (nMed.xy * 2.0 - 1.0) * 0.32) * 0.14;
        // Construye perturbación tangente suave respecto a la normal en vista
        vec3 refUp = abs(normal.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 bT = normalize(cross(refUp, normal));
        vec3 bB = normalize(cross(normal, bT));
        normal = normalize(normal + bT * bumpXY.x + bB * bumpXY.y);`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // Dispersión subsuperficial cálida (SSS wrap) en el terminador de sombra + contraluz suave
        vec3 keyDirView = normalize((viewMatrix * vec4(uKeyLightDirWorld, 0.0)).xyz);
        float ndl = dot(geometryNormal, keyDirView);
        float wrapBand = smoothstep(-0.48, 0.16, ndl) * (1.0 - smoothstep(0.16, 0.76, ndl));
        float backScatter = pow(clamp(dot(-geometryViewDir, keyDirView) * 0.5 + 0.5, 0.0, 1.0), 2.3);
        float fresnelRim = pow(1.0 - clamp(dot(geometryNormal, geometryViewDir), 0.0, 1.0), 3.0);

        // Mantiene relieve facial y muscular nítido en piel clara, media y muy oscura
        float lumScale = mix(0.62, 0.96, clamp(uToneLightness, 0.0, 1.0));
        vec3 sssWrap = uSssColor * diffuseColor.rgb * (wrapBand * uSssStrength * 1.55);
        vec3 sssRim  = uSssColor * (fresnelRim * (0.14 + 0.30 * backScatter) * uSssStrength * lumScale);
        reflectedLight.directDiffuse += sssWrap + sssRim;`
      );
  };

  const applyTone = (toneValue: number, undertoneId: SkinUndertoneId) => {
    const base = interpolateSkinStop(toneValue);
    const under = getSkinUndertonePreset(undertoneId);

    const toneColor = applyUndertoneToColor(base.color, under);
    const hsl = { h: 0, s: 0, l: 0 };
    toneColor.getHSL(hsl);

    // Ajuste fotométrico suave en espacio lineal bajo ACES Filmic:
    // - progreso continuo y distinguible en todo el recorrido 0..1 (evita que los tonos oscuros se igualen).
    // - evita quemar a blanco el extremo claro y conserva relieve visible en el extremo oscuro.
    const tunedL = clamp(hsl.l * 0.90 + 0.020, 0.064, 0.63);
    const tunedS = clamp(hsl.s + 0.01, 0.26, 0.60);

    material.color.setHSL(hsl.h, tunedS, tunedL);
    material.roughness = base.roughnessBase;

    const sheen = base.sssColor.clone().lerp(new THREE.Color('#f5dfd0'), 0.50);
    material.sheenColor.copy(sheen);
    material.sheen = clamp(0.35 + (1 - clamp(tunedL / 0.63, 0, 1)) * 0.14, 0.34, 0.50);

    const sss = base.sssColor.clone();
    const sssHsl = { h: 0, s: 0, l: 0 };
    sss.getHSL(sssHsl);
    sssHsl.s = clamp(sssHsl.s + under.sssWarmth, 0.28, 0.76);
    uniforms.uSssColor.value.setHSL(sssHsl.h, sssHsl.s, sssHsl.l);
    uniforms.uSssStrength.value = base.sssStrength;
    uniforms.uToneLightness.value = clamp(tunedL / 0.63, 0, 1);
  };

  applyTone(initialToneValue, initialUndertone);

  return {
    material,
    applyTone,
    setHeightM: (heightM: number) => {
      uniforms.uSkinHeightM.value = Math.max(0.8, heightM);
    },
    dispose: () => {
      material.dispose();
      detailMap.dispose();
    },
  };
}
