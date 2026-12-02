export type GraphicsProfileId = 'compatibility' | 'balanced' | 'high';
export type TargetFpsCap = 30 | 60;
export type MultiplayerLoad = 32 | 64;
export type GraphicsApiBackend = 'vulkan' | 'gles32';
export type ResolutionScaleMode = 'auto' | 0.65 | 0.75 | 0.85 | 1.0;

export interface GraphicsProfileConfig {
  id: GraphicsProfileId;
  label: string;
  summary: string;
  shadowMapSize: number;
  shadowsEnabled: boolean;
  defaultResScale: number;
  maxDrawDistance: number;
  lodBias: number;
  envIntensity: number;
  foliageDensity: number;
  recommendedFps: TargetFpsCap;
  preferredApi: GraphicsApiBackend;
}

export const GRAPHICS_PROFILES: Record<GraphicsProfileId, GraphicsProfileConfig> = {
  compatibility: {
    id: 'compatibility',
    label: 'Compatibility',
    summary: 'Reduced effects and shadows for thermal & 6 GB RAM stability.',
    shadowMapSize: 512,
    shadowsEnabled: false,
    defaultResScale: 0.75,
    maxDrawDistance: 165,
    lodBias: 0.65,
    envIntensity: 0.7,
    foliageDensity: 0.55,
    recommendedFps: 30,
    preferredApi: 'gles32',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    summary: 'Optimized visual fidelity targeting sustained 60 FPS with adaptive scale.',
    shadowMapSize: 1024,
    shadowsEnabled: true,
    defaultResScale: 0.9,
    maxDrawDistance: 240,
    lodBias: 1.0,
    envIntensity: 0.95,
    foliageDensity: 0.85,
    recommendedFps: 60,
    preferredApi: 'vulkan',
  },
  high: {
    id: 'high',
    label: 'High Quality',
    summary: 'Maximum supported mobile visual fidelity, extended HLOD & soft shadows.',
    shadowMapSize: 2048,
    shadowsEnabled: true,
    defaultResScale: 1.0,
    maxDrawDistance: 340,
    lodBias: 1.35,
    envIntensity: 1.15,
    foliageDensity: 1.0,
    recommendedFps: 60,
    preferredApi: 'vulkan',
  },
};

export interface AndroidDeviceTarget {
  id: string;
  name: string;
  chipsetClass: string;
  gpuFamily: string;
  ramGb: number;
  storageGb: number;
  osVersion: string;
  arch: '64-bit ARM';
  apiSupport: GraphicsApiBackend[];
  recommendedProfile: GraphicsProfileId;
  thermalEnvelopeC: number;
  notes: string;
}

export const ANDROID_DEVICE_TARGETS: AndroidDeviceTarget[] = [
  {
    id: 'min-6gb-gles',
    name: 'Baseline 6 GB Device',
    chipsetClass: 'Entry / Lower-Mid SoC',
    gpuFamily: 'Adreno 619 / Mali-G57',
    ramGb: 6,
    storageGb: 128,
    osVersion: 'Android 10+',
    arch: '64-bit ARM',
    apiSupport: ['gles32', 'vulkan'],
    recommendedProfile: 'compatibility',
    thermalEnvelopeC: 41,
    notes: 'Requires 30 FPS fallback & OpenGL ES 3.2 validation. Do not promise 60 FPS.',
  },
  {
    id: 'mid-8gb-vulkan',
    name: 'Mid-Range 60 FPS Target',
    chipsetClass: 'Upper-Mid SoC',
    gpuFamily: 'Adreno 710 / Mali-G610',
    ramGb: 8,
    storageGb: 128,
    osVersion: 'Android 12+',
    arch: '64-bit ARM',
    apiSupport: ['vulkan', 'gles32'],
    recommendedProfile: 'balanced',
    thermalEnvelopeC: 43,
    notes: 'Balanced profile with Vulkan pipeline and adaptive resolution scaling.',
  },
  {
    id: 'flagship-12gb-vulkan',
    name: 'High-Performance Flagship',
    chipsetClass: 'Flagship SoC',
    gpuFamily: 'Adreno 750 / Immortalis-G720',
    ramGb: 12,
    storageGb: 256,
    osVersion: 'Android 14+',
    arch: '64-bit ARM',
    apiSupport: ['vulkan'],
    recommendedProfile: 'high',
    thermalEnvelopeC: 45,
    notes: 'High Quality profile with maximum supported mobile visual fidelity at 60 FPS.',
  },
];

