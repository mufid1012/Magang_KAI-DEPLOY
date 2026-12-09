'use client';
import { petugasColor } from '../../../../shared/display';

import type { LivePosition } from '../admin/types';
import { managerLabel } from '../admin/types';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
import LiveSpeedList from '../admin/LiveSpeedList';
import CollapsiblePanel from './CollapsiblePanel';
import { TELEMETRY, REVIEW_LABEL } from '../../../../shared/telemetry';
import { pauseBadgeText } from '../../../../shared/pauseDisplay';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect,useRef,useState } from 'react';
import { fetchRailwayGeometry } from '../../lib/railway';

interface EmergencyPoint {
  id: number;
  latitude: number;
  longitude: number;
  jenisTemuan: string;
  deskripsi: string;
  foto: string | null;
  createdAt: string;
  petugasNama?: string;
  jalur?: string;
}

interface TaskPoint {
  id: number;
  jalur: string;
  startPointLat: number;
  startPointLong: number;
  endPointLat: number;
  endPointLong: number;
  startPointName: string;
  endPointName: string;
  status: string;
  petugasNama?: string;
  petugasNipp?: string;
}


interface AdminMapProps {
  emergencies: EmergencyPoint[];
  tasks: TaskPoint[];
  onEmergencyClick?: (e: EmergencyPoint) => void;
  /** Live petugas positions — shown as pulsing dots on the map */
  livePositions?: LivePosition[];
  monitoringError?: string;
  /** If provided, locks the map to this bounding box */
  maxBounds?: [[number, number], [number, number]];
}

// Keep for sidebar status badges
const STATUS_COLOR: Record<string, string> = {
  pending: '#94a3b8',
  in_progress: '#005bac',
  need_approval: '#f59e0b',
  completed: '#22c55e',
};

/**
 * Deterministic HSL color from a string (e.g. petugas NIPP).
 * Same NIPP → same hue always. Different NIPPs → visually distinct hues.
 */


function makePin(color: string, label: string) {
  return L.divIcon({
    className: '',
    html: `<div style="display:flex;flex-direction:column;align-items:center;">
      <div style="width:28px;height:28px;background:${color};border:3px solid white;border-radius:50%;box-shadow:0 2px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:bold;color:white">${label}</div>
      <div style="width:3px;height:10px;background:${color};opacity:0.7;border-radius:0 0 2px 2px;"></div>
    </div>`,
    iconSize: [28, 38],
    iconAnchor: [14, 38],
  });
}

// fetchRailwayGeometry is imported from lib/railway.ts
// which has automatic failover to multiple Overpass API mirrors

