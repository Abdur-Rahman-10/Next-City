import React from 'react';
import { Cross, DollarSign, Shield, Star } from 'lucide-react';
import { LiveTelemetrySnapshot } from '../spec/androidSpec';

interface MiniMapRadarProps {
  telemetry: LiveTelemetrySnapshot;
  dockCollapsed: boolean;
  onUseMedkit: () => void;
}

const WORLD_SPAN_M = 85; // Radar radius in world meters
const RADAR_SIZE_PX = 148;
const CENTER = RADAR_SIZE_PX / 2;

export const MiniMapRadar: React.FC<MiniMapRadarProps> = ({
  telemetry,
  dockCollapsed,
  onUseMedkit,
}) => {
  const { radar, mission, health, maxHealth, armor, maxArmor, stamina, medkits, walletCash, wantedStars, wantedCooldownSec } = telemetry;

  const projectBlip = (wx: number, wz: number) => {
    const dx = wx - radar.playerX;
    const dz = wz - radar.playerZ;
    // Rotate world delta by player camera/heading yaw so "Up" on radar = player forward
    const cos = Math.cos(radar.playerYaw);
    const sin = Math.sin(radar.playerYaw);
    // Forward direction in Three.js yaw: (-sin(yaw), -cos(yaw))
    const rx = dx * cos - dz * sin;
    const ry = dx * sin + dz * cos;
    const scale = (RADAR_SIZE_PX * 0.44) / WORLD_SPAN_M;
    let px = CENTER + rx * scale;
    let py = CENTER + ry * scale;
    const distPx = Math.hypot(px - CENTER, py - CENTER);
    const maxR = RADAR_SIZE_PX * 0.44;
    const clamped = distPx > maxR;
    if (clamped && distPx > 0.001) {
      px = CENTER + ((px - CENTER) / distPx) * maxR;
      py = CENTER + ((py - CENTER) / distPx) * maxR;
    }
    return { x: px, y: py, clamped };
  };

  const healthPct = Math.max(0, Math.min(100, (health / Math.max(1, maxHealth)) * 100));
  const armorPct = Math.max(0, Math.min(100, (armor / Math.max(1, maxArmor)) * 100));
  const staminaPct = Math.max(0, Math.min(100, stamina));

  const missionBlip =
    mission.active && radar.missionX !== null && radar.missionZ !== null
      ? projectBlip(radar.missionX, radar.missionZ)
      : null;

  const landmarkGlyph = (kind: string) => {
    if (kind === 'garage') return { letter: 'G', fill: '#f59e0b' };
    if (kind === 'hospital') return { letter: 'H', fill: '#10b981' };
    if (kind === 'police') return { letter: 'P', fill: '#38bdf8' };
    return { letter: 'B', fill: '#a855f7' };
  };

  const avenueLines = [-68, -24, 0, 24, 68];

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className={`pointer-events-auto fixed left-4 z-20 flex flex-col gap-2 transition-all duration-200 ${
        dockCollapsed ? 'bottom-12' : 'bottom-20'
      }`}
    >
      {/* Wanted Stars & Cash Row */}
      <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/80 bg-[#0b1019]/92 px-2.5 py-1.5 shadow-lg">
        <div className="flex items-center gap-0.5" title="Wanted Level">
          {[1, 2, 3, 4, 5].map((starIdx) => {
            const active = starIdx <= wantedStars;
            return (
              <Star
                key={starIdx}
                className={`h-3.5 w-3.5 ${
                  active
                    ? 'fill-amber-400 text-amber-400'
                    : 'text-slate-700'
                }`}
              />
            );
          })}
          {wantedStars > 0 && (
            <span className="ml-1 font-mono-tabular text-[10px] font-semibold text-rose-400">
              {Math.ceil(wantedCooldownSec)}s
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 font-mono-tabular text-xs font-bold text-emerald-400">
          <DollarSign className="h-3.5 w-3.5" />
          <span>{walletCash.toLocaleString()}</span>
        </div>
      </div>

      {/* Tactical GTA-Style Radar Map */}
      <div className="overflow-hidden rounded-xl border border-slate-700/90 bg-[#080d16] p-1.5 shadow-2xl">
        <div className="relative" style={{ width: RADAR_SIZE_PX, height: RADAR_SIZE_PX }}>
          <svg
            width={RADAR_SIZE_PX}
            height={RADAR_SIZE_PX}
            viewBox={`0 0 ${RADAR_SIZE_PX} ${RADAR_SIZE_PX}`}
            className="rounded-lg bg-[#0d1522]"
          >
            {/* Outer Ring & Sector Grid */}
            <circle
              cx={CENTER}
              cy={CENTER}
              r={RADAR_SIZE_PX * 0.45}
              fill="none"
              stroke="#1e293b"
              strokeWidth="1"
            />
            <circle
              cx={CENTER}
              cy={CENTER}
              r={RADAR_SIZE_PX * 0.24}
              fill="none"
              stroke="#1e293b"
              strokeWidth="0.75"
              strokeDasharray="3 3"
            />

            {/* Projected Major City Avenues */}
            {avenueLines.map((coord) => {
              const p1 = projectBlip(coord, -110);
              const p2 = projectBlip(coord, 110);
              const q1 = projectBlip(-110, coord);
              const q2 = projectBlip(110, coord);
              return (
                <g key={coord} opacity={0.42}>
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="#334155"
                    strokeWidth="2.2"
                  />
                  {coord !== 0 && (
                    <line
                      x1={q1.x}
                      y1={q1.y}
                      x2={q2.x}
                      y2={q2.y}
                      stroke="#334155"
                      strokeWidth="2.2"
                    />
                  )}
                </g>
              );
            })}

            {/* Landmark Blips (G = Garage, H = Hospital, P = Police, B = Bank) */}
            {radar.landmarkBlips.map((lm, idx) => {
              const pos = projectBlip(lm.x, lm.z);
              const g = landmarkGlyph(lm.kind);
              return (
                <g key={`${lm.kind}-${idx}`}>
                  <rect
                    x={pos.x - 6}
                    y={pos.y - 6}
                    width={12}
                    height={12}
                    rx={3}
                    fill="#090d14"
                    stroke={g.fill}
                    strokeWidth={1.2}
                  />
                  <text
                    x={pos.x}
                    y={pos.y + 3.2}
                    textAnchor="middle"
                    fill={g.fill}
                    fontSize="8"
                    fontWeight="700"
                  >
                    {g.letter}
                  </text>
                </g>
              );
            })}

            {/* Vehicles */}
            {radar.vehicleBlips.map((v, idx) => {
              const pos = projectBlip(v.x, v.z);
              return (
                <rect
                  key={`${v.name}-${idx}`}
                  x={pos.x - 3}
                  y={pos.y - 3}
                  width={6}
                  height={6}
                  rx={1.5}
                  fill={v.name.includes('Supercar') ? '#fb7185' : '#38bdf8'}
                  stroke="#090d14"
                  strokeWidth={1}
                />
              );
            })}

            {/* Police Pursuit Cruisers */}
            {radar.policeBlips.map((pb, idx) => {
              const pos = projectBlip(pb.x, pb.z);
              return (
                <g key={`pol-${idx}`}>
                  <circle cx={pos.x - 1.5} cy={pos.y} r={3.2} fill="#ef4444" />
                  <circle cx={pos.x + 1.5} cy={pos.y} r={3.2} fill="#3b82f6" />
                </g>
              );
            })}

            {/* Mission Beacon */}
            {missionBlip && (
              <g>
                <circle
                  cx={missionBlip.x}
                  cy={missionBlip.y}
                  r={5.5}
                  fill="#f59e0b"
                  fillOpacity={0.28}
                />
                <circle
                  cx={missionBlip.x}
                  cy={missionBlip.y}
                  r={3.5}
                  fill="#fbbf24"
                  stroke="#090d14"
                  strokeWidth={1}
                />
              </g>
            )}

            {/* Player Arrow at Center */}
            <polygon
              points={`${CENTER},${CENTER - 6} ${CENTER + 4.5},${CENTER + 5} ${CENTER},${CENTER + 2.5} ${CENTER - 4.5},${CENTER + 5}`}
              fill="#ffffff"
              stroke="#0284c7"
              strokeWidth={1}
            />
          </svg>

          {/* Radar North / Distance Stamp */}
          <div className="pointer-events-none absolute top-1 left-1.5 rounded bg-[#090d14]/85 px-1 text-[9px] font-bold text-slate-300">
            N↑
          </div>
          {mission.active && (
            <div className="pointer-events-none absolute bottom-1 right-1.5 rounded bg-[#090d14]/90 px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold text-amber-300">
              {mission.distanceM}m
            </div>
          )}
        </div>

        {/* Survival Bars: Health, Armor, Stamina + Medkit */}
        <div className="mt-1.5 space-y-1">
          <div className="flex items-center gap-1.5">
            <div className="h-2 flex-1 overflow-hidden rounded-sm bg-slate-900">
              <div
                className={`h-full transition-all duration-150 ${
                  healthPct <= 30 ? 'bg-rose-500' : 'bg-emerald-500'
                }`}
                style={{ width: `${healthPct}%` }}
              />
            </div>
            <span className="w-7 text-right font-mono-tabular text-[10px] font-semibold text-slate-200">
              {Math.ceil(health)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="h-1.5 flex-1 overflow-hidden rounded-sm bg-slate-900">
              <div
                className="h-full bg-sky-400 transition-all duration-150"
                style={{ width: `${armorPct}%` }}
              />
            </div>
            <span className="flex w-7 items-center justify-end gap-0.5 font-mono-tabular text-[9px] text-sky-300">
              <Shield className="h-2.5 w-2.5" />
              {Math.ceil(armor)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <div className="h-1 flex-1 overflow-hidden rounded-sm bg-slate-900">
              <div
                className="h-full bg-amber-400 transition-all duration-100"
                style={{ width: `${staminaPct}%` }}
              />
            </div>
            <button
              type="button"
              onClick={onUseMedkit}
              disabled={medkits <= 0 || health >= maxHealth}
              title="Use Medkit (Q)"
              className="flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40"
            >
              <Cross className="h-2.5 w-2.5" />
              <span>Q · {medkits}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