export interface ChecklistItem {
  id: string;
  category: 'Unreal Engine Implementation' | 'Compatibility Testing' | 'Release Rules';
  title: string;
  detail: string;
  completed: boolean;
}

export const INITIAL_SPEC_CHECKLIST: ChecklistItem[] = [
  {
    id: 'ue-device-profiles',
    category: 'Unreal Engine Implementation',
    title: 'Configure Android Device Profiles',
    detail: 'Separate Vulkan and OpenGL ES 3.2 device profile rules; keep PC Ultra settings independent.',
    completed: true,
  },
  {
    id: 'ue-scalability',
    category: 'Unreal Engine Implementation',
    title: 'Configure Mobile Scalability & Adaptive Resolution',
    detail: 'Map Compatibility, Balanced, and High Quality presets to mobile CVars and dynamic resolution.',
    completed: true,
  },
  {
    id: 'ue-world-partition',
    category: 'Unreal Engine Implementation',
    title: 'World Partition, HLOD, LOD & Culling',
    detail: 'Verify district HLOD cells, instanced draw calls, and distance culling budgets.',
    completed: true,
  },
  {
    id: 'ue-textures-materials',
    category: 'Unreal Engine Implementation',
    title: 'ASTC Texture Compression, Materials & Shadows',
    detail: 'Enforce mobile shader complexity caps, texture streaming pools, and tight shadow cascades.',
    completed: false,
  },
  {
    id: 'test-multiplayer',
    category: 'Compatibility Testing',
    title: '32–64 Player Multiplayer & Extended Session Profiling',
    detail: 'Measure frame time, spikes, RAM, GPU load, temperature, battery, and network under 32–64P load.',
    completed: false,
  },
  {
    id: 'test-vulkan-gles',
    category: 'Compatibility Testing',
    title: 'Cross-GPU Family & Vulkan / GLES 3.2 Validation',
    detail: 'Test real devices across Adreno, Mali, and Xclipse families; log unsupported drivers/features.',
    completed: false,
  },
  {
    id: 'release-measured-fps',
    category: 'Release Rules',
    title: 'Measured Real-Device 60 FPS Verification',
    detail: 'Do not claim 60 FPS without measured results; never promise 60 FPS on every 6 GB RAM device.',
    completed: false,
  },
  {
    id: 'release-apk-aab',
    category: 'Release Rules',
    title: 'Verify Signed Android APK & AAB Release Builds',
    detail: 'Produce and validate APK and AAB artifacts after all compatibility gates pass.',
    completed: false,
  },
];

export interface LiveTelemetrySnapshot {
  fps: number;
  avgFps: number;
  frameTimeMs: number;
  p99SpikeMs: number;
  spikeCount: number;
  drawCalls: number;
  triangles: number;
  activeInstances: number;
  activeResolutionScale: number;
  estimatedRamMb: number;
  gpuLoadPct: number;
  thermalTempC: number;
  batteryDrainPctPerHr: number;
  networkRttMs: number;
  profile: GraphicsProfileId;
  fpsCap: TargetFpsCap;
  multiplayerLoad: MultiplayerLoad;
  apiBackend: GraphicsApiBackend;
  deviceTargetId: string;
  districtName: string;
  beaconsCollected: number;
  totalBeacons: number;
  speedKmh: number;
  sampleCount: number;
  controlMode: 'character' | 'vehicle';
  characterAnimState: string;
  characterCameraMode: 'third_person' | 'first_person';
  canInteractVehicle: boolean;
  nearVehicleButTooFarForDoor: boolean;
  isVehicleTransitioning: boolean;
  playerId: string;
  multiplayerStatus: string;
  remotePlayerCount: number;
  weaponHud: import('../game/weapons').WeaponHudState;
  // Phase 2+ Living Open-World, Survival, Economy, Wanted, Missions & Radar
  health: number;
  maxHealth: number;
  armor: number;
  maxArmor: number;
  stamina: number;
  medkits: number;
  walletCash: number;
  isProne: boolean;
  isSniperScoped: boolean;
  wantedStars: number;
  wantedCooldownSec: number;
  activePursuitUnits: number;
  activeVehicleName: string;
  nearbyVehicleName: string | null;
  vehicleHp: number;
  vehicleFuel: number;
  headlightsOn: boolean;
  timeOfDay: import('../game/worldSystems').TimeOfDayPreset;
  weatherMode: import('../game/worldSystems').WeatherMode;
  nearbyLandmarkPrompt: string | null;
  activeBannerToast: string | null;
  mission: {
    active: boolean;
    title: string;
    objective: string;
    distanceM: number;
    rewardCash: number;
    completedCount: number;
  };
  radar: {
    playerX: number;
    playerZ: number;
    playerYaw: number;
    missionX: number | null;
    missionZ: number | null;
    policeBlips: { x: number; z: number }[];
    vehicleBlips: { x: number; z: number; name: string }[];
    landmarkBlips: { x: number; z: number; kind: string }[];
  };
}

