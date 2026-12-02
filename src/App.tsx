/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Activity,
  Building2,
  Car,
  Crosshair,
  Flag,
  Fuel,
  HardDrive,
  Lightbulb,
  Pause,
  Play,
  RotateCcw,
  Swords,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { BottomControlDock } from './components/BottomControlDock';
import { DossierModal, DossierTab } from './components/DossierModal';
import { HudEditorModal } from './components/HudEditorModal';
import { MiniMapRadar } from './components/MiniMapRadar';
import { MobileTouchControls } from './components/MobileTouchControls';
import { soundEngine } from './game/audio';
import { CharacterOutfitId } from './game/characterTextures';
import { CustomHudProfile, loadHudProfile } from './game/hudLayout';
import {
  CameraMode,
  CharacterCameraMode,
  EngineSettings,
  GamePhase,
  NextCityEngine,
} from './game/NextCityEngine';
import { WEAPON_SLOT_ORDER, WEAPON_SPECS } from './game/weapons';
import { SERVICE_LANDMARKS } from './game/worldSystems';
import { MultiplayerSnapshotEvent } from './network/multiplayerClient';
import {
  createCityReport,
  deleteCityReport,
  DriveFileSummary,
  getAccessToken,
  googleSignIn,
  initAuth,
  listCityReports,
  logoutGoogle,
  NextCityReportPayload,
  readCityReport,
  updateCityReport,
} from './services/googleDrive';
import {
  ANDROID_DEVICE_TARGETS,
  BenchmarkRunResult,
  ChecklistItem,
  evaluateReleaseGate,
  GRAPHICS_PROFILES,
  GraphicsProfileId,
  INITIAL_SPEC_CHECKLIST,
  LiveTelemetrySnapshot,
} from './spec/androidSpec';

const INITIAL_SETTINGS: EngineSettings = {
  profile: 'balanced',
  fpsCap: 60,
  multiplayerLoad: 32,
  apiBackend: 'vulkan',
  resolutionScale: 'auto',
  deviceTargetId: 'mid-8gb-vulkan',
  showPartitionGrid: false,
  cameraMode: 'chase',
  characterCameraMode: 'third_person',
  outfit: 'grove_classic',
};

