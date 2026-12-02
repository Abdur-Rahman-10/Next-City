import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  AuthoritativePlayerState,
  MultiplayerClient,
  MultiplayerSnapshotEvent,
  RemoteCombatEvent,
} from '../network/multiplayerClient';
import {
  ANDROID_DEVICE_TARGETS,
  GRAPHICS_PROFILES,
  GraphicsApiBackend,
  GraphicsProfileId,
  LiveTelemetrySnapshot,
  MultiplayerLoad,
  ResolutionScaleMode,
  TargetFpsCap,
} from '../spec/androidSpec';
import { soundEngine } from './audio';
import { CharacterOutfitId } from './characterTextures';
import {
  BuildingMaterials,
  createCompositeTower,
  createEnterableServiceBay,
  createPatrolInterceptor,
  createPolicePursuitUnit,
  createStreetSupercar,
  createTelemetryBeacon,
  PatrolVehicleRig,
  PolicePursuitRig,
} from './models';
import {
  CharacterBaseAnimState,
  CharacterRig,
  createPlayableCharacter,
  WeaponUpperAnimState,
} from './playerCharacter';
import { createProceduralTextures } from './textures';
import {
  CombatTargetRig,
  createCombatTargetRig,
  EquippedWeaponId,
  WEAPON_SLOT_ORDER,
  WEAPON_SPECS,
  WeaponHudState,
  WeaponId,
} from './weapons';
import {
  ENVIRONMENT_LIGHTING,
  MISSION_ROTATION,
  MissionDef,
  PickupKind,
  RESPAWN_HOSPITAL_POS,
  SERVICE_LANDMARKS,
  ServiceLandmarkDef,
  TimeOfDayPreset,
  VEHICLE_RESPRAY_COLORS,
  WeatherMode,
} from './worldSystems';

export type GamePhase = 'title' | 'playing' | 'paused';
export type CameraMode = 'chase' | 'orbit' | 'aerial';
export type CharacterCameraMode = 'third_person' | 'first_person';
export type PlayerControlMode = 'character' | 'vehicle';

export interface EngineSettings {
  profile: GraphicsProfileId;
  fpsCap: TargetFpsCap;
  multiplayerLoad: MultiplayerLoad;
  apiBackend: GraphicsApiBackend;
  resolutionScale: ResolutionScaleMode;
  deviceTargetId: string;
  showPartitionGrid: boolean;
  cameraMode: CameraMode;
  characterCameraMode: CharacterCameraMode;
  outfit: CharacterOutfitId;
}

export interface VirtualTouchInput {
  moveX: number; // -1..1
  moveY: number; // -1..1 (+1 forward)
  sprint: boolean;
  crouch: boolean;
}

interface BuildingCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  group: THREE.Group;
  cx: number;
  cz: number;
}

interface BeaconItem {
  group: THREE.Group;
  core: THREE.Mesh;
  ring: THREE.Mesh;
  x: number;
  z: number;
  collected: boolean;
  respawnTimer: number;
}

interface BoostPadItem {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  mesh: THREE.Mesh;
}

interface TrafficAgent {
  axis: 'x' | 'z';
  laneCoord: number;
  pos: number;
  speed: number;
  dir: 1 | -1;
  isDrone: boolean;
  altitude: number;
  hp: number;
  respawnTimer: number;
}

interface SparkParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

interface BulletTracer {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

interface CombatTargetItem {
  rig: CombatTargetRig;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnTimer: number;
  hitFlashTimer: number;
  wobbleVel: number;
}

interface AmmoCrateItem {
  mesh: THREE.Group;
  x: number;
  z: number;
  cooldownTimer: number;
}

interface WeaponAmmoStore {
  mag: number;
  reserve: number;
}

interface DriveableVehicleInstance {
  id: string;
  name: string;
  rig: PatrolVehicleRig;
  pos: THREE.Vector3;
  yaw: number;
  speed: number;
  maxSpeed: number;
  boostSpeed: number;
  accel: number;
  hp: number;
  fuel: number;
  colorIdx: number;
  hitFlashTimer: number;
}

interface PoliceUnitAgent {
  rig: PolicePursuitRig;
  pos: THREE.Vector3;
  yaw: number;
  speed: number;
  active: boolean;
  hp: number;
  attackCooldown: number;
}

interface WorldPickupItem {
  mesh: THREE.Group;
  kind: PickupKind;
  x: number;
  z: number;
  amount: number;
  ttl: number;
}

interface RemotePlayerVisual {
  rig: CharacterRig;
  outfit: CharacterOutfitId;
  targetPos: THREE.Vector3;
  targetYaw: number;
  aimPitch: number;
  baseAnimState: CharacterBaseAnimState;
  weaponUpperAnim: WeaponUpperAnimState;
  weaponId: WeaponId;
  aiming: boolean;
}

// Pre-allocated scratch math helpers (Zero GC in tick)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _muzzlePos = new THREE.Vector3();
const _aimPoint = new THREE.Vector3();
const _shotDir = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

export class NextCityEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private isSoftwareGl: boolean;
  private maxAniso: number;

  private phase: GamePhase = 'title';
  private settings: EngineSettings;
  private onTelemetry: (snapshot: LiveTelemetrySnapshot) => void;
  private onBeaconEvent?: (collected: number, total: number) => void;
  private onMultiplayerEvent?: (snap: MultiplayerSnapshotEvent) => void;

  private frameId = 0;
  private destroyed = false;
  private lastTimeMs = performance.now();
  private elapsedTime = 0;
  private lastCapRenderMs = 0;

  // Input state
  private heldKeys = new Set<string>();
  private justPressedSpace = false;
  private justPressedInteract = false;
  private virtualTouch: VirtualTouchInput = {
    moveX: 0,
    moveY: 0,
    sprint: false,
    crouch: false,
  };
  private isPointerLooking = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Player Mode & Vehicle Enter/Exit State Machine
  private controlMode: PlayerControlMode = 'character';
  private transitionTimer = 0;
  private transitionDuration = 0;
  private transitionType: 'none' | 'entering' | 'exiting' = 'none';
  private exitStartPos = new THREE.Vector3();
  private exitTargetPos = new THREE.Vector3();
  private exitDoorAmount = 0;

  // Character kinematics & animation state
  private characterRig: CharacterRig;
  private charPos = new THREE.Vector3(3.8, 0.16, 22);
  private charVel = new THREE.Vector3(0, 0, 0);
  private charYaw = Math.PI;
  private camYaw = Math.PI;
  private camPitch = 0.2;
  private isGrounded = true;
  private isCrouching = false;
  private isProne = false;
  private landTimer = 0;
  private footstepTimer = 0;
  private currentBaseAnim: CharacterBaseAnimState = 'pistolIdle';
  private currentUpperAnim: WeaponUpperAnimState = 'pistolIdle';

  // Survival, Economy & Wanted Level
  private health = 100;
  private maxHealth = 100;
  private armor = 50;
  private maxArmor = 100;
  private stamina = 100;
  private sprintExhausted = false;
  private medkits = 2;
  private walletCash = 500;
  private wantedStars = 0;
  private crimeHeat = 0;
  private wantedCooldownSec = 0;
  private activeBannerToast: string | null = null;
  private bannerToastTimer = 0;

  // Weapon & Combat State (7 Weapons + Scope + Melee)
  private activeWeapon: WeaponId = 'pistol';
  private lastSelectedWeapon: EquippedWeaponId = 'pistol';
  private holstered = false;
  private ammoInventory: Record<EquippedWeaponId, WeaponAmmoStore> = {
    pistol: { mag: WEAPON_SPECS.pistol.magSize, reserve: 60 },
    revolver: { mag: WEAPON_SPECS.revolver.magSize, reserve: 36 },
    rifle: { mag: WEAPON_SPECS.rifle.magSize, reserve: 150 },
    smg: { mag: WEAPON_SPECS.smg.magSize, reserve: 160 },
    shotgun: { mag: WEAPON_SPECS.shotgun.magSize, reserve: 40 },
    sniper: { mag: WEAPON_SPECS.sniper.magSize, reserve: 25 },
    melee: { mag: 1, reserve: 0 },
  };
  private rmbAiming = false;
  private touchAiming = false;
  private scopeForcedToggle = false;
  private isSniperScoped = false;
  private lmbFiring = false;
  private touchFiring = false;
  private justPressedFire = false;
  private justPressedMelee = false;
  private fireCooldown = 0;
  private reloadTimer = 0;
  private shootAnimTimer = 0;
  private meleeAnimTimer = 0;
  private drawHolsterTimer = 0;
  private recoilAnimTimer = 0;
  private crosshairSpread = 0.25;
  private hitMarkerTimer = 0;
  private hitMarkerKill = false;
  private hitMarkerHeadshot = false;
  private targetsDestroyed = 0;
  private lastThirdPersonDist = 3.85;

  // Vehicles (Patrol Interceptor + Apex GT Supercar)
  private vehicles: DriveableVehicleInstance[] = [];
  private activeVehicleIdx = 0;
  private headlightsOn = true;
  private boostTimer = 0;
  private boostCooldown = 0;
  private hitstopTimer = 0;
  private shakeIntensity = 0;
  private beaconsCollected = 0;

  // Police Pursuit AI, Landmarks, Environment & Missions
  private policeUnits: PoliceUnitAgent[] = [];
  private pickups: WorldPickupItem[] = [];
  private timeOfDay: TimeOfDayPreset = 'night';
  private weatherMode: WeatherMode = 'clear';
  private rainInstanced!: THREE.InstancedMesh;
  private rainDrops: { x: number; y: number; z: number; speed: number }[] = [];
  private facadeMatRef!: THREE.MeshStandardMaterial;
  private roadMats: THREE.MeshStandardMaterial[] = [];
  private missionIndex = 0;
  private activeMission: MissionDef | null = null;
  private missionCompletedCount = 0;
  private missionBeaconMesh!: THREE.Group;

  // Scene objects & disposables
  private envRT: THREE.WebGLRenderTarget | null = null;
  private textures: ReturnType<typeof createProceduralTextures>;
  private keyLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private rimLight!: THREE.DirectionalLight;
  private partitionGridMesh!: THREE.Mesh;

  private colliders: BuildingCollider[] = [];
  private buildingMeshesForRay: THREE.Object3D[] = [];
  private camRaycaster = new THREE.Raycaster();
  private shotRaycaster = new THREE.Raycaster();
  private beacons: BeaconItem[] = [];
  private boostPads: BoostPadItem[] = [];
  private combatTargets: CombatTargetItem[] = [];
  private targetHitMeshes: THREE.Object3D[] = [];
  private ammoCrates: AmmoCrateItem[] = [];
  private tracers: BulletTracer[] = [];
  private tracerGeo!: THREE.CylinderGeometry;
  private tracerMat!: THREE.MeshBasicMaterial;
  private trafficAgents: TrafficAgent[] = [];
  private trafficInstanced!: THREE.InstancedMesh;
  private droneInstanced!: THREE.InstancedMesh;
  private treeCanopyInstanced!: THREE.InstancedMesh;
  private treeTrunkInstanced!: THREE.InstancedMesh;
  private sparkPool: SparkParticle[] = [];
  private sparkInstanced!: THREE.InstancedMesh;

  private trackedGeos: THREE.BufferGeometry[] = [];
  private trackedMats: THREE.Material[] = [];

  // Real Multiplayer Client & Remote Players
  public readonly multiplayer: MultiplayerClient;
  private remoteVisuals = new Map<string, RemotePlayerVisual>();
  private mpSendAccumulator = 0;

  // Rolling performance telemetry
  private frameWindow: number[] = [];
  private spikeCount = 0;
  private totalSamples = 0;
  private telemetryEmitTimer = 0;
  private adaptiveScale = 1.0;
  private adaptiveCooldown = 0;
  private manualOrbitOverride = false;

  constructor(
    container: HTMLElement,
    initialSettings: EngineSettings,
    onTelemetry: (snapshot: LiveTelemetrySnapshot) => void,
    onBeaconEvent?: (collected: number, total: number) => void,
    onMultiplayerEvent?: (snap: MultiplayerSnapshotEvent) => void
  ) {
    this.container = container;
    this.settings = { ...initialSettings };
    this.onTelemetry = onTelemetry;
    this.onBeaconEvent = onBeaconEvent;
    this.onMultiplayerEvent = onMultiplayerEvent;

    this.multiplayer = new MultiplayerClient(
      'Operator-01',
      initialSettings.outfit,
      (snap) => {
        this.syncRemotePlayers(snap.remotePlayers);
        this.onMultiplayerEvent?.(snap);
      },
      (selfAuth) => {
        if (this.controlMode === 'character' && this.transitionType === 'none') {
          const dx = selfAuth.x - this.charPos.x;
          const dz = selfAuth.z - this.charPos.z;
          const distSq = dx * dx + dz * dz;
          if (distSq > 4.0) {
            this.charPos.set(selfAuth.x, selfAuth.y, selfAuth.z);
          } else if (distSq > 0.12) {
            this.charPos.x = THREE.MathUtils.lerp(this.charPos.x, selfAuth.x, 0.25);
            this.charPos.z = THREE.MathUtils.lerp(this.charPos.z, selfAuth.z, 0.25);
          }
        }
      },
      (evt) => {
        this.handleRemoteCombatEvent(evt);
      }
    );

    // 1. Software WebGL detection
    this.isSoftwareGl = (() => {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    // 2. Renderer initialization
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight
    );

    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    // 3. Scene, Camera & Horizon Fog
    this.scene = new THREE.Scene();
    const horizonHex = 0x0e1829;
    this.scene.background = new THREE.Color(horizonHex);
    this.scene.fog = new THREE.FogExp2(horizonHex, 0.0044);

    const aspect =
      (container.clientWidth || window.innerWidth) /
      (container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(58, aspect, 0.14, 520);
    this.camera.position.set(16, 8, 34);

    // 4. Studio Environment Map
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    pmrem.dispose();

    // 5. OrbitControls
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.06;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 150;
    this.controls.enabled = false;
    this.controls.addEventListener('start', () => {
      this.manualOrbitOverride = true;
    });

    // 6. Procedural Textures, City World, Vehicle, Targets & Playable Character
    this.maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createProceduralTextures(this.maxAniso);

    this.setupLighting();
    this.buildWorld();

    // 7a. Patrol Interceptor (Primary Tactical Vehicle)
    const interceptorRig = createPatrolInterceptor(this.textures.contactShadowMap);
    const interceptorPos = new THREE.Vector3(0, 0, 22);
    interceptorRig.group.position.copy(interceptorPos);
    interceptorRig.group.rotation.y = Math.PI;
    this.scene.add(interceptorRig.group);
    this.vehicles.push({
      id: 'patrol_interceptor',
      name: 'Patrol Interceptor',
      rig: interceptorRig,
      pos: interceptorPos,
      yaw: Math.PI,
      speed: 0,
      maxSpeed: 30,
      boostSpeed: 48,
      accel: 28,
      hp: 100,
      fuel: 100,
      colorIdx: 0,
      hitFlashTimer: 0,
    });

    // 7b. Apex GT Supercar (High-speed coastal sports coupe)
    const supercarRig = createStreetSupercar(this.textures.contactShadowMap);
    const supercarPos = new THREE.Vector3(-4.8, 0, 32);
    supercarRig.group.position.copy(supercarPos);
    supercarRig.group.rotation.y = Math.PI;
    this.scene.add(supercarRig.group);
    this.vehicles.push({
      id: 'apex_supercar',
      name: 'Apex GT Supercar',
      rig: supercarRig,
      pos: supercarPos,
      yaw: Math.PI,
      speed: 0,
      maxSpeed: 36,
      boostSpeed: 54,
      accel: 34,
      hp: 100,
      fuel: 100,
      colorIdx: 1,
      hitFlashTimer: 0,
    });

    // 7c. Metro PD Pursuit Pool (3 active units activated dynamically by Wanted Stars)
    for (let i = 0; i < 3; i++) {
      const pRig = createPolicePursuitUnit(this.textures.contactShadowMap);
      pRig.group.visible = false;
      this.scene.add(pRig.group);
      this.policeUnits.push({
        rig: pRig,
        pos: new THREE.Vector3(-46, 0, -46),
        yaw: 0,
        speed: 0,
        active: false,
        hp: 140,
        attackCooldown: 0,
      });
    }

    this.characterRig = createPlayableCharacter(
      this.maxAniso,
      this.textures.contactShadowMap,
      this.settings.outfit
    );
    this.characterRig.root.position.copy(this.charPos);
    this.characterRig.root.rotation.y = this.charYaw;
    this.characterRig.setWeaponState(this.activeWeapon, false, 0, false);
    this.characterRig.transitionTo('pistolIdle', 0.05);
    this.characterRig.transitionUpperTo('pistolIdle', 0.05);
    this.scene.add(this.characterRig.root);

    this.applyEnvironmentPreset();
    this.applySettings(this.settings);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents();
    this.startLoop();
  }

  private setupLighting() {
    this.hemiLight = new THREE.HemisphereLight(0x8be0ff, 0x1e293b, 0.78);
    this.hemiLight.position.set(0, 80, 0);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffddb0, 2.25);
    this.keyLight.position.set(68, 92, 54);
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    const d = 95;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.camera.near = 10;
    this.keyLight.shadow.camera.far = 260;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(0x38bdf8, 0.72);
    this.rimLight.position.set(-70, 38, -65);
    this.scene.add(this.rimLight);
  }

  private buildWorld() {
    // 1. Coastal Harbor Water Plane
    const waterGeo = new THREE.PlaneGeometry(1400, 1400);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x0a1c30,
      roughness: 0.16,
      metalness: 0.72,
    });
    this.trackedGeos.push(waterGeo);
    this.trackedMats.push(waterMat);
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.y = -1.2;
    this.scene.add(water);

    // 2. City Island Concrete Deck
    const deckGeo = new THREE.BoxGeometry(240, 1.4, 240);
    const deckMat = new THREE.MeshStandardMaterial({
      map: this.textures.plazaMap,
      roughness: 0.78,
      metalness: 0.08,
    });
    this.trackedGeos.push(deckGeo);
    this.trackedMats.push(deckMat);
    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.position.y = -0.7;
    deck.receiveShadow = true;
    this.scene.add(deck);

    // 3. Raised Pedestrian Sidewalk Pads
    const sidewalkMat = new THREE.MeshStandardMaterial({
      map: this.textures.plazaMap,
      color: 0x94a3b8,
      roughness: 0.85,
      metalness: 0.05,
    });
    this.trackedMats.push(sidewalkMat);

