import { CharacterOutfitId } from '../game/characterTextures';
import {
  CharacterAnimState,
  CharacterBaseAnimState,
  WeaponUpperAnimState,
} from '../game/playerCharacter';
import { WeaponId } from '../game/weapons';

export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export interface PlayerInputCommand {
  seq: number;
  timestamp: number;
  dt: number;
  moveX: number;
  moveZ: number;
  cameraYaw: number;
  cameraPitch: number;
  sprint: boolean;
  crouch: boolean;
  jump: boolean;
  inVehicle: boolean;
  weaponId: WeaponId;
  aiming: boolean;
  firing: boolean;
  reloading: boolean;
}

export interface AuthoritativePlayerState {
  playerId: string;
  callsign: string;
  outfit: CharacterOutfitId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  aimPitch?: number;
  vx: number;
  vy: number;
  vz: number;
  animState: CharacterAnimState;
  baseAnimState?: CharacterBaseAnimState;
  weaponUpperAnim?: WeaponUpperAnimState;
  weaponId?: WeaponId;
  aiming?: boolean;
  reloading?: boolean;
  inVehicle: boolean;
  vehicleX?: number;
  vehicleZ?: number;
  vehicleYaw?: number;
  lastAckSeq: number;
}

export interface MultiplayerChatMessage {
  id: string;
  playerId: string;
  callsign: string;
  text: string;
  timestampIso: string;
}

export interface MultiplayerWorldPing {
  id: string;
  playerId: string;
  callsign: string;
  x: number;
  z: number;
  label: string;
}

export interface MultiplayerSnapshotEvent {
  status: ConnectionStatus;
  playerId: string;
  serverUrl: string;
  rttMs: number | null;
  remotePlayers: AuthoritativePlayerState[];
  chatMessages: MultiplayerChatMessage[];
  worldPings: MultiplayerWorldPing[];
  lastError: string | null;
}

export interface RemoteCombatEvent {
  type: 'fire' | 'reload' | 'equip' | 'vehicle_enter' | 'vehicle_exit';
  playerId: string;
  weaponId?: WeaponId;
  origin?: [number, number, number];
  dir?: [number, number, number];
}

export class MultiplayerClient {
  public readonly playerId: string;
  private callsign: string;
  private outfit: CharacterOutfitId;
  private ws: WebSocket | null = null;
  private serverUrl = '';
  private status: ConnectionStatus = 'disconnected';
  private lastError: string | null = null;
  private rttMs: number | null = null;

  private seqCounter = 0;
  private pendingInputs: PlayerInputCommand[] = [];
  private remotePlayers = new Map<string, AuthoritativePlayerState>();
  private chatMessages: MultiplayerChatMessage[] = [];
  private worldPings: MultiplayerWorldPing[] = [];
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private manualDisconnect = false;

  private onStateChange?: (snap: MultiplayerSnapshotEvent) => void;
  private onAuthoritativeSelf?: (selfState: AuthoritativePlayerState) => void;
  private onRemoteCombatEvent?: (evt: RemoteCombatEvent) => void;

