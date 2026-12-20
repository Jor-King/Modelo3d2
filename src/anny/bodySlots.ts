import type { BodySlotGroupId, BodySlotId, BodySlotsData, BodySlotVisibility } from './types';

export const BODY_SLOT_GROUPS: Array<{ id: BodySlotGroupId; label: string }> = [
  { id: 'head', label: 'Cabeza y cuello' },
  { id: 'torso', label: 'Tronco' },
  { id: 'arms', label: 'Brazos' },
  { id: 'legs', label: 'Piernas y pies' },
];

interface RawBodySlotsPayload {
  schemaVersion: number;
  triangleCount: number;
  vertexCount: number;
  slots: BodySlotsData['slots'];
  triSlotsBase64: string;
  triSidesBase64: string;
}

function decodeBase64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function loadBodySlots(url = './anny/anny-body-slots.json'): Promise<BodySlotsData> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`No se pudo cargar el mapa de partes del cuerpo (${res.status}).`);
  }
  const raw = (await res.json()) as RawBodySlotsPayload;
  if (!raw?.slots?.length || !raw.triSlotsBase64 || !raw.triSidesBase64) {
    throw new Error('El mapa de partes del cuerpo tiene un formato inválido.');
  }
  return {
    schemaVersion: raw.schemaVersion,
    triangleCount: raw.triangleCount,
    vertexCount: raw.vertexCount,
    slots: raw.slots,
    triSlots: decodeBase64ToUint8(raw.triSlotsBase64),
    triSides: decodeBase64ToUint8(raw.triSidesBase64),
  };
}

export function createDefaultSlotVisibility(data: BodySlotsData): BodySlotVisibility {
  const vis = {} as BodySlotVisibility;
  for (const slot of data.slots) {
    vis[slot.id] = true;
  }
  return vis;
}

export function setAllSlotsVisibility(data: BodySlotsData, visible: boolean): BodySlotVisibility {
  const vis = {} as BodySlotVisibility;
  for (const slot of data.slots) {
    vis[slot.id] = visible;
  }
  return vis;
}

export function countHiddenSlots(data: BodySlotsData, visibility: BodySlotVisibility): number {
  let hidden = 0;
  for (const slot of data.slots) {
    if (!visibility[slot.id as BodySlotId]) hidden++;
  }
  return hidden;
}
