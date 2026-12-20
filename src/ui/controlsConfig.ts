import rawControls from '../../config/controls.json';
import type {
  AnnyCameraZone,
  AnnyGender,
  AnnyMeasurementsCm,
  AnnyPoseId,
  AnnyProportionKey,
  BodySlotGroupId,
} from '../engine/types';
import { assertBodyModelVersion } from '../engine/version';

export interface ProportionControlSpec {
  key: AnnyProportionKey;
  label: string;
  femaleLabel?: string;
  helper: string;
  minLabel: string;
  maxLabel: string;
  measureKey: keyof AnnyMeasurementsCm;
}

export interface MeasurementRowSpec {
  key: keyof AnnyMeasurementsCm;
  label: string;
  femaleLabel?: string;
  unit: 'cm' | 'kg';
  decimals?: number;
}

export interface ControlsConfig {
  schemaVersion: number;
  bodyModelVersion: string;
  genders: Array<{ id: AnnyGender; label: string }>;
  poses: Array<{ id: AnnyPoseId; label: string }>;
  cameraZones: Array<{ id: AnnyCameraZone; label: string }>;
  primaryControls: Array<{
    key: string;
    label: string;
    unit?: string;
    decimals?: number;
    minLabel?: string;
    maxLabel?: string;
    femaleOnly?: boolean;
  }>;
  proportionControls: ProportionControlSpec[];
  measurementGroups: Array<{ title: string; rows: MeasurementRowSpec[] }>;
  slotGroups: Array<{ id: BodySlotGroupId; label: string }>;
}

const parsed = rawControls as unknown as ControlsConfig;
assertBodyModelVersion(parsed.bodyModelVersion, 'config/controls.json');

export const CONTROLS_CONFIG: ControlsConfig = parsed;