const INITIAL_TELEMETRY: LiveTelemetrySnapshot = {
  fps: 60,
  avgFps: 60,
  frameTimeMs: 16.6,
  p99SpikeMs: 18.2,
  spikeCount: 0,
  drawCalls: 0,
  triangles: 0,
  activeInstances: 0,
  activeResolutionScale: 0.9,
  estimatedRamMb: 2510,
  gpuLoadPct: 58,
  thermalTempC: 38.4,
  batteryDrainPctPerHr: 16.2,
  networkRttMs: 31,
  profile: 'balanced',
  fpsCap: 60,
  multiplayerLoad: 32,
  apiBackend: 'vulkan',
  deviceTargetId: 'mid-8gb-vulkan',
  districtName: 'Sector A · Civic Core',
  beaconsCollected: 0,
  totalBeacons: 12,
  speedKmh: 0,
  sampleCount: 0,
  controlMode: 'character',
  characterAnimState: 'pistolIdle',
  characterCameraMode: 'third_person',
  canInteractVehicle: true,
  nearVehicleButTooFarForDoor: false,
  isVehicleTransitioning: false,
  playerId: 'local-init',
  multiplayerStatus: 'disconnected',
  remotePlayerCount: 0,
  weaponHud: {
    activeWeapon: 'pistol',
    lastSelectedWeapon: 'pistol',
    holstered: false,
    magAmmo: WEAPON_SPECS.pistol.magSize,
    reserveAmmo: 48,
    magSize: WEAPON_SPECS.pistol.magSize,
    isReloading: false,
    reloadProgress: 0,
    isAiming: false,
    scopeZoomActive: false,
    crosshairSpread: 0.25,
    hitMarkerActive: false,
    hitMarkerKill: false,
    hitMarkerHeadshot: false,
    targetsDestroyed: 0,
  },
  health: 100,
  maxHealth: 100,
  armor: 50,
  maxArmor: 100,
  stamina: 100,
  medkits: 2,
  walletCash: 500,
  isProne: false,
  isSniperScoped: false,
  wantedStars: 0,
  wantedCooldownSec: 0,
  activePursuitUnits: 0,
  activeVehicleName: 'Patrol Interceptor',
  nearbyVehicleName: 'Patrol Interceptor',
  vehicleHp: 100,
  vehicleFuel: 100,
  headlightsOn: true,
  timeOfDay: 'night',
  weatherMode: 'clear',
  nearbyLandmarkPrompt: null,
  activeBannerToast: null,
  mission: {
    active: false,
    title: 'Harbor Recon Sweep',
    objective: 'Press N to start a city contract',
    distanceM: 0,
    rewardCash: 350,
    completedCount: 0,
  },
  radar: {
    playerX: -4,
    playerZ: 22,
    playerYaw: 0,
    missionX: null,
    missionZ: null,
    policeBlips: [],
    vehicleBlips: [],
    landmarkBlips: SERVICE_LANDMARKS.map((lm) => ({
      x: lm.x,
      z: lm.z,
      kind: lm.kind,
    })),
  },
};

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<NextCityEngine | null>(null);

  const [phase, setPhase] = useState<GamePhase>('title');
  const [settings, setSettings] = useState<EngineSettings>(INITIAL_SETTINGS);
  const [telemetry, setTelemetry] = useState<LiveTelemetrySnapshot>(INITIAL_TELEMETRY);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [touchHudEnabled, setTouchHudEnabled] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(pointer: coarse)').matches;
  });

  // Custom Free Fire-style Touch HUD Layout state (persisted in 3 slots)
  const [hudProfile, setHudProfile] = useState<CustomHudProfile>(() => loadHudProfile(1));
  const [hudEditorOpen, setHudEditorOpen] = useState(false);

  // Dossier / Benchmark / Spec / Multiplayer / Drive modal
  const [dossierOpen, setDossierOpen] = useState(false);
  const [dossierTab, setDossierTab] = useState<DossierTab>('benchmark');
  const [checklist, setChecklist] = useState<ChecklistItem[]>(INITIAL_SPEC_CHECKLIST);
  const [unsupportedNotes, setUnsupportedNotes] = useState(
    'Log unsupported GPUs, drivers, or rendering features verified during compatibility testing.'
  );

  const [multiplayerState, setMultiplayerState] = useState<MultiplayerSnapshotEvent>({
    status: 'disconnected',
    playerId: 'local-init',
    serverUrl: '',
    rttMs: null,
    remotePlayers: [],
    chatMessages: [],
    worldPings: [],
    lastError: null,
  });

  // 12-Second Automated Benchmark Audit State
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkProgressPct, setBenchmarkProgressPct] = useState(0);
  const [latestBenchmark, setLatestBenchmark] = useState<BenchmarkRunResult | null>(null);
  const benchmarkSamplesRef = useRef<LiveTelemetrySnapshot[]>([]);
  const latestTelemetryRef = useRef<LiveTelemetrySnapshot>(INITIAL_TELEMETRY);
  const settingsRef = useRef<EngineSettings>(INITIAL_SETTINGS);

  // Google Drive Auth & Files State
  const [driveUser, setDriveUser] = useState<User | null>(null);
  const [needsDriveAuth, setNeedsDriveAuth] = useState(true);
  const [driveAuthLoading, setDriveAuthLoading] = useState(false);
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveFileSummary[]>([]);
  const [loadedReport, setLoadedReport] = useState<NextCityReportPayload | null>(null);

  // Mount isolated 3D WebGL engine once
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    const engine = new NextCityEngine(
      mount,
      INITIAL_SETTINGS,
      (snap) => {
        latestTelemetryRef.current = snap;
        setTelemetry(snap);
      },
      undefined,
      (mpSnap) => {
        setMultiplayerState(mpSnap);
      }
    );
    engineRef.current = engine;
    setMultiplayerState(engine.multiplayer.getSnapshot());

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  // Sync Firebase Auth state listener
  useEffect(() => {
    const unsub = initAuth(
      (user) => {
        setDriveUser(user);
        setNeedsDriveAuth(false);
      },
      () => {
        setDriveUser(null);
        setNeedsDriveAuth(true);
      }
    );
    return () => unsub();
  }, []);

  const updateSettings = useCallback((patch: Partial<EngineSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      settingsRef.current = next;
      engineRef.current?.applySettings(next);
      return next;
    });
  }, []);

  const handleSetPhase = useCallback((nextPhase: GamePhase) => {
    setPhase(nextPhase);
    engineRef.current?.setPhase(nextPhase);
    engineRef.current?.applySettings({});
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      soundEngine.setMuted(next);
      return next;
    });
  }, []);

  const openDossier = useCallback(
    (tab: DossierTab) => {
      setDossierTab(tab);
      setDossierOpen(true);
      if (phase === 'playing') {
        handleSetPhase('paused');
      }
    },
    [phase, handleSetPhase]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (phase === 'title' && !dossierOpen && !hudEditorOpen && e.code === 'Enter') {
        e.preventDefault();
        soundEngine.playUiTick();
        handleSetPhase('playing');
        return;
      }

      if (e.code === 'Escape') {
        e.preventDefault();
        if (hudEditorOpen) {
          setHudEditorOpen(false);
          return;
        }
        if (dossierOpen) {
          setDossierOpen(false);
          return;
        }
        if (phase === 'playing') {
          handleSetPhase('paused');
        } else if (phase === 'paused') {
          handleSetPhase('playing');
        }
        return;
      }

      if (e.code === 'KeyH') {
        setDockCollapsed((prev) => !prev);
      } else if (e.code === 'KeyM') {
        handleToggleMute();
      } else if (e.code === 'KeyB') {
        if (dossierOpen) {
          setDossierOpen(false);
        } else {
          openDossier('benchmark');
        }
      } else if (e.code === 'KeyV' && phase === 'playing') {
        if (latestTelemetryRef.current.controlMode === 'character') {
          const nextCharCam: CharacterCameraMode =
            settingsRef.current.characterCameraMode === 'third_person'
              ? 'first_person'
              : 'third_person';
          updateSettings({ characterCameraMode: nextCharCam });
        } else {
          const order: CameraMode[] = ['chase', 'orbit', 'aerial'];
          const idx = order.indexOf(settingsRef.current.cameraMode);
          updateSettings({ cameraMode: order[(idx + 1) % order.length] });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [phase, dossierOpen, hudEditorOpen, handleSetPhase, handleToggleMute, openDossier, updateSettings]);

  // 12-Second Compatibility Benchmark Audit Loop
  useEffect(() => {
    if (!benchmarkRunning) return;
    benchmarkSamplesRef.current = [latestTelemetryRef.current];
    const startMs = performance.now();
    const durationMs = 12000;

    const timer = window.setInterval(() => {
      const elapsed = performance.now() - startMs;
      const pct = Math.min(100, (elapsed / durationMs) * 100);
      setBenchmarkProgressPct(pct);
      benchmarkSamplesRef.current.push(latestTelemetryRef.current);

      if (elapsed >= durationMs) {
        window.clearInterval(timer);
        setBenchmarkRunning(false);
        setBenchmarkProgressPct(100);

        const samples = benchmarkSamplesRef.current;
        const n = samples.length || 1;
        const avgFps = samples.reduce((s, x) => s + x.avgFps, 0) / n;
        const minFps = samples.reduce((m, x) => Math.min(m, x.fps), 999);
        const avgFrameTimeMs = samples.reduce((s, x) => s + x.frameTimeMs, 0) / n;
        const maxSpikeMs = samples.reduce((m, x) => Math.max(m, x.p99SpikeMs), 0);
        const spikeCount = Math.max(0, samples[n - 1].spikeCount - samples[0].spikeCount);
        const peakRamMb = samples.reduce((m, x) => Math.max(m, x.estimatedRamMb), 0);
        const avgDrawCalls = Math.round(samples.reduce((s, x) => s + x.drawCalls, 0) / n);
        const peakThermalC = samples.reduce((m, x) => Math.max(m, x.thermalTempC), 0);

        const cur = settingsRef.current;
        const device =
          ANDROID_DEVICE_TARGETS.find((d) => d.id === cur.deviceTargetId) ??
          ANDROID_DEVICE_TARGETS[1];
        const gate = evaluateReleaseGate(
          avgFps,
          maxSpikeMs,
          spikeCount,
          peakRamMb,
          device,
          cur.fpsCap
        );

        setLatestBenchmark({
          id: `run-${Date.now()}`,
          timestampIso: new Date().toISOString(),
          durationSec: 12,
          profile: cur.profile,
          fpsCap: cur.fpsCap,
          multiplayerLoad: cur.multiplayerLoad,
          apiBackend: cur.apiBackend,
          deviceTargetId: device.id,
          deviceTargetName: device.name,
          avgFps: Number(avgFps.toFixed(1)),
          minFps: Number(minFps.toFixed(1)),
          avgFrameTimeMs: Number(avgFrameTimeMs.toFixed(1)),
          maxSpikeMs: Number(maxSpikeMs.toFixed(1)),
          spikeCount,
          peakRamMb,
          avgDrawCalls,
          peakThermalC: Number(peakThermalC.toFixed(1)),
          ...gate,
        });
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [benchmarkRunning]);

  // Google Drive Actions
  const refreshDriveFiles = useCallback(async () => {
    if (!getAccessToken()) {
      setNeedsDriveAuth(true);
      return;
    }
    setDriveBusy(true);
    setDriveError(null);
    try {
      const files = await listCityReports();
      setDriveFiles(files);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to list Google Drive files.';
      if (msg === 'AUTH_REQUIRED' || msg === 'AUTH_EXPIRED') {
        setNeedsDriveAuth(true);
      } else {
        setDriveError(msg);
      }
    } finally {
      setDriveBusy(false);
    }
  }, []);

  const handleDriveSignIn = async () => {
    setDriveAuthLoading(true);
    setDriveError(null);
    try {
      const { user } = await googleSignIn();
      setDriveUser(user);
      setNeedsDriveAuth(false);
      await refreshDriveFiles();
    } catch (err: unknown) {
      setDriveError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setDriveAuthLoading(false);
    }
  };

  const handleDriveSignOut = async () => {
    await logoutGoogle();
    setDriveUser(null);
    setNeedsDriveAuth(true);
    setDriveFiles([]);
    setLoadedReport(null);
  };

  const buildReportPayload = (title: string): NextCityReportPayload => ({
    schemaVersion: '1.0',
    app: 'NEXT CITY',
    reportTitle: title,
    exportedAtIso: new Date().toISOString(),
    authorEmail: driveUser?.email ?? null,
    unsupportedNotes,
    liveTelemetry: telemetry,
    latestBenchmark,
    checklist,
  });

  const handleDriveSaveNew = async (title: string) => {
    setDriveBusy(true);
    setDriveError(null);
    try {
      const payload = buildReportPayload(title);
      await createCityReport(
        title,
        `NEXT CITY ${GRAPHICS_PROFILES[telemetry.profile].label} compatibility report`,
        payload
      );
      await refreshDriveFiles();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save report to Google Drive.';
      if (msg === 'AUTH_REQUIRED' || msg === 'AUTH_EXPIRED') {
        setNeedsDriveAuth(true);
      } else {
        setDriveError(msg);
      }
    } finally {
      setDriveBusy(false);
    }
  };

  const handleDriveOverwrite = async (file: DriveFileSummary) => {
    setDriveBusy(true);
    setDriveError(null);
    try {
      const payload = buildReportPayload(file.name.replace(/\.json$/i, ''));
      await updateCityReport(file.id, payload);
      await refreshDriveFiles();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update Google Drive file.';
      if (msg === 'AUTH_REQUIRED' || msg === 'AUTH_EXPIRED') {
        setNeedsDriveAuth(true);
      } else {
        setDriveError(msg);
      }
    } finally {
      setDriveBusy(false);
    }
  };

  const handleDriveLoadFile = async (file: DriveFileSummary) => {
    setDriveBusy(true);
    setDriveError(null);
    try {
      const data = await readCityReport(file.id);
      setLoadedReport(data);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to open Google Drive report.';
      if (msg === 'AUTH_REQUIRED' || msg === 'AUTH_EXPIRED') {
        setNeedsDriveAuth(true);
      } else {
        setDriveError(msg);
      }
    } finally {
      setDriveBusy(false);
    }
  };

  const handleDriveDeleteFile = async (file: DriveFileSummary) => {
    setDriveBusy(true);
    setDriveError(null);
    try {
      await deleteCityReport(file.id);
      setLoadedReport((prev) =>
        prev && prev.reportTitle === file.name.replace(/\.json$/i, '') ? null : prev
      );
      await refreshDriveFiles();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete Google Drive file.';
      if (msg === 'AUTH_REQUIRED' || msg === 'AUTH_EXPIRED') {
        setNeedsDriveAuth(true);
      } else {
        setDriveError(msg);
      }
    } finally {
      setDriveBusy(false);
    }
  };

  const handleApplyLoadedReportSettings = (report: NextCityReportPayload) => {
    updateSettings({
      profile: report.liveTelemetry.profile,
      fpsCap: report.liveTelemetry.fpsCap,
      multiplayerLoad: report.liveTelemetry.multiplayerLoad,
      apiBackend: report.liveTelemetry.apiBackend,
      deviceTargetId: report.liveTelemetry.deviceTargetId,
    });
    if (report.checklist?.length) {
      setChecklist(report.checklist);
    }
    if (typeof report.unsupportedNotes === 'string') {
      setUnsupportedNotes(report.unsupportedNotes);
    }
  };

  const profiles: GraphicsProfileId[] = ['compatibility', 'balanced', 'high'];
  const outfits: { id: CharacterOutfitId; label: string }[] = [
    { id: 'grove_classic', label: 'Grove Tank' },
    { id: 'coastal_aloha', label: 'Coastal Aloha' },
    { id: 'street_overshirt', label: 'Street Green' },
  ];

  const activeSpec = WEAPON_SPECS[telemetry.weaponHud.lastSelectedWeapon];

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#090d14]">
      {/* Isolated WebGL Mount Container */}
      <div ref={canvasMountRef} className="fixed inset-0 h-full w-full" />

      {/* TITLE SCREEN OVERLAY */}
      {phase === 'title' && (
        <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-6 sm:p-10">
          <div className="pointer-events-auto max-w-xl rounded-xl border border-slate-700/70 bg-[#0b1019]/92 p-6 shadow-2xl">
            <svg
              viewBox="0 0 360 54"
              className="h-11 w-auto"
              role="img"
              aria-label="NEXT CITY"
            >
              <polygon points="4,46 18,8 30,8 16,46" fill="#38bdf8" />
              <polygon points="24,46 38,8 46,8 32,46" fill="#f59e0b" />
              <text
                x="62"
                y="40"
                fill="#f8fafc"
                fontFamily="Chakra Petch, sans-serif"
                fontWeight="700"
                fontSize="38"
                letterSpacing="4"
              >
                NEXT CITY
              </text>
            </svg>

            <p className="mt-2.5 text-sm leading-relaxed text-slate-300">
              Open-world 3D character, 7-weapon tactical combat &amp; multi-vehicle sandbox with police pursuit, enterable city bays, customizable mobile HUD, and Google Drive reports.
            </p>

            {/* Quick Graphics Profile & Character Style Selector */}
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-xs font-medium text-slate-400">
                  Scalability Profile
                </div>
                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-1">
                  {profiles.map((pid) => {
                    const active = settings.profile === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() =>
                          updateSettings({
                            profile: pid,
                            fpsCap: GRAPHICS_PROFILES[pid].recommendedFps,
                            apiBackend: GRAPHICS_PROFILES[pid].preferredApi,
                          })
                        }
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-sky-500 text-slate-950 font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {GRAPHICS_PROFILES[pid].label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1 text-xs font-medium text-slate-400">
                  Character Outfit
                </div>
                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-1">
                  {outfits.map((o) => {
                    const active = settings.outfit === o.id;
                    return (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => updateSettings({ outfit: o.id })}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-amber-500 text-slate-950 font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {o.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  soundEngine.playUiTick();
                  handleSetPhase('playing');
                }}
                className="flex items-center gap-2 rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>Enter City</span>
              </button>

              <button
                type="button"
                onClick={() => openDossier('benchmark')}
                className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
              >
                <Activity className="h-4 w-4 text-sky-400" />
                <span>Hardware Benchmark</span>
              </button>

              <button
                type="button"
                onClick={() => openDossier('drive')}
                className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
              >
                <HardDrive className="h-4 w-4 text-amber-400" />
                <span>{driveUser && !needsDriveAuth ? 'Drive Reports (Synced)' : 'Google Drive'}</span>
              </button>
            </div>
          </div>

          <div className="pointer-events-none flex justify-center">
            <div className="rounded-lg border border-slate-800 bg-[#0b1019]/90 px-4 py-2 text-center text-xs text-slate-300">
              WASD Move · Mouse Look · Space Jump · Shift Sprint · C Crouch · Z Prone · E Enter/Exit &amp; Bays · 1–7 Weapons · F Melee · Q Medkit · T/Y Time/Weather · N Mission · V Camera
            </div>
          </div>
        </div>
      )}

      {/* PLAYING HUD */}
      {phase !== 'title' && (
        <>
          <div className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-start justify-between gap-4 p-4">
            {/* Top-Left Perimeter Telemetry Cluster + Active Mission Tracker */}
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-700/80 bg-[#0b1019]/92 px-4 py-2.5 shadow-lg">
                <div>
                  <div className="text-[11px] text-slate-400">{telemetry.districtName}</div>
                  <div className="font-display text-sm font-semibold text-white">
                    Beacons{' '}
                    <span className="font-mono-tabular text-sky-400">
                      {telemetry.beaconsCollected} / {telemetry.totalBeacons}
                    </span>
                  </div>
                </div>

                <div className="h-7 w-px bg-slate-800" />

                <div className="flex items-baseline gap-4">
                  <div>
                    <div className="text-[10px] text-slate-400">
                      {telemetry.controlMode === 'vehicle' ? telemetry.activeVehicleName : 'On Foot'}
                    </div>
                    <div className="font-mono-tabular text-sm font-semibold text-white">
                      {telemetry.speedKmh} <span className="text-[11px] text-slate-400">km/h</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">State</div>
                    <div className="font-mono-tabular text-xs font-medium text-sky-300">
                      {telemetry.controlMode === 'vehicle' ? 'driving' : telemetry.characterAnimState}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">FPS / Frame</div>
                    <div className="font-mono-tabular text-sm font-semibold text-white">
                      {telemetry.avgFps.toFixed(0)}{' '}
                      <span className="text-[11px] text-slate-400">
                        ({telemetry.frameTimeMs.toFixed(1)} ms)
                      </span>
                    </div>
                  </div>
                  <div className="hidden sm:block">
                    <div className="text-[10px] text-slate-400">RAM / Traffic</div>
                    <div className="font-mono-tabular text-sm font-semibold text-slate-200">
                      {telemetry.estimatedRamMb} MB · {telemetry.multiplayerLoad}A
                    </div>
                  </div>
                </div>
              </div>

              {/* Active Mission Contract Card */}
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="pointer-events-auto flex max-w-sm items-center justify-between gap-3 rounded-lg border border-slate-700/80 bg-[#0b1019]/92 px-3 py-1.5 text-xs shadow"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Flag
                    className={`h-3.5 w-3.5 shrink-0 ${
                      telemetry.mission.active ? 'text-amber-400' : 'text-slate-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-white">
                      {telemetry.mission.active
                        ? telemetry.mission.title
                        : `Contracts Completed: ${telemetry.mission.completedCount}`}
                    </div>
                    <div className="truncate text-[11px] text-slate-400">
                      {telemetry.mission.active
                        ? `${telemetry.mission.objective} · ${telemetry.mission.distanceM}m (+$${telemetry.mission.rewardCash})`
                        : 'Press N or click Start to accept next contract'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => engineRef.current?.startOrCycleMission()}
                  className="shrink-0 rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/25"
                >
                  {telemetry.mission.active ? 'Cycle' : 'Start (N)'}
                </button>
              </div>
            </div>

            {/* Top-Right Compact Action Buttons */}
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto flex items-center gap-2"
            >
              <button
                type="button"
                onClick={() => openDossier('benchmark')}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0b1019]/92 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
              >
                <Activity className="h-3.5 w-3.5 text-sky-400" />
                <span>Spec &amp; Drive</span>
              </button>

              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={muted ? 'Unmute audio' : 'Mute audio'}
                className="rounded-lg border border-slate-700/80 bg-[#0b1019]/92 p-2 text-slate-300 transition-colors hover:text-white"
              >
                {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>

              <button
                type="button"
                onClick={() => handleSetPhase(phase === 'playing' ? 'paused' : 'playing')}
                aria-label="Pause simulation"
                className="rounded-lg border border-slate-700/80 bg-[#0b1019]/92 p-2 text-slate-300 transition-colors hover:text-white"
              >
                <Pause className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* World Toast Banner (Evac / Mission Rewards / Garage Respray / Pickups) */}
          {phase === 'playing' && telemetry.activeBannerToast && (
            <div className="pointer-events-none fixed left-1/2 top-20 z-20 -translate-x-1/2 rounded-lg border border-amber-400/60 bg-[#0b1019]/95 px-4 py-1.5 text-xs font-semibold text-amber-300 shadow-xl">
              {telemetry.activeBannerToast}
            </div>
          )}

          {/* Top-Right 7-Weapon Arsenal & Ammo HUD (On Foot) */}
          {phase === 'playing' && telemetry.controlMode === 'character' && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto fixed right-4 top-16 z-20 w-72 rounded-xl border border-slate-700/80 bg-[#0b1019]/92 p-3 shadow-xl"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-300">
                  <Crosshair className="h-3.5 w-3.5 text-sky-400" />
                  <span className="truncate">
                    {telemetry.weaponHud.holstered
                      ? 'Holstered (Unarmed)'
                      : activeSpec.name}
                  </span>
                </div>
                <span className="font-mono-tabular text-[10px] text-amber-400 shrink-0">
                  {telemetry.weaponHud.targetsDestroyed} Hits
                </span>
              </div>

              {/* Ammo Counter + Quick Actions */}
              <div className="mt-1.5 flex items-baseline justify-between gap-1">
                <div className="font-mono-tabular text-2xl font-bold leading-none text-white">
                  {telemetry.weaponHud.holstered
                    ? '--'
                    : activeSpec.isMelee
                    ? 'BLADE'
                    : telemetry.weaponHud.magAmmo}
                  {!activeSpec.isMelee && (
                    <span className="ml-1 text-sm font-normal text-slate-400">
                      / {telemetry.weaponHud.reserveAmmo}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {activeSpec.hasScope && !telemetry.weaponHud.holstered && (
                    <button
                      type="button"
                      onClick={() => engineRef.current?.toggleScope()}
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        telemetry.isSniperScoped
                          ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                          : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
                      }`}
                    >
                      Scope
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => engineRef.current?.triggerMelee()}
                    className="flex items-center gap-0.5 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:text-white"
                  >
                    <Swords className="h-2.5 w-2.5" />
                    <span>F</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => engineRef.current?.triggerReload()}
                    className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:text-white"
                  >
                    R
                  </button>
                  <button
                    type="button"
                    onClick={() => engineRef.current?.toggleHolsterWeapon()}
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                      telemetry.weaponHud.holstered
                        ? 'border-amber-500/70 bg-amber-500/20 text-amber-300'
                        : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
                    }`}
                  >
                    {telemetry.weaponHud.holstered ? 'X Draw' : 'X'}
                  </button>
                </div>
              </div>

              {/* Reload Progress Bar */}
              {telemetry.weaponHud.isReloading && (
                <div className="mt-2">
                  <div className="mb-0.5 flex justify-between text-[10px] text-sky-300">
                    <span>Reloading...</span>
                    <span className="font-mono-tabular">
                      {Math.round(telemetry.weaponHud.reloadProgress * 100)}%
                    </span>
                  </div>
                  <div className="h-1 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-sky-400 transition-all duration-75"
                      style={{ width: `${Math.round(telemetry.weaponHud.reloadProgress * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* 7-Weapon Arsenal Selector Grid [1..7] */}
              <div className="mt-2.5 grid grid-cols-4 gap-1">
                {WEAPON_SLOT_ORDER.map((wid) => {
                  const spec = WEAPON_SPECS[wid];
                  const selected =
                    !telemetry.weaponHud.holstered &&
                    telemetry.weaponHud.activeWeapon === wid;
                  return (
                    <button
                      key={wid}
                      type="button"
                      onClick={() => engineRef.current?.equipWeaponSlot(wid)}
                      className={`rounded-md border px-1 py-1 text-center text-[10px] font-medium transition-colors ${
                        selected
                          ? 'border-sky-400 bg-sky-500 font-semibold text-slate-950'
                          : 'border-slate-800 bg-slate-900/90 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {spec.slot}·{spec.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Top-Right Vehicle Status HUD (When Driving) */}
          {phase === 'playing' && telemetry.controlMode === 'vehicle' && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto fixed right-4 top-16 z-20 w-64 rounded-xl border border-slate-700/80 bg-[#0b1019]/92 p-3 shadow-xl"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-white">
                <span className="flex items-center gap-1.5">
                  <Car className="h-3.5 w-3.5 text-sky-400" />
                  <span>{telemetry.activeVehicleName}</span>
                </span>
                <span className="font-mono-tabular text-[11px] text-amber-300">
                  {telemetry.speedKmh} km/h
                </span>
              </div>

              <div className="mt-2 space-y-1.5 text-[11px]">
                <div className="flex items-center gap-2">
                  <Wrench className="h-3 w-3 text-emerald-400" />
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-emerald-400"
                      style={{ width: `${Math.max(0, Math.min(100, telemetry.vehicleHp))}%` }}
                    />
                  </div>
                  <span className="w-8 text-right font-mono-tabular text-slate-200">
                    {Math.round(telemetry.vehicleHp)}%
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Fuel className="h-3 w-3 text-amber-400" />
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-amber-400"
                      style={{ width: `${Math.max(0, Math.min(100, telemetry.vehicleFuel))}%` }}
                    />
                  </div>
                  <span className="w-8 text-right font-mono-tabular text-slate-200">
                    {Math.round(telemetry.vehicleFuel)}%
                  </span>
                </div>
              </div>

              <div className="mt-2.5 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => engineRef.current?.triggerCarHorn()}
                  className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-800"
                >
                  G · Horn / Respray
                </button>
                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleHeadlights()}
                  className={`flex items-center gap-1 rounded border px-2 py-1 text-[10px] font-medium ${
                    telemetry.headlightsOn
                      ? 'border-amber-500/60 bg-amber-500/20 text-amber-300'
                      : 'border-slate-700 bg-slate-900 text-slate-400'
                  }`}
                >
                  <Lightbulb className="h-3 w-3" />
                  <span>L</span>
                </button>
              </div>
            </div>
          )}

          {/* Sniper Scope Vignette + Mil-Dot Crosshair Overlay */}
          {phase === 'playing' && telemetry.isSniperScoped && (
            <div className="pointer-events-none fixed inset-0 z-10 flex items-center justify-center">
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'radial-gradient(circle at center, transparent 22%, rgba(4, 7, 12, 0.96) 36%)',
                }}
              />
              <div className="relative h-[46vmin] w-[46vmin] rounded-full border-2 border-slate-700/90">
                <div className="absolute inset-x-0 top-1/2 h-px bg-emerald-400/70" />
                <div className="absolute inset-y-0 left-1/2 w-px bg-emerald-400/70" />
                <div className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500" />
                <span className="absolute bottom-3 left-1/2 -translate-x-1/2 font-mono-tabular text-[10px] font-semibold text-emerald-300">
                  MK-14 · 8x OPTIC
                </span>
              </div>
            </div>
          )}

          {/* Dynamic Center Crosshair & Headshot/Kill Hit-Marker */}
          {phase === 'playing' &&
            telemetry.controlMode === 'character' &&
            !telemetry.isVehicleTransitioning &&
            !telemetry.isSniperScoped &&
            (!telemetry.weaponHud.holstered || settings.characterCameraMode === 'first_person') && (() => {
              const gapPx = Math.round(
                telemetry.weaponHud.isAiming
                  ? 4 + telemetry.weaponHud.crosshairSpread * 6
                  : 7 + telemetry.weaponHud.crosshairSpread * 14
              );
              const colorClass = telemetry.weaponHud.isAiming ? 'bg-amber-300' : 'bg-white/90';
              return (
                <div className="pointer-events-none fixed left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2">
                  <div className="h-1 w-1 rounded-full bg-white/95 shadow" />

                  {!telemetry.weaponHud.holstered && (
                    <>
                      <div
                        className={`absolute left-1/2 w-[2px] h-2 -translate-x-1/2 ${colorClass}`}
                        style={{ bottom: `${gapPx}px` }}
                      />
                      <div
                        className={`absolute left-1/2 w-[2px] h-2 -translate-x-1/2 ${colorClass}`}
                        style={{ top: `${gapPx}px` }}
                      />
                      <div
                        className={`absolute top-1/2 h-[2px] w-2 -translate-y-1/2 ${colorClass}`}
                        style={{ right: `${gapPx}px` }}
                      />
                      <div
                        className={`absolute top-1/2 h-[2px] w-2 -translate-y-1/2 ${colorClass}`}
                        style={{ left: `${gapPx}px` }}
                      />
                    </>
                  )}

                  {telemetry.weaponHud.hitMarkerActive && (
                    <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
                      {[45, 135, 225, 315].map((deg) => (
                        <div
                          key={deg}
                          className={`absolute h-2.5 w-[2px] origin-bottom ${
                            telemetry.weaponHud.hitMarkerHeadshot
                              ? 'bg-amber-300'
                              : telemetry.weaponHud.hitMarkerKill
                              ? 'bg-rose-500'
                              : 'bg-white'
                          }`}
                          style={{
                            transform: `translate(-50%, -100%) rotate(${deg}deg) translateY(-5px)`,
                          }}
                        />
                      ))}
                      {telemetry.weaponHud.hitMarkerHeadshot && (
                        <span className="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap font-mono-tabular text-[10px] font-bold text-amber-300">
                          HEADSHOT
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

          {/* Contextual Prompts: Vehicle Driver Door & Enterable Service Bays */}
          {phase === 'playing' &&
            (telemetry.isVehicleTransitioning ||
              telemetry.canInteractVehicle ||
              telemetry.nearVehicleButTooFarForDoor ||
              telemetry.controlMode === 'vehicle' ||
              telemetry.nearbyLandmarkPrompt) && (
              <div className="pointer-events-none fixed bottom-24 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-1.5">
                {telemetry.nearbyLandmarkPrompt && (
                  <button
                    type="button"
                    onClick={() => engineRef.current?.triggerTouchInteract()}
                    className="pointer-events-auto flex items-center gap-2 rounded-lg border border-emerald-500/60 bg-[#0b1019]/92 px-3.5 py-1.5 text-xs font-medium text-emerald-200 shadow-lg hover:bg-slate-800"
                  >
                    <Building2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{telemetry.nearbyLandmarkPrompt}</span>
                  </button>
                )}

                {telemetry.isVehicleTransitioning ? (
                  <div className="rounded-lg border border-sky-500/50 bg-[#0b1019]/92 px-3.5 py-1.5 text-xs font-medium text-sky-200 shadow-lg">
                    {telemetry.characterAnimState.includes('enter')
                      ? `Entering ${telemetry.activeVehicleName}...`
                      : `Exiting ${telemetry.activeVehicleName}...`}
                  </div>
                ) : telemetry.canInteractVehicle || telemetry.controlMode === 'vehicle' ? (
                  <button
                    type="button"
                    onClick={() => engineRef.current?.triggerTouchInteract()}
                    className="pointer-events-auto flex items-center gap-2 rounded-lg border border-amber-500/60 bg-[#0b1019]/92 px-3.5 py-1.5 text-xs font-medium text-amber-200 shadow-lg hover:bg-slate-800"
                  >
                    <Car className="h-3.5 w-3.5 text-amber-400" />
                    <span>
                      {telemetry.controlMode === 'vehicle'
                        ? `Press E · Exit ${telemetry.activeVehicleName}`
                        : `Press E · Enter ${telemetry.nearbyVehicleName ?? 'Vehicle'}`}
                    </span>
                  </button>
                ) : telemetry.nearVehicleButTooFarForDoor ? (
                  <div className="flex items-center gap-2 rounded-lg border border-slate-700/80 bg-[#0b1019]/90 px-3.5 py-1.5 text-xs text-slate-300 shadow-lg">
                    <Car className="h-3.5 w-3.5 text-slate-400" />
                    <span>Move to Driver&apos;s Door (Left Side) to Enter</span>
                  </div>
                ) : null}
              </div>
            )}

          {/* GTA-Style Mini-Map Radar & Survival Bars */}
          {phase === 'playing' && (
            <MiniMapRadar
              telemetry={telemetry}
              dockCollapsed={dockCollapsed}
              onUseMedkit={() => engineRef.current?.useMedkit()}
            />
          )}

          {/* Customizable Free Fire-Style Simultaneous Multi-Touch Android Controls */}
          {phase === 'playing' && touchHudEnabled && (
            <MobileTouchControls
              controlMode={telemetry.controlMode}
              canInteractVehicle={telemetry.canInteractVehicle}
              isVehicleTransitioning={telemetry.isVehicleTransitioning}
              isProne={telemetry.isProne}
              isSniperScoped={telemetry.isSniperScoped}
              medkits={telemetry.medkits}
              weaponHud={telemetry.weaponHud}
              hudProfile={hudProfile}
              onJoystickChange={(patch) => engineRef.current?.setVirtualTouch(patch)}
              onLookDelta={(dx, dy) => engineRef.current?.applyLookDelta(dx, dy)}
              onJumpOrBoost={() => engineRef.current?.triggerTouchJumpOrBoost()}
              onToggleCrouch={() => engineRef.current?.toggleTouchCrouch()}
              onToggleProne={() => engineRef.current?.toggleProne()}
              onToggleScope={() => engineRef.current?.toggleScope()}
              onMelee={() => engineRef.current?.triggerMelee()}
              onUseMedkit={() => engineRef.current?.useMedkit()}
              onHorn={() => engineRef.current?.triggerCarHorn()}
              onInteract={() => engineRef.current?.triggerTouchInteract()}
              onCycleWeapon={() => engineRef.current?.cycleWeapon()}
              onToggleHolster={() => engineRef.current?.toggleHolsterWeapon()}
              onToggleAim={() => engineRef.current?.toggleTouchAim()}
              onSetFiring={(firing) => engineRef.current?.setTouchFiring(firing)}
              onReload={() => engineRef.current?.triggerReload()}
              onOpenHudEditor={() => setHudEditorOpen(true)}
            />
          )}

          {/* Collapsible Bottom Scalability, Environment, Mission & Camera Dock */}
          <BottomControlDock
            settings={settings}
            controlMode={telemetry.controlMode}
            timeOfDay={telemetry.timeOfDay}
            weatherMode={telemetry.weatherMode}
            missionActive={telemetry.mission.active}
            touchHudEnabled={touchHudEnabled}
            onToggleTouchHud={() => setTouchHudEnabled((v) => !v)}
            onCycleTimeOfDay={() => engineRef.current?.cycleTimeOfDay()}
            onToggleWeather={() => engineRef.current?.toggleWeather()}
            onStartOrCycleMission={() => engineRef.current?.startOrCycleMission()}
            onOpenHudEditor={() => setHudEditorOpen(true)}
            collapsed={dockCollapsed}
            onToggleCollapse={() => setDockCollapsed((p) => !p)}
            onUpdateSettings={updateSettings}
          />
        </>
      )}

      {/* CUSTOM MOBILE HUD LAYOUT EDITOR MODAL */}
      <HudEditorModal
        open={hudEditorOpen}
        profile={hudProfile}
        onChangeProfile={setHudProfile}
        onClose={() => setHudEditorOpen(false)}
      />

      {/* PAUSE MODAL */}
      {phase === 'paused' && !dossierOpen && !hudEditorOpen && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#060910]/80 p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#0b1019] p-6 shadow-2xl">
            <h2 className="font-display text-xl font-bold text-white">Simulation Paused</h2>
            <p className="mt-1 text-xs text-slate-400">
              {GRAPHICS_PROFILES[settings.profile].label} Profile · {settings.fpsCap} FPS Target ·{' '}
              {telemetry.controlMode === 'vehicle' ? 'Driving' : 'On Foot'}
            </p>

            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => handleSetPhase('playing')}
                className="flex items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Resume City</span>
              </button>

              <button
                type="button"
                onClick={() => openDossier('benchmark')}
                className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800"
              >
                <Activity className="h-3.5 w-3.5 text-sky-400" />
                <span>Benchmark, Multiplayer &amp; Drive</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setHudEditorOpen(true);
                }}
                className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <span>Customize Touch HUD Layout</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  engineRef.current?.resetPlayerPosition();
                  handleSetPhase('playing');
                }}
                className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset Character &amp; Vehicle</span>
              </button>

              <button
                type="button"
                onClick={() => handleSetPhase('title')}
                className="rounded-lg border border-slate-800 bg-transparent px-4 py-2 text-xs font-medium text-slate-400 hover:text-white"
              >
                Return to Title Screen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* HARDWARE BENCHMARK, SPEC, MULTIPLAYER & GOOGLE DRIVE CONSOLE MODAL */}
      <DossierModal
        open={dossierOpen}
        activeTab={dossierTab}
        onChangeTab={(tab) => {
          setDossierTab(tab);
          if (tab === 'drive' && getAccessToken()) {
            refreshDriveFiles();
          }
        }}
        onClose={() => setDossierOpen(false)}
        telemetry={telemetry}
        settings={settings}
        onUpdateSettings={updateSettings}
        benchmarkRunning={benchmarkRunning}
        benchmarkProgressPct={benchmarkProgressPct}
        latestBenchmark={latestBenchmark}
        onStartBenchmark={() => {
          setBenchmarkProgressPct(0);
          setBenchmarkRunning(true);
        }}
        checklist={checklist}
        onToggleChecklist={(id) =>
          setChecklist((prev) =>
            prev.map((item) =>
              item.id === id ? { ...item, completed: !item.completed } : item
            )
          )
        }
        unsupportedNotes={unsupportedNotes}
        onChangeUnsupportedNotes={setUnsupportedNotes}
        driveUser={driveUser}
        needsDriveAuth={needsDriveAuth}
        driveAuthLoading={driveAuthLoading}
        driveBusy={driveBusy}
        driveError={driveError}
        driveFiles={driveFiles}
        loadedReport={loadedReport}
        onDriveSignIn={handleDriveSignIn}
        onDriveSignOut={handleDriveSignOut}
        onDriveRefresh={refreshDriveFiles}
        onDriveSaveNew={handleDriveSaveNew}
        onDriveOverwrite={handleDriveOverwrite}
        onDriveLoadFile={handleDriveLoadFile}
        onDriveDeleteFile={handleDriveDeleteFile}
        onApplyLoadedReportSettings={handleApplyLoadedReportSettings}
        multiplayerState={multiplayerState}
        onConnectMultiplayer={(url) => engineRef.current?.multiplayer.connect(url)}
        onDisconnectMultiplayer={() => engineRef.current?.multiplayer.disconnect()}
        onSendChatMessage={(text) => engineRef.current?.multiplayer.sendChatMessage(text)}
        onSendWorldPing={() =>
          engineRef.current?.multiplayer.sendWorldPing(
            latestTelemetryRef.current.radar.playerX,
            latestTelemetryRef.current.radar.playerZ,
            'Squad Ping'
          )
        }
      />
    </div>
  );
}
