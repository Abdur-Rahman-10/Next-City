export type TimeOfDayPreset = 'day' | 'sunset' | 'night';
export type WeatherMode = 'clear' | 'rain';
export type MissionType = 'recon_run' | 'harbor_courier' | 'vigilante';
export type PickupKind = 'medkit' | 'armor' | 'cash' | 'ammo';

export interface EnvironmentLightingConfig {
  label: string;
  skyHex: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  keyHex: number;
  keyIntensity: number;
  keyPos: [number, number, number];
  rimHex: number;
  rimIntensity: number;
  fogBaseDensity: number;
  facadeEmissive: number;
}

export const ENVIRONMENT_LIGHTING: Record<TimeOfDayPreset, EnvironmentLightingConfig> = {
  day: {
    label: 'Coastal Day',
    skyHex: 0x6296c8,
    hemiSkyHex: 0xcbeafe,
    hemiGroundHex: 0x334155,
    hemiIntensity: 1.05,
    keyHex: 0xfff3db,
    keyIntensity: 2.55,
    keyPos: [76, 118, 52],
    rimHex: 0x7dd3fc,
    rimIntensity: 0.55,
    fogBaseDensity: 0.0024,
    facadeEmissive: 0.25,
  },
  sunset: {
    label: 'Golden Sunset',
    skyHex: 0x7c3e32,
    hemiSkyHex: 0xfdba74,
    hemiGroundHex: 0x1e293b,
    hemiIntensity: 0.88,
    keyHex: 0xffa45b,
    keyIntensity: 2.4,
    keyPos: [110, 42, -68],
    rimHex: 0x38bdf8,
    rimIntensity: 0.68,
    fogBaseDensity: 0.0034,
    facadeEmissive: 0.55,
  },
  night: {
    label: 'Neon Night',
    skyHex: 0x0b1322,
    hemiSkyHex: 0x4b749f,
    hemiGroundHex: 0x0f172a,
    hemiIntensity: 0.65,
    keyHex: 0x93c5fd,
    keyIntensity: 1.35,
    keyPos: [-60, 88, 60],
    rimHex: 0x38bdf8,
    rimIntensity: 0.9,
    fogBaseDensity: 0.0044,
    facadeEmissive: 1.15,
  },
};

export interface ServiceLandmarkDef {
  id: 'harbor_garage' | 'central_hospital' | 'metro_precinct' | 'civic_bank';
  kind: 'garage' | 'hospital' | 'precinct' | 'bank';
  name: string;
  x: number;
  z: number;
  actionPrompt: string;
}

export const SERVICE_LANDMARKS: ServiceLandmarkDef[] = [
  {
    id: 'harbor_garage',
    kind: 'garage',
    name: 'Harbor Respray & Repair Garage',
    x: 46,
    z: -46,
    actionPrompt: 'Press E · Repair, Refuel & Respray ($100)',
  },
  {
    id: 'central_hospital',
    kind: 'hospital',
    name: 'Central Hospital Medical Bay',
    x: -46,
    z: 46,
    actionPrompt: 'Press E · Full Medical Restore + Medkit ($75)',
  },
  {
    id: 'metro_precinct',
    kind: 'precinct',
    name: 'Metro Police Precinct',
    x: -46,
    z: -46,
    actionPrompt: 'Press E · Clear Wanted Record ($150)',
  },
  {
    id: 'civic_bank',
    kind: 'bank',
    name: 'Civic Bank & Armory Plaza',
    x: 46,
    z: 46,
    actionPrompt: 'Press E · Collect Armored Vest & Reserve Ammo ($120)',
  },
];

export const RESPAWN_HOSPITAL_POS: [number, number, number] = [-46, 0.25, 36];

export const VEHICLE_RESPRAY_COLORS: number[] = [
  0xe2e8f0, // Silver
  0xdc2626, // Crimson Red
  0x0284c7, // Electric Cobalt
  0xf59e0b, // Sunset Gold
  0x10b981, // Emerald Metallic
  0x1e293b, // Stealth Obsidian
];

export interface MissionDef {
  type: MissionType;
  title: string;
  objective: string;
  targetX: number;
  targetZ: number;
  rewardCash: number;
}

export const MISSION_ROTATION: MissionDef[] = [
  {
    type: 'recon_run',
    title: 'Harbor Recon Sweep',
    objective: 'Reach the Harbor Pier Telemetry Point',
    targetX: 68,
    targetZ: -68,
    rewardCash: 350,
  },
  {
    type: 'harbor_courier',
    title: 'Express Courier Drop',
    objective: 'Deliver Intel to Civic Bank Plaza',
    targetX: 46,
    targetZ: 46,
    rewardCash: 450,
  },
  {
    type: 'vigilante',
    title: 'Precinct Rapid Response',
    objective: 'Report to Metro Police Precinct Dispatch',
    targetX: -46,
    targetZ: -46,
    rewardCash: 500,
  },
];