export default function AdminMap({ emergencies, tasks, onEmergencyClick, livePositions, monitoringError, maxBounds }: AdminMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const liveLayerRef = useRef<L.LayerGroup | null>(null);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    mapRef.current = L.map(containerRef.current, { zoomControl: true, attributionControl: false }).setView([-7.6, 110.4], 10);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(mapRef.current);
    layerGroupRef.current = L.layerGroup().addTo(mapRef.current);
    liveLayerRef.current = L.layerGroup().addTo(mapRef.current);
    setMapReady(true);
    return () => {
      // Leaflet 1.9 finishes a zoom animation on an uncancellable 250 ms timer that crashes
      // after remove(); switching menus mid-fitBounds hit it, so wait for the animation first.
      const map = mapRef.current;
      if (map && (map as unknown as { _animatingZoom?: boolean })._animatingZoom) setTimeout(() => map.remove(), 300);
      else map?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Apply/update maxBounds when map is ready and bounds change
  useEffect(() => {
    if (!mapRef.current || !mapReady) return;

    // Reset bounds restriction and min zoom first to allow map to zoom out/in freely
    mapRef.current.setMinZoom(0);
    mapRef.current.setMaxBounds(null as unknown as L.LatLngBounds);

    if (maxBounds) {
      const bounds = L.latLngBounds(
        L.latLng(maxBounds[0][0], maxBounds[0][1]),
        L.latLng(maxBounds[1][0], maxBounds[1][1])
      );
      mapRef.current.fitBounds(bounds, { padding: [20, 20] });
      mapRef.current.setMaxBounds(bounds);

      // Calculate and set the min zoom level based on the fitted bounds
      const currentZoom = mapRef.current.getZoom();
      mapRef.current.setMinZoom(Math.max(0, currentZoom - 1));
    }
  }, [maxBounds, mapReady]);

  // Geometry cache — persists across re-renders, keyed by task coordinates
  const geometryCacheRef = useRef<Map<string, [number, number][][]>>(new Map());

  // Draw task routes + emergency markers
  useEffect(() => {
    if (!mapRef.current || !layerGroupRef.current || !mapReady) return;
    layerGroupRef.current.clearLayers();

    let cancelled = false;

    // Draw markers immediately, then load real railway geometry per task async
    tasks.forEach(task => {
      // Use petugas color as primary identifier; status shown via line style
      const color = task.petugasNipp ? petugasColor(task.petugasNipp) : (STATUS_COLOR[task.status] ?? '#94a3b8');
      const opacity = task.status === 'completed' ? 0.45 : 0.85;
      const dash = task.status === 'pending' ? '10,6' : undefined;
      const layer = layerGroupRef.current!;

      // A/B markers with petugas color
      L.marker([task.startPointLat, task.startPointLong], { icon: makePin(color, 'A') })
        .bindTooltip(
          `<b>${task.startPointName || 'Awal'}</b><br>
           <span style="font-size:11px;color:${color};font-weight:600">${task.petugasNama || ''}</span>`
        )
        .addTo(layer);

      L.marker([task.endPointLat, task.endPointLong], { icon: makePin(color, 'B') })
        .bindTooltip(`<b>${task.endPointName || 'Akhir'}</b>`)
        .addTo(layer);

      // Cache key based on start/end coordinates
      const cacheKey = `${task.startPointLat},${task.startPointLong}-${task.endPointLat},${task.endPointLong}`;
      const cached = geometryCacheRef.current.get(cacheKey);

      const drawRoute = (segments: [number, number][][]) => {
        if (cancelled || !layerGroupRef.current || segments.length === 0) return;
        segments.forEach(seg => {
          L.polyline(seg, { color, weight: 5, opacity, dashArray: dash }).addTo(layerGroupRef.current!);
        });
      };

      if (cached) {
        // Use cached geometry — no API call
        drawRoute(cached);
      } else {
        // Fetch and cache (only cache non-empty results)
        fetchRailwayGeometry(
          task.startPointLat, task.startPointLong,
          task.endPointLat, task.endPointLong
        ).then(segments => {
          if (segments.length > 0) {
            geometryCacheRef.current.set(cacheKey, segments);
          }
          drawRoute(segments);
        });
      }
    });

    emergencies.forEach(em => {
      const icon = L.divIcon({
        className: '',
        html: `<div style="position:relative;display:flex;align-items:center;justify-content:center;">
          <div style="position:absolute;width:36px;height:36px;background:rgba(220,38,38,0.2);border-radius:50%;animation:ping 1.5s cubic-bezier(0,0,0.2,1) infinite"></div>
          <div style="width:22px;height:22px;background:#dc2626;border:2.5px solid white;border-radius:50%;display:flex;align-items:center;justify-content:center;z-index:10;font-size:12px;color:white;box-shadow:0 2px 6px rgba(0,0,0,0.3)">⚠</div>
        </div><style>@keyframes ping{75%,100%{transform:scale(2);opacity:0}}</style>`,
        iconSize: [36, 36],
        iconAnchor: [18, 18],
      });
      L.marker([em.latitude, em.longitude], { icon })
        .on('click', () => onEmergencyClick?.(em))
        .bindTooltip(`<b>⚠ ${em.jenisTemuan}</b><br><span style="font-size:11px">${em.petugasNama || ''}</span>`)
        .addTo(layerGroupRef.current!);
    });
    return () => { cancelled = true; };
  }, [emergencies, tasks, mapReady, onEmergencyClick]);

  // Draw live petugas position markers (separate layer for independent updates)
  useEffect(() => {
    if (!mapRef.current || !liveLayerRef.current || !mapReady) return;
    liveLayerRef.current.clearLayers();

    if (!livePositions || livePositions.length === 0) return;

    livePositions.forEach(pos => {
      // No position for a while = screen off, app minimized or no signal. Show it grey, without pulse.
      // A paused PPJ is shown with a "Dijeda" badge instead of the stale / no-signal status.
      const paused = !!pos.pause;
      const lost = !paused && (!pos.positionCapturedAt || Date.now() - pos.positionCapturedAt > TELEMETRY.GPS_GAP_MS);
      const color = lost || paused ? '#94a3b8' : petugasColor(pos.petugasNipp);
      const initials = pos.petugasNama.substring(0, 2).toUpperCase();
      const lostSince = lost && pos.positionCapturedAt
        ? `<br><span style="font-size:10px;color:#b45309;font-weight:600">GPS terputus sejak ${new Date(pos.positionCapturedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>`
        : lost ? '<br><span style="font-size:10px;color:#b45309;font-weight:600">GPS belum terkirim</span>' : '';

      const icon = L.divIcon({
        className: '',
        html: `<div style="position:relative;display:flex;align-items:center;justify-content:center;">
          ${lost || paused ? '' : `<div style="position:absolute;width:40px;height:40px;background:${color}33;border-radius:50%;animation:livePulse 2s ease-in-out infinite"></div>`}
          <div style="width:24px;height:24px;background:${color};border:3px solid white;border-radius:50%;display:flex;align-items:center;justify-content:center;z-index:10;font-size:9px;font-weight:bold;color:white;box-shadow:0 2px 8px rgba(0,0,0,0.35)">${initials}</div>
        </div><style>@keyframes livePulse{0%,100%{transform:scale(1);opacity:0.6}50%{transform:scale(1.5);opacity:0}}</style>`,
        iconSize: [40, 40],
        iconAnchor: [20, 20],
      });

      if (pos.accuracy !== null) L.circle([pos.latitude, pos.longitude], {radius: pos.accuracy, weight: 1, color, fillOpacity: 0.08}).addTo(liveLayerRef.current!);
      L.marker([pos.latitude, pos.longitude], { icon, zIndexOffset: 1000 })
        .bindTooltip(() => {
          const fresh = pos.speedAt !== null && Date.now() - pos.speedAt <= TELEMETRY.FRESH_MS;
          if (pos.pause) return `<div style="text-align:center">
            <b style="color:${color}">${escapeHtml(pos.petugasNama)}</b><br>
            <span style="font-size:11px;font-weight:600;background:#e2e8f0;color:#334155;border-radius:9999px;padding:1px 8px">${escapeHtml(pauseBadgeText(pos.pause))}</span><br>
            <span style="font-size:10px;color:#64748b">${escapeHtml(pos.jalur)}</span><br>
            ${pos.manager !== undefined ? `<span style="font-size:10px;color:#475569">Dikelola: ${escapeHtml(managerLabel(pos.manager))}</span><br>` : ''}
          </div>`;
          return `<div style="text-align:center">
            <b style="color:${color}">${pos.petugasNama}</b><br>
            <span>${fresh && pos.speedKmh !== null ? pos.speedKmh.toFixed(1) : "—"} km/jam · ${pos.quality}</span><br>
            <span>${pos.isTest ? "Data uji" : pos.reviewCount > 0 ? REVIEW_LABEL : ""}</span><br>
            <span style="font-size:10px;color:#64748b">${pos.jalur}</span>${lostSince}<br>
            ${pos.manager !== undefined ? `<span style="font-size:10px;color:#475569">Dikelola: ${escapeHtml(managerLabel(pos.manager))}</span><br>` : ''}
            <span style="font-size:9px;color:#94a3b8">🕐 ${pos.positionCapturedAt ? new Date(pos.positionCapturedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'waktu tidak tersedia'}</span>
          </div>`; },
          { direction: 'top', offset: [0, -24] }
        )
        .addTo(liveLayerRef.current!);
    });
  }, [livePositions, mapReady]);

  return (
    <div className="w-full h-full relative">
      <div ref={containerRef} className="w-full h-full" />
      {livePositions && (
        <CollapsiblePanel title="Monitoring kecepatan" icon="speed" className="absolute top-14 right-3 z-[1001] w-auto md:w-72 max-w-[75%] flex justify-end md:block">
          <div className="w-72 max-w-full"><LiveSpeedList positions={livePositions} error={monitoringError ?? ''} /></div>
        </CollapsiblePanel>
      )}
    </div>
  );
}