export interface BenchmarkRunResult {
  id: string;
  timestampIso: string;
  durationSec: number;
  profile: GraphicsProfileId;
  fpsCap: TargetFpsCap;
  multiplayerLoad: MultiplayerLoad;
  apiBackend: GraphicsApiBackend;
  deviceTargetId: string;
  deviceTargetName: string;
  avgFps: number;
  minFps: number;
  avgFrameTimeMs: number;
  maxSpikeMs: number;
  spikeCount: number;
  peakRamMb: number;
  avgDrawCalls: number;
  peakThermalC: number;
  claimed60FpsAllowed: boolean;
  stability30FpsPassed: boolean;
  ramBudgetPassed: boolean;
  verdict: 'PASS_60FPS' | 'PASS_30FPS_FALLBACK' | 'FAIL_THERMAL_OR_SPIKE';
  notes: string;
}

export function evaluateReleaseGate(
  avgFps: number,
  maxSpikeMs: number,
  spikeCount: number,
  peakRamMb: number,
  device: AndroidDeviceTarget,
  fpsCap: TargetFpsCap
): Pick<
  BenchmarkRunResult,
  'claimed60FpsAllowed' | 'stability30FpsPassed' | 'ramBudgetPassed' | 'verdict' | 'notes'
> {
  const ramBudgetLimitMb = device.ramGb * 1024 * 0.58; // Keep game footprint safely inside Android 6+ GB ceiling
  const ramBudgetPassed = peakRamMb <= ramBudgetLimitMb;
  const stability30FpsPassed = avgFps >= 28.5 && maxSpikeMs <= 55;
  const claimed60FpsAllowed =
    fpsCap === 60 &&
    device.ramGb > 6 && // Release rule: never promise 60 FPS on every 6 GB RAM device
    avgFps >= 55 &&
    spikeCount <= 4 &&
    maxSpikeMs <= 34 &&
    ramBudgetPassed;

  if (claimed60FpsAllowed) {
    return {
      claimed60FpsAllowed: true,
      stability30FpsPassed: true,
      ramBudgetPassed,
      verdict: 'PASS_60FPS',
      notes: `Measured ${avgFps.toFixed(1)} avg FPS with ${spikeCount} spike(s). Eligible for 60 FPS target on ${device.name}.`,
    };
  }

  if (stability30FpsPassed && ramBudgetPassed) {
    const reason =
      device.ramGb <= 6
        ? 'Baseline 6 GB device routes to verified 30 FPS fallback per specification.'
        : `Measured ${avgFps.toFixed(1)} avg FPS (60 FPS gate requires >=55 FPS & <=4 spikes). Validated for 30 FPS fallback.`;
    return {
      claimed60FpsAllowed: false,
      stability30FpsPassed: true,
      ramBudgetPassed: true,
      verdict: 'PASS_30FPS_FALLBACK',
      notes: reason,
    };
  }

  return {
    claimed60FpsAllowed: false,
    stability30FpsPassed,
    ramBudgetPassed,
    verdict: 'FAIL_THERMAL_OR_SPIKE',
    notes: `Frame-time spike (${maxSpikeMs.toFixed(1)} ms) or memory ceiling exceeded. Switch to Compatibility profile or lower resolution scale.`,
  };
}