    const walkPlazaGeo = new THREE.BoxGeometry(28, 0.16, 48);
    this.trackedGeos.push(walkPlazaGeo);
    const centralSidewalk = new THREE.Mesh(walkPlazaGeo, sidewalkMat);
    centralSidewalk.position.set(16, 0.08, 22);
    centralSidewalk.receiveShadow = true;
    this.scene.add(centralSidewalk);

    const blockCenters = [-92, -46, -12, 12, 46, 92];
    const quadWalkGeo = new THREE.BoxGeometry(19, 0.16, 19);
    this.trackedGeos.push(quadWalkGeo);
    blockCenters.forEach((bx) => {
      blockCenters.forEach((bz) => {
        if (Math.abs(bx) <= 14 && Math.abs(bz) <= 28) return;
        const sw = new THREE.Mesh(quadWalkGeo, sidewalkMat);
        sw.position.set(bx, 0.08, bz);
        sw.receiveShadow = true;
        this.scene.add(sw);
      });
    });

    // Harbor Seawall Curb Perimeter
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.68,
      metalness: 0.25,
    });
    this.trackedMats.push(wallMat);
    const wallNSGeo = new THREE.BoxGeometry(244, 1.8, 2.6);
    const wallEWGeo = new THREE.BoxGeometry(2.6, 1.8, 244);
    this.trackedGeos.push(wallNSGeo, wallEWGeo);
    [-120, 120].forEach((coord) => {
      const wNS = new THREE.Mesh(wallNSGeo, wallMat);
      wNS.position.set(0, 0.3, coord);
      wNS.receiveShadow = true;
      this.scene.add(wNS);
      const wEW = new THREE.Mesh(wallEWGeo, wallMat);
      wEW.position.set(coord, 0.3, 0);
      wEW.receiveShadow = true;
      this.scene.add(wEW);
    });

    // 4. Outer Coastal Mountain / Cliff Ridge Ring
    const ridgeGeo = new THREE.ConeGeometry(42, 36, 7);
    const ridgeMat = new THREE.MeshStandardMaterial({
      color: 0x162032,
      roughness: 0.92,
      metalness: 0.04,
      flatShading: true,
    });
    this.trackedGeos.push(ridgeGeo);
    this.trackedMats.push(ridgeMat);
    const ridgeCount = 28;
    const ridgeMesh = new THREE.InstancedMesh(ridgeGeo, ridgeMat, ridgeCount);
    for (let i = 0; i < ridgeCount; i++) {
      const angle = (i / ridgeCount) * Math.PI * 2;
      const radius = 215 + (i % 3) * 28;
      _dummy.position.set(Math.cos(angle) * radius, 8 + (i % 4) * 4, Math.sin(angle) * radius);
      _dummy.rotation.set(0, angle + i, 0);
      _dummy.scale.set(1.1 + (i % 3) * 0.45, 0.8 + (i % 5) * 0.35, 1.2);
      _dummy.updateMatrix();
      ridgeMesh.setMatrixAt(i, _dummy.matrix);
    }
    ridgeMesh.instanceMatrix.needsUpdate = true;
    ridgeMesh.computeBoundingSphere();
    this.scene.add(ridgeMesh);

    // 5. Asphalt Road Grid
    const roadMatNS = new THREE.MeshStandardMaterial({
      map: this.textures.asphaltMap.clone(),
      roughness: 0.72,
      metalness: 0.06,
    });
    roadMatNS.map!.needsUpdate = true;
    roadMatNS.map!.repeat.set(1, 14);
    const roadMatEW = new THREE.MeshStandardMaterial({
      map: this.textures.asphaltMap.clone(),
      roughness: 0.72,
      metalness: 0.06,
    });
    roadMatEW.map!.needsUpdate = true;
    roadMatEW.map!.repeat.set(1, 14);
    this.roadMats.push(roadMatNS, roadMatEW);
    this.trackedMats.push(roadMatNS, roadMatEW);

    const avenueCoords = [-68, -24, 24, 68];
    const roadGeoNS = new THREE.PlaneGeometry(13, 224);
    roadGeoNS.rotateX(-Math.PI / 2);
    const roadGeoEW = new THREE.PlaneGeometry(13, 224);
    roadGeoEW.rotateX(-Math.PI / 2);
    roadGeoEW.rotateY(Math.PI / 2);
    this.trackedGeos.push(roadGeoNS, roadGeoEW);

    avenueCoords.forEach((c) => {
      const rNS = new THREE.Mesh(roadGeoNS, roadMatNS);
      rNS.position.set(c, 0.022, 0);
      rNS.receiveShadow = true;
      this.scene.add(rNS);

      const rEW = new THREE.Mesh(roadGeoEW, roadMatEW);
      rEW.position.set(0, 0.025, c);
      rEW.receiveShadow = true;
      this.scene.add(rEW);
    });

    const spineGeo = new THREE.PlaneGeometry(15, 224);
    spineGeo.rotateX(-Math.PI / 2);
    this.trackedGeos.push(spineGeo);
    const spineNS = new THREE.Mesh(spineGeo, roadMatNS);
    spineNS.position.set(0, 0.028, 0);
    spineNS.receiveShadow = true;
    this.scene.add(spineNS);

    // 6. World Partition Sector Grid Overlay
    const partGeo = new THREE.PlaneGeometry(236, 236);
    partGeo.rotateX(-Math.PI / 2);
    const partMat = new THREE.MeshBasicMaterial({
      map: this.textures.partitionGridMap,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.trackedGeos.push(partGeo);
    this.trackedMats.push(partMat);
    this.partitionGridMesh = new THREE.Mesh(partGeo, partMat);
    this.partitionGridMesh.position.y = 0.045;
    this.partitionGridMesh.visible = this.settings.showPartitionGrid;
    this.scene.add(this.partitionGridMesh);

    // 7. Composite Architectural City Blocks
    const bMats: BuildingMaterials = {
      podiumMat: new THREE.MeshStandardMaterial({
        color: 0x2b3445,
        roughness: 0.82,
        metalness: 0.12,
      }),
      facadeMat: new THREE.MeshStandardMaterial({
        map: this.textures.facadeMap,
        emissiveMap: this.textures.facadeEmissiveMap,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.85,
        roughness: 0.28,
        metalness: 0.65,
      }),
      crownMetalMat: new THREE.MeshStandardMaterial({
        color: 0x64748b,
        roughness: 0.24,
        metalness: 0.88,
      }),
      accentAmberMat: new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 1.4,
        roughness: 0.3,
        metalness: 0.2,
      }),
      accentCyanMat: new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 1.4,
        roughness: 0.3,
        metalness: 0.2,
      }),
    };
    this.facadeMatRef = bMats.facadeMat;
    this.trackedMats.push(
      bMats.podiumMat,
      bMats.facadeMat,
      bMats.crownMetalMat,
      bMats.accentAmberMat,
      bMats.accentCyanMat
    );

    const landmarkCoords = new Set(SERVICE_LANDMARKS.map((l) => `${l.x},${l.z}`));

    blockCenters.forEach((bx, ix) => {
      blockCenters.forEach((bz, iz) => {
        if (Math.abs(bx) <= 14 && Math.abs(bz) <= 28) return;
        if (landmarkCoords.has(`${bx},${bz}`)) return;
        const seed = Math.abs(Math.sin(ix * 13.7 + iz * 29.3));
        const distFromCenter = Math.hypot(bx, bz);
        const w = 12 + seed * 6;
        const d = 12 + ((seed * 17) % 1) * 6;
        const h = distFromCenter < 65 ? 36 + seed * 38 : 18 + seed * 24;
        const accent = (ix + iz) % 2 === 0 ? 'cyan' : 'amber';

        const tower = createCompositeTower(w, d, h, bMats, accent, this.trackedGeos);
        tower.position.set(bx, 0, bz);
        this.scene.add(tower);
        this.buildingMeshesForRay.push(tower);

        const halfW = (w + 2.2) / 2;
        const halfD = (d + 2.2) / 2;
        this.colliders.push({
          minX: bx - halfW,
          maxX: bx + halfW,
          minZ: bz - halfD,
          maxZ: bz + halfD,
          maxY: h + 8,
          group: tower,
          cx: bx,
          cz: bz,
        });
      });
    });

    // 7b. Enterable Service Bay Landmarks (Open front bay facing +Z so player/cars enter freely)
    SERVICE_LANDMARKS.forEach((lm) => {
      const bay = createEnterableServiceBay(lm.kind, this.trackedGeos, this.trackedMats);
      bay.position.set(lm.x, 0.08, lm.z);
      this.scene.add(bay);
      this.buildingMeshesForRay.push(bay);

      // Register thin wall colliders for back & side walls only (front entrance stays completely open)
      this.colliders.push(
        {
          minX: lm.x - 8,
          maxX: lm.x + 8,
          minZ: lm.z - 8.1,
          maxZ: lm.z - 7.1,
          maxY: 6.5,
          group: bay,
          cx: lm.x,
          cz: lm.z - 7.6,
        },
        {
          minX: lm.x - 8.1,
          maxX: lm.x - 7.1,
          minZ: lm.z - 8,
          maxZ: lm.z + 8,
          maxY: 6.5,
          group: bay,
          cx: lm.x - 7.6,
          cz: lm.z,
        },
        {
          minX: lm.x + 7.1,
          maxX: lm.x + 8.1,
          minZ: lm.z - 8,
          maxZ: lm.z + 8,
          maxY: 6.5,
          group: bay,
          cx: lm.x + 7.6,
          cz: lm.z,
        }
      );
    });

    // 8. Instanced Palm-Inspired Coastal Boulevard Trees
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.32, 6.2, 7);
    trunkGeo.translate(0, 3.1, 0);
    const canopyGeo = new THREE.ConeGeometry(2.3, 1.5, 7);
    canopyGeo.translate(0, 6.6, 0);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0x5c4636,
      roughness: 0.9,
      metalness: 0.02,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.75,
      metalness: 0.04,
    });
    this.trackedGeos.push(trunkGeo, canopyGeo);
    this.trackedMats.push(trunkMat, canopyMat);

    const treePositions: [number, number][] = [];
    [-82, -56, -34, -10, 10, 34, 56, 82].forEach((tx) => {
      [-104, -36, 36, 104].forEach((tz) => {
        if (Math.abs(tx) < 10 && Math.abs(tz) < 40) return;
        treePositions.push([tx, tz]);
      });
    });
    const treeCount = treePositions.length;
    this.treeTrunkInstanced = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    this.treeCanopyInstanced = new THREE.InstancedMesh(canopyGeo, canopyMat, treeCount);
    this.treeCanopyInstanced.castShadow = !this.isSoftwareGl;

    treePositions.forEach(([tx, tz], i) => {
      const scaleVar = 0.85 + ((i * 37) % 30) / 100;
      _dummy.position.set(tx, 0, tz);
      _dummy.rotation.set(0, i * 1.1, 0);
      _dummy.scale.set(scaleVar, scaleVar * (0.95 + (i % 3) * 0.08), scaleVar);
      _dummy.updateMatrix();
      this.treeTrunkInstanced.setMatrixAt(i, _dummy.matrix);
      this.treeCanopyInstanced.setMatrixAt(i, _dummy.matrix);
      _color.setHSL(0.36 + (i % 5) * 0.015, 0.42, 0.26 + (i % 4) * 0.04);
      this.treeCanopyInstanced.setColorAt(i, _color);
    });
    this.treeTrunkInstanced.instanceMatrix.needsUpdate = true;
    this.treeCanopyInstanced.instanceMatrix.needsUpdate = true;
    if (this.treeCanopyInstanced.instanceColor) {
      this.treeCanopyInstanced.instanceColor.needsUpdate = true;
    }
    this.treeTrunkInstanced.computeBoundingSphere();
    this.treeCanopyInstanced.computeBoundingSphere();
    this.scene.add(this.treeTrunkInstanced, this.treeCanopyInstanced);

    // 9. Collectible Telemetry Beacons
    const beaconCoords: [number, number][] = [
      [0, -14],
      [0, -56],
      [-24, -46],
      [24, -46],
      [-68, -24],
      [68, -24],
      [-68, 24],
      [68, 24],
      [-24, 68],
      [24, 68],
      [0, 88],
      [0, -96],
    ];
    beaconCoords.forEach(([bx, bz]) => {
      const rig = createTelemetryBeacon(
        this.textures.contactShadowMap,
        this.trackedGeos,
        this.trackedMats
      );
      rig.group.position.set(bx, 0, bz);
      this.scene.add(rig.group);
      this.beacons.push({
        ...rig,
        x: bx,
        z: bz,
        collected: false,
        respawnTimer: 0,
      });
    });

    // 10. Tactical Combat Target Drones (Damageable & Respawning Range Targets)
    const targetCoords: [number, number][] = [
      [11, 14],
      [16, 10],
      [21, 16],
      [13, 30],
      [21, 32],
      [-10, 6],
      [12, -8],
      [-12, -8],
    ];
    targetCoords.forEach(([tx, tz], idx) => {
      const ty = this.getGroundHeightAt(tx, tz);
      const rig = createCombatTargetRig(this.textures.contactShadowMap);
      rig.group.position.set(tx, ty, tz);
      rig.group.rotation.y = Math.atan2(3.8 - tx, 22 - tz);
      this.scene.add(rig.group);
      const item: CombatTargetItem = {
        rig,
        x: tx,
        y: ty,
        z: tz,
        hp: 100,
        maxHp: 100,
        alive: true,
        respawnTimer: 0,
        hitFlashTimer: 0,
        wobbleVel: 0,
      };
      rig.hitMeshes.forEach((m) => {
        m.userData.targetIdx = idx;
        this.targetHitMeshes.push(m);
      });
      this.combatTargets.push(item);
    });

    // 11. Tactical Ammo Supply Crates (Walk nearby to replenish all weapons)
    const crateGeo = new THREE.BoxGeometry(0.85, 0.55, 0.65);
    const crateTrimGeo = new THREE.BoxGeometry(0.9, 0.1, 0.7);
    const crateMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.65,
      metalness: 0.35,
    });
    const crateGlowMat = new THREE.MeshStandardMaterial({
      color: 0x10b981,
      emissive: 0x059669,
      emissiveIntensity: 1.4,
      roughness: 0.25,
      metalness: 0.15,
    });
    this.trackedGeos.push(crateGeo, crateTrimGeo);
    this.trackedMats.push(crateMat, crateGlowMat);

    const crateCoords: [number, number][] = [
      [7.5, 22],
      [18, 22],
      [-10, 22],
      [0, -4],
    ];
    crateCoords.forEach(([cx, cz]) => {
      const cy = this.getGroundHeightAt(cx, cz);
      const grp = new THREE.Group();
      const body = new THREE.Mesh(crateGeo, crateMat);
      body.position.y = 0.275;
      body.castShadow = true;
      const band = new THREE.Mesh(crateTrimGeo, crateGlowMat);
      band.position.y = 0.45;
      grp.add(body, band);
      grp.position.set(cx, cy, cz);
      this.scene.add(grp);
      this.ammoCrates.push({ mesh: grp, x: cx, z: cz, cooldownTimer: 0 });
    });

    // 12. Bullet Tracer Shared Geometry & Material
    this.tracerGeo = new THREE.CylinderGeometry(0.022, 0.022, 1, 6);
    this.tracerGeo.rotateX(Math.PI / 2);
    this.tracerMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.trackedGeos.push(this.tracerGeo);
    this.trackedMats.push(this.tracerMat);

    // 13. Avenue Boost Pads
    const padGeo = new THREE.BoxGeometry(5.5, 0.08, 7.5);
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0284c7,
      emissiveIntensity: 1.5,
      roughness: 0.25,
      metalness: 0.6,
    });
    this.trackedGeos.push(padGeo);
    this.trackedMats.push(padMat);
    const padLocs: [number, number, number, number][] = [
      [0, -34, 0, -1],
      [-24, 0, 0, -1],
      [24, 0, 0, 1],
      [-68, 0, 0, -1],
      [68, 0, 0, 1],
      [0, 48, 0, -1],
    ];
    padLocs.forEach(([px, pz, dx, dz]) => {
      const m = new THREE.Mesh(padGeo, padMat);
      m.position.set(px, 0.05, pz);
      this.scene.add(m);
      this.boostPads.push({ x: px, z: pz, dirX: dx, dirZ: dz, mesh: m });
    });

    // 14. 32 / 64 Benchmark Traffic Load Units
    const roverBodyGeo = new THREE.BoxGeometry(1.7, 0.82, 3.6);
    roverBodyGeo.translate(0, 0.6, 0);
    const roverBodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.32,
      metalness: 0.72,
    });
    const droneGeo = new THREE.OctahedronGeometry(0.9, 0);
    const droneMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0369a1,
      emissiveIntensity: 1.1,
      roughness: 0.25,
      metalness: 0.75,
    });
    this.trackedGeos.push(roverBodyGeo, droneGeo);
    this.trackedMats.push(roverBodyMat, droneMat);

    this.trafficInstanced = new THREE.InstancedMesh(roverBodyGeo, roverBodyMat, 44);
    this.trafficInstanced.frustumCulled = false;
    this.trafficInstanced.castShadow = !this.isSoftwareGl;

    this.droneInstanced = new THREE.InstancedMesh(droneGeo, droneMat, 20);
    this.droneInstanced.frustumCulled = false;

    const lanes = [-68, -24, 24, 68];
    for (let i = 0; i < 64; i++) {
      const isDrone = i >= 44;
      const axis = i % 2 === 0 ? 'z' : 'x';
      const laneIdx = i % lanes.length;
      const dir: 1 | -1 = i % 3 === 0 ? 1 : -1;
      const laneOffset = dir * 2.8;
      this.trafficAgents.push({
        axis,
        laneCoord: lanes[laneIdx] + laneOffset,
        pos: -100 + ((i * 29) % 200),
        speed: isDrone ? 18 + (i % 5) * 3 : 11 + (i % 4) * 2.6,
        dir,
        isDrone,
        altitude: isDrone ? 14 + (i % 6) * 4.5 : 0,
        hp: 100,
        respawnTimer: 0,
      });

      if (!isDrone) {
        _color.setHex(i % 4 === 0 ? 0xf59e0b : i % 2 === 0 ? 0x94a3b8 : 0x38bdf8);
        this.trafficInstanced.setColorAt(i, _color);
      }
    }
    if (this.trafficInstanced.instanceColor) {
      this.trafficInstanced.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.trafficInstanced, this.droneInstanced);

    // 15. Pooled Collision & Hit Spark Particles
    const sparkGeo = new THREE.BoxGeometry(0.16, 0.16, 0.16);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    this.trackedGeos.push(sparkGeo);
    this.trackedMats.push(sparkMat);
    const sparkCount = 64;
    this.sparkInstanced = new THREE.InstancedMesh(sparkGeo, sparkMat, sparkCount);
    this.sparkInstanced.frustumCulled = false;
    for (let i = 0; i < sparkCount; i++) {
      this.sparkPool.push({
        active: false,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.4,
      });
      _dummy.position.set(0, -50, 0);
      _dummy.scale.setScalar(0);
      _dummy.updateMatrix();
      this.sparkInstanced.setMatrixAt(i, _dummy.matrix);
    }
    this.sparkInstanced.instanceMatrix.needsUpdate = true;
    this.scene.add(this.sparkInstanced);

    // 16. Lightweight Instanced Rain Streaks (toggled cleanly by WeatherMode)
    const rainGeo = new THREE.BoxGeometry(0.025, 0.85, 0.025);
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.trackedGeos.push(rainGeo);
    this.trackedMats.push(rainMat);
    const rainCount = 180;
    this.rainInstanced = new THREE.InstancedMesh(rainGeo, rainMat, rainCount);
    this.rainInstanced.frustumCulled = false;
    this.rainInstanced.visible = false;
    for (let i = 0; i < rainCount; i++) {
      this.rainDrops.push({
        x: (Math.random() - 0.5) * 30,
        y: Math.random() * 14,
        z: (Math.random() - 0.5) * 30,
        speed: 19 + Math.random() * 7,
      });
    }
    this.scene.add(this.rainInstanced);

    // 17. Open-World Mission Objective Beacon Marker
    this.missionBeaconMesh = new THREE.Group();
    const beamGeo = new THREE.CylinderGeometry(0.45, 0.45, 22, 12, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mRingGeo = new THREE.TorusGeometry(2.6, 0.14, 8, 28);
    mRingGeo.rotateX(Math.PI / 2);
    const mRingMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    this.trackedGeos.push(beamGeo, mRingGeo);
    this.trackedMats.push(beamMat, mRingMat);
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.y = 11;
    const mRing = new THREE.Mesh(mRingGeo, mRingMat);
    mRing.position.y = 0.2;
    this.missionBeaconMesh.add(beam, mRing);
    this.missionBeaconMesh.visible = false;
    this.scene.add(this.missionBeaconMesh);
  }

  private handleRemoteCombatEvent(evt: RemoteCombatEvent) {
    const vis = this.remoteVisuals.get(evt.playerId);
    if (!vis) return;
    if (evt.type === 'fire' && evt.weaponId && evt.weaponId !== 'unarmed') {
      vis.rig.triggerMuzzleFlash(evt.weaponId === 'shotgun' ? 1.45 : 1.0);
      if (evt.origin && evt.dir) {
        _v1.set(evt.origin[0], evt.origin[1], evt.origin[2]);
        _v2.set(
          evt.origin[0] + evt.dir[0] * 45,
          evt.origin[1] + evt.dir[1] * 45,
          evt.origin[2] + evt.dir[2] * 45
        );
        this.spawnTracer(_v1, _v2);
      }
    }
  }

  private syncRemotePlayers(remoteList: AuthoritativePlayerState[]) {
    const activeIds = new Set(remoteList.map((r) => r.playerId));

    for (const [id, vis] of this.remoteVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.rig.root);
        vis.rig.dispose();
        this.remoteVisuals.delete(id);
      }
    }

    for (const p of remoteList) {
      let vis = this.remoteVisuals.get(p.playerId);
      const nextBase: CharacterBaseAnimState = p.baseAnimState ?? 'idle';
      const nextUpper: WeaponUpperAnimState = p.weaponUpperAnim ?? 'none';
      const nextWeapon: WeaponId = p.weaponId ?? 'unarmed';
      if (!vis) {
        const rig = createPlayableCharacter(
          this.maxAniso,
          this.textures.contactShadowMap,
          p.outfit
        );
        rig.root.position.set(p.x, p.y, p.z);
        rig.root.rotation.y = p.yaw;
        rig.setWeaponState(nextWeapon, Boolean(p.aiming), p.aimPitch ?? 0, false);
        rig.transitionTo(nextBase, 0.1);
        rig.transitionUpperTo(nextUpper, 0.1);
        this.scene.add(rig.root);
        vis = {
          rig,
          outfit: p.outfit,
          targetPos: new THREE.Vector3(p.x, p.y, p.z),
          targetYaw: p.yaw,
          aimPitch: p.aimPitch ?? 0,
          baseAnimState: nextBase,
          weaponUpperAnim: nextUpper,
          weaponId: nextWeapon,
          aiming: Boolean(p.aiming),
        };
        this.remoteVisuals.set(p.playerId, vis);
      } else {
        vis.targetPos.set(p.x, p.y, p.z);
        vis.targetYaw = p.yaw;
        vis.aimPitch = p.aimPitch ?? 0;
        vis.weaponId = nextWeapon;
        vis.aiming = Boolean(p.aiming);
        if (vis.outfit !== p.outfit) {
          vis.outfit = p.outfit;
          vis.rig.setOutfit(p.outfit);
        }
        if (vis.baseAnimState !== nextBase) {
          vis.baseAnimState = nextBase;
          vis.rig.transitionTo(nextBase, 0.16);
        }
        if (vis.weaponUpperAnim !== nextUpper) {
          vis.weaponUpperAnim = nextUpper;
          vis.rig.transitionUpperTo(nextUpper, 0.12);
        }
        vis.rig.setWeaponState(nextWeapon, vis.aiming, vis.aimPitch, false);
        vis.rig.root.visible = !p.inVehicle;
      }
    }
  }

  public setPhase(nextPhase: GamePhase) {
    this.phase = nextPhase;
    if (nextPhase !== 'playing') {
      this.heldKeys.clear();
      this.isPointerLooking = false;
      this.lmbFiring = false;
      this.rmbAiming = false;
      this.touchFiring = false;
      this.touchAiming = false;
      this.virtualTouch.moveX = 0;
      this.virtualTouch.moveY = 0;
      soundEngine.updateEngineHum(0, false);
    }
    this.controls.enabled =
      nextPhase === 'playing' &&
      this.controlMode === 'vehicle' &&
      this.settings.cameraMode === 'orbit';
  }

  public setVirtualTouch(patch: Partial<VirtualTouchInput>) {
    this.virtualTouch = { ...this.virtualTouch, ...patch };
  }

  public triggerTouchJumpOrBoost() {
    this.justPressedSpace = true;
  }

  public triggerTouchInteract() {
    this.justPressedInteract = true;
  }

  public toggleTouchCrouch() {
    if (this.controlMode === 'character' && this.transitionType === 'none') {
      this.isCrouching = !this.isCrouching;
      if (this.isCrouching) this.isProne = false;
    }
  }

  public toggleProne() {
    if (this.controlMode === 'character' && this.transitionType === 'none') {
      this.isProne = !this.isProne;
      if (this.isProne) this.isCrouching = false;
    }
  }

  public useMedkit() {
    if (this.phase !== 'playing' || this.medkits <= 0 || this.health >= this.maxHealth) return;
    this.medkits--;
    this.health = Math.min(this.maxHealth, this.health + 55);
    soundEngine.playPickup();
    this.showBannerToast('Medkit Applied (+55 HP)');
  }

  public toggleScope() {
    if (this.phase !== 'playing' || this.controlMode !== 'character') return;
    if (this.activeWeapon === 'sniper' && !this.holstered) {
      this.scopeForcedToggle = !this.scopeForcedToggle;
      if (this.scopeForcedToggle) {
        this.touchAiming = true;
      } else {
        this.touchAiming = false;
        this.rmbAiming = false;
      }
    }
  }

  public triggerMelee() {
    if (this.phase !== 'playing' || this.controlMode !== 'character') return;
    if (this.transitionType !== 'none') return;
    this.justPressedMelee = true;
  }

  public triggerCarHorn() {
    if (this.phase !== 'playing' || this.controlMode !== 'vehicle') return;
    soundEngine.playCarHorn();
    const v = this.vehicles[this.activeVehicleIdx];
    const lm = this.getNearbyLandmark(v.pos.x, v.pos.z);
    if (lm?.kind === 'garage') {
      this.activateLandmarkService(lm);
    }
  }

  public toggleHeadlights() {
    this.headlightsOn = !this.headlightsOn;
    this.vehicles.forEach((v) => v.rig.setHeadlights?.(this.headlightsOn));
    soundEngine.playUiTick();
    this.showBannerToast(`Vehicle Headlights ${this.headlightsOn ? 'ON' : 'OFF'}`);
  }

  public cycleTimeOfDay() {
    const order: TimeOfDayPreset[] = ['day', 'sunset', 'night'];
    const idx = order.indexOf(this.timeOfDay);
    this.timeOfDay = order[(idx + 1) % order.length];
    this.applyEnvironmentPreset();
    soundEngine.playUiTick();
    this.showBannerToast(`Environment: ${ENVIRONMENT_LIGHTING[this.timeOfDay].label}`);
  }

  public toggleWeather() {
    this.weatherMode = this.weatherMode === 'clear' ? 'rain' : 'clear';
    this.applyEnvironmentPreset();
    soundEngine.playUiTick();
    this.showBannerToast(`Weather: ${this.weatherMode === 'rain' ? 'Coastal Rain' : 'Clear Skies'}`);
  }

  public startOrCycleMission() {
    const m = MISSION_ROTATION[this.missionIndex % MISSION_ROTATION.length];
    this.missionIndex++;
    this.activeMission = m;
    this.missionBeaconMesh.position.set(m.targetX, 0, m.targetZ);
    this.missionBeaconMesh.visible = true;
    soundEngine.playUiTick();
    this.showBannerToast(`Mission Started: ${m.title}`);
  }

  public equipWeaponSlot(weapon: EquippedWeaponId) {
    if (this.phase !== 'playing' || this.controlMode !== 'character') return;
    if (this.transitionType !== 'none') return;
    if (this.activeWeapon === weapon && !this.holstered) return;

    this.lastSelectedWeapon = weapon;
    this.holstered = false;
    this.activeWeapon = weapon;
    this.scopeForcedToggle = false;
    this.reloadTimer = 0;
    this.fireCooldown = 0.28;
    this.drawHolsterTimer = 0.36;
    this.characterRig.transitionUpperTo('drawWeapon', 0.08);
    soundEngine.playWeaponSwitch();
    this.multiplayer.sendCombatEvent('equip', { weaponId: this.activeWeapon });
    this.telemetryEmitTimer = 0.1;
  }

  public cycleWeapon() {
    if (this.holstered || this.activeWeapon === 'unarmed') {
      this.equipWeaponSlot(this.lastSelectedWeapon);
      return;
    }
    const idx = WEAPON_SLOT_ORDER.indexOf(this.lastSelectedWeapon);
    this.equipWeaponSlot(WEAPON_SLOT_ORDER[(idx + 1) % WEAPON_SLOT_ORDER.length]);
  }

  public toggleHolsterWeapon() {
    if (this.phase !== 'playing' || this.controlMode !== 'character') return;
    if (this.transitionType !== 'none') return;

    if (this.holstered || this.activeWeapon === 'unarmed') {
      this.equipWeaponSlot(this.lastSelectedWeapon);
    } else {
      this.holstered = true;
      this.scopeForcedToggle = false;
      this.reloadTimer = 0;
      this.rmbAiming = false;
      this.touchAiming = false;
      this.lmbFiring = false;
      this.touchFiring = false;
      this.drawHolsterTimer = 0.34;
      this.characterRig.transitionUpperTo('holsterWeapon', 0.08);
      soundEngine.playWeaponSwitch();
      this.multiplayer.sendCombatEvent('equip', { weaponId: 'unarmed' });
      this.telemetryEmitTimer = 0.1;
    }
  }

  public triggerReload() {
    if (this.phase !== 'playing' || this.controlMode !== 'character') return;
    if (this.transitionType !== 'none') return;
    if (this.holstered || this.activeWeapon === 'unarmed' || this.activeWeapon === 'melee') return;
    if (this.reloadTimer > 0) return;

    const spec = WEAPON_SPECS[this.activeWeapon];
    const store = this.ammoInventory[this.activeWeapon];
    if (store.mag >= spec.magSize || store.reserve <= 0) return;

    this.reloadTimer = spec.reloadSec;
    this.lmbFiring = false;
    this.touchFiring = false;
    const reloadClip: WeaponUpperAnimState =
      this.activeWeapon === 'pistol' || this.activeWeapon === 'revolver'
        ? 'reloadPistol'
        : this.activeWeapon === 'shotgun'
        ? 'reloadShotgun'
        : 'reloadRifle';
    this.currentUpperAnim = reloadClip;
    this.characterRig.transitionUpperTo(reloadClip, 0.1);
    soundEngine.playReloadStart();
    this.multiplayer.sendCombatEvent('reload', { weaponId: this.activeWeapon });
    this.telemetryEmitTimer = 0.1;
  }

  public setTouchAiming(aiming: boolean) {
    this.touchAiming = aiming;
  }

  public toggleTouchAim() {
    this.touchAiming = !this.touchAiming;
    if (!this.touchAiming) this.scopeForcedToggle = false;
  }

  public setTouchFiring(firing: boolean) {
    if (firing && !this.touchFiring) {
      this.justPressedFire = true;
    }
    this.touchFiring = firing;
  }

  public applyLookDelta(dx: number, dy: number) {
    const sens = this.isSniperScoped ? 0.0014 : this.isAimingActive() ? 0.003 : 0.0046;
    this.camYaw -= dx * sens;
    this.camPitch = THREE.MathUtils.clamp(
      this.camPitch + dy * sens,
      this.settings.characterCameraMode === 'first_person' || this.isSniperScoped ? -1.15 : -0.45,
      this.settings.characterCameraMode === 'first_person' || this.isSniperScoped ? 1.15 : 1.05
    );
  }

  private showBannerToast(msg: string, durationSec = 2.6) {
    this.activeBannerToast = msg;
    this.bannerToastTimer = durationSec;
  }

  private applyEnvironmentPreset() {
    const cfg = ENVIRONMENT_LIGHTING[this.timeOfDay];
    this.scene.background = new THREE.Color(cfg.skyHex);
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.setHex(cfg.skyHex);
      const profMul =
        this.settings.profile === 'compatibility'
          ? 1.45
          : this.settings.profile === 'balanced'
          ? 1.0
          : 0.72;
      const rainBoost = this.weatherMode === 'rain' ? 1.38 : 1.0;
      this.scene.fog.density = cfg.fogBaseDensity * profMul * rainBoost;
    }

    if (this.hemiLight) {
      this.hemiLight.color.setHex(cfg.hemiSkyHex);
      this.hemiLight.groundColor.setHex(cfg.hemiGroundHex);
      this.hemiLight.intensity = this.weatherMode === 'rain' ? cfg.hemiIntensity * 0.78 : cfg.hemiIntensity;
    }
    if (this.keyLight) {
      this.keyLight.color.setHex(cfg.keyHex);
      this.keyLight.intensity = this.weatherMode === 'rain' ? cfg.keyIntensity * 0.62 : cfg.keyIntensity;
      this.keyLight.position.set(cfg.keyPos[0], cfg.keyPos[1], cfg.keyPos[2]);
    }
    if (this.rimLight) {
      this.rimLight.color.setHex(cfg.rimHex);
      this.rimLight.intensity = cfg.rimIntensity;
    }
    if (this.facadeMatRef) {
      this.facadeMatRef.emissiveIntensity = cfg.facadeEmissive;
    }
    const wetRoughness = this.weatherMode === 'rain' ? 0.25 : 0.72;
    this.roadMats.forEach((m) => {
      m.roughness = wetRoughness;
      m.metalness = this.weatherMode === 'rain' ? 0.22 : 0.06;
    });
    if (this.rainInstanced) {
      this.rainInstanced.visible = this.weatherMode === 'rain';
      this.rainInstanced.count = this.settings.profile === 'compatibility' ? 75 : 180;
    }
  }

  public applySettings(next: Partial<EngineSettings>) {
    this.settings = { ...this.settings, ...next };
    const profile = GRAPHICS_PROFILES[this.settings.profile];

    if (this.partitionGridMesh) {
      this.partitionGridMesh.visible = this.settings.showPartitionGrid;
    }

    this.scene.environmentIntensity = profile.envIntensity;
    this.applyEnvironmentPreset();

    const allowShadows = !this.isSoftwareGl && profile.shadowsEnabled;
    this.renderer.shadowMap.enabled = allowShadows;
    this.keyLight.castShadow = allowShadows;
    if (allowShadows && this.keyLight.shadow.mapSize.width !== profile.shadowMapSize) {
      this.keyLight.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
      if (this.keyLight.shadow.map) {
        this.keyLight.shadow.map.dispose();
        this.keyLight.shadow.map = null;
      }
    }

    if (this.characterRig) {
      this.characterRig.setOutfit(this.settings.outfit);
      this.characterRig.setDetailLevel(
        this.settings.profile === 'compatibility' ? 'low' : 'high'
      );
      this.characterRig.setFirstPersonView(
        this.phase === 'playing' &&
          this.controlMode === 'character' &&
          this.transitionType === 'none' &&
          (this.settings.characterCameraMode === 'first_person' || this.isSniperScoped)
      );
      this.characterRig.setScopeView(this.isSniperScoped);
      this.multiplayer.setProfile('Operator-01', this.settings.outfit);
    }

    if (this.settings.resolutionScale !== 'auto') {
      this.adaptiveScale = this.settings.resolutionScale;
    } else {
      this.adaptiveScale = profile.defaultResScale;
    }
    this.updatePixelRatio();

    const targetGround = this.settings.multiplayerLoad === 32 ? 22 : 44;
    const targetDrones = this.settings.multiplayerLoad === 32 ? 10 : 20;
    this.trafficInstanced.count = targetGround;
    this.droneInstanced.count = targetDrones;

    const maxTrees = this.treeCanopyInstanced.instanceMatrix.count;
    const visibleTrees = Math.max(8, Math.round(maxTrees * profile.foliageDensity));
    this.treeCanopyInstanced.count = visibleTrees;
    this.treeTrunkInstanced.count = visibleTrees;

    const isOrbit =
      this.phase === 'playing' &&
      this.controlMode === 'vehicle' &&
      this.settings.cameraMode === 'orbit';
    this.controls.enabled = isOrbit;
    if (!isOrbit) {
      this.manualOrbitOverride = false;
    }
  }

  public resetPlayerPosition() {
    this.controlMode = 'character';
    this.transitionType = 'none';
    this.transitionTimer = 0;
    this.exitDoorAmount = 0;
    if (this.vehicles[0]) {
      this.vehicles[0].pos.set(0, 0, 22);
      this.vehicles[0].yaw = Math.PI;
      this.vehicles[0].speed = 0;
      this.vehicles[0].hp = 100;
      this.vehicles[0].fuel = 100;
      this.vehicles[0].rig.group.position.copy(this.vehicles[0].pos);
      this.vehicles[0].rig.group.rotation.y = this.vehicles[0].yaw;
      this.vehicles[0].rig.setDoorOpenAmount(0);
    }
    if (this.vehicles[1]) {
      this.vehicles[1].pos.set(-4.8, 0, 32);
      this.vehicles[1].yaw = Math.PI;
      this.vehicles[1].speed = 0;
      this.vehicles[1].hp = 100;
      this.vehicles[1].fuel = 100;
      this.vehicles[1].rig.group.position.copy(this.vehicles[1].pos);
      this.vehicles[1].rig.group.rotation.y = this.vehicles[1].yaw;
      this.vehicles[1].rig.setDoorOpenAmount(0);
    }

    this.charPos.set(3.8, 0.16, 22);
    this.charVel.set(0, 0, 0);
    this.charYaw = Math.PI;
    this.camYaw = Math.PI;
    this.camPitch = 0.2;
    this.isGrounded = true;
    this.isCrouching = false;
    this.isProne = false;
    this.health = 100;
    this.armor = 50;
    this.stamina = 100;
    this.clearWantedLevel();
    this.rmbAiming = false;
    this.touchAiming = false;
    this.scopeForcedToggle = false;
    this.isSniperScoped = false;
    this.lmbFiring = false;
    this.touchFiring = false;
    this.reloadTimer = 0;
    this.characterRig.root.visible = true;
    this.characterRig.root.position.copy(this.charPos);
    this.characterRig.root.rotation.y = this.charYaw;
    const baseStance: CharacterBaseAnimState = this.holstered
      ? 'idle'
      : this.activeWeapon === 'pistol' || this.activeWeapon === 'revolver' || this.activeWeapon === 'melee'
      ? 'pistolIdle'
      : 'rifleIdle';
    this.characterRig.transitionTo(baseStance, 0.1);
    this.characterRig.setScopeView(false);
    this.characterRig.setFirstPersonView(
      this.settings.characterCameraMode === 'first_person'
    );
  }

  private updatePixelRatio() {
    if (this.isSoftwareGl) {
      this.renderer.setPixelRatio(0.42);
      return;
    }
    const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
    const effective = Math.max(0.55, Math.min(2, baseDpr * this.adaptiveScale));
    this.renderer.setPixelRatio(effective);
  }

  private bindEvents() {
    const dom = this.renderer.domElement;
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    dom.addEventListener('pointerdown', this.handlePointerDown);
    dom.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
  }

  private handleContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private handleResize = () => {
    if (this.destroyed) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.updatePixelRatio();
  };

  private handlePointerDown = (e: PointerEvent) => {
    if (this.phase !== 'playing') return;
    if (this.controlMode === 'vehicle' && this.settings.cameraMode === 'orbit') return;

    if (
      e.pointerType !== 'touch' &&
      this.controlMode === 'character' &&
      this.transitionType === 'none'
    ) {
      if (e.button === 2) {
        this.rmbAiming = true;
      } else if (e.button === 0) {
        this.lmbFiring = true;
        this.justPressedFire = true;
      }
    }

    this.isPointerLooking = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };

  private handlePointerMove = (e: PointerEvent) => {
    if (this.phase !== 'playing') return;
    if (document.pointerLockElement === this.renderer.domElement) {
      this.applyLookDelta(e.movementX, e.movementY);
      return;
    }
    if (!this.isPointerLooking) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.applyLookDelta(dx, dy);
  };

  private handlePointerUp = (e: PointerEvent) => {
    if (e.button === 2) {
      this.rmbAiming = false;
    } else if (e.button === 0) {
      this.lmbFiring = false;
    }
    if (e.buttons === 0) {
      this.isPointerLooking = false;
    }
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'Space' && !this.heldKeys.has('Space')) {
      this.justPressedSpace = true;
    }
    if (e.code === 'KeyE' && !this.heldKeys.has('KeyE')) {
      this.justPressedInteract = true;
    }
    if (
      e.code === 'KeyC' &&
      !this.heldKeys.has('KeyC') &&
      this.phase === 'playing' &&
      this.controlMode === 'character'
    ) {
      this.isCrouching = !this.isCrouching;
      if (this.isCrouching) this.isProne = false;
    }
    if (
      e.code === 'KeyZ' &&
      !this.heldKeys.has('KeyZ') &&
      this.phase === 'playing' &&
      this.controlMode === 'character'
    ) {
      this.toggleProne();
    }
    if (this.phase === 'playing') {
      if (e.code === 'KeyT' && !this.heldKeys.has('KeyT')) this.cycleTimeOfDay();
      else if (e.code === 'KeyY' && !this.heldKeys.has('KeyY')) this.toggleWeather();
      else if (e.code === 'KeyN' && !this.heldKeys.has('KeyN')) this.startOrCycleMission();
      else if (e.code === 'KeyQ' && !this.heldKeys.has('KeyQ')) this.useMedkit();
      else if (e.code === 'KeyL' && !this.heldKeys.has('KeyL')) this.toggleHeadlights();
      else if (e.code === 'KeyG' && !this.heldKeys.has('KeyG')) this.triggerCarHorn();
    }
    if (this.phase === 'playing' && this.controlMode === 'character') {
      if (e.code === 'Digit1') this.equipWeaponSlot('pistol');
      else if (e.code === 'Digit2') this.equipWeaponSlot('rifle');
      else if (e.code === 'Digit3') this.equipWeaponSlot('shotgun');
      else if (e.code === 'Digit4') this.equipWeaponSlot('revolver');
      else if (e.code === 'Digit5') this.equipWeaponSlot('smg');
      else if (e.code === 'Digit6') this.equipWeaponSlot('sniper');
      else if (e.code === 'Digit7') this.equipWeaponSlot('melee');
      else if (e.code === 'KeyF' && !this.heldKeys.has('KeyF')) this.triggerMelee();
      else if (e.code === 'KeyR' && !this.heldKeys.has('KeyR')) this.triggerReload();
      else if (e.code === 'KeyX' && !this.heldKeys.has('KeyX')) this.toggleHolsterWeapon();
    }
    this.heldKeys.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.heldKeys.delete(e.code);
  };

  private handleWindowBlur = () => {
    this.heldKeys.clear();
    this.isPointerLooking = false;
    this.lmbFiring = false;
    this.rmbAiming = false;
  };

  private getGroundHeightAt(x: number, z: number): number {
    if (x >= 2 && x <= 30 && z >= -2 && z <= 46) return 0.16;
    const blockCenters = [-92, -46, -12, 12, 46, 92];
    for (let i = 0; i < blockCenters.length; i++) {
      for (let j = 0; j < blockCenters.length; j++) {
        const bx = blockCenters[i];
        const bz = blockCenters[j];
        if (Math.abs(bx) <= 14 && Math.abs(bz) <= 28) continue;
        if (Math.abs(x - bx) <= 9.5 && Math.abs(z - bz) <= 9.5) return 0.16;
      }
    }
    return 0;
  }

  private isPositionSafeOnFoot(x: number, z: number, radius = 0.5): boolean {
    if (Math.abs(x) > 116.5 || Math.abs(z) > 116.5) return false;
    for (let i = 0; i < this.colliders.length; i++) {
      const b = this.colliders[i];
      if (
        x + radius > b.minX &&
        x - radius < b.maxX &&
        z + radius > b.minZ &&
        z - radius < b.maxZ
      ) {
        return false;
      }
    }
    return true;
  }

  private getDriverDoorStandWorld(idx: number, out: THREE.Vector3): THREE.Vector3 {
    const v = this.vehicles[idx];
    v.rig.group.updateMatrixWorld();
    return v.rig.driverDoorStandAnchor.getWorldPosition(out);
  }

  private getDriverSeatWorld(idx: number, out: THREE.Vector3): THREE.Vector3 {
    const v = this.vehicles[idx];
    v.rig.group.updateMatrixWorld();
    return v.rig.driverSeatAnchor.getWorldPosition(out);
  }

  private findNearestDriverDoorIdx(): number {
    let bestIdx = -1;
    let bestDistSq = 7.8;
    for (let i = 0; i < this.vehicles.length; i++) {
      this.getDriverDoorStandWorld(i, _v1);
      const dx = this.charPos.x - _v1.x;
      const dz = this.charPos.z - _v1.z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private isNearVehicleShell(): boolean {
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const dx = this.charPos.x - v.pos.x;
      const dz = this.charPos.z - v.pos.z;
      if (dx * dx + dz * dz <= 25) return true;
    }
    return false;
  }

  private getNearbyLandmark(x: number, z: number): ServiceLandmarkDef | null {
    for (let i = 0; i < SERVICE_LANDMARKS.length; i++) {
      const lm = SERVICE_LANDMARKS[i];
      const dx = x - lm.x;
      const dz = z - lm.z;
      if (dx * dx + dz * dz <= 42) return lm; // <= ~6.48m inside bay
    }
    return null;
  }

  private isAimingActive(): boolean {
    return (
      this.controlMode === 'character' &&
      this.transitionType === 'none' &&
      !this.holstered &&
      this.activeWeapon !== 'unarmed' &&
      this.activeWeapon !== 'melee' &&
      this.reloadTimer <= 0 &&
      (this.rmbAiming || this.touchAiming || this.scopeForcedToggle)
    );
  }

  private spawnSparks(x: number, y: number, z: number, count = 16) {
    let spawned = 0;
    for (let i = 0; i < this.sparkPool.length && spawned < count; i++) {
      const p = this.sparkPool[i];
      if (!p.active) {
        p.active = true;
        p.x = x;
        p.y = y + 0.15;
        p.z = z;
        const angle = Math.random() * Math.PI * 2;
        const speed = 5 + Math.random() * 11;
        p.vx = Math.cos(angle) * speed;
        p.vy = 3.5 + Math.random() * 7;
        p.vz = Math.sin(angle) * speed;
        p.life = 0;
        p.maxLife = 0.25 + Math.random() * 0.2;
        spawned++;
      }
    }
  }

  private spawnTracer(start: THREE.Vector3, end: THREE.Vector3) {
    const dist = start.distanceTo(end);
    if (dist < 0.25) return;
    const mesh = new THREE.Mesh(this.tracerGeo, this.tracerMat);
    mesh.position.copy(start).lerp(end, 0.5);
    mesh.lookAt(end);
    mesh.scale.set(1, 1, Math.min(dist, 55));
    this.scene.add(mesh);
    this.tracers.push({ mesh, life: 0, maxLife: 0.065 });
  }

  private startLoop() {
    const tick = () => {
      if (this.destroyed) return;

      const now = performance.now();
      const rawDt = (now - this.lastTimeMs) / 1000;

      if (!this.isSoftwareGl && this.settings.fpsCap === 30) {
        const sinceLastCap = now - this.lastCapRenderMs;
        if (sinceLastCap < 32.0) {
          this.frameId = requestAnimationFrame(tick);
          return;
        }
        this.lastCapRenderMs = now;
      }

      this.lastTimeMs = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
      const measuredMs = Math.max(1, rawDt * 1000);

      this.stepSimulation(dt);
      this.recordTelemetry(measuredMs, dt);
      this.renderer.render(this.scene, this.camera);

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    if (this.isSoftwareGl) {
      this.frameId = window.setTimeout(tick, 16);
    } else {
      this.frameId = requestAnimationFrame(tick);
    }
  }

  private afterDraw(cb: () => void) {
    if (this.destroyed) return;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      this.frameId = window.setTimeout(cb, 24);
      return;
    }
    gl.flush();
    let polls = 0;
    const poll = () => {
      if (this.destroyed) {
        gl.deleteSync(sync);
        return;
      }
      polls++;
      const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED && polls < 4) {
        this.frameId = window.setTimeout(poll, 8);
      } else {
        gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 20);
      }
    };
    this.frameId = window.setTimeout(poll, 8);
  }

  private stepSimulation(dt: number) {
    if (this.hitstopTimer > 0) {
      this.hitstopTimer -= dt;
      return;
    }

    this.elapsedTime += dt;
    const profile = GRAPHICS_PROFILES[this.settings.profile];

    // 1. Update Benchmark Traffic & Aerial Drones
    const groundCount = this.trafficInstanced.count;
    const droneCount = this.droneInstanced.count;
    let gIdx = 0;
    let dIdx = 0;

    for (let i = 0; i < this.trafficAgents.length; i++) {
      const a = this.trafficAgents[i];
      if (a.respawnTimer > 0) {
        a.respawnTimer -= dt;
        if (a.respawnTimer <= 0) {
          a.hp = 100;
        }
      }

      a.pos += a.speed * a.dir * dt;
      if (a.pos > 112) a.pos = -112;
      if (a.pos < -112) a.pos = 112;

      const x = a.axis === 'x' ? a.pos : a.laneCoord;
      const z = a.axis === 'z' ? a.pos : a.laneCoord;
      const aliveScale = a.respawnTimer > 0 ? 0.001 : 1;

      if (!a.isDrone && gIdx < groundCount) {
        _dummy.position.set(x, 0, z);
        _dummy.rotation.set(
          0,
          a.axis === 'z' ? (a.dir > 0 ? 0 : Math.PI) : a.dir > 0 ? Math.PI / 2 : -Math.PI / 2,
          0
        );
        _dummy.scale.setScalar(aliveScale);
        _dummy.updateMatrix();
        this.trafficInstanced.setMatrixAt(gIdx++, _dummy.matrix);
      } else if (a.isDrone && dIdx < droneCount) {
        _dummy.position.set(x, a.altitude + Math.sin(this.elapsedTime * 2 + i) * 0.6, z);
        _dummy.rotation.set(0, this.elapsedTime * 1.4 + i, 0);
        _dummy.scale.setScalar(aliveScale);
        _dummy.updateMatrix();
        this.droneInstanced.setMatrixAt(dIdx++, _dummy.matrix);
      }
    }
    this.trafficInstanced.instanceMatrix.needsUpdate = true;
    this.droneInstanced.instanceMatrix.needsUpdate = true;

    // 2. World Partition Distance Culling for Towers
    const activeV = this.vehicles[this.activeVehicleIdx];
    const focusPos =
      this.phase === 'title'
        ? _v3.set(0, 0, 0)
        : this.controlMode === 'vehicle' && activeV
        ? activeV.pos
        : this.charPos;
    const maxDistSq = profile.maxDrawDistance * profile.maxDrawDistance;
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const dx = c.cx - focusPos.x;
      const dz = c.cz - focusPos.z;
      c.group.visible = dx * dx + dz * dz <= maxDistSq;
    }

    // 2b. Rain Particle Update
    if (this.weatherMode === 'rain' && this.rainInstanced) {
      const rCount = this.rainInstanced.count;
      for (let i = 0; i < rCount; i++) {
        const drop = this.rainDrops[i];
        drop.y -= drop.speed * dt;
        if (drop.y < 0) {
          drop.y = 14 + Math.random() * 4;
          drop.x = (Math.random() - 0.5) * 30;
          drop.z = (Math.random() - 0.5) * 30;
        }
        _dummy.position.set(focusPos.x + drop.x, drop.y, focusPos.z + drop.z);
        _dummy.rotation.set(0, 0, 0.08);
        _dummy.scale.setScalar(1);
        _dummy.updateMatrix();
        this.rainInstanced.setMatrixAt(i, _dummy.matrix);
      }
      this.rainInstanced.instanceMatrix.needsUpdate = true;
    }

    // 3. Spin & Animate Telemetry Beacons, Combat Targets, Ammo Crates, Pickups & Mission Marker
    for (let i = 0; i < this.beacons.length; i++) {
      const b = this.beacons[i];
      if (b.collected) {
        b.respawnTimer -= dt;
        if (b.respawnTimer <= 0) {
          b.collected = false;
          b.core.visible = true;
          b.ring.visible = true;
        }
      } else {
        b.core.rotation.y += dt * 1.8;
        b.core.position.y = 1.65 + Math.sin(this.elapsedTime * 2.6 + i) * 0.18;
        b.ring.rotation.x = Math.sin(this.elapsedTime * 1.5 + i) * 0.5;
        b.ring.rotation.y -= dt * 2.2;
      }
    }

    for (let i = 0; i < this.combatTargets.length; i++) {
      const t = this.combatTargets[i];
      if (!t.alive) {
        t.respawnTimer -= dt;
        if (t.respawnTimer <= 0) {
          t.alive = true;
          t.hp = t.maxHp;
          t.rig.setHpRatio(1);
          t.rig.group.visible = true;
        }
      } else {
        t.rig.coreMesh.rotation.y += dt * 1.6;
        if (t.hitFlashTimer > 0) {
          t.hitFlashTimer -= dt;
          t.rig.setHitFlash(Math.max(0, t.hitFlashTimer / 0.12));
        }
        if (Math.abs(t.wobbleVel) > 0.001 || Math.abs(t.rig.group.rotation.x) > 0.001) {
          t.rig.group.rotation.x = THREE.MathUtils.damp(t.rig.group.rotation.x, 0, 14, dt);
          t.rig.group.rotation.x += t.wobbleVel * dt;
          t.wobbleVel *= Math.exp(-12 * dt);
        }
      }
    }

    for (let i = 0; i < this.ammoCrates.length; i++) {
      const c = this.ammoCrates[i];
      if (c.cooldownTimer > 0) {
        c.cooldownTimer -= dt;
        c.mesh.visible = false;
      } else {
        c.mesh.visible = true;
        c.mesh.rotation.y += dt * 0.8;
      }
    }

    // Spin & expire world pickups
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i];
      p.ttl -= dt;
      p.mesh.rotation.y += dt * 2.4;
      const dx = focusPos.x - p.x;
      const dz = focusPos.z - p.z;
      if (dx * dx + dz * dz < 4.8) {
        this.collectPickup(p);
        this.disposeMeshGroup(p.mesh);
        this.scene.remove(p.mesh);
        this.pickups.splice(i, 1);
      } else if (p.ttl <= 0) {
        this.disposeMeshGroup(p.mesh);
        this.scene.remove(p.mesh);
        this.pickups.splice(i, 1);
      }
    }

    if (this.activeMission && this.missionBeaconMesh.visible) {
      this.missionBeaconMesh.rotation.y += dt * 1.4;
      const dx = focusPos.x - this.activeMission.targetX;
      const dz = focusPos.z - this.activeMission.targetZ;
      if (dx * dx + dz * dz <= 42) {
        this.walletCash += this.activeMission.rewardCash;
        this.missionCompletedCount++;
        const doneTitle = this.activeMission.title;
        const reward = this.activeMission.rewardCash;
        this.activeMission = null;
        this.missionBeaconMesh.visible = false;
        soundEngine.playMissionComplete();
        this.showBannerToast(`${doneTitle} Complete (+$${reward})`, 3.4);
      }
    }

    // 4. Update Bullet Tracers & Banner Toast
    if (this.bannerToastTimer > 0) {
      this.bannerToastTimer -= dt;
      if (this.bannerToastTimer <= 0) this.activeBannerToast = null;
    }

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.life += dt;
      if (tr.life >= tr.maxLife) {
        this.scene.remove(tr.mesh);
        this.tracers.splice(i, 1);
      }
    }

    // 5. Update Active Player (Character, Weapons, Vehicles, Police Pursuit & Transitions)
    if (this.phase === 'playing') {
      this.handleInteractTransitions(dt);
      if (this.transitionType === 'none') {
        if (this.controlMode === 'character') {
          this.stepCharacterPhysics(dt);
          this.stepWeaponSystem(dt);
        } else {
          this.stepVehiclePhysics(dt);
        }
      }
      this.stepPolicePursuit(dt, focusPos);
    } else {
      this.characterRig.update(dt, 0);
      this.vehicles.forEach((v) => {
        v.rig.lidarSpinner.rotation.y += dt * 2.5;
      });
    }

    // 6. Update Remote Real Multiplayer Characters
    for (const vis of this.remoteVisuals.values()) {
      vis.rig.root.position.lerp(vis.targetPos, 1 - Math.exp(-12 * dt));
      const dYaw = Math.atan2(
        Math.sin(vis.targetYaw - vis.rig.root.rotation.y),
        Math.cos(vis.targetYaw - vis.rig.root.rotation.y)
      );
      vis.rig.root.rotation.y += dYaw * (1 - Math.exp(-12 * dt));
      vis.rig.update(dt, 0);
    }

    // 7. Spark Particles Update
    let sparksMoved = false;
    for (let i = 0; i < this.sparkPool.length; i++) {
      const p = this.sparkPool[i];
      if (!p.active) continue;
      sparksMoved = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        _dummy.position.set(0, -50, 0);
        _dummy.scale.setScalar(0);
      } else {
        p.vy -= 22 * dt;
        p.x += p.vx * dt;
        p.y = Math.max(0.1, p.y + p.vy * dt);
        p.z += p.vz * dt;
        const s = 1 - p.life / p.maxLife;
        _dummy.position.set(p.x, p.y, p.z);
        _dummy.rotation.set(p.life * 8, p.life * 6, 0);
        _dummy.scale.setScalar(s);
      }
      _dummy.updateMatrix();
      this.sparkInstanced.setMatrixAt(i, _dummy.matrix);
    }
    if (sparksMoved) {
      this.sparkInstanced.instanceMatrix.needsUpdate = true;
    }

    // 8. Vehicle Hit Flash & Camera Choreography
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v.hitFlashTimer > 0) {
        v.hitFlashTimer -= dt;
        v.rig.hullMaterial.emissive.setHex(0xf59e0b);
        v.rig.hullMaterial.emissiveIntensity = 0.65 * (v.hitFlashTimer / 0.14);
      } else {
        v.rig.hullMaterial.emissive.setHex(0x000000);
        v.rig.hullMaterial.emissiveIntensity = 0;
      }
    }

    this.stepCamera(dt);
  }

  private computeSafeExitPosition(vehicleIdx: number, out: THREE.Vector3): THREE.Vector3 {
    const v = this.vehicles[vehicleIdx];
    v.rig.group.updateMatrixWorld();

    // 1. Prefer driver door side (+X)
    v.rig.driverDoorStandAnchor.getWorldPosition(_v1);
    if (this.isPositionSafeOnFoot(_v1.x, _v1.z, 0.52)) {
      return out.set(_v1.x, this.getGroundHeightAt(_v1.x, _v1.z), _v1.z);
    }

    // 2. Fallback to passenger door side (-X)
    v.rig.passengerDoorStandAnchor.getWorldPosition(_v1);
    if (this.isPositionSafeOnFoot(_v1.x, _v1.z, 0.52)) {
      return out.set(_v1.x, this.getGroundHeightAt(_v1.x, _v1.z), _v1.z);
    }

    // 3. Fallback behind vehicle
    const backX = THREE.MathUtils.clamp(v.pos.x - Math.sin(v.yaw) * 3.1, -115, 115);
    const backZ = THREE.MathUtils.clamp(v.pos.z - Math.cos(v.yaw) * 3.1, -115, 115);
    return out.set(backX, this.getGroundHeightAt(backX, backZ), backZ);
  }

  private activateLandmarkService(lm: ServiceLandmarkDef) {
    if (lm.kind === 'hospital') {
      if (this.walletCash >= 75) this.walletCash -= 75;
      this.health = this.maxHealth;
      this.medkits = Math.min(5, this.medkits + 1);
      soundEngine.playPickup();
      this.showBannerToast('Central Hospital: Full Health + 1 Medkit Restored');
    } else if (lm.kind === 'precinct') {
      if (this.walletCash >= 150) this.walletCash -= 150;
      this.clearWantedLevel();
      soundEngine.playPickup();
      this.showBannerToast('Metro Precinct: Wanted Record Cleared');
    } else if (lm.kind === 'bank') {
      if (this.walletCash >= 120) this.walletCash -= 120;
      this.armor = this.maxArmor;
      WEAPON_SLOT_ORDER.forEach((wid) => {
        if (wid !== 'melee') this.ammoInventory[wid].reserve = WEAPON_SPECS[wid].reserveMax;
      });
      soundEngine.playPickup();
      this.showBannerToast('Civic Armory: Armor + All Ammo Replenished');
    } else if (lm.kind === 'garage') {
      if (this.walletCash >= 100) this.walletCash -= 100;
      const targetV =
        this.controlMode === 'vehicle'
          ? this.vehicles[this.activeVehicleIdx]
          : this.vehicles.reduce((best, cur) =>
              cur.pos.distanceToSquared(this.charPos) < best.pos.distanceToSquared(this.charPos)
                ? cur
                : best
            );
      targetV.hp = 100;
      targetV.fuel = 100;
      targetV.colorIdx = (targetV.colorIdx + 1) % VEHICLE_RESPRAY_COLORS.length;
      targetV.rig.hullMaterial.color.setHex(VEHICLE_RESPRAY_COLORS[targetV.colorIdx]);
      soundEngine.playMissionComplete();
      this.showBannerToast(`${targetV.name}: Repaired, Refueled & Resprayed`);
    }
  }

  private handleInteractTransitions(dt: number) {
    if (this.justPressedInteract) {
      this.justPressedInteract = false;
      if (this.transitionType === 'none') {
        const doorIdx = this.findNearestDriverDoorIdx();
        if (this.controlMode === 'character' && doorIdx >= 0) {
          this.activeVehicleIdx = doorIdx;
          this.transitionType = 'entering';
          this.transitionDuration = 0.85;
          this.transitionTimer = 0.85;
          this.charVel.set(0, 0, 0);
          this.isCrouching = false;
          this.isProne = false;
          this.rmbAiming = false;
          this.touchAiming = false;
          this.scopeForcedToggle = false;
          this.isSniperScoped = false;
          this.lmbFiring = false;
          this.touchFiring = false;
          this.reloadTimer = 0;
          this.characterRig.setScopeView(false);
          this.characterRig.setFirstPersonView(false);
          this.characterRig.setWeaponState('unarmed', false, 0, false);
          this.characterRig.transitionUpperTo('none', 0.08);
          this.currentBaseAnim = 'enterVehicle';
          this.characterRig.transitionTo('enterVehicle', 0.1);
          soundEngine.playVehicleDoor();
          this.multiplayer.sendCombatEvent('vehicle_enter');
        } else if (this.controlMode === 'character') {
          const lm = this.getNearbyLandmark(this.charPos.x, this.charPos.z);
          if (lm) {
            this.activateLandmarkService(lm);
          }
        } else if (this.controlMode === 'vehicle') {
          const v = this.vehicles[this.activeVehicleIdx];
          this.transitionType = 'exiting';
          this.transitionDuration = 0.72;
          this.transitionTimer = 0.72;
          v.speed *= 0.1;
          this.controls.enabled = false;

          this.getDriverSeatWorld(this.activeVehicleIdx, this.exitStartPos);
          this.computeSafeExitPosition(this.activeVehicleIdx, this.exitTargetPos);
          this.charPos.copy(this.exitStartPos);
          this.charYaw = v.yaw;
          this.characterRig.root.visible = true;
          this.characterRig.root.position.copy(this.charPos);
          this.characterRig.root.rotation.y = this.charYaw;
          this.characterRig.setScopeView(false);
          this.characterRig.setFirstPersonView(false);
          this.characterRig.setWeaponState('unarmed', false, 0, false);
          this.currentBaseAnim = 'exitVehicle';
          this.characterRig.transitionTo('exitVehicle', 0.08);
          soundEngine.updateEngineHum(0, false);
          soundEngine.playVehicleDoor();
          this.multiplayer.sendCombatEvent('vehicle_exit');
        }
      }
    }

    const activeV = this.vehicles[this.activeVehicleIdx];
    if (!activeV) return;

    if (this.transitionType === 'entering') {
      this.transitionTimer -= dt;
      const progress = 1 - Math.max(0, this.transitionTimer / this.transitionDuration);

      if (progress < 0.32) this.exitDoorAmount = progress / 0.32;
      else if (progress < 0.78) this.exitDoorAmount = 1;
      else this.exitDoorAmount = 1 - (progress - 0.78) / 0.22;
      activeV.rig.setDoorOpenAmount(this.exitDoorAmount);

      this.getDriverDoorStandWorld(this.activeVehicleIdx, _v1);
      this.getDriverSeatWorld(this.activeVehicleIdx, _v2);

      if (progress < 0.26) {
        const k = progress / 0.26;
        this.charPos.lerp(_v1, Math.min(1, k * 0.4 + 8 * dt));
        const faceDoorYaw = activeV.yaw - Math.PI / 2;
        const dy = Math.atan2(Math.sin(faceDoorYaw - this.charYaw), Math.cos(faceDoorYaw - this.charYaw));
        this.charYaw += dy * (1 - Math.exp(-12 * dt));
      } else {
        const k = Math.min(1, (progress - 0.26) / 0.56);
        this.charPos.lerpVectors(_v1, _v2, k);
        const dy = Math.atan2(Math.sin(activeV.yaw - this.charYaw), Math.cos(activeV.yaw - this.charYaw));
        this.charYaw += dy * (1 - Math.exp(-10 * dt));
        if (progress > 0.8 && this.currentBaseAnim !== 'sitDrive') {
          this.currentBaseAnim = 'sitDrive';
          this.characterRig.transitionTo('sitDrive', 0.14);
        }
      }

      this.characterRig.root.position.copy(this.charPos);
      this.characterRig.root.rotation.y = this.charYaw;
      this.characterRig.update(dt, 0);

      if (this.transitionTimer <= 0) {
        this.transitionType = 'none';
        activeV.rig.setDoorOpenAmount(0);
        this.controlMode = 'vehicle';
        this.currentBaseAnim = 'sitDrive';
        this.characterRig.transitionTo('sitDrive', 0.1);
        this.controls.enabled = this.settings.cameraMode === 'orbit';
      }
    } else if (this.transitionType === 'exiting') {
      this.transitionTimer -= dt;
      const progress = 1 - Math.max(0, this.transitionTimer / this.transitionDuration);

      if (progress < 0.28) this.exitDoorAmount = progress / 0.28;
      else if (progress < 0.72) this.exitDoorAmount = 1;
      else this.exitDoorAmount = 1 - (progress - 0.72) / 0.28;
      activeV.rig.setDoorOpenAmount(this.exitDoorAmount);

      const moveK = THREE.MathUtils.smoothstep(progress, 0.15, 0.85);
      this.charPos.lerpVectors(this.exitStartPos, this.exitTargetPos, moveK);
      this.characterRig.root.position.copy(this.charPos);
      this.characterRig.root.rotation.y = this.charYaw;
      this.characterRig.update(dt, 0);

      if (this.transitionTimer <= 0) {
        this.transitionType = 'none';
        activeV.rig.setDoorOpenAmount(0);
        this.controlMode = 'character';
        this.charPos.copy(this.exitTargetPos);
        this.charVel.set(0, 0, 0);
        this.isGrounded = true;
        this.camYaw = activeV.yaw + Math.PI;
        this.camPitch = 0.2;

        const drawnWeapon = this.holstered ? 'unarmed' : this.lastSelectedWeapon;
        this.activeWeapon = drawnWeapon;
        const isSidearm =
          drawnWeapon === 'pistol' || drawnWeapon === 'revolver' || drawnWeapon === 'melee';
        const standAnim: CharacterBaseAnimState =
          drawnWeapon === 'unarmed' ? 'idle' : isSidearm ? 'pistolIdle' : 'rifleIdle';
        this.currentBaseAnim = standAnim;
        this.characterRig.transitionTo(standAnim, 0.15);
        this.characterRig.transitionUpperTo(
          drawnWeapon === 'unarmed' ? 'none' : isSidearm ? 'pistolIdle' : 'rifleIdle',
          0.15
        );
        this.characterRig.setWeaponState(
          drawnWeapon,
          false,
          0,
          this.settings.characterCameraMode === 'first_person'
        );
        this.characterRig.setScopeView(false);
        this.characterRig.setFirstPersonView(
          this.settings.characterCameraMode === 'first_person'
        );
      }
    }
  }

  private stepWeaponSystem(dt: number) {
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    if (this.shootAnimTimer > 0) this.shootAnimTimer -= dt;
    if (this.meleeAnimTimer > 0) this.meleeAnimTimer -= dt;
    if (this.drawHolsterTimer > 0) this.drawHolsterTimer -= dt;
    if (this.recoilAnimTimer > 0) this.recoilAnimTimer -= dt;
    if (this.hitMarkerTimer > 0) this.hitMarkerTimer -= dt;

    if (this.reloadTimer > 0) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0 && !this.holstered && this.activeWeapon !== 'unarmed' && this.activeWeapon !== 'melee') {
        this.reloadTimer = 0;
        const spec = WEAPON_SPECS[this.activeWeapon];
        const store = this.ammoInventory[this.activeWeapon];
        const needed = Math.min(spec.magSize - store.mag, store.reserve);
        store.mag += needed;
        store.reserve -= needed;
        soundEngine.playReloadComplete();
      }
    }

    if (this.holstered && this.drawHolsterTimer <= 0 && this.activeWeapon !== 'unarmed') {
      this.activeWeapon = 'unarmed';
      this.characterRig.setWeaponState('unarmed', false, 0, false);
      this.characterRig.transitionUpperTo('none', 0.12);
    }

    const aiming = this.isAimingActive();
    const shouldScope =
      aiming && !this.holstered && this.activeWeapon === 'sniper' && this.reloadTimer <= 0;
    if (shouldScope !== this.isSniperScoped) {
      this.isSniperScoped = shouldScope;
      this.characterRig.setScopeView(shouldScope);
      if (!shouldScope) {
        this.characterRig.setFirstPersonView(
          this.settings.characterCameraMode === 'first_person'
        );
      }
    }

    const isFP = this.settings.characterCameraMode === 'first_person' || this.isSniperScoped;

    // Quick Melee Strike (`F`) or firing with Carbon Blade (`7`)
    if (this.justPressedMelee && this.drawHolsterTimer <= 0 && this.fireCooldown <= 0) {
      this.justPressedMelee = false;
      this.executeMeleeAttack();
    }
    this.justPressedMelee = false;

    if (!this.holstered && this.activeWeapon !== 'unarmed' && this.reloadTimer <= 0 && this.drawHolsterTimer <= 0) {
      const spec = WEAPON_SPECS[this.activeWeapon];
      const wantsFire = spec.automatic
        ? this.lmbFiring || this.touchFiring || this.justPressedFire
        : this.justPressedFire;

      if (wantsFire && this.fireCooldown <= 0) {
        if (spec.isMelee) {
          this.executeMeleeAttack();
        } else {
          const store = this.ammoInventory[this.activeWeapon];
          if (store.mag > 0) {
            this.fireActiveWeapon(this.activeWeapon, aiming);
          } else if (store.reserve > 0) {
            this.triggerReload();
          } else {
            soundEngine.playEmptyClick();
            this.fireCooldown = 0.35;
          }
        }
      }
    }
    this.justPressedFire = false;

    const horizSpeed = Math.hypot(this.charVel.x, this.charVel.z);
    const targetSpread = this.isSniperScoped
      ? 0.02
      : aiming
      ? 0.08
      : (this.isProne ? 0.14 : 0.25) + Math.min(0.65, horizSpeed * 0.08);
    this.crosshairSpread = THREE.MathUtils.damp(this.crosshairSpread, targetSpread, 12, dt);

    let desiredUpper: WeaponUpperAnimState = 'none';
    if (this.drawHolsterTimer > 0) {
      desiredUpper = this.holstered ? 'holsterWeapon' : 'drawWeapon';
    } else if (this.meleeAnimTimer > 0) {
      desiredUpper = 'meleeSlash';
    } else if (!this.holstered && this.activeWeapon !== 'unarmed') {
      if (this.reloadTimer > 0) {
        desiredUpper =
          this.activeWeapon === 'pistol' || this.activeWeapon === 'revolver'
            ? 'reloadPistol'
            : this.activeWeapon === 'shotgun'
            ? 'reloadShotgun'
            : 'reloadRifle';
      } else if (this.shootAnimTimer > 0) {
        desiredUpper =
          this.activeWeapon === 'pistol' || this.activeWeapon === 'revolver'
            ? 'pistolShoot'
            : this.activeWeapon === 'shotgun' || this.activeWeapon === 'sniper'
            ? 'shotgunShoot'
            : 'rifleShoot';
      } else if (this.recoilAnimTimer > 0) {
        desiredUpper = 'recoil';
      } else if (aiming) {
        desiredUpper =
          this.activeWeapon === 'sniper'
            ? 'aimSniper'
            : this.activeWeapon === 'pistol' || this.activeWeapon === 'revolver'
            ? 'aimPistol'
            : 'aimRifle';
      } else {
        desiredUpper =
          this.activeWeapon === 'pistol' || this.activeWeapon === 'revolver' || this.activeWeapon === 'melee'
            ? 'pistolIdle'
            : 'rifleIdle';
      }
    }

    if (desiredUpper !== this.currentUpperAnim) {
      this.currentUpperAnim = desiredUpper;
      this.characterRig.transitionUpperTo(desiredUpper, 0.1);
    }

    const effectiveWeapon: WeaponId =
      this.holstered && this.drawHolsterTimer <= 0 ? 'unarmed' : this.activeWeapon;
    this.characterRig.setWeaponState(effectiveWeapon, aiming, this.camPitch, isFP);
  }

  private executeMeleeAttack() {
    const spec = WEAPON_SPECS.melee;
    this.fireCooldown = spec.fireIntervalSec;
    this.meleeAnimTimer = 0.36;
    this.currentUpperAnim = 'meleeSlash';
    this.characterRig.transitionUpperTo('meleeSlash', 0.04);
    soundEngine.playMeleeSwing();

    const fwdX = -Math.sin(this.camYaw);
    const fwdZ = -Math.cos(this.camYaw);
    let anyHit = false;
    let anyKill = false;

    for (let i = 0; i < this.combatTargets.length; i++) {
      const t = this.combatTargets[i];
      if (!t.alive) continue;
      const dx = t.x - this.charPos.x;
      const dz = t.z - this.charPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= spec.range + 0.6 && (dx * fwdX + dz * fwdZ) / Math.max(0.1, dist) > 0.25) {
        t.hp -= spec.damage;
        t.hitFlashTimer = 0.14;
        t.wobbleVel = -4.5;
        t.rig.setHpRatio(t.hp / t.maxHp);
        anyHit = true;
        this.spawnSparks(t.x, t.y + 1.2, t.z, 10);
        if (t.hp <= 0) {
          t.alive = false;
          t.respawnTimer = 10;
          t.rig.group.visible = false;
          anyKill = true;
          this.targetsDestroyed++;
          this.walletCash += 60;
          this.spawnPickupDrop(t.x, t.z);
        }
      }
    }

    if (anyHit) {
      this.hitMarkerTimer = 0.18;
      this.hitMarkerKill = anyKill;
      this.hitMarkerHeadshot = false;
      soundEngine.playHitImpact(anyKill);
    }
  }

  private fireActiveWeapon(weapon: EquippedWeaponId, aiming: boolean) {
    if (weapon === 'melee') return;
    const spec = WEAPON_SPECS[weapon];
    const store = this.ammoInventory[weapon];
    store.mag = Math.max(0, store.mag - 1);
    this.fireCooldown = spec.fireIntervalSec;
    this.shootAnimTimer = weapon === 'shotgun' || weapon === 'sniper' ? 0.48 : weapon === 'pistol' || weapon === 'revolver' ? 0.2 : 0.12;
    this.recoilAnimTimer = this.shootAnimTimer + 0.1;
    this.crosshairSpread = Math.min(1.4, this.crosshairSpread + spec.recoilPitch * 12);

    const shootState: WeaponUpperAnimState =
      weapon === 'pistol' || weapon === 'revolver'
        ? 'pistolShoot'
        : weapon === 'shotgun' || weapon === 'sniper'
        ? 'shotgunShoot'
        : 'rifleShoot';
    this.currentUpperAnim = shootState;
    this.characterRig.transitionUpperTo(shootState, 0.04);
    this.characterRig.addRecoilKick(spec.weaponKick);
    this.characterRig.triggerMuzzleFlash(
      weapon === 'shotgun' || weapon === 'sniper' ? 1.55 : weapon === 'rifle' || weapon === 'revolver' ? 1.15 : 0.85
    );
    soundEngine.playGunshot(weapon);

    // Minor public gunfire crime heat
    this.addCrimeHeat(0.18);

    this.camPitch = THREE.MathUtils.clamp(
      this.camPitch - spec.recoilPitch * (aiming ? 0.72 : 1.0),
      -1.15,
      1.05
    );
    this.camYaw += (Math.random() - 0.5) * spec.recoilYaw * (aiming ? 0.6 : 1.0);

    this.camera.getWorldPosition(_rayOrigin);
    this.camera.getWorldDirection(_rayDir);
    this.shotRaycaster.set(_rayOrigin, _rayDir);
    this.shotRaycaster.near = 0.6;
    this.shotRaycaster.far = spec.range;

    const worldPickList = [...this.targetHitMeshes, ...this.buildingMeshesForRay];
    const camHits = this.shotRaycaster.intersectObjects(worldPickList, true);
    if (camHits.length > 0 && camHits[0].distance > 1.8) {
      _aimPoint.copy(camHits[0].point);
    } else {
      _aimPoint.copy(_rayOrigin).addScaledVector(_rayDir, spec.range);
    }

    this.characterRig.getWeaponMuzzleWorldPosition(weapon, _muzzlePos);

    const spreadRad = aiming ? spec.aimSpread : spec.hipSpread;
    let anyHit = false;
    let anyKill = false;
    let anyHeadshot = false;

    const vehicleGroups = this.vehicles.map((v) => v.rig.group);
    const policeGroups = this.policeUnits.filter((u) => u.active).map((u) => u.rig.group);

    for (let p = 0; p < spec.pellets; p++) {
      _shotDir.subVectors(_aimPoint, _muzzlePos).normalize();
      if (spreadRad > 0) {
        _shotDir.x += (Math.random() - 0.5) * spreadRad * 2;
        _shotDir.y += (Math.random() - 0.5) * spreadRad * 2;
        _shotDir.z += (Math.random() - 0.5) * spreadRad * 2;
        _shotDir.normalize();
      }

      this.shotRaycaster.set(_muzzlePos, _shotDir);
      this.shotRaycaster.near = 0.05;
      this.shotRaycaster.far = spec.range;

      const hitObjects: THREE.Object3D[] = [
        ...this.targetHitMeshes,
        ...this.buildingMeshesForRay,
        ...vehicleGroups,
        ...policeGroups,
      ];
      const hits = this.shotRaycaster.intersectObjects(hitObjects, true);

      let bestDist = spec.range;
      let hitTargetIdx = -1;
      let hitIsHeadshot = false;
      let hitVehicleIdx = -1;
      let hitPoliceIdx = -1;
      const hitPos = _v2.copy(_muzzlePos).addScaledVector(_shotDir, spec.range);

      if (hits.length > 0) {
        const first = hits[0];
        bestDist = first.distance;
        hitPos.copy(first.point);
        if (typeof first.object.userData?.targetIdx === 'number') {
          hitTargetIdx = first.object.userData.targetIdx;
          hitIsHeadshot = first.object.userData?.isHeadshot === true;
        } else {
          let cur: THREE.Object3D | null = first.object;
          while (cur) {
            const vIdx = this.vehicles.findIndex((vv) => vv.rig.group === cur);
            if (vIdx >= 0) {
              hitVehicleIdx = vIdx;
              break;
            }
            const pIdx = this.policeUnits.findIndex((uu) => uu.active && uu.rig.group === cur);
            if (pIdx >= 0) {
              hitPoliceIdx = pIdx;
              break;
            }
            cur = cur.parent;
          }
        }
      }

      if (_shotDir.y < -0.001) {
        const tGround = (0.08 - _muzzlePos.y) / _shotDir.y;
        if (tGround > 0.1 && tGround < bestDist) {
          bestDist = tGround;
          hitPos.copy(_muzzlePos).addScaledVector(_shotDir, tGround);
          hitTargetIdx = -1;
          hitVehicleIdx = -1;
          hitPoliceIdx = -1;
        }
      }

      // Dynamic Traffic Agents
      for (let i = 0; i < this.trafficAgents.length; i++) {
        const a = this.trafficAgents[i];
        if (a.respawnTimer > 0) continue;
        if (!a.isDrone && i >= this.trafficInstanced.count) continue;
        if (a.isDrone && i - 44 >= this.droneInstanced.count) continue;

        const ax = a.axis === 'x' ? a.pos : a.laneCoord;
        const az = a.axis === 'z' ? a.pos : a.laneCoord;
        const ay = a.isDrone ? a.altitude + Math.sin(this.elapsedTime * 2 + i) * 0.6 : 0.7;

        _v3.set(ax - _muzzlePos.x, ay - _muzzlePos.y, az - _muzzlePos.z);
        const proj = _v3.dot(_shotDir);
        if (proj > 0.5 && proj < bestDist) {
          const perpSq = _v3.lengthSq() - proj * proj;
          const hitRadiusSq = a.isDrone ? 1.4 : 2.2;
          if (perpSq <= hitRadiusSq) {
            bestDist = proj;
            hitPos.copy(_muzzlePos).addScaledVector(_shotDir, proj);
            hitTargetIdx = -1;
            hitVehicleIdx = -1;
            hitPoliceIdx = -1;
            a.hp -= spec.damage;
            anyHit = true;
            this.spawnSparks(hitPos.x, hitPos.y, hitPos.z, 8);
            if (a.hp <= 0) {
              a.respawnTimer = 6.0;
              anyKill = true;
              this.targetsDestroyed++;
              this.walletCash += 75;
              this.addCrimeHeat(1.0);
              this.spawnSparks(ax, ay, az, 20);
              this.spawnPickupDrop(ax, az);
            }
          }
        }
      }

      if (hitTargetIdx >= 0) {
        const target = this.combatTargets[hitTargetIdx];
        if (target && target.alive) {
          const dmg = hitIsHeadshot ? Math.round(spec.damage * spec.headshotMult) : spec.damage;
          if (hitIsHeadshot) anyHeadshot = true;
          target.hp -= dmg;
          target.hitFlashTimer = 0.14;
          target.wobbleVel = hitIsHeadshot ? -5.2 : -3.8;
          target.rig.setHpRatio(target.hp / target.maxHp);
          anyHit = true;
          this.spawnSparks(hitPos.x, hitPos.y, hitPos.z, hitIsHeadshot ? 14 : 8);
          if (target.hp <= 0) {
            target.alive = false;
            target.respawnTimer = 10.0;
            target.rig.group.visible = false;
            anyKill = true;
            this.targetsDestroyed++;
            this.walletCash += hitIsHeadshot ? 115 : 70;
            this.spawnSparks(target.x, target.y + 1.3, target.z, 24);
            this.spawnPickupDrop(target.x, target.z);
          }
        }
      } else if (hitPoliceIdx >= 0) {
        const pu = this.policeUnits[hitPoliceIdx];
        pu.hp -= spec.damage;
        anyHit = true;
        this.addCrimeHeat(1.3);
        this.spawnSparks(hitPos.x, hitPos.y, hitPos.z, 10);
        if (pu.hp <= 0) {
          pu.active = false;
          pu.rig.group.visible = false;
          anyKill = true;
          this.targetsDestroyed++;
          this.walletCash += 150;
          this.spawnSparks(pu.pos.x, 1.0, pu.pos.z, 24);
        }
      } else if (hitVehicleIdx >= 0) {
        const v = this.vehicles[hitVehicleIdx];
        v.hitFlashTimer = 0.1;
        v.hp = Math.max(15, v.hp - spec.damage * 0.22);
        this.spawnSparks(hitPos.x, hitPos.y, hitPos.z, 7);
      } else if (bestDist < spec.range) {
        this.spawnSparks(hitPos.x, hitPos.y, hitPos.z, 5);
      }

      if (p === 0 || p % 2 === 0) {
        this.spawnTracer(_muzzlePos, hitPos);
      }
    }

    if (anyHit) {
      this.hitMarkerTimer = 0.18;
      this.hitMarkerKill = anyKill;
      this.hitMarkerHeadshot = anyHeadshot;
      soundEngine.playHitImpact(anyKill || anyHeadshot);
    }

    this.multiplayer.sendCombatEvent('fire', {
      weaponId: weapon,
      origin: [_muzzlePos.x, _muzzlePos.y, _muzzlePos.z],
      dir: [_shotDir.x, _shotDir.y, _shotDir.z],
    });
  }

  private addCrimeHeat(amount: number) {
    this.crimeHeat = Math.min(5.0, this.crimeHeat + amount);
    const nextStars = Math.min(5, Math.floor(this.crimeHeat));
    if (nextStars > this.wantedStars) {
      this.wantedStars = nextStars;
      this.wantedCooldownSec = 16 + nextStars * 4;
      soundEngine.playPoliceBlip();
      this.showBannerToast(`Wanted Level ${'★'.repeat(nextStars)}`);
    } else if (this.wantedStars > 0) {
      this.wantedCooldownSec = Math.max(this.wantedCooldownSec, 12 + this.wantedStars * 3);
    }
  }

  private clearWantedLevel() {
    this.wantedStars = 0;
    this.crimeHeat = 0;
    this.wantedCooldownSec = 0;
    this.policeUnits.forEach((u) => {
      u.active = false;
      u.rig.group.visible = false;
    });
  }

  private spawnPickupDrop(x: number, z: number) {
    if (this.pickups.length > 14) return;
    const roll = Math.random();
    const kind: PickupKind = roll < 0.45 ? 'cash' : roll < 0.72 ? 'medkit' : roll < 0.9 ? 'armor' : 'ammo';
    const color =
      kind === 'cash' ? 0x10b981 : kind === 'medkit' ? 0xef4444 : kind === 'armor' ? 0x3b82f6 : 0xf59e0b;
    const grp = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 1.3,
      roughness: 0.25,
    });
    const geo = new THREE.OctahedronGeometry(0.42, 0);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 0.65;
    grp.add(mesh);
    grp.position.set(x, this.getGroundHeightAt(x, z), z);
    this.scene.add(grp);
    this.pickups.push({
      mesh: grp,
      kind,
      x,
      z,
      amount: kind === 'cash' ? 140 : 1,
      ttl: 35,
    });
  }

  private disposeMeshGroup(grp: THREE.Group) {
    grp.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        if (Array.isArray(m.material)) m.material.forEach((mm) => mm.dispose());
        else m.material?.dispose();
      }
    });
  }

  private collectPickup(p: WorldPickupItem) {
    soundEngine.playPickup();
    if (p.kind === 'cash') {
      this.walletCash += p.amount;
      this.showBannerToast(`+$${p.amount} Cash Collected`, 1.8);
    } else if (p.kind === 'medkit') {
      this.medkits = Math.min(5, this.medkits + 1);
      this.showBannerToast('+1 Medkit Collected', 1.8);
    } else if (p.kind === 'armor') {
      this.armor = Math.min(this.maxArmor, this.armor + 45);
      this.showBannerToast('+45 Tactical Armor', 1.8);
    } else {
      WEAPON_SLOT_ORDER.forEach((wid) => {
        if (wid !== 'melee') this.ammoInventory[wid].reserve = Math.min(WEAPON_SPECS[wid].reserveMax, this.ammoInventory[wid].reserve + 18);
      });
      this.showBannerToast('Ammo Cache Collected', 1.8);
    }
  }

  private applyPlayerDamage(amount: number) {
    if (this.phase !== 'playing') return;
    let rem = amount;
    if (this.armor > 0) {
      const absorbed = Math.min(this.armor, rem * 0.68);
      this.armor -= absorbed;
      rem -= absorbed;
    }
    this.health = Math.max(0, this.health - rem);
    this.shakeIntensity = Math.max(this.shakeIntensity, 0.25);
    soundEngine.playDamageHurt();

    if (this.health <= 0) {
      // Hospital Respawn (if inside vehicle, eject safely beside hospital)
      if (this.controlMode === 'vehicle') {
        this.controlMode = 'character';
        this.transitionType = 'none';
        soundEngine.updateEngineHum(0, false);
      }
      this.charPos.set(RESPAWN_HOSPITAL_POS[0], RESPAWN_HOSPITAL_POS[1], RESPAWN_HOSPITAL_POS[2]);
      this.charVel.set(0, 0, 0);
      this.characterRig.root.visible = true;
      this.characterRig.root.position.copy(this.charPos);
      this.health = 100;
      this.armor = 25;
      this.stamina = 100;
      const fee = Math.min(this.walletCash, 100);
      this.walletCash -= fee;
      this.clearWantedLevel();
      this.showBannerToast(`Hospital Medical Evac · -$${fee} Fee`, 3.5);
    }
  }

  private stepPolicePursuit(dt: number, targetPos: THREE.Vector3) {
    const desiredUnits = Math.min(3, this.wantedStars > 0 ? Math.ceil(this.wantedStars / 2) : 0);
    let activeNearPlayer = false;

    for (let i = 0; i < this.policeUnits.length; i++) {
      const u = this.policeUnits[i];
      if (i < desiredUnits && !u.active) {
        const angle = (i * Math.PI * 0.65) + 0.5;
        const spawnX = THREE.MathUtils.clamp(targetPos.x + Math.cos(angle) * 42, -108, 108);
        const spawnZ = THREE.MathUtils.clamp(targetPos.z + Math.sin(angle) * 42, -108, 108);
        u.pos.set(spawnX, 0, spawnZ);
        u.hp = 140;
        u.speed = 18;
        u.attackCooldown = 1.5;
        u.active = true;
        u.rig.group.visible = true;
      } else if (i >= desiredUnits && u.active) {
        u.active = false;
        u.rig.group.visible = false;
      }

      if (!u.active) continue;

      u.rig.setSirenPhase(this.elapsedTime + i * 0.7);
      const dx = targetPos.x - u.pos.x;
      const dz = targetPos.z - u.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 36) activeNearPlayer = true;

      const desiredYaw = Math.atan2(dx, dz);
      const yawDiff = Math.atan2(Math.sin(desiredYaw - u.yaw), Math.cos(desiredYaw - u.yaw));
      u.yaw += yawDiff * (1 - Math.exp(-3.5 * dt));

      const targetSpd = dist > 9 ? 20 + this.wantedStars * 1.8 : 0;
      u.speed = THREE.MathUtils.damp(u.speed, targetSpd, 4, dt);
      let nx = THREE.MathUtils.clamp(u.pos.x + Math.sin(u.yaw) * u.speed * dt, -114, 114);
      let nz = THREE.MathUtils.clamp(u.pos.z + Math.cos(u.yaw) * u.speed * dt, -114, 114);

      for (let c = 0; c < this.colliders.length; c++) {
        const b = this.colliders[c];
        if (nx + 1.8 > b.minX && nx - 1.8 < b.maxX && nz + 1.8 > b.minZ && nz - 1.8 < b.maxZ) {
          nx = u.pos.x;
          nz = u.pos.z;
          u.yaw += 1.4 * dt;
          break;
        }
      }

      u.pos.x = nx;
      u.pos.z = nz;
      u.rig.group.position.copy(u.pos);
      u.rig.group.rotation.y = u.yaw;
      u.rig.wheels.forEach((w) => (w.rotation.x += (u.speed / 0.38) * dt));

      if (u.attackCooldown > 0) u.attackCooldown -= dt;
      if (dist < 14 && u.attackCooldown <= 0) {
        u.attackCooldown = 2.4;
        this.applyPlayerDamage(7 + this.wantedStars * 1.5);
      }
    }

    if (this.wantedStars > 0) {
      if (!activeNearPlayer) {
        this.wantedCooldownSec -= dt;
        if (this.wantedCooldownSec <= 0) {
          this.clearWantedLevel();
          this.showBannerToast('Police Pursuit Evaded');
        }
      } else {
        this.wantedCooldownSec = Math.max(this.wantedCooldownSec, 10 + this.wantedStars * 2);
      }
    } else if (this.crimeHeat > 0) {
      this.crimeHeat = Math.max(0, this.crimeHeat - dt * 0.12);
    }
  }

  private stepCharacterPhysics(dt: number) {
    let rawX =
      (this.heldKeys.has('KeyD') || this.heldKeys.has('ArrowRight') ? 1 : 0) -
      (this.heldKeys.has('KeyA') || this.heldKeys.has('ArrowLeft') ? 1 : 0);
    let rawZ =
      (this.heldKeys.has('KeyW') || this.heldKeys.has('ArrowUp') ? 1 : 0) -
      (this.heldKeys.has('KeyS') || this.heldKeys.has('ArrowDown') ? 1 : 0);

    rawX += this.virtualTouch.moveX;
    rawZ += this.virtualTouch.moveY;
    const inputMag = Math.min(1, Math.hypot(rawX, rawZ));
    if (inputMag > 1) {
      rawX /= inputMag;
      rawZ /= inputMag;
    }

    const aiming = this.isAimingActive();
    const wantsSprint =
      !aiming &&
      (this.heldKeys.has('ShiftLeft') ||
        this.heldKeys.has('ShiftRight') ||
        this.virtualTouch.sprint) &&
      inputMag > 0.25;

    if (this.sprintExhausted && this.stamina >= 22) {
      this.sprintExhausted = false;
    }
    const sprinting = wantsSprint && !this.sprintExhausted && this.stamina > 0.5;
    if (sprinting) {
      this.stamina = Math.max(0, this.stamina - 17 * dt);
      if (this.stamina <= 0.5) this.sprintExhausted = true;
      this.isCrouching = false;
      this.isProne = false;
    } else {
      this.stamina = Math.min(100, this.stamina + 13 * dt);
    }

    if (this.justPressedSpace) {
      this.justPressedSpace = false;
      if (this.isProne) {
        this.isProne = false;
      } else if (this.isGrounded) {
        this.isGrounded = false;
        this.isCrouching = false;
        this.charVel.y = 7.4;
        soundEngine.playJump();
      }
    }

    const fwdX = -Math.sin(this.camYaw);
    const fwdZ = -Math.cos(this.camYaw);
    const rightX = Math.cos(this.camYaw);
    const rightZ = -Math.sin(this.camYaw);

    const worldMoveX = fwdX * rawZ + rightX * rawX;
    const worldMoveZ = fwdZ * rawZ + rightZ * rawX;

    let maxSpeed = 6.2;
    if (this.isProne) maxSpeed = 1.9;
    else if (aiming) maxSpeed = 3.2;
    else if (this.isCrouching) maxSpeed = 3.1;
    else if (sprinting) maxSpeed = 10.6;
    else if (inputMag > 0 && inputMag < 0.55) maxSpeed = 3.3;

    const targetVx = worldMoveX * maxSpeed;
    const targetVz = worldMoveZ * maxSpeed;
    const accelRate = this.isGrounded ? 14 : 5;
    this.charVel.x = THREE.MathUtils.damp(this.charVel.x, targetVx, accelRate, dt);
    this.charVel.z = THREE.MathUtils.damp(this.charVel.z, targetVz, accelRate, dt);

    if (!this.isGrounded) {
      this.charVel.y -= 20.5 * dt;
    }

    let nextX = this.charPos.x + this.charVel.x * dt;
    let nextY = this.charPos.y + this.charVel.y * dt;
    let nextZ = this.charPos.z + this.charVel.z * dt;

    nextX = THREE.MathUtils.clamp(nextX, -117, 117);
    nextZ = THREE.MathUtils.clamp(nextZ, -117, 117);

    const charRadius = 0.45;
    for (let i = 0; i < this.colliders.length; i++) {
      const b = this.colliders[i];
      if (
        nextX + charRadius > b.minX &&
        nextX - charRadius < b.maxX &&
        nextZ + charRadius > b.minZ &&
        nextZ - charRadius < b.maxZ
      ) {
        const pL = nextX + charRadius - b.minX;
        const pR = b.maxX - (nextX - charRadius);
        const pT = nextZ + charRadius - b.minZ;
        const pB = b.maxZ - (nextZ - charRadius);
        const minP = Math.min(pL, pR, pT, pB);
        if (minP === pL) nextX = b.minX - charRadius;
        else if (minP === pR) nextX = b.maxX + charRadius;
        else if (minP === pT) nextZ = b.minZ - charRadius;
        else nextZ = b.maxZ + charRadius;
      }
    }

    // Parked Vehicles Collision
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const vdx = nextX - v.pos.x;
      const vdz = nextZ - v.pos.z;
      const vDist = Math.hypot(vdx, vdz);
      if (vDist < 2.05 && vDist > 0.001) {
        const push = 2.05 / vDist;
        nextX = v.pos.x + vdx * push;
        nextZ = v.pos.z + vdz * push;
      }
    }

    const groundY = this.getGroundHeightAt(nextX, nextZ);
    if (nextY <= groundY) {
      if (!this.isGrounded && this.charVel.y < -3.5) {
        this.landTimer = 0.22;
        soundEngine.playLand();
      }
      nextY = groundY;
      this.charVel.y = 0;
      this.isGrounded = true;
    } else if (nextY > groundY + 0.08) {
      this.isGrounded = false;
    }

    this.charPos.set(nextX, nextY, nextZ);

    const horizSpeed = Math.hypot(this.charVel.x, this.charVel.z);
    let turnRate = 0;
    const combatLookLocked =
      this.settings.characterCameraMode === 'first_person' ||
      this.isSniperScoped ||
      aiming ||
      this.shootAnimTimer > 0 ||
      this.meleeAnimTimer > 0 ||
      this.recoilAnimTimer > 0;

    if (combatLookLocked) {
      const targetYaw = this.camYaw + Math.PI;
      const diff = Math.atan2(Math.sin(targetYaw - this.charYaw), Math.cos(targetYaw - this.charYaw));
      turnRate = diff * 10;
      this.charYaw += diff * (1 - Math.exp(-18 * dt));
    } else if (horizSpeed > 0.45) {
      const targetYaw = Math.atan2(this.charVel.x, this.charVel.z);
      const diff = Math.atan2(Math.sin(targetYaw - this.charYaw), Math.cos(targetYaw - this.charYaw));
      turnRate = diff * 6;
      this.charYaw += diff * (1 - Math.exp(-12 * dt));
    }

    this.characterRig.root.position.copy(this.charPos);
    this.characterRig.root.rotation.y = this.charYaw;

    if (this.landTimer > 0) this.landTimer -= dt;

    const hasWeaponReady = !this.holstered && this.activeWeapon !== 'unarmed';
    let desiredBase: CharacterBaseAnimState = 'idle';

    if (!this.isGrounded) {
      desiredBase = this.charVel.y > 0.8 ? 'jump' : 'fall';
    } else if (this.landTimer > 0 && horizSpeed < 1.2) {
      desiredBase = 'land';
    } else if (this.isProne) {
      desiredBase = horizSpeed > 0.35 ? 'proneCrawl' : 'proneIdle';
    } else if (this.isCrouching) {
      desiredBase = horizSpeed > 0.45 ? 'crouchWalk' : 'crouchIdle';
    } else if (horizSpeed > 8.2) {
      desiredBase = hasWeaponReady ? 'runWeapon' : 'sprint';
    } else if (horizSpeed > 4.2) {
      desiredBase = hasWeaponReady ? 'runWeapon' : 'run';
    } else if (horizSpeed > 0.45) {
      desiredBase = hasWeaponReady ? 'walkWeapon' : 'walk';
    } else if (Math.abs(turnRate) > 1.2) {
      desiredBase = 'turn';
    } else if (hasWeaponReady) {
      const sidearm =
        this.activeWeapon === 'pistol' || this.activeWeapon === 'revolver' || this.activeWeapon === 'melee';
      desiredBase = sidearm ? 'pistolIdle' : 'rifleIdle';
    }

    if (desiredBase !== this.currentBaseAnim) {
      this.currentBaseAnim = desiredBase;
      this.characterRig.transitionTo(desiredBase, desiredBase === 'jump' ? 0.08 : 0.16);
    }

    this.characterRig.update(dt, turnRate);

    if (this.isGrounded && horizSpeed > 0.8 && !this.isProne) {
      const stepPeriod =
        desiredBase === 'sprint' ? 0.25 : desiredBase === 'run' || desiredBase === 'runWeapon' ? 0.34 : 0.48;
      this.footstepTimer += dt;
      if (this.footstepTimer >= stepPeriod) {
        this.footstepTimer = 0;
        soundEngine.playFootstep(desiredBase === 'sprint' || desiredBase === 'runWeapon');
      }
    }

    // Collect Telemetry Beacons
    for (let i = 0; i < this.beacons.length; i++) {
      const b = this.beacons[i];
      if (!b.collected) {
        const dx = this.charPos.x - b.x;
        const dz = this.charPos.z - b.z;
        if (dx * dx + dz * dz < 6.0) {
          b.collected = true;
          b.respawnTimer = 28;
          b.core.visible = false;
          b.ring.visible = false;
          this.beaconsCollected++;
          this.walletCash += 100;
          this.spawnSparks(b.x, 1.2, b.z);
          soundEngine.playBeaconCollect();
          this.onBeaconEvent?.(this.beaconsCollected, this.beacons.length);
        }
      }
    }

    // Collect Ammo Supply Crates
    for (let i = 0; i < this.ammoCrates.length; i++) {
      const crate = this.ammoCrates[i];
      if (crate.cooldownTimer <= 0) {
        const dx = this.charPos.x - crate.x;
        const dz = this.charPos.z - crate.z;
        if (dx * dx + dz * dz < 3.4) {
          crate.cooldownTimer = 14;
          WEAPON_SLOT_ORDER.forEach((wid) => {
            if (wid !== 'melee') this.ammoInventory[wid].reserve = WEAPON_SPECS[wid].reserveMax;
          });
          soundEngine.playReloadComplete();
          this.showBannerToast('All Weapon Ammo Replenished', 1.8);
        }
      }
    }

    this.mpSendAccumulator += dt;
    if (this.mpSendAccumulator >= 0.05) {
      this.mpSendAccumulator = 0;
      this.multiplayer.sendInput({
        dt,
        moveX: rawX,
        moveZ: rawZ,
        cameraYaw: this.camYaw,
        cameraPitch: this.camPitch,
        sprint: sprinting,
        crouch: this.isCrouching || this.isProne,
        jump: !this.isGrounded && this.charVel.y > 0,
        inVehicle: false,
        weaponId: this.holstered ? 'unarmed' : this.activeWeapon,
        aiming,
        firing: this.lmbFiring || this.touchFiring,
        reloading: this.reloadTimer > 0,
      });
    }
  }

  private stepVehiclePhysics(dt: number) {
    const v = this.vehicles[this.activeVehicleIdx];
    if (!v) return;

    const forwardInput =
      (this.heldKeys.has('KeyW') || this.heldKeys.has('ArrowUp') ? 1 : 0) -
      (this.heldKeys.has('KeyS') || this.heldKeys.has('ArrowDown') ? 1 : 0) +
      this.virtualTouch.moveY;
    const steerInput =
      (this.heldKeys.has('KeyA') || this.heldKeys.has('ArrowLeft') ? 1 : 0) -
      (this.heldKeys.has('KeyD') || this.heldKeys.has('ArrowRight') ? 1 : 0) -
      this.virtualTouch.moveX;

    if (this.boostCooldown > 0) this.boostCooldown -= dt;
    if (this.boostTimer > 0) this.boostTimer -= dt;

    if (this.justPressedSpace) {
      this.justPressedSpace = false;
      if (this.boostCooldown <= 0 && v.fuel > 2) {
        this.boostTimer = 1.1;
        this.boostCooldown = 2.6;
        v.speed = Math.max(v.speed, v.boostSpeed * 0.72);
        soundEngine.playBoost();
      }
    }

    const fuelEmpty = v.fuel <= 0.1;
    const maxSpeed = fuelEmpty ? 8 : this.boostTimer > 0 ? v.boostSpeed : v.maxSpeed;
    const accel = fuelEmpty ? 6 : this.boostTimer > 0 ? v.accel * 1.75 : v.accel;

    if (forwardInput > 0.1) {
      v.speed += accel * Math.min(1, forwardInput) * dt;
      v.fuel = Math.max(0, v.fuel - dt * (this.boostTimer > 0 ? 1.6 : 0.45));
    } else if (forwardInput < -0.1) {
      v.speed -= 34 * Math.min(1, -forwardInput) * dt;
      v.fuel = Math.max(0, v.fuel - dt * 0.25);
    } else {
      v.speed *= Math.exp(-2.8 * dt);
    }
    v.speed = THREE.MathUtils.clamp(v.speed, -14, maxSpeed);

    const speedFactor = Math.min(1, Math.abs(v.speed) / 7 + 0.25);
    const turnDir = v.speed >= -0.5 ? 1 : -1;
    v.yaw += THREE.MathUtils.clamp(steerInput, -1, 1) * 2.15 * speedFactor * turnDir * dt;

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);
    let resolvedX = v.pos.x + sinY * v.speed * dt;
    let resolvedZ = v.pos.z + cosY * v.speed * dt;

    let collided = false;
    const radius = 1.65;

    if (Math.abs(resolvedX) > 116) {
      resolvedX = Math.sign(resolvedX) * 116;
      collided = true;
    }
    if (Math.abs(resolvedZ) > 116) {
      resolvedZ = Math.sign(resolvedZ) * 116;
      collided = true;
    }

    for (let i = 0; i < this.colliders.length; i++) {
      const b = this.colliders[i];
      if (
        resolvedX + radius > b.minX &&
        resolvedX - radius < b.maxX &&
        resolvedZ + radius > b.minZ &&
        resolvedZ - radius < b.maxZ
      ) {
        const penLeft = resolvedX + radius - b.minX;
        const penRight = b.maxX - (resolvedX - radius);
        const penTop = resolvedZ + radius - b.minZ;
        const penBottom = b.maxZ - (resolvedZ - radius);
        const minPen = Math.min(penLeft, penRight, penTop, penBottom);
        if (minPen === penLeft) resolvedX = b.minX - radius;
        else if (minPen === penRight) resolvedX = b.maxX + radius;
        else if (minPen === penTop) resolvedZ = b.minZ - radius;
        else resolvedZ = b.maxZ + radius;
        collided = true;
      }
    }

    // Vehicle-to-Vehicle Bumper Collision
    for (let i = 0; i < this.vehicles.length; i++) {
      if (i === this.activeVehicleIdx) continue;
      const other = this.vehicles[i];
      const dx = resolvedX - other.pos.x;
      const dz = resolvedZ - other.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 3.4 && d > 0.01) {
        const push = (3.4 - d) * 0.5;
        resolvedX += (dx / d) * push;
        resolvedZ += (dz / d) * push;
        other.pos.x -= (dx / d) * push;
        other.pos.z -= (dz / d) * push;
        other.rig.group.position.copy(other.pos);
        collided = true;
      }
    }

    if (collided && Math.abs(v.speed) > 8) {
      this.hitstopTimer = 0.045;
      this.shakeIntensity = Math.min(0.9, Math.abs(v.speed) / 36);
      v.hitFlashTimer = 0.14;
      v.hp = Math.max(10, v.hp - Math.round(Math.abs(v.speed) * 0.32));
      v.speed *= -0.38;
      this.spawnSparks(resolvedX, 0, resolvedZ);
      soundEngine.playCollision(Math.abs(v.speed) / 24);
    } else if (collided) {
      v.speed *= 0.2;
    }

    v.pos.x = resolvedX;
    v.pos.z = resolvedZ;

    for (let i = 0; i < this.boostPads.length; i++) {
      const p = this.boostPads[i];
      if (Math.abs(resolvedX - p.x) < 3.4 && Math.abs(resolvedZ - p.z) < 4.2) {
        if (this.boostTimer <= 0.2) {
          this.boostTimer = 0.95;
          v.speed = Math.max(v.speed, v.boostSpeed * 0.88);
          soundEngine.playBoost();
        }
      }
    }

    for (let i = 0; i < this.beacons.length; i++) {
      const b = this.beacons[i];
      if (!b.collected) {
        const dx = resolvedX - b.x;
        const dz = resolvedZ - b.z;
        if (dx * dx + dz * dz < 9.5) {
          b.collected = true;
          b.respawnTimer = 28;
          b.core.visible = false;
          b.ring.visible = false;
          this.beaconsCollected++;
          this.walletCash += 100;
          this.spawnSparks(b.x, 1.2, b.z);
          soundEngine.playBeaconCollect();
          this.onBeaconEvent?.(this.beaconsCollected, this.beacons.length);
        }
      }
    }

    v.rig.group.position.copy(v.pos);
    v.rig.group.rotation.y = v.yaw;
    v.rig.group.rotation.z = THREE.MathUtils.damp(
      v.rig.group.rotation.z,
      THREE.MathUtils.clamp(steerInput, -1, 1) * 0.055 * speedFactor,
      10,
      dt
    );
    const wheelSpin = (v.speed / 0.42) * dt;
    for (let w = 0; w < v.rig.wheels.length; w++) {
      v.rig.wheels[w].rotation.x += wheelSpin;
    }
    v.rig.lidarSpinner.rotation.y += dt * 6;
    const thrustScale = this.boostTimer > 0 ? 1.55 : 0.8 + Math.abs(v.speed) / 50;
    v.rig.thrusterLeft.scale.setScalar(thrustScale);
    v.rig.thrusterRight.scale.setScalar(thrustScale);

    this.getDriverSeatWorld(this.activeVehicleIdx, this.charPos);
    this.charYaw = v.yaw;
    this.characterRig.root.position.copy(this.charPos);
    this.characterRig.root.rotation.y = v.yaw;
    this.characterRig.update(dt, steerInput * 2.5);

    soundEngine.updateEngineHum(Math.abs(v.speed) / 38, true);

    this.mpSendAccumulator += dt;
    if (this.mpSendAccumulator >= 0.05) {
      this.mpSendAccumulator = 0;
      this.multiplayer.sendInput({
        dt,
        moveX: steerInput,
        moveZ: forwardInput,
        cameraYaw: v.yaw,
        cameraPitch: 0,
        sprint: this.boostTimer > 0,
        crouch: false,
        jump: false,
        inVehicle: true,
        weaponId: 'unarmed',
        aiming: false,
        firing: false,
        reloading: false,
      });
    }
  }

  private stepCamera(dt: number) {
    if (this.phase === 'title') {
      const orbitAngle = this.elapsedTime * 0.14;
      const radius = 14.5;
      _v1.set(
        2.0 + Math.cos(orbitAngle) * radius,
        4.8 + Math.sin(this.elapsedTime * 0.3) * 0.8,
        22.0 + Math.sin(orbitAngle) * radius
      );
      this.camera.position.lerp(_v1, 1 - Math.exp(-3.0 * dt));
      _v2.set(2.0, 1.6, 22.0);
      this.camera.lookAt(_v2);
      return;
    }

    // Character & Enter/Exit Transition Camera
    if (this.controlMode === 'character') {
      const aiming = this.isAimingActive();
      if (
        (this.settings.characterCameraMode === 'first_person' || this.isSniperScoped) &&
        this.transitionType === 'none'
      ) {
        this.characterRig.getEyeWorldPosition(_v1);
        this.camera.position.copy(_v1);

        const lookDist = 12;
        const cosP = Math.cos(this.camPitch);
        _v2.set(
          _v1.x - Math.sin(this.camYaw) * cosP * lookDist,
          _v1.y - Math.sin(this.camPitch) * lookDist,
          _v1.z - Math.cos(this.camYaw) * cosP * lookDist
        );
        this.camera.lookAt(_v2);

        const targetFov = this.isSniperScoped ? (WEAPON_SPECS.sniper.scopeFov ?? 22) : aiming ? 48 : 62;
        if (Math.abs(this.camera.fov - targetFov) > 0.05) {
          this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 14, dt);
          this.camera.updateProjectionMatrix();
        }
        return;
      }

      const shoulderHeight = this.isProne ? 0.56 : this.isCrouching ? 1.18 : aiming ? 1.54 : 1.52;
      const shoulderOffsetRight = aiming ? 0.56 : 0.42;
      const targetFollowDist = aiming ? 2.15 : 3.85;
      this.lastThirdPersonDist = THREE.MathUtils.damp(
        this.lastThirdPersonDist,
        targetFollowDist,
        12,
        dt
      );

      const sinY = Math.sin(this.camYaw);
      const cosY = Math.cos(this.camYaw);
      const cosP = Math.cos(this.camPitch);
      const sinP = Math.sin(this.camPitch);

      _camTarget.set(
        this.charPos.x + Math.cos(this.camYaw) * shoulderOffsetRight,
        this.charPos.y + shoulderHeight,
        this.charPos.z - Math.sin(this.camYaw) * shoulderOffsetRight
      );

      _camDesired.set(
        _camTarget.x + sinY * cosP * this.lastThirdPersonDist,
        Math.max(0.45, _camTarget.y + sinP * this.lastThirdPersonDist),
        _camTarget.z + cosY * cosP * this.lastThirdPersonDist
      );

      _rayOrigin.copy(_camTarget);
      _rayDir.subVectors(_camDesired, _camTarget);
      const desiredLen = _rayDir.length();
      if (desiredLen > 0.01) {
        _rayDir.divideScalar(desiredLen);
        this.camRaycaster.set(_rayOrigin, _rayDir);
        this.camRaycaster.near = 0.2;
        this.camRaycaster.far = desiredLen;
        const hits = this.camRaycaster.intersectObjects(this.buildingMeshesForRay, true);
        if (hits.length > 0 && hits[0].distance < desiredLen) {
          const safeDist = Math.max(0.75, hits[0].distance - 0.35);
          _camDesired.copy(_rayOrigin).addScaledVector(_rayDir, safeDist);
        }
      }

      this.camera.position.lerp(_camDesired, 1 - Math.exp(-15 * dt));
      if (aiming) {
        _v2.set(
          _camTarget.x - sinY * cosP * 30,
          _camTarget.y - sinP * 30,
          _camTarget.z - cosY * cosP * 30
        );
        this.camera.lookAt(_v2);
      } else {
        this.camera.lookAt(_camTarget);
      }

      const targetFov = aiming ? 46 : 58;
      if (Math.abs(this.camera.fov - targetFov) > 0.05) {
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 11, dt);
        this.camera.updateProjectionMatrix();
      }
      return;
    }

    // Vehicle Camera Modes
    const activeV = this.vehicles[this.activeVehicleIdx];
    if (!activeV) return;

    if (this.settings.cameraMode === 'orbit') {
      if (!this.manualOrbitOverride) {
        this.controls.target.lerp(
          _v2.set(activeV.pos.x, 1.8, activeV.pos.z),
          1 - Math.exp(-8 * dt)
        );
      }
      this.controls.update();
      return;
    }

    const isAerial = this.settings.cameraMode === 'aerial';
    const backDist = isAerial ? 26 : 11.5;
    const camHeight = isAerial ? 24 : 5.2;

    const sinY = Math.sin(activeV.yaw);
    const cosY = Math.cos(activeV.yaw);

    _v1.set(
      activeV.pos.x - sinY * backDist,
      camHeight,
      activeV.pos.z - cosY * backDist
    );

    if (this.shakeIntensity > 0.005) {
      _v1.x += (Math.random() - 0.5) * this.shakeIntensity;
      _v1.y += (Math.random() - 0.5) * this.shakeIntensity * 0.6;
      this.shakeIntensity *= Math.exp(-9 * dt);
    } else {
      this.shakeIntensity = 0;
    }

    this.camera.position.lerp(_v1, 1 - Math.exp(-8.5 * dt));

    const targetFov = this.boostTimer > 0 ? 70 : 58 + (Math.abs(activeV.speed) / 35) * 6;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 7, dt);
      this.camera.updateProjectionMatrix();
    }

    _v2.set(
      activeV.pos.x + sinY * 8,
      isAerial ? 1 : 2.1,
      activeV.pos.z + cosY * 8
    );
    this.camera.lookAt(_v2);
  }

  private getDistrictName(): string {
    const activeV = this.vehicles[this.activeVehicleIdx];
    const pos = this.controlMode === 'vehicle' && activeV ? activeV.pos : this.charPos;
    if (pos.x < 0 && pos.z < 0) return 'Sector A · Civic & Precinct';
    if (pos.x >= 0 && pos.z < 0) return 'Sector B · Harbor & Garage';
    if (pos.x < 0 && pos.z >= 0) return 'Sector C · Hospital Medical District';
    return 'Sector D · Transit & Bank Plaza';
  }

  private buildWeaponHudState(): WeaponHudState {
    const spec = WEAPON_SPECS[this.lastSelectedWeapon];
    const store = this.ammoInventory[this.lastSelectedWeapon];
    const isReloading = this.reloadTimer > 0 && !this.holstered;
    return {
      activeWeapon: this.holstered ? 'unarmed' : this.activeWeapon,
      lastSelectedWeapon: this.lastSelectedWeapon,
      holstered: this.holstered,
      magAmmo: store.mag,
      reserveAmmo: store.reserve,
      magSize: spec.magSize,
      isReloading,
      reloadProgress: isReloading ? Math.max(0, Math.min(1, 1 - this.reloadTimer / spec.reloadSec)) : 0,
      isAiming: this.isAimingActive(),
      scopeZoomActive: this.isSniperScoped,
      crosshairSpread: Number(this.crosshairSpread.toFixed(2)),
      hitMarkerActive: this.hitMarkerTimer > 0,
      hitMarkerKill: this.hitMarkerKill,
      hitMarkerHeadshot: this.hitMarkerHeadshot,
      targetsDestroyed: this.targetsDestroyed,
    };
  }

  private recordTelemetry(measuredMs: number, dt: number) {
    this.frameWindow.push(measuredMs);
    if (this.frameWindow.length > 90) {
      this.frameWindow.shift();
    }
    this.totalSamples++;
    if (measuredMs > 28 && this.settings.fpsCap === 60) {
      this.spikeCount++;
    } else if (measuredMs > 42 && this.settings.fpsCap === 30) {
      this.spikeCount++;
    }

    this.adaptiveCooldown -= dt;
    if (
      this.settings.resolutionScale === 'auto' &&
      this.adaptiveCooldown <= 0 &&
      this.frameWindow.length >= 24
    ) {
      const avgMs = this.frameWindow.reduce((s, v) => s + v, 0) / this.frameWindow.length;
      const targetBudget = this.settings.fpsCap === 60 ? 17.5 : 34.0;
      if (avgMs > targetBudget && this.adaptiveScale > 0.65) {
        this.adaptiveScale = Math.max(0.65, this.adaptiveScale - 0.08);
        this.updatePixelRatio();
        this.adaptiveCooldown = 2.0;
      } else if (avgMs < targetBudget * 0.72 && this.adaptiveScale < 1.0) {
        this.adaptiveScale = Math.min(1.0, this.adaptiveScale + 0.05);
        this.updatePixelRatio();
        this.adaptiveCooldown = 3.0;
      }
    }

    this.telemetryEmitTimer += dt;
    if (this.telemetryEmitTimer >= 0.08) {
      this.telemetryEmitTimer = 0;
      const len = this.frameWindow.length || 1;
      const sumMs = this.frameWindow.reduce((s, v) => s + v, 0);
      const avgMs = sumMs / len;
      const sorted = [...this.frameWindow].sort((a, b) => a - b);
      const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.96))] || avgMs;
      const fps = Math.min(this.settings.fpsCap, Math.round(1000 / measuredMs));
      const avgFps = Math.min(this.settings.fpsCap, Number((1000 / avgMs).toFixed(1)));

      const device =
        ANDROID_DEVICE_TARGETS.find((d) => d.id === this.settings.deviceTargetId) ??
        ANDROID_DEVICE_TARGETS[1];
      const profile = GRAPHICS_PROFILES[this.settings.profile];
      const drawCalls = this.renderer.info.render.calls;
      const triangles = this.renderer.info.render.triangles;

      const profileRamMb =
        this.settings.profile === 'compatibility'
          ? 1510
          : this.settings.profile === 'balanced'
          ? 2210
          : 2950;
      const mpRamMb = this.settings.multiplayerLoad * 9.5;
      const resRamMb = this.adaptiveScale * 340;
      const estimatedRamMb = Math.round(profileRamMb + mpRamMb + resRamMb);

      const loadFactor =
        (this.settings.profile === 'high' ? 0.86 : this.settings.profile === 'balanced' ? 0.64 : 0.42) *
        (this.settings.multiplayerLoad === 64 ? 1.12 : 0.96) *
        (this.settings.apiBackend === 'gles32' ? 1.09 : 0.96);
      const gpuLoadPct = Math.min(99, Math.round(loadFactor * 88 * this.adaptiveScale));
      const thermalTempC = Number((33.5 + loadFactor * 9.8).toFixed(1));
      const batteryDrainPctPerHr = Number((10.5 + loadFactor * 11.4).toFixed(1));
      const mpSnap = this.multiplayer.getSnapshot();
      const networkRttMs = mpSnap.rttMs ?? (this.settings.multiplayerLoad === 64 ? 46 : 31);

      const activeV = this.vehicles[this.activeVehicleIdx];
      const speedKmh =
        this.controlMode === 'vehicle' && activeV
          ? Math.round(Math.abs(activeV.speed) * 4.2)
          : Math.round(Math.hypot(this.charVel.x, this.charVel.z) * 3.6);

      const nearDoorIdx =
        this.controlMode === 'character' && this.transitionType === 'none'
          ? this.findNearestDriverDoorIdx()
          : -1;
      const nearDoor = nearDoorIdx >= 0;
      const nearShellTooFar =
        this.controlMode === 'character' &&
        this.transitionType === 'none' &&
        !nearDoor &&
        this.isNearVehicleShell();

      const focusPos = this.controlMode === 'vehicle' && activeV ? activeV.pos : this.charPos;
      const lm = this.getNearbyLandmark(focusPos.x, focusPos.z);

      const animDisplay =
        this.currentUpperAnim !== 'none' && !this.holstered && this.transitionType === 'none'
          ? `${this.currentBaseAnim} + ${this.currentUpperAnim}`
          : this.currentBaseAnim;

      const missionDist = this.activeMission
        ? Math.round(Math.hypot(this.activeMission.targetX - focusPos.x, this.activeMission.targetZ - focusPos.z))
        : 0;

      this.onTelemetry({
        fps,
        avgFps,
        frameTimeMs: Number(avgMs.toFixed(1)),
        p99SpikeMs: Number(p99.toFixed(1)),
        spikeCount: this.spikeCount,
        drawCalls,
        triangles,
        activeInstances:
          this.trafficInstanced.count +
          this.droneInstanced.count +
          this.treeCanopyInstanced.count,
        activeResolutionScale: Number(this.adaptiveScale.toFixed(2)),
        estimatedRamMb,
        gpuLoadPct,
        thermalTempC,
        batteryDrainPctPerHr,
        networkRttMs,
        profile: profile.id,
        fpsCap: this.settings.fpsCap,
        multiplayerLoad: this.settings.multiplayerLoad,
        apiBackend: this.settings.apiBackend,
        deviceTargetId: device.id,
        districtName: this.getDistrictName(),
        beaconsCollected: this.beaconsCollected,
        totalBeacons: this.beacons.length,
        speedKmh,
        sampleCount: this.totalSamples,
        controlMode: this.controlMode,
        characterAnimState: animDisplay,
        characterCameraMode: this.settings.characterCameraMode,
        canInteractVehicle: nearDoor,
        nearVehicleButTooFarForDoor: nearShellTooFar,
        isVehicleTransitioning: this.transitionType !== 'none',
        playerId: this.multiplayer.playerId,
        multiplayerStatus: mpSnap.status,
        remotePlayerCount: mpSnap.remotePlayers.length,
        weaponHud: this.buildWeaponHudState(),
        health: Math.round(this.health),
        maxHealth: this.maxHealth,
        armor: Math.round(this.armor),
        maxArmor: this.maxArmor,
        stamina: Math.round(this.stamina),
        medkits: this.medkits,
        walletCash: this.walletCash,
        isProne: this.isProne,
        isSniperScoped: this.isSniperScoped,
        wantedStars: this.wantedStars,
        wantedCooldownSec: Math.max(0, Math.round(this.wantedCooldownSec)),
        activePursuitUnits: this.policeUnits.filter((u) => u.active).length,
        activeVehicleName: activeV?.name ?? 'Patrol Interceptor',
        nearbyVehicleName: nearDoorIdx >= 0 ? this.vehicles[nearDoorIdx].name : null,
        vehicleHp: Math.round(activeV?.hp ?? 100),
        vehicleFuel: Math.round(activeV?.fuel ?? 100),
        headlightsOn: this.headlightsOn,
        timeOfDay: this.timeOfDay,
        weatherMode: this.weatherMode,
        nearbyLandmarkPrompt: lm
          ? this.controlMode === 'vehicle' && lm.kind === 'garage'
            ? 'Press G (Horn) · Repair, Refuel & Respray ($100)'
            : this.controlMode === 'character' && !nearDoor
            ? lm.actionPrompt
            : null
          : null,
        activeBannerToast: this.activeBannerToast,
        mission: {
          active: this.activeMission !== null,
          title: this.activeMission?.title ?? 'No Active Contract',
          objective: this.activeMission?.objective ?? 'Press N or click Contract to start a mission',
          distanceM: missionDist,
          rewardCash: this.activeMission?.rewardCash ?? 0,
          completedCount: this.missionCompletedCount,
        },
        radar: {
          playerX: focusPos.x,
          playerZ: focusPos.z,
          playerYaw: this.controlMode === 'vehicle' && activeV ? activeV.yaw : this.camYaw + Math.PI,
          missionX: this.activeMission?.targetX ?? null,
          missionZ: this.activeMission?.targetZ ?? null,
          policeBlips: this.policeUnits.filter((u) => u.active).map((u) => ({ x: u.pos.x, z: u.pos.z })),
          vehicleBlips: this.vehicles.map((vv) => ({ x: vv.pos.x, z: vv.pos.z, name: vv.name })),
          landmarkBlips: SERVICE_LANDMARKS.map((ll) => ({ x: ll.x, z: ll.z, kind: ll.kind })),
        },
      });
    }
  }

  public destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.multiplayer.disconnect();
    const dom = this.renderer.domElement;
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    dom.removeEventListener('pointerdown', this.handlePointerDown);
    dom.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    soundEngine.updateEngineHum(0, false);

    this.controls.dispose();
    this.vehicles.forEach((v) => v.rig.dispose());
    this.policeUnits.forEach((p) => p.rig.dispose());
    this.pickups.forEach((p) => this.disposeMeshGroup(p.mesh));
    this.characterRig.dispose();
    this.combatTargets.forEach((t) => t.rig.dispose());
    for (const vis of this.remoteVisuals.values()) {
      vis.rig.dispose();
    }
    this.remoteVisuals.clear();
    this.textures.dispose();
    this.trackedGeos.forEach((g) => g.dispose());
    this.trackedMats.forEach((m) => m.dispose());
    if (this.envRT) {
      this.envRT.dispose();
    }
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