  constructor(
    callsign = 'Operator-01',
    outfit: CharacterOutfitId = 'grove_classic',
    onStateChange?: (snap: MultiplayerSnapshotEvent) => void,
    onAuthoritativeSelf?: (selfState: AuthoritativePlayerState) => void,
    onRemoteCombatEvent?: (evt: RemoteCombatEvent) => void
  ) {
    this.playerId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `nc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.callsign = callsign;
    this.outfit = outfit;
    this.onStateChange = onStateChange;
    this.onAuthoritativeSelf = onAuthoritativeSelf;
    this.onRemoteCombatEvent = onRemoteCombatEvent;
  }

  public setProfile(callsign: string, outfit: CharacterOutfitId) {
    this.callsign = callsign;
    this.outfit = outfit;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'profile_update',
          playerId: this.playerId,
          callsign: this.callsign,
          outfit: this.outfit,
        })
      );
    }
  }

  public connect(url: string) {
    const trimmed = url.trim();
    if (!trimmed) {
      this.status = 'error';
      this.lastError = 'Enter a valid WebSocket server URL (ws:// or wss://).';
      this.emitState();
      return;
    }

    this.manualDisconnect = false;
    this.serverUrl = trimmed;
    this.clearTimers();
    this.status = this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting';
    this.lastError = null;
    this.emitState();

    try {
      const ws = new WebSocket(trimmed);
      this.ws = ws;

      ws.onopen = () => {
        this.status = 'connected';
        this.reconnectAttempts = 0;
        this.lastError = null;
        ws.send(
          JSON.stringify({
            type: 'join',
            playerId: this.playerId,
            callsign: this.callsign,
            outfit: this.outfit,
          })
        );
        this.startPingLoop();
        this.emitState();
      };

      ws.onmessage = (evt) => {
        this.handleMessage(evt.data);
      };

      ws.onerror = () => {
        this.lastError = 'Unable to reach multiplayer authority server.';
      };

      ws.onclose = () => {
        this.clearPingTimer();
        if (this.manualDisconnect) {
          this.status = 'disconnected';
          this.remotePlayers.clear();
          this.emitState();
          return;
        }
        this.scheduleReconnect();
      };
    } catch (err) {
      this.status = 'error';
      this.lastError = err instanceof Error ? err.message : 'WebSocket initialization failed.';
      this.emitState();
    }
  }

  public disconnect() {
    this.manualDisconnect = true;
    this.reconnectAttempts = 0;
    this.clearTimers();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.remotePlayers.clear();
    this.pendingInputs = [];
    this.status = 'disconnected';
    this.rttMs = null;
    this.emitState();
  }

  public sendInput(cmd: Omit<PlayerInputCommand, 'seq' | 'timestamp'>): number {
    const seq = ++this.seqCounter;
    const packet: PlayerInputCommand = {
      ...cmd,
      seq,
      timestamp: performance.now(),
    };

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.pendingInputs.push(packet);
      if (this.pendingInputs.length > 60) {
        this.pendingInputs.shift();
      }
      this.ws.send(
        JSON.stringify({
          type: 'input',
          playerId: this.playerId,
          ...packet,
        })
      );
    }
    return seq;
  }

  public sendCombatEvent(
    eventType: RemoteCombatEvent['type'],
    payload: Omit<RemoteCombatEvent, 'type' | 'playerId'> = {}
  ) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'combat_event',
          eventType,
          playerId: this.playerId,
          timestamp: performance.now(),
          ...payload,
        })
      );
    }
  }

  public sendChatMessage(text: string): boolean {
    const trimmed = text.trim().slice(0, 160);
    if (!trimmed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(
      JSON.stringify({
        type: 'chat_message',
        playerId: this.playerId,
        callsign: this.callsign,
        text: trimmed,
        timestampIso: new Date().toISOString(),
      })
    );
    return true;
  }

  public sendWorldPing(x: number, z: number, label = 'Squad Waypoint'): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(
      JSON.stringify({
        type: 'world_ping',
        playerId: this.playerId,
        callsign: this.callsign,
        x,
        z,
        label: label.slice(0, 48),
      })
    );
    return true;
  }

  public getRemotePlayers(): AuthoritativePlayerState[] {
    return Array.from(this.remotePlayers.values());
  }

  public getSnapshot(): MultiplayerSnapshotEvent {
    return {
      status: this.status,
      playerId: this.playerId,
      serverUrl: this.serverUrl,
      rttMs: this.rttMs,
      remotePlayers: this.getRemotePlayers(),
      chatMessages: [...this.chatMessages],
      worldPings: [...this.worldPings],
      lastError: this.lastError,
    };
  }

  private handleMessage(raw: unknown) {
    if (typeof raw !== 'string') return;
    try {
      const msg = JSON.parse(raw) as {
        type?: string;
        eventType?: RemoteCombatEvent['type'];
        ts?: number;
        players?: AuthoritativePlayerState[];
        playerId?: string;
        callsign?: string;
        text?: string;
        timestampIso?: string;
        x?: number;
        z?: number;
        label?: string;
        weaponId?: WeaponId;
        origin?: [number, number, number];
        dir?: [number, number, number];
      };

      if (msg.type === 'pong' && typeof msg.ts === 'number') {
        this.rttMs = Math.max(1, Math.round(performance.now() - msg.ts));
        this.emitState();
        return;
      }

      if (msg.type === 'world_snapshot' && Array.isArray(msg.players)) {
        const seen = new Set<string>();
        for (const p of msg.players) {
          if (!p.playerId) continue;
          if (p.playerId === this.playerId) {
            this.pendingInputs = this.pendingInputs.filter((i) => i.seq > p.lastAckSeq);
            this.onAuthoritativeSelf?.(p);
          } else {
            seen.add(p.playerId);
            this.remotePlayers.set(p.playerId, p);
          }
        }
        for (const id of this.remotePlayers.keys()) {
          if (!seen.has(id)) {
            this.remotePlayers.delete(id);
          }
        }
        this.emitState();
      } else if (
        msg.type === 'combat_event' &&
        msg.eventType &&
        msg.playerId &&
        msg.playerId !== this.playerId
      ) {
        this.onRemoteCombatEvent?.({
          type: msg.eventType,
          playerId: msg.playerId,
          weaponId: msg.weaponId,
          origin: msg.origin,
          dir: msg.dir,
        });
      } else if (msg.type === 'chat_message' && msg.text && msg.playerId) {
        this.chatMessages = [
          ...this.chatMessages.slice(-24),
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            playerId: msg.playerId,
            callsign: msg.callsign || 'Player',
            text: String(msg.text).slice(0, 160),
            timestampIso: msg.timestampIso || new Date().toISOString(),
          },
        ];
        this.emitState();
      } else if (
        msg.type === 'world_ping' &&
        typeof msg.x === 'number' &&
        typeof msg.z === 'number' &&
        msg.playerId
      ) {
        this.worldPings = [
          ...this.worldPings.filter((wp) => wp.playerId !== msg.playerId),
          {
            id: `ping-${msg.playerId}`,
            playerId: msg.playerId,
            callsign: msg.callsign || 'Player',
            x: msg.x,
            z: msg.z,
            label: msg.label || 'Squad Waypoint',
          },
        ];
        this.emitState();
      } else if (msg.type === 'player_left' && msg.playerId) {
        this.remotePlayers.delete(msg.playerId);
        this.emitState();
      }
    } catch {
      // Ignore malformed frames
    }
  }

  private startPingLoop() {
    this.clearPingTimer();
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping', ts: performance.now() }));
      }
    }, 2500);
  }

  private scheduleReconnect() {
    if (this.reconnectAttempts >= 5) {
      this.status = 'error';
      this.lastError = 'Server unreachable after 5 reconnect attempts.';
      this.emitState();
      return;
    }
    this.reconnectAttempts++;
    this.status = 'reconnecting';
    this.emitState();
    const delayMs = Math.min(12000, 1000 * Math.pow(2, this.reconnectAttempts - 1));
    this.reconnectTimer = window.setTimeout(() => {
      if (!this.manualDisconnect && this.serverUrl) {
        this.connect(this.serverUrl);
      }
    }, delayMs);
  }

  private clearPingTimer() {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearTimers() {
    this.clearPingTimer();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private emitState() {
    this.onStateChange?.(this.getSnapshot());
  }
}
