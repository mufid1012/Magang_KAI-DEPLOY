'use client';
import { haversineMeters as haversineM } from '../../../../../shared/geo';


import { TELEMETRY, type SpeedState } from '../../../../../shared/telemetry';
import { TelemetryCard, type TelemetryHandle } from '../../../components/TelemetryCard';
import ActionMenu from '../../../components/inspeksi/ActionMenu';
import KendalaModal from '../../../components/inspeksi/KendalaModal';
import PhotoPicker from '../../../components/inspeksi/PhotoPicker';
import PauseSheet from '../../../components/inspeksi/PauseSheet';
import PausedScreen from '../../../components/inspeksi/PausedScreen';
import { applySentAction, currentPause, mergePauses, PauseQueue, type PauseAction, type ServerPause } from '../../../lib/pauseQueue';
import { appendRoutePoint, compactRouteWithBreaks, normalizeBreaks, pausedMs, routeSummary, type RouteDraft } from '../../../../../shared/pause';
import { buildPauseOverview } from '../../../../../shared/pauseDisplay';
import { uploadPending, type DraftPhoto } from '../../../lib/laporanPhotos';
import SignaturePad from '../../../components/common/SignaturePad';
import { useBackgroundGap } from '../../../hooks/useBackgroundGap';
import { showConfirm } from '../../../lib/confirm';
import { KENDALA_PPJ_KEY } from '../../../../../shared/display';
import axios from 'axios';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams,useRouter } from 'next/navigation';
import React,{ useCallback,useEffect,useMemo,useRef,useState } from 'react';
import { useCamera } from '../../../hooks/useCamera';
import { compressImage, isSupportedImageType, UNSUPPORTED_PHOTO_MESSAGE, type PickedPhoto } from '../../../lib/imageCompress';
import { isNativeApp, useGPS } from '../../../hooks/useGPS';
import api from '../../../lib/api';
import { playNotification,speakAnnouncement,unlockNotificationAudio } from '../../../lib/audio';
import { showToast } from '../../../lib/toast';
import { categoryClass } from '@/lib/categoryLevel';

const DynamicMap = dynamic(() => import('../../../components/map/DynamicMap'), { ssr: false });
/** Resuming farther than this from the pause point shows an informational notice. */
const RESUME_CONFIRM_M = 200;
const PAUSE_REQUEST_TIMEOUT_MS = 15_000;

interface Tugas {
  status: string;
  jalur: string;
  tanggal: string;
  jamMulai: string;
  startPointLat: number;
  startPointLong: number;
  endPointLat: number;
  endPointLong: number;
  startPointName: string;
  endPointName: string;
}

interface EmergencyCategory {
  key: string;
  icon: string;
  label: string;
  color: string;
}

interface ApiErrorResponse {
  message?: string;
}

interface TrainAlert { id: number; trainCode: string; trainName: string; origin: string; destination: string; departureTime: string; arrivalTime: string }
interface NearbyWarning { startPointName: string; endPointName: string; trainDirectionName?: string; id: number; distanceMeters: number; creator: { nama: string; nipp: string } }

// GPS Hook with improved accuracy and reliability
export default function TrackingPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();

  const [status, setStatus] = useState<'pending' | 'active'>('pending');
  const [tugas, setTugas] = useState<Tugas | null>(null);
  const [trackingId, setTrackingId] = useState<number | null>(null);
  const [telemetryStartedAt, setTelemetryStartedAt] = useState(0);
  const telemetryRef = useRef<TelemetryHandle | null>(null);
  const [initialTelemetryState, setInitialTelemetryState] = useState<SpeedState | null>(null);
  const routeSampleAt = useRef(0);
  const [loading, setLoading] = useState(true);
  // Route with pause breaks; the ref mirrors state for timers, handlers and pagehide.
  const [routeDraft, setRouteDraft] = useState<RouteDraft>({ route: [], breaks: [], breakPending: false });
  const routeRef = useRef(routeDraft);
  const setRoute = useCallback((next: RouteDraft) => { routeRef.current = next; setRouteDraft(next); }, []);
  const trackPath = routeDraft.route;

  // Pause: server pauses + local queue (sent in order once online). GPS and timer stop while paused.
  const [serverPauses, setServerPauses] = useState<ServerPause[]>([]);
  const [queuedPauses, setQueuedPauses] = useState<PauseAction[]>([]);
  const [pauseStorageError, setPauseStorageError] = useState(false);
  const [pauseSheetOpen, setPauseSheetOpen] = useState(false);
  const pauseQueueRef = useRef<{ queue: PauseQueue; trackingId: number; token: string } | null>(null);
  const resumedAtRef = useRef(0);
  // Position recorded when Jeda was pressed; the resume notice measures from here. Saved with the route.
  const pausePointRef = useRef<[number, number] | null>(null);
  const pauseClosedRef = useRef(false);
  const activePause = useMemo(() => currentPause(serverPauses, queuedPauses), [serverPauses, queuedPauses]);
  const pauseIntervals = useMemo(() => mergePauses(serverPauses, queuedPauses), [serverPauses, queuedPauses]);
  const isPaused = status === 'active' && activePause !== null;
  // GPS waits for the task (and restored pause) to load so a reopened paused session never starts the watcher.
  const { position: gpsPos, error: gpsError } = useGPS(!loading && !isPaused);
  const [trainAlert, setTrainAlert] = useState<TrainAlert | null>(null);
  const [nearbyWarning, setNearbyWarning] = useState<NearbyWarning | null>(null);
  const [sendingWarning, setSendingWarning] = useState(false);
  const [isKendalaOpen, setIsKendalaOpen] = useState(false);
  const [ttdPetugas, setTtdPetugas] = useState<string | null>(null);
  const { lastGapMs, dismiss: dismissGap } = useBackgroundGap(status === 'active' && !isPaused && !isNativeApp()); // The app keeps GPS running in the background.
  const seenTrainAlerts = useRef<Set<number>>(new Set());
  const seenNearbyWarnings = useRef<Set<number>>(new Set());
  const gpsPosRef = useRef(gpsPos);

  useEffect(() => { gpsPosRef.current = gpsPos; }, [gpsPos]);

  // Timer
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // Identity Verification
  const [isVerified, setIsVerified] = useState(false);
  const [verifyModalOpen, setVerifyModalOpen] = useState(false);
  const [selfie, setSelfie] = useState<PickedPhoto | null>(null);
  const [galleryHint, setGalleryHint] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Emergency Modal
  const [isEmergencyModalOpen, setIsEmergencyModalOpen] = useState(false);
  // Kosong = belum dipilih. 'ringan' bukan key kategori di backend, jadi jangan dijadikan default.
  const [jenisTemuan, setJenisTemuan] = useState('');
  const [deskripsi, setDeskripsi] = useState('');
  const [isSubmittingLaporan, setIsSubmittingLaporan] = useState(false);
  const [emergencyPhotos, setEmergencyPhotos] = useState<DraftPhoto[]>([]);
  const [unsentPhotos, setUnsentPhotos] = useState<{ laporanId: number; photos: DraftPhoto[] }[]>([]);
  const [uploadProgress, setUploadProgress] = useState<{ i: number; n: number } | null>(null);
  const [retrying, setRetrying] = useState(false);

  // Dynamic emergency categories from API
  const [emergencyCategories, setEmergencyCategories] = useState<{ key: string; icon: string; label: string; color: string }[]>([
    { key: 'kerusakan_rel', icon: 'railway_alert', label: 'Kerusakan Rel', color: 'error' },
    { key: 'gangguan_struktur', icon: 'foundation', label: 'Gangguan Struktur Jalur', color: 'error' },
    { key: 'anjlokan_kecelakaan', icon: 'train', label: 'Anjlokan atau Kecelakaan', color: 'error' },
    { key: 'lainnya', icon: 'more_horiz', label: 'Lainnya', color: 'primary' },
  ]);

  // Card minimize state
  const [cardMinimized, setCardMinimized] = useState(false);

  // Stop Confirmation Modal
  const [showStopModal, setShowStopModal] = useState(false);
  const [endSelfie, setEndSelfie] = useState<PickedPhoto | null>(null);
  const [endGalleryHint, setEndGalleryHint] = useState(false);
  const endFileInputRef = useRef<HTMLInputElement>(null);
  const [isStopping, setIsStopping] = useState(false);
  const stopConfirmRef = useRef(false);

  const { active: cameraActive, videoRef: videoRef, open: openCamera, stop: stopCamera, capture: capturePhoto } = useCamera('user', (photo) => setSelfie(photo), () => setGalleryHint(true));

  const { active: endCameraActive, videoRef: endVideoRef, open: openEndCamera, stop: stopEndCamera, capture: captureEndPhoto } = useCamera('user', (photo) => setEndSelfie(photo), () => setEndGalleryHint(true));

  // Temporary deployment-testing bypass. Set the environment variable to false to hide it.
  const [testMode, setTestMode] = useState(false);
  const bypassAvailable = process.env.NEXT_PUBLIC_TRACKING_BYPASS_ENABLED !== 'false';

  // localStorage key for persisting tracking session
  const STORAGE_KEY = `tracking_session_v2:${api.defaults.baseURL}:${params.id}`;

  // Fetch dynamic emergency categories from API
  useEffect(() => {
    api.get('/kategori-temuan').then(res => {
      if (res.data.data && res.data.data.length > 0) {
        setEmergencyCategories(res.data.data.map((k: EmergencyCategory) => ({ key: k.key, icon: k.icon, label: k.label, color: k.color })));
      }
    }).catch(() => { /* keep defaults */ });
  }, []);


  // The legacy route is selected at most once per target interval; speed has its own state.
  // After Lanjutkan the first point starts a new segment (appendRoutePoint), even after minutes without a fix.
  useEffect(() => {
    if (status !== 'active' || isPaused || !gpsPos || gpsPos.accuracy > TELEMETRY.MAX_ACCURACY_M
      || Date.now() - gpsPos.timestamp > TELEMETRY.FRESH_MS
      || gpsPos.timestamp - routeSampleAt.current < TELEMETRY.TELEMETRY_SAMPLE_INTERVAL_MS) return;
    const prev = routeRef.current;
    if (prev.breakPending && gpsPos.timestamp < resumedAtRef.current) return; // last fix from before the pause
    routeSampleAt.current = gpsPos.timestamp;
    const next = appendRoutePoint(prev, [gpsPos.lat, gpsPos.lng]);
    setRoute({ ...compactRouteWithBreaks(next.route, next.breaks), breakPending: false });
    const pausePoint = prev.breakPending ? (pausePointRef.current ?? prev.route.at(-1)) : undefined;
    if (prev.breakPending) pausePointRef.current = null;
    if (pausePoint) {
      const moved = haversineM(pausePoint[0], pausePoint[1], gpsPos.lat, gpsPos.lng);
      if (moved > RESUME_CONFIRM_M) void showConfirm(`Anda ±${(moved / 1000).toFixed(1).replace('.', ',')} km dari titik jeda. Bagian ini tercatat tidak diinspeksi.`, 'Lanjut dari lokasi lain');
    }
  }, [gpsPos, status, isPaused, setRoute]);
  const persistRoute = useCallback(() => {
    if (!trackingId) return;
    const { route, breaks, breakPending } = routeRef.current;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ trackingId, trackPath: route, routeBreaks: breaks, breakPending, pausePoint: pausePointRef.current })); }
    catch { showToast('Jejak peta lokal gagal disimpan. Periksa ruang penyimpanan.', 'warning'); }
  }, [trackingId, STORAGE_KEY]);
  useEffect(() => {
    if (status !== 'active' || !trackingId) return;
    const timer = window.setInterval(persistRoute, 30000);
    window.addEventListener('pagehide', persistRoute);
    return () => { window.clearInterval(timer); window.removeEventListener('pagehide', persistRoute); };
  }, [status, trackingId, persistRoute]);

  // Timer: elapsed = now - start - paused time; it does not tick while paused.
  useEffect(() => {
    if (status !== 'active' || !telemetryStartedAt) return;
    const tick = () => {
      const now = Date.now();
      setElapsed(Math.max(0, Math.floor((now - telemetryStartedAt - pausedMs(pauseIntervals, telemetryStartedAt, now)) / 1000)));
    };
    tick();
    if (isPaused) return;
    timerRef.current = setInterval(tick, 1000);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [status, telemetryStartedAt, pauseIntervals, isPaused]);

  // Poll jadwal kereta saat tracking aktif. Setiap jadwal dibunyikan satu kali
  // per sesi halaman agar PPJ tidak menerima alarm berulang tanpa henti.
  useEffect(() => {
    if (status !== 'active' || isPaused) return;
    const checkTrainAlerts = async () => {
      try {
        const res = await api.get('/tracking/train-alerts');
        const alerts: TrainAlert[] = Array.isArray(res.data.data) ? res.data.data : [];
        const alert = alerts.find(item => !seenTrainAlerts.current.has(item.id));
        if (!alert) return;
        seenTrainAlerts.current.add(alert.id);
        setTrainAlert(alert);
        playNotification('siren');
        speakAnnouncement(`Perhatian. Kereta ${alert.trainName}, rute ${alert.origin} menuju ${alert.destination}, sedang dalam jadwal perjalanan.`);
      } catch { /* polling akan mencoba lagi */ }
    };
    void checkTrainAlerts();
    const interval = window.setInterval(checkTrainAlerts, 30000);
    return () => window.clearInterval(interval);
  }, [status, isPaused]);

  // Poll warning dari PPJ lain berdasarkan posisi GPS terakhir.
  useEffect(() => {
    if (status !== 'active' || isPaused) return;
    const checkNearbyWarnings = async () => {
      const position = gpsPosRef.current;
      if (!position) return;
      try {
        const res = await api.get('/tracking/warnings/nearby', { params: { tugasId: params.id, lat: position.lat, lng: position.lng } });
        const warnings: NearbyWarning[] = Array.isArray(res.data.data) ? res.data.data : [];
        const warning = warnings.find(item => !seenNearbyWarnings.current.has(item.id));
        if (!warning) return;
        seenNearbyWarnings.current.add(warning.id);
        setNearbyWarning(warning);
        playNotification('beep');
        speakAnnouncement(`Warning dari ${warning.creator.nama}. Ada kereta akan lewat dari arah ${warning.trainDirectionName || warning.endPointName}.`);
      } catch { /* polling akan mencoba lagi */ }
    };
    void checkNearbyWarnings();
    const interval = window.setInterval(checkNearbyWarnings, 10000);
    return () => window.clearInterval(interval);
  }, [status, isPaused, params.id]);

  /** Pause queue per API, account and tracking (like telemetry); replayed only with the same account token. */
  const openPauseQueue = useCallback((id: number): PauseAction[] => {
    pauseQueueRef.current = null;
    try {
      const token = localStorage.getItem('token');
      const user = JSON.parse(localStorage.getItem('user') || 'null') as { id?: number } | null;
      if (!user?.id || !token) throw new Error('Akun tidak tersedia');
      const base = new URL(api.defaults.baseURL!, window.location.href).href;
      const queue = new PauseQueue(`pause_queue_v1:${base}:${user.id}:${id}`, localStorage);
      pauseClosedRef.current = false;
      pauseQueueRef.current = { queue, trackingId: id, token };
      setPauseStorageError(queue.storageError);
      return [...queue.actions];
    } catch { setPauseStorageError(true); return []; }
  }, []);

  /** Send queued pause/resume strictly in order; stops at the first failure. */
  const syncPauses = useCallback(async (): Promise<'done' | 'retry' | 'closed'> => {
    const holder = pauseQueueRef.current;
    if (!holder || !holder.queue.actions.length) return 'done';
    const { queue, trackingId: id, token } = holder;
    const result = await queue.flush(async action => {
      if (pauseQueueRef.current !== holder || localStorage.getItem('token') !== token) throw new Error('Akun/sesi berubah');
      const res = action.type === 'pause'
        ? await api.post(`/tracking/pause/${id}`, { reason: action.reason, note: action.note, lat: action.lat, lng: action.lng, pausedAt: action.at }, { timeout: PAUSE_REQUEST_TIMEOUT_MS })
        : await api.post(`/tracking/resume/${id}`, { lat: action.lat, lng: action.lng, resumedAt: action.at }, { timeout: PAUSE_REQUEST_TIMEOUT_MS });
      const data = res.data?.data as { pausedAt: string; resumedAt: string | null; reason: string } | null | undefined;
      setServerPauses(prev => applySentAction(prev, action, data ? { pausedAt: String(data.pausedAt), resumedAt: data.resumedAt ? String(data.resumedAt) : null, reason: String(data.reason) } : null));
    });
    if (pauseQueueRef.current !== holder) return result;
    setQueuedPauses([...queue.actions]);
    setPauseStorageError(queue.storageError);
    // Concurrent awaiters share one flush; react to 'closed' only once.
    if (result === 'closed' && !pauseClosedRef.current) {
      pauseClosedRef.current = true;
      showToast(queue.closedByForceStop ? 'Inspeksi ini sudah dihentikan oleh pengelola.' : 'Sesi inspeksi sudah berakhir.', 'error');
      router.replace(`/inspeksi/${params.id}/selesai`);
    }
    return result;
  }, [router, params.id]);

  // Try right away, every 10 s and when the connection returns.
  useEffect(() => {
    if (status !== 'active' || !trackingId) return;
    const run = () => { if (navigator.onLine) void syncPauses(); };
    run();
    const timer = window.setInterval(run, 10_000);
    window.addEventListener('online', run);
    return () => { window.clearInterval(timer); window.removeEventListener('online', run); };
  }, [status, trackingId, syncPauses]);

  const fetchTugasDetail = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.get(`/tugas/${params.id}`);
      const data = res.data.data;
      setTugas(data);

      // Tracking yang sudah dikirim tidak dapat dibuka kembali saat menunggu approval.
      if (data?.status === 'completed' || data?.status === 'need_approval') {
        router.replace(`/inspeksi/${params.id}/selesai`);
        return;
      }
      if (data?.status === 'missed') {
        // Stay on page but don't allow tracking
      }

      // If tugas is in_progress, ALWAYS try to restore tracking from backend
      if (data?.status === 'in_progress') {
        const trackRes = await api.get(`/tracking/active/${params.id}`).catch(() => null);
        if (trackRes?.data?.trackingId) {
          // Use backend startTime as authoritative source for elapsed time
          const backendStartTime = trackRes.data.startTime
            ? new Date(trackRes.data.startTime).getTime()
            : Date.now();
          const secondsElapsed = Math.floor((Date.now() - backendStartTime) / 1000);

          setTelemetryStartedAt(backendStartTime);
          setInitialTelemetryState(trackRes.data.telemetryState);
          setTestMode(trackRes.data.telemetryTest === true);
          setTrackingId(trackRes.data.trackingId);
          // Pauses from the server plus the local queue: a pause shows the paused screen at once, GPS stays off.
          setServerPauses(Array.isArray(trackRes.data.pauses) ? trackRes.data.pauses : []);
          setQueuedPauses(openPauseQueue(trackRes.data.trackingId));
          setStatus('active');
          setElapsed(secondsElapsed > 0 ? secondsElapsed : 0);
          setIsVerified(true);

          // Try to restore path from localStorage (optional bonus)
          try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved) {
              const session = JSON.parse(saved);
              if (session.trackingId === trackRes.data.trackingId && Array.isArray(session.trackPath) && session.trackPath.length > 0) {
                setRoute({ route: session.trackPath, breaks: normalizeBreaks(session.routeBreaks, session.trackPath.length) ?? [], breakPending: session.breakPending === true });
                const p = session.pausePoint;
                pausePointRef.current = Array.isArray(p) && p.length === 2 && p.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)) ? [p[0], p[1]] : null;
              }
            }
          } catch { /* path will just restart from current position */ }
        }
      }
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  }, [params.id, router, STORAGE_KEY, openPauseQueue, setRoute]);

  useEffect(() => { void fetchTugasDetail(); }, [fetchTugasDetail]);

  const handleStartTracking = async () => {
    unlockNotificationAudio();
    if (!testMode && !isVerified) { setVerifyModalOpen(true); return; }
    if (!gpsPos && !(testMode && tugas)) { showToast('Menunggu sinyal GPS...', 'warning'); return; }

    if (!testMode && isTimeBlocked) {
      const message = timeWindowStatus === 'too_early'
        ? `Tracking baru dibuka pukul ${windowOpenTimeStr} WIB.`
        : 'Waktu tracking telah berakhir.';
      showToast(message, 'error');
      return;
    }
    // A web page cannot keep GPS running with the screen locked or the app in the background; the Android app can.
    if (!isNativeApp() && !(await showConfirm('Selama inspeksi, jangan kunci layar atau pindah aplikasi. Tracking GPS berhenti bila layar mati atau aplikasi diminimalkan.', 'Jaga layar tetap menyala'))) return;

    try {
      const startLat = gpsPos?.lat ?? tugas!.startPointLat;
      const startLng = gpsPos?.lng ?? tugas!.startPointLong;
      const res = await api.post(`/tracking/start/${params.id}`, {
        lat: startLat,
        lng: startLng,
        fotoAwal: selfie?.data,
        fotoAwalSumber: selfie?.sumber,
        bypassMode: testMode,
      });
      const newTrackingId = res.data.trackingId;
      const startedAt = res.data.startTime ? new Date(res.data.startTime).getTime() : Date.now();
      setTelemetryStartedAt(startedAt);
      const initialPath: [number, number][] = [[startLat, startLng]];

      setTrackingId(newTrackingId);
      setServerPauses([]);
      setQueuedPauses(openPauseQueue(newTrackingId));
      setStatus('active');
      setElapsed(0);
      setRoute({ route: initialPath, breaks: [], breakPending: false });
      pausePointRef.current = null;

      // Persist session to localStorage
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify({
        trackingId: newTrackingId,
        startedAt,
        trackPath: initialPath,
        routeBreaks: [],
      })); } catch { showToast('Sesi dimulai, tetapi jejak peta lokal gagal disimpan.', 'warning'); }
    } catch (err: unknown) {
      console.error('Failed to start tracking', err);
      const msg = axios.isAxiosError<ApiErrorResponse>(err)
        ? err.response?.data?.message || 'Gagal memulai inspeksi.'
        : 'Gagal memulai inspeksi.';
      showToast(msg, 'error');
    }
  };

  const handleStopTracking = async () => {
    if (!trackingId) return;
    // Use GPS position, or fallback to last known track point
    const stopLat = gpsPos?.lat
      ?? (trackPath.length > 0 ? trackPath[trackPath.length - 1][0] : null)
      ?? (testMode ? tugas?.endPointLat : null);
    const stopLng = gpsPos?.lng
      ?? (trackPath.length > 0 ? trackPath[trackPath.length - 1][1] : null)
      ?? (testMode ? tugas?.endPointLong : null);
    if (stopLat == null || stopLng == null) { showToast('Tidak ada posisi GPS yang tersedia.', 'warning'); return; }
    try {
      setIsStopping(true);
      // Pending pause/resume go first so the server closes them with the phone's times.
      const pauseResult = await syncPauses();
      if (pauseResult === 'closed') return;
      if (pauseResult === 'retry' || pauseQueueRef.current?.queue.actions.length) throw new Error('Jeda belum tersinkron');
      if (!telemetryRef.current) throw new Error('Telemetri belum siap');
      const telemetryFinal = await telemetryRef.current.flush();
      const finalRoute = appendRoutePoint(routeRef.current, [stopLat, stopLng]);
      const { route: routePath, breaks: routeBreaks } = compactRouteWithBreaks(finalRoute.route, finalRoute.breaks);
      await api.post(`/tracking/stop/${trackingId}`, { lat: stopLat, lng: stopLng, fotoSelesai: endSelfie?.data, fotoSelesaiSumber: endSelfie?.sumber, ttdPetugas, reportedLoss: telemetryFinal.reportedLoss, routePath, routeBreaks, bypassMode: testMode }, { timeout: 20000 });
      if (timerRef.current) clearInterval(timerRef.current);
      localStorage.removeItem(STORAGE_KEY); // Clear persisted session
      router.push(`/inspeksi/${params.id}/selesai`);
    } catch (err) {
      console.error('Failed to stop tracking', err);
      telemetryRef.current?.resume();
      showToast('Belum selesai: sinkronisasi akhir atau finalisasi gagal. Antrean dipertahankan; periksa koneksi dan coba lagi.', 'error');
    } finally {
      setIsStopping(false);
    }
  };

  /** Create laporan with the first photo, then upload the rest one by one. Returns false only if the laporan itself failed. */
  const submitLaporanWithPhotos = async (body: Record<string, unknown>, photos: DraftPhoto[]): Promise<boolean> => {
    let laporanId: number;
    const first = photos[0];
    try {
      const res = await api.post('/laporan', { ...body, fotoUrl: first?.data ?? '', ...(first ? { fotoSumber: first.sumber } : {}) });
      laporanId = res.data.data.id;
    } catch (err) {
      const message = axios.isAxiosError<{ message?: string }>(err) ? err.response?.data?.message : undefined;
      showToast(message || 'Gagal mengirim laporan.', 'error');
      return false;
    }
    const drafts = photos.map((p, i) => (i === 0 ? { ...p, status: 'done' as const } : p));
    if (drafts.length > 1) {
      const total = drafts.length - 1;
      const track = (list: DraftPhoto[]) => setUploadProgress({ i: Math.min(total, list.slice(1).filter(p => p.status === 'done').length + 1), n: total });
      track(drafts);
      const result = await uploadPending(drafts, (p) => api.post(`/laporan/${laporanId}/foto`, { foto: p.data, sumber: p.sumber, clientId: p.clientId }).then(() => undefined), track);
      setUploadProgress(null);
      if (result.closed) showToast('Inspeksi sudah ditutup, foto tidak bisa ditambahkan.', 'warning');
      else if (result.photos.some(p => p.status !== 'done')) {
        setUnsentPhotos(prev => [...prev, { laporanId, photos: result.photos }]);
        showToast('Laporan terkirim, tetapi ada foto yang belum terkirim. Tekan "Coba lagi".', 'warning');
      }
    }
    return true;
  };

  const retryUnsent = async (laporanId: number) => {
    const entry = unsentPhotos.find(u => u.laporanId === laporanId);
    if (!entry || retrying) return;
    setRetrying(true);
    const update = (list: DraftPhoto[]) => setUnsentPhotos(prev => prev.map(u => (u.laporanId === laporanId ? { ...u, photos: list } : u)));
    try {
      const result = await uploadPending(entry.photos, (p) => api.post(`/laporan/${laporanId}/foto`, { foto: p.data, sumber: p.sumber, clientId: p.clientId }).then(() => undefined), update);
      if (result.closed) {
        showToast('Inspeksi sudah ditutup, foto tidak bisa ditambahkan.', 'warning');
        setUnsentPhotos(prev => prev.filter(u => u.laporanId !== laporanId));
      } else if (result.photos.every(p => p.status === 'done')) {
        showToast('Semua foto laporan terkirim.', 'success');
        setUnsentPhotos(prev => prev.filter(u => u.laporanId !== laporanId));
      } else showToast('Sebagian foto masih gagal terkirim.', 'error');
    } finally { setRetrying(false); }
  };

  // Report location: live GPS, else (GPS is off while paused) pause point, last route point, task start point.
  // While paused useGPS keeps its last pre-pause fix, which is stale (the PPJ may have moved), so it is skipped.
  const reportLocation = (): { lat: number; lng: number; approx: string } | null => {
    if (gpsPos && !isPaused) return { lat: gpsPos.lat, lng: gpsPos.lng, approx: '' };
    const p = pausePointRef.current;
    if (p) return { lat: p[0], lng: p[1], approx: ' (lokasi perkiraan: titik jeda, GPS belum tersedia)' };
    const last = routeRef.current.route.at(-1);
    if (last) return { lat: last[0], lng: last[1], approx: ' (lokasi perkiraan: titik terakhir rute, GPS belum tersedia)' };
    if (tugas) return { lat: tugas.startPointLat, lng: tugas.startPointLong, approx: ' (lokasi perkiraan: titik awal tugas, GPS belum tersedia)' };
    return null;
  };

  const handleKirimLaporan = async () => {
    const where = reportLocation();
    if (!trackingId || !where) { showToast('Tracking belum aktif.', 'warning'); return; }
    if (!jenisTemuan) { showToast('Pilih kategori kendala terlebih dahulu.', 'warning'); return; }
    if (isSubmittingLaporan) return;
    setIsSubmittingLaporan(true);
    try {
      const ok = await submitLaporanWithPhotos({ trackingId, jenisTemuan, deskripsi: `${deskripsi}${where.approx}`, lat: where.lat, lng: where.lng }, emergencyPhotos);
      if (ok) {
        showToast('Laporan berhasil dikirim!', 'success');
        setIsEmergencyModalOpen(false);
        setDeskripsi('');
        setEmergencyPhotos([]);
      }
    } finally { setIsSubmittingLaporan(false); }
  };

  const handlePause = (reason: string, note: string) => {
    setPauseSheetOpen(false);
    const holder = pauseQueueRef.current;
    if (!holder) { showToast('Penyimpanan jeda tidak tersedia. Muat ulang aplikasi lalu coba lagi.', 'error'); return; }
    const pos = gpsPosRef.current, last = routeRef.current.route.at(-1);
    const where = pos ? { lat: pos.lat, lng: pos.lng } : last ? { lat: last[0], lng: last[1] } : {};
    pausePointRef.current = where.lat !== undefined && where.lng !== undefined ? [where.lat, where.lng] : null;
    holder.queue.push({ type: 'pause', at: Date.now(), reason, ...(note ? { note } : {}), ...where });
    setQueuedPauses([...holder.queue.actions]);
    setPauseStorageError(holder.queue.storageError);
    setShowStopModal(false);
    stopEndCamera();
    persistRoute();
    void syncPauses();
  };

  const handleResume = () => {
    const holder = pauseQueueRef.current;
    if (!holder) { showToast('Penyimpanan jeda tidak tersedia. Muat ulang aplikasi lalu coba lagi.', 'error'); return; }
    const now = Date.now();
    holder.queue.push({ type: 'resume', at: now });
    resumedAtRef.current = now;
    setRoute({ ...routeRef.current, breakPending: true });
    persistRoute();
    setQueuedPauses([...holder.queue.actions]);
    setPauseStorageError(holder.queue.storageError);
    void syncPauses();
  };

  const handleKirimKendala = async (reason: string, note: string, photos: DraftPhoto[]): Promise<boolean> => {
    const where = reportLocation();
    if (!trackingId || !where) { showToast('Tracking belum aktif.', 'warning'); return false; }
    const ok = await submitLaporanWithPhotos({
      trackingId,
      jenisTemuan: KENDALA_PPJ_KEY,
      deskripsi: `${reason}${note ? `: ${note}` : ''}${where.approx}`,
      lat: where.lat,
      lng: where.lng,
    }, photos);
    if (ok) showToast('Kendala dikirim ke pengelola.', 'success');
    return ok;
  };

  const handleSendNearbyWarning = async () => {
    if (!gpsPos || Date.now() - gpsPos.timestamp > 30_000) {
      showToast('Menunggu posisi GPS terbaru sebelum mengirim warning.', 'warning');
      return;
    }
    try {
      setSendingWarning(true);
      const res = await api.post('/tracking/warnings', { tugasId: params.id, lat: gpsPos.lat, lng: gpsPos.lng });
      playNotification('chime');
      showToast(res.data.message || 'Warning dikirim ke PPJ terdekat di masing-masing arah pada jalur yang sama.', 'success');
    } catch (err: unknown) {
      const message = axios.isAxiosError<ApiErrorResponse>(err) ? err.response?.data?.message : undefined;
      showToast(message || 'Gagal mengirim warning.', 'error');
    } finally {
      setSendingWarning(false);
    }
  };

  const pickFromGallery = async (e: React.ChangeEvent<HTMLInputElement>, apply: (photo: PickedPhoto) => void, stopLive: () => void, clearHint: () => void) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isSupportedImageType(file.type || 'image/jpeg')) { showToast(UNSUPPORTED_PHOTO_MESSAGE, 'error'); return; }
    try {
      apply({ data: await compressImage(file), sumber: 'galeri' });
      clearHint();
      stopLive();
    } catch (err) {
      showToast(err instanceof Error ? err.message : UNSUPPORTED_PHOTO_MESSAGE, 'error');
    }
  };
  const handleGalleryUpload = (e: React.ChangeEvent<HTMLInputElement>) => pickFromGallery(e, setSelfie, stopCamera, () => setGalleryHint(false));

  const confirmVerification = () => {
    setIsVerified(true);
    setVerifyModalOpen(false);
    stopCamera();
  };

  const handleEndGalleryUpload = (e: React.ChangeEvent<HTMLInputElement>) => pickFromGallery(e, setEndSelfie, stopEndCamera, () => setEndGalleryHint(false));

  const formatTime = (s: number) => {
    const h = String(Math.floor(s / 3600)).padStart(2, '0');
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${h}:${m}:${ss}`;
  };

  // Haversine distance in meters


  const GEOFENCE_RADIUS = 500; // meters

  // Recorded distance only: the stretch skipped during a pause is not counted.
  const recordedM = useMemo(() => routeSummary(trackPath, normalizeBreaks(routeDraft.breaks, trackPath.length) ?? []).recordedM, [trackPath, routeDraft.breaks]);
  const totalDistanceKm = (recordedM / 1000).toFixed(2);
  const mapBreaks = useMemo(() => normalizeBreaks(routeDraft.breaks, trackPath.length) ?? [], [trackPath.length, routeDraft.breaks]);
  const pauseLabels = useMemo(() => buildPauseOverview(trackPath, mapBreaks, serverPauses).mapLabels, [trackPath, mapBreaks, serverPauses]);

  const distanceToStart = gpsPos && tugas
    ? haversineM(gpsPos.lat, gpsPos.lng, tugas.startPointLat, tugas.startPointLong)
    : null;
  const routeKm = tugas
    ? (haversineM(tugas.startPointLat, tugas.startPointLong, tugas.endPointLat, tugas.endPointLong) / 1000).toFixed(1)
    : null;
  const withinGeofence = testMode || (distanceToStart !== null && distanceToStart <= GEOFENCE_RADIUS);

  // End point geofence
  const distanceToEnd = gpsPos && tugas
    ? haversineM(gpsPos.lat, gpsPos.lng, tugas.endPointLat, tugas.endPointLong)
    : null;
  const withinEndGeofence = testMode || (distanceToEnd !== null && distanceToEnd <= GEOFENCE_RADIUS);

  // Time-window logic: 1 hour before jam_mulai → 1 hour after jam_mulai
  const isMissed = tugas?.status === 'missed';
  let timeWindowStatus: 'too_early' | 'within' | 'too_late' | 'no_schedule' = 'no_schedule';
  let windowOpenTimeStr = '';
  let windowCloseTimeStr = '';
  let scheduledTimeStr = '';

  if (tugas?.tanggal && tugas?.jamMulai) {
    const [twHours, twMinutes] = tugas.jamMulai.split(':').map(Number);
    const tugasDate = new Date(tugas.tanggal);
    const scheduledTimeUTC = new Date(Date.UTC(
      tugasDate.getUTCFullYear(),
      tugasDate.getUTCMonth(),
      tugasDate.getUTCDate(),
      twHours - 7,
      twMinutes
    ));
    const windowStart = new Date(scheduledTimeUTC.getTime() - 60 * 60 * 1000);
    const windowEnd = new Date(scheduledTimeUTC.getTime() + 60 * 60 * 1000);
    const now = new Date();

    scheduledTimeStr = tugas.jamMulai;
    const wsWIB = new Date(windowStart.getTime() + 7 * 60 * 60 * 1000);
    const weWIB = new Date(windowEnd.getTime() + 7 * 60 * 60 * 1000);
    windowOpenTimeStr = wsWIB.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false });
    windowCloseTimeStr = weWIB.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false });

    if (isMissed || now > windowEnd) {
      timeWindowStatus = 'too_late';
    } else if (now < windowStart) {
      timeWindowStatus = 'too_early';
    } else {
      timeWindowStatus = 'within';
    }
  }

  const isTimeBlocked = timeWindowStatus === 'too_early' || timeWindowStatus === 'too_late';

  if (loading) return (
    <div className="flex h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-md text-on-surface-variant">
        <span className="material-symbols-outlined text-primary text-[48px] animate-spin">refresh</span>
        <p className="font-body-md">Memuat data tugas...</p>
      </div>
    </div>
  );

  const mapLat = gpsPos?.lat ?? -6.1754;
  const mapLng = gpsPos?.lng ?? 106.8272;

  return (
    <div className="bg-surface text-on-surface font-body-lg h-screen w-screen overflow-hidden flex flex-col relative selection:bg-primary-container selection:text-on-primary-container">
      {/* Live Map Background */}
      <div className="absolute inset-0 z-0 w-full h-full">
        <DynamicMap
          lat={mapLat}
          lng={mapLng}
          zoom={status === 'pending' ? 13 : 17}
          trackPath={status === 'active' ? trackPath : undefined}
          routeBreaks={status === 'active' ? mapBreaks : undefined}
          pauseLabels={status === 'active' ? pauseLabels : undefined}
          routeStart={tugas ? { lat: tugas.startPointLat, lng: tugas.startPointLong, name: tugas.startPointName } : undefined}
          routeEnd={tugas ? { lat: tugas.endPointLat, lng: tugas.endPointLong, name: tugas.endPointName } : undefined}
        />
      </div>

      {/* TopAppBar */}
      <header className="top-0 z-50 sticky shadow-sm flex justify-between items-center w-full px-container-padding h-16 bg-surface/80 backdrop-blur-md">
        <Link href="/inspeksi" className="flex items-center justify-center w-10 h-10 rounded-full hover:bg-surface-container-high transition-colors active:scale-95 duration-150 text-primary">
          <span className="material-symbols-outlined">arrow_back</span>
        </Link>
        <h1 className="font-h3 text-h3 text-primary font-bold tracking-tight">
          {status === 'pending' ? (tugas?.jalur || 'RailTrack PPJ') : isPaused ? 'Inspeksi Dijeda' : 'Inspeksi Berlangsung'}
        </h1>
        <div className="w-10" />
      </header>

      {(trainAlert || nearbyWarning || lastGapMs !== null) && (
        <div className="absolute top-20 left-0 right-0 z-50 px-container-padding pointer-events-auto flex flex-col gap-2 items-center">
          {lastGapMs !== null && (
            <div role="alert" className="w-full max-w-xl bg-amber-50 border-2 border-amber-400 rounded-xl shadow-xl p-3 flex items-center gap-3">
              <div className="w-11 h-11 rounded-full bg-amber-500 text-white flex items-center justify-center shrink-0"><span className="material-symbols-outlined">screen_lock_portrait</span></div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-amber-900">Tracking sempat terhenti ±{Math.max(1, Math.round(lastGapMs / 60_000))} menit</p>
                <p className="text-xs text-amber-800">Layar mati atau aplikasi diminimalkan. Jejak pada rentang ini tidak terekam.</p>
              </div>
              <button onClick={dismissGap} aria-label="Tutup" className="text-amber-700"><span className="material-symbols-outlined">close</span></button>
            </div>
          )}
          {trainAlert && (
            <div className="w-full max-w-xl bg-amber-50 border-2 border-amber-400 rounded-xl shadow-xl p-3 flex items-center gap-3">
              <div className="w-11 h-11 rounded-full bg-amber-500 text-white flex items-center justify-center shrink-0"><span className="material-symbols-outlined">train</span></div>
              <div className="flex-1 min-w-0"><p className="font-bold text-amber-900">Kereta Lewat: {trainAlert.trainName}</p><p className="text-xs text-amber-800">{trainAlert.trainCode} · {trainAlert.origin} → {trainAlert.destination} · {trainAlert.departureTime}–{trainAlert.arrivalTime}</p></div>
              <button onClick={() => setTrainAlert(null)} className="text-amber-700"><span className="material-symbols-outlined">close</span></button>
            </div>
          )}
          {nearbyWarning && (
            <div className="w-full max-w-xl bg-blue-50 border-2 border-blue-400 rounded-xl shadow-xl p-3 flex items-center gap-3">
              <div className="w-11 h-11 rounded-full bg-blue-600 text-white flex items-center justify-center shrink-0"><span className="material-symbols-outlined">campaign</span></div>
              <div className="flex-1 min-w-0"><p className="font-bold text-blue-900">Warning dari {nearbyWarning.creator.nama}</p><p className="text-xs text-blue-800">Ada kereta akan lewat dari arah {nearbyWarning.trainDirectionName || nearbyWarning.endPointName}</p></div>
              <button onClick={() => setNearbyWarning(null)} className="text-blue-700"><span className="material-symbols-outlined">close</span></button>
            </div>
          )}
        </div>
      )}

      <main className="flex-1 w-full relative z-10 pointer-events-none">
        {status === 'pending' ? (
          /* Pre-Start Card — collapsible */
          <div className="absolute bottom-24 left-0 w-full px-container-padding pointer-events-auto">
            <div className="bg-surface/90 backdrop-blur-xl rounded-xl shadow-[0px_4px_20px_rgba(0,0,0,0.08)] border border-surface-variant flex flex-col w-full max-w-3xl mx-auto overflow-hidden">
              {/* Card Header — always visible */}
              <div className="flex items-center justify-between p-md">
                <div className="flex items-center gap-sm">
                  <h2 className="font-h3 text-h3 text-on-surface">Inspection Setup</h2>
                  <span className={`font-label-sm text-label-sm px-2 py-1 rounded-full uppercase tracking-wider ${
                    isMissed ? 'bg-rose-500/10 text-rose-600'
                    : timeWindowStatus === 'too_late' ? 'bg-rose-500/10 text-rose-600'
                    : timeWindowStatus === 'too_early' ? 'bg-surface-container-high text-on-surface-variant'
                    : 'bg-primary-container/20 text-primary'
                  }`}>
                    {isMissed ? 'Tidak Selesai' : timeWindowStatus === 'too_late' ? 'Terlewat' : timeWindowStatus === 'too_early' ? 'Belum Waktunya' : 'Siap'}
                  </span>
                </div>
                <button
                  onClick={() => setCardMinimized(m => !m)}
                  className="w-8 h-8 rounded-full flex items-center justify-center bg-surface-container hover:bg-surface-container-high transition-colors text-on-surface-variant"
                  title={cardMinimized ? 'Perluas' : 'Perkecil'}
                >
                  <span className="material-symbols-outlined text-[18px]">
                    {cardMinimized ? 'expand_less' : 'expand_more'}
                  </span>
                </button>
              </div>

              {/* Card Body — collapsible */}
              {!cardMinimized && (
                <div className="flex flex-col gap-md px-md pb-md">
                  <div className="flex flex-col gap-sm">
                    {/* GPS Status */}
                    <div className={`flex items-center gap-md p-sm rounded-lg border ${gpsPos ? 'bg-surface-container-low border-outline-variant/30' : 'bg-error-container/20 border-error/30'}`}>
                      <span className="material-symbols-outlined text-primary" style={gpsPos ? { fontVariationSettings: "'FILL' 1" } : {}}>
                        {gpsPos ? 'check_circle' : 'gps_off'}
                      </span>
                      <div className="flex flex-col">
                        <span className="font-body-md text-body-md text-on-surface font-semibold">
                          {gpsPos ? 'GPS Location Locked' : (gpsError || 'Mencari sinyal GPS...')}
                        </span>
                        <span className="font-label-sm text-label-sm text-on-surface-variant">
                          {gpsPos ? `Accuracy: ±${Math.round(gpsPos.accuracy)}m` : 'Pastikan GPS diaktifkan'}
                        </span>
                      </div>
                    </div>

                    {/* Verifikasi Identitas */}
                    <button
                      onClick={() => { setVerifyModalOpen(true); }}
                      className={`flex items-center justify-between p-sm rounded-lg border transition-colors focus:outline-none ${isVerified ? 'bg-surface-container-low border-outline-variant/30' : 'bg-surface-container-low hover:bg-surface-container border-outline-variant/50'}`}
                    >
                      <div className="flex items-center gap-md">
                        <div className={`w-8 h-8 rounded-full flex items-center justify-center ${isVerified ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container-high text-on-surface-variant'}`}>
                          <span className="material-symbols-outlined text-sm">{isVerified ? 'check' : 'photo_camera'}</span>
                        </div>
                        <span className="font-body-md text-body-md text-on-surface">Verifikasi Identitas</span>
                      </div>
                      {isVerified ? (
                        <span className="text-primary font-label-sm text-label-sm uppercase flex items-center gap-xs">Terverifikasi ✓</span>
                      ) : (
                        <span className="text-on-surface-variant font-label-sm text-label-sm uppercase flex items-center gap-xs">
                          Opsional <span className="material-symbols-outlined text-[16px]">chevron_right</span>
                        </span>
                      )}
                    </button>
                  </div>

                  {/* Route Info */}
                  {tugas && (
                    <div className="bg-surface-container-low rounded-lg p-sm flex items-center gap-sm">
                      <span className="material-symbols-outlined text-primary text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>route</span>
                      <div className="flex-1">
                        <p className="font-label-sm text-[11px] text-on-surface-variant uppercase">Jarak Jalur</p>
                        <p className="font-data-heavy text-on-surface">{routeKm} km</p>
                        <p className="font-label-sm text-[10px] text-on-surface-variant">{tugas.startPointName} → {tugas.endPointName}</p>
                      </div>
                    </div>
                  )}

                  {/* Schedule Info */}
                  {scheduledTimeStr && (
                    <div className={`rounded-lg p-sm border flex items-center gap-sm ${
                      timeWindowStatus === 'within' ? 'bg-primary-container/10 border-primary/30'
                      : timeWindowStatus === 'too_late' || isMissed ? 'bg-rose-50 border-rose-200'
                      : 'bg-amber-50 border-amber-200'
                    }`}>
                      <span className={`material-symbols-outlined text-[20px] ${
                        timeWindowStatus === 'within' ? 'text-primary'
                        : timeWindowStatus === 'too_late' || isMissed ? 'text-rose-500'
                        : 'text-amber-500'
                      }`} style={{ fontVariationSettings: "'FILL' 1" }}>
                        {timeWindowStatus === 'within' ? 'check_circle' : timeWindowStatus === 'too_late' || isMissed ? 'event_busy' : 'schedule'}
                      </span>
                      <div className="flex-1">
                        <p className="font-label-sm text-[11px] text-on-surface-variant uppercase">Jadwal Inspeksi</p>
                        <p className="font-data-heavy text-on-surface">{scheduledTimeStr} WIB</p>
                        <p className={`font-label-sm text-[10px] ${
                          timeWindowStatus === 'within' ? 'text-primary'
                          : timeWindowStatus === 'too_late' || isMissed ? 'text-rose-500'
                          : 'text-amber-600'
                        }`}>
                          {isMissed
                            ? 'Tugas tidak selesai — waktu tracking telah berakhir'
                            : timeWindowStatus === 'too_late'
                            ? `Waktu tracking berakhir pada ${windowCloseTimeStr} WIB`
                            : timeWindowStatus === 'too_early'
                            ? `Tracking dibuka mulai ${windowOpenTimeStr} WIB`
                            : `Tracking tersedia sampai ${windowCloseTimeStr} WIB`
                          }
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Geofencing Distance */}
                  {distanceToStart !== null && (
                    <div className={`rounded-lg p-sm border ${withinGeofence ? 'bg-primary-container/10 border-primary/30' : 'bg-error-container/10 border-error/20'}`}>
                      <div className="flex items-center justify-between mb-xs">
                        <span className="font-label-sm text-[11px] text-on-surface-variant uppercase flex items-center gap-xs">
                          <span className="material-symbols-outlined text-[14px]">{withinGeofence ? 'location_on' : 'near_me'}</span>
                          Jarak ke Titik Awal
                        </span>
                        <span className={`font-label-sm text-[11px] font-bold ${withinGeofence ? 'text-primary' : 'text-error'}`}>
                          {distanceToStart < 1000 ? `${Math.round(distanceToStart)}m` : `${(distanceToStart / 1000).toFixed(1)}km`}
                        </span>
                      </div>
                      <div className="w-full bg-surface-container rounded-full h-1.5 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${withinGeofence ? 'bg-primary' : 'bg-error'}`}
                          style={{ width: `${Math.min(100, (GEOFENCE_RADIUS / Math.max(distanceToStart, 1)) * 100)}%` }}
                        />
                      </div>
                      <p className={`font-label-sm text-[10px] mt-xs ${withinGeofence ? 'text-primary' : 'text-error'}`}>
                        {withinGeofence ? '✓ Anda sudah berada di lokasi, siap mulai!' : `Menuju titik awal, sisa ${GEOFENCE_RADIUS} meter`}
                      </p>
                    </div>
                  )}

                  {/* Temporary deployment testing bypass */}
                  {bypassAvailable && (
                    <button
                      onClick={() => setTestMode(m => !m)}
                      className={`flex items-center justify-between p-sm rounded-lg border transition-colors ${testMode
                          ? 'bg-amber-500/10 border-amber-500/40 text-amber-600'
                          : 'bg-surface-container border-outline-variant text-on-surface-variant'
                        }`}
                    >
                      <span className="flex items-center gap-sm font-label-sm text-[11px]">
                        <span className="material-symbols-outlined text-[16px]">science</span>
                        Bypass Mode (deployment testing)
                      </span>
                      <span className={`w-9 h-5 rounded-full relative transition-colors ${testMode ? 'bg-amber-500' : 'bg-outline-variant'}`}>
                        <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all ${testMode ? 'left-4' : 'left-0.5'}`} />
                      </span>
                    </button>
                  )}

                  <button
                    onClick={handleStartTracking}
                    disabled={!testMode && (!gpsPos || !withinGeofence || isTimeBlocked)}
                    className={`w-full text-on-primary font-body-lg font-semibold h-[48px] rounded-lg flex items-center justify-center gap-sm shadow-md disabled:opacity-50 disabled:cursor-not-allowed transition-all ${
                      isTimeBlocked && !testMode
                        ? 'bg-slate-400'
                        : testMode ? 'bg-amber-500 hover:bg-amber-600' : 'bg-primary hover:bg-surface-tint'
                      }`}
                  >
                    <span className="material-symbols-outlined">
                      {isTimeBlocked && !testMode ? (timeWindowStatus === 'too_late' ? 'event_busy' : 'lock_clock') : 'play_circle'}
                    </span>
                    {testMode
                      ? 'Mulai Tracking (Bypass)'
                      : isMissed
                        ? 'Tugas Tidak Selesai'
                        : timeWindowStatus === 'too_late'
                        ? 'Waktu Tracking Berakhir'
                        : timeWindowStatus === 'too_early'
                          ? `Dibuka Pukul ${windowOpenTimeStr} WIB`
                          : !gpsPos
                            ? 'Menunggu GPS...'
                            : !withinGeofence
                              ? `Mendekat ke Titik Awal (${Math.round(distanceToStart ?? 0)}m)`
                              : 'Mulai Tracking'
                    }
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="fixed top-24 left-container-padding right-container-padding z-40 max-w-sm mx-auto pointer-events-auto">
                <TelemetryCard startedAt={telemetryStartedAt} ref={telemetryRef} trackingId={trackingId!} position={gpsPos} gpsError={gpsError} initialState={initialTelemetryState} isTest={testMode} />
            </div>
            {/* Alert Kereta, Laporan Darurat, Kendala PPJ dan Ganti PPJ dalam satu menu */}
            <ActionMenu
              onAlertKereta={handleSendNearbyWarning}
              onLaporanDarurat={() => setIsEmergencyModalOpen(true)}
              onKendala={() => setIsKendalaOpen(true)}
              sendingAlert={sendingWarning}
              gpsReady={!!gpsPos}
            />
            <KendalaModal open={isKendalaOpen} onClose={() => setIsKendalaOpen(false)} onSubmit={handleKirimKendala} progress={uploadProgress} />

            <PauseSheet open={pauseSheetOpen && !isPaused} onClose={() => setPauseSheetOpen(false)} onConfirm={handlePause} />

            {/* Active Tracking Panel (paused screen while paused; Selesai needs a fresh GPS position, so it is hidden) */}
            {isPaused && activePause ? (
              <PausedScreen since={activePause.since} reason={activePause.reason} synced={queuedPauses.length === 0}
                storageError={pauseStorageError} onResume={handleResume} onEmergency={() => setIsEmergencyModalOpen(true)} />
            ) : (
            <div className="fixed bottom-0 left-0 w-full px-container-padding pb-container-padding z-40 pointer-events-auto">
              <div className="bg-surface/95 backdrop-blur-xl rounded-2xl shadow-[0px_4px_24px_rgba(0,0,0,0.12)] p-md max-w-3xl mx-auto border border-outline-variant/20 flex flex-col gap-md">
                <div className="flex justify-around items-center px-sm">
                  <div className="flex flex-col items-center">
                    <div className="text-on-surface-variant font-label-sm uppercase tracking-wider text-[10px] mb-1">Duration</div>
                    <div className="text-primary font-h2 font-bold tabular-nums">{formatTime(elapsed)}</div>
                  </div>
                  <div className="w-px h-10 bg-outline-variant/50" />
                  <div className="flex flex-col items-center">
                    <div className="text-on-surface-variant font-label-sm uppercase tracking-wider text-[10px] mb-1">Jarak</div>
                    <div className="text-primary font-h2 font-bold tabular-nums">{totalDistanceKm}<span className="text-[12px] font-normal ml-0.5 text-on-surface-variant">km</span></div>
                  </div>
                  <div className="w-px h-10 bg-outline-variant/50" />
                  <div className="flex flex-col items-center">
                    <div className="text-on-surface-variant font-label-sm uppercase tracking-wider text-[10px] mb-1">Accuracy</div>
                    <div className="text-primary font-h2 font-bold tabular-nums">±{gpsPos ? Math.round(gpsPos.accuracy) : '-'}m</div>
                  </div>
                </div>

                <div className="flex gap-sm">
                  <button onClick={() => setPauseSheetOpen(true)} className="flex-1 bg-slate-700 text-white rounded-xl h-[52px] flex items-center justify-center gap-xs font-h3 shadow-sm active:scale-[0.98] transition-transform hover:bg-slate-800">
                    <span className="material-symbols-outlined text-[24px]" style={{ fontVariationSettings: "'FILL' 1" }}>pause_circle</span>
                    Jeda
                  </button>
                  <button onClick={() => setShowStopModal(true)} className="flex-[2] bg-error text-on-error rounded-xl h-[52px] flex items-center justify-center gap-sm font-h3 shadow-sm active:scale-[0.98] transition-transform hover:bg-error/90">
                    <span className="material-symbols-outlined text-[24px]" style={{ fontVariationSettings: "'FILL' 1" }}>stop_circle</span>
                    Selesai Inspeksi
                  </button>
                </div>
              </div>
            </div>
            )}
          </>
        )}
      </main>

      {/* Identity Verification Modal */}
      {verifyModalOpen && (
        <div className="fixed inset-0 z-[60] bg-on-surface/60 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4 pointer-events-auto">
          <div className="bg-surface w-full max-w-lg rounded-t-xl md:rounded-xl shadow-2xl overflow-hidden flex flex-col">
            <div className="bg-primary px-md py-sm flex items-center justify-between">
              <h3 className="font-h3 text-h3 text-on-primary flex items-center gap-sm">
                <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>verified_user</span> Verifikasi Identitas
              </h3>
              <button onClick={() => { setVerifyModalOpen(false); stopCamera(); }} className="text-on-primary/80 hover:text-on-primary">
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="p-md flex flex-col gap-md">
              {/* Hidden file input for gallery */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleGalleryUpload}
              />
              {/* Camera preview, captured photo, or choose options */}
              {selfie?.data ? (
                <div className="relative w-full aspect-[4/3] rounded-xl overflow-hidden">
                  <img src={selfie?.data} alt="Selfie" className="w-full h-full object-cover" />
                  <button onClick={() => { setSelfie(null); }} className="absolute top-2 right-2 bg-surface/80 backdrop-blur-sm rounded-full p-1.5">
                    <span className="material-symbols-outlined text-error">refresh</span>
                  </button>
                </div>
              ) : cameraActive ? (
                <div className="relative w-full aspect-[4/3] bg-black rounded-xl overflow-hidden">
                  <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                  <div className="absolute bottom-3 left-0 right-0 flex justify-center gap-md">
                    <button onClick={capturePhoto} className="w-16 h-16 bg-white rounded-full border-4 border-primary shadow-lg flex items-center justify-center active:scale-90 transition-transform">
                      <span className="material-symbols-outlined text-primary text-[32px]">photo_camera</span>
                    </button>
                    <button onClick={stopCamera} className="w-10 h-10 bg-surface/80 backdrop-blur rounded-full flex items-center justify-center self-center">
                      <span className="material-symbols-outlined text-error text-[20px]">close</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-sm">
                  <p className="font-body-md text-body-md text-on-surface-variant text-center">Ambil foto selfie untuk verifikasi identitas (opsional)</p>
                  <div className="flex gap-sm">
                    <button onClick={openCamera} className="flex-1 h-28 rounded-xl border-2 border-dashed border-primary/40 bg-primary-container/10 flex flex-col items-center justify-center text-primary hover:bg-primary-container/20 transition-colors cursor-pointer gap-1">
                      <span className="material-symbols-outlined text-[32px]">photo_camera</span>
                      <span className="font-label-sm text-label-sm">Buka Kamera</span>
                    </button>
                    <button onClick={() => fileInputRef.current?.click()} className={`flex-1 h-28 rounded-xl border-2 border-dashed border-primary/40 bg-primary-container/10 flex flex-col items-center justify-center text-primary hover:bg-primary-container/20 transition-colors cursor-pointer gap-1${galleryHint ? ' ring-2 ring-amber-400' : ''}`}>
                      <span className="material-symbols-outlined text-[32px]">photo_library</span>
                      <span className="font-label-sm text-label-sm">Pilih dari Galeri</span>
                    </button>
                  </div>
                </div>
              )}
              {/* GPS info */}
              <div className="flex items-center gap-sm p-sm bg-surface-container-low rounded-lg">
                <span className="material-symbols-outlined text-primary text-[20px]">location_on</span>
                <span className="font-label-sm text-label-sm text-on-surface-variant">
                  {gpsPos ? `${gpsPos.lat.toFixed(6)}, ${gpsPos.lng.toFixed(6)} (±${Math.round(gpsPos.accuracy)}m)` : 'Menunggu GPS...'}
                </span>
              </div>
            </div>
            <div className="p-md bg-surface-container-lowest border-t border-surface-variant flex gap-md">
              <button onClick={() => { setVerifyModalOpen(false); stopCamera(); setSelfie(null); }} className="flex-1 py-3 rounded-xl border border-outline text-on-surface font-label-sm hover:bg-surface-container-low">
                Batal
              </button>
              <button onClick={confirmVerification} className="flex-[2] py-3 rounded-xl bg-primary text-on-primary font-label-sm flex items-center justify-center gap-sm shadow-sm">
                <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>check</span> {selfie?.data ? 'Konfirmasi' : 'Lewati Verifikasi'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Foto laporan yang belum terkirim */}
      {unsentPhotos.filter(u => u.photos.some(p => p.status !== 'done')).map(u => {
        const left = u.photos.filter(p => p.status !== 'done').length;
        return (
          <div key={u.laporanId} className="fixed bottom-24 left-0 right-0 z-[55] px-md pointer-events-none flex justify-center">
            <div className="pointer-events-auto bg-amber-50 border border-amber-400 rounded-xl shadow-lg p-sm flex items-center gap-sm max-w-lg w-full">
              <span className="text-[13px] text-on-surface flex-1">{left} foto laporan belum terkirim.</span>
              <button onClick={() => retryUnsent(u.laporanId)} disabled={retrying} className="px-md py-xs rounded-lg bg-amber-500 text-white font-label-sm disabled:opacity-60">
                {retrying ? 'Mengirim...' : 'Coba lagi'}
              </button>
            </div>
          </div>
        );
      })}

      {/* Emergency Modal */}
      {isEmergencyModalOpen && (
        <div className="fixed inset-0 z-[60] bg-on-surface/50 backdrop-blur-sm flex flex-col items-center justify-end md:justify-center p-0 md:p-container-padding pointer-events-auto">
          <div className="bg-surface w-full max-w-lg rounded-t-xl md:rounded-xl shadow-2xl overflow-hidden flex flex-col">
            <div className="bg-error px-md py-sm flex items-center justify-between">
              <h3 className="font-h3 text-h3 text-on-error flex items-center gap-sm">
                <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>warning</span> Lapor Kendala Darurat
              </h3>
              <button onClick={() => { setIsEmergencyModalOpen(false); setEmergencyPhotos([]); }} className="text-on-error/80 hover:text-on-error"><span className="material-symbols-outlined">close</span></button>
            </div>
            <div className="p-md flex flex-col gap-md max-h-[60vh] overflow-y-auto">
              <div className="flex flex-col gap-xs">
                <label className="font-label-sm text-label-sm text-on-surface-variant uppercase">Kategori Kendala</label>
                <div className="grid grid-cols-2 gap-sm">
                  {emergencyCategories.map(c => (
                    <button key={c.key} onClick={() => setJenisTemuan(c.key)}
                      className={`flex flex-col items-center justify-center p-md rounded-xl border-2 transition-colors active:scale-95 ${jenisTemuan === c.key ? categoryClass(c.color).picked : 'border-outline-variant bg-surface-container-lowest text-on-surface'}`}>
                      <span className="material-symbols-outlined text-h1" style={jenisTemuan === c.key ? { fontVariationSettings: "'FILL' 1" } : {}}>{c.icon}</span>
                      <span className="font-label-sm text-label-sm text-center">{c.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-xs">
                <label className="font-label-sm text-label-sm text-on-surface-variant uppercase">Deskripsi Kendala</label>
                <textarea className="bg-surface-container-low border-outline-variant rounded-lg font-body-md text-on-surface focus:ring-2 focus:ring-primary p-sm min-h-[80px] resize-none" placeholder="Jelaskan detail kendala..." value={deskripsi} onChange={(e) => setDeskripsi(e.target.value)} />
              </div>

              {/* Photo Section */}
              <PhotoPicker photos={emergencyPhotos} onChange={setEmergencyPhotos} facingMode="environment" tone="error" />
              <span className="text-[11px] text-on-surface-variant">📍 {gpsPos ? `${gpsPos.lat.toFixed(5)}, ${gpsPos.lng.toFixed(5)}` : 'GPS tidak tersedia'}</span>
            </div>
            <div className="p-md bg-surface-container-lowest border-t border-surface-variant flex gap-md">
              <button onClick={() => setIsEmergencyModalOpen(false)} className="flex-1 py-3 rounded-xl border border-outline text-on-surface font-label-sm hover:bg-surface-container-low">Batal</button>
              <button onClick={handleKirimLaporan} disabled={isSubmittingLaporan} className="flex-[2] py-3 rounded-xl bg-error text-on-error font-label-sm flex items-center justify-center gap-sm shadow-sm disabled:opacity-70">
                <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>send</span>
                {isSubmittingLaporan ? (uploadProgress ? `Mengunggah foto ${uploadProgress.i} dari ${uploadProgress.n}…` : 'Mengirim...') : 'Kirim Laporan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stop Confirmation Modal */}
      {showStopModal && (
        <div className="fixed inset-0 z-[60] bg-on-surface/60 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4 pointer-events-auto">
          <div className="bg-surface w-full max-w-lg rounded-t-xl md:rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="bg-error px-md py-sm flex items-center justify-between shrink-0">
              <h3 className="font-h3 text-h3 text-on-error flex items-center gap-sm">
                <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>stop_circle</span> Selesai Inspeksi
              </h3>
              <button onClick={() => { setShowStopModal(false); stopEndCamera(); setEndSelfie(null);  }} className="text-on-error/80 hover:text-on-error">
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="p-md flex flex-col gap-md overflow-y-auto flex-1">
              {/* Summary */}
              <div className="bg-surface-container-low rounded-xl p-md space-y-sm">
                <p className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Ringkasan Inspeksi</p>
                <div className="grid grid-cols-3 gap-sm">
                  <div className="flex flex-col items-center">
                    <span className="font-label-sm text-[10px] text-on-surface-variant uppercase">Durasi</span>
                    <span className="font-h3 text-on-surface font-bold">{formatTime(elapsed)}</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <span className="font-label-sm text-[10px] text-on-surface-variant uppercase">Jarak</span>
                    <span className="font-h3 text-on-surface font-bold">{totalDistanceKm}<span className="text-[10px] font-normal ml-0.5">km</span></span>
                  </div>
                  <div className="flex flex-col items-center">
                    <span className="font-label-sm text-[10px] text-on-surface-variant uppercase">Akurasi</span>
                    <span className="font-h3 text-on-surface font-bold">±{gpsPos ? Math.round(gpsPos.accuracy) : '-'}m</span>
                  </div>
                </div>
              </div>

              {/* End Geofencing */}
              {distanceToEnd !== null && (
                <div className={`rounded-lg p-sm border ${withinEndGeofence ? 'bg-primary-container/10 border-primary/30' : 'bg-error-container/10 border-error/20'}`}>
                  <div className="flex items-center justify-between mb-xs">
                    <span className="font-label-sm text-[11px] text-on-surface-variant uppercase flex items-center gap-xs">
                      <span className="material-symbols-outlined text-[14px]">{withinEndGeofence ? 'location_on' : 'near_me'}</span>
                      Jarak ke Titik Akhir
                    </span>
                    <span className={`font-label-sm text-[11px] font-bold ${withinEndGeofence ? 'text-primary' : 'text-error'}`}>
                      {distanceToEnd < 1000 ? `${Math.round(distanceToEnd)}m` : `${(distanceToEnd / 1000).toFixed(1)}km`}
                    </span>
                  </div>
                  <div className="w-full bg-surface-container rounded-full h-1.5 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${withinEndGeofence ? 'bg-primary' : 'bg-error'}`}
                      style={{ width: `${Math.min(100, (GEOFENCE_RADIUS / Math.max(distanceToEnd, 1)) * 100)}%` }}
                    />
                  </div>
                  <p className={`font-label-sm text-[10px] mt-xs ${withinEndGeofence ? 'text-primary' : 'text-error'}`}>
                    {withinEndGeofence ? '✓ Anda sudah berada di titik akhir inspeksi' : `Anda belum berada di titik akhir. Radius: ${GEOFENCE_RADIUS}m`}
                  </p>
                </div>
              )}

              {/* End Identity Verification */}
              <div className="flex flex-col gap-sm">
                <p className="font-label-sm text-label-sm text-on-surface-variant uppercase tracking-wider">Verifikasi Identitas Akhir <span className="normal-case text-[10px]">(opsional)</span></p>
                {/* Hidden file input for gallery */}
                <input
                  ref={endFileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleEndGalleryUpload}
                />
                {endSelfie?.data ? (
                  <div className="relative w-full aspect-[4/3] rounded-xl overflow-hidden">
                    <img src={endSelfie?.data} alt="Selfie akhir" className="w-full h-full object-cover" />
                    <button onClick={() => { setEndSelfie(null);  }} className="absolute top-2 right-2 bg-surface/80 backdrop-blur-sm rounded-full p-1.5">
                      <span className="material-symbols-outlined text-error">refresh</span>
                    </button>
                    <div className="absolute bottom-2 left-2 bg-primary/90 text-on-primary px-2 py-1 rounded-full flex items-center gap-1">
                      <span className="material-symbols-outlined text-[14px]">check</span>
                      <span className="font-label-sm text-[10px]">Foto terverifikasi</span>
                    </div>
                  </div>
                ) : endCameraActive ? (
                  <div className="relative w-full aspect-[4/3] bg-black rounded-xl overflow-hidden">
                    <video ref={endVideoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                    <div className="absolute bottom-3 left-0 right-0 flex justify-center gap-md">
                      <button onClick={captureEndPhoto} className="w-16 h-16 bg-white rounded-full border-4 border-error shadow-lg flex items-center justify-center active:scale-90 transition-transform">
                        <span className="material-symbols-outlined text-error text-[32px]">photo_camera</span>
                      </button>
                      <button onClick={stopEndCamera} className="w-10 h-10 bg-surface/80 backdrop-blur rounded-full flex items-center justify-center self-center">
                        <span className="material-symbols-outlined text-error text-[20px]">close</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-sm">
                    <button onClick={openEndCamera} className="flex-1 h-24 rounded-xl border-2 border-dashed border-error/40 bg-error-container/10 flex flex-col items-center justify-center text-error hover:bg-error-container/20 transition-colors cursor-pointer gap-1">
                      <span className="material-symbols-outlined text-[28px]">photo_camera</span>
                      <span className="font-label-sm text-label-sm">Buka Kamera</span>
                    </button>
                    <button onClick={() => endFileInputRef.current?.click()} className={`flex-1 h-24 rounded-xl border-2 border-dashed border-error/40 bg-error-container/10 flex flex-col items-center justify-center text-error hover:bg-error-container/20 transition-colors cursor-pointer gap-1${endGalleryHint ? ' ring-2 ring-amber-400' : ''}`}>
                      <span className="material-symbols-outlined text-[28px]">photo_library</span>
                      <span className="font-label-sm text-label-sm">Pilih dari Galeri</span>
                    </button>
                  </div>
                )}
                {/* GPS info */}
                <div className="flex items-center gap-sm p-sm bg-surface-container-low rounded-lg">
                  <span className="material-symbols-outlined text-primary text-[20px]">location_on</span>
                  <span className="font-label-sm text-label-sm text-on-surface-variant">
                    {gpsPos ? `${gpsPos.lat.toFixed(6)}, ${gpsPos.lng.toFixed(6)} (±${Math.round(gpsPos.accuracy)}m)` : 'Menunggu GPS...'}
                  </span>
                </div>
              </div>

              {/* Tanda tangan online petugas; dicetak di blok pengesahan PDF */}
              <SignaturePad label={`Tanda tangan petugas${testMode ? ' (opsional saat bypass)' : ''}`} onChange={setTtdPetugas} />

              {/* Temporary deployment testing bypass */}
              {bypassAvailable && (
                <button
                  onClick={() => setTestMode(m => !m)}
                  className={`flex items-center justify-between p-sm rounded-lg border transition-colors ${testMode
                      ? 'bg-amber-500/10 border-amber-500/40 text-amber-600'
                      : 'bg-surface-container border-outline-variant text-on-surface-variant'
                    }`}
                >
                  <span className="flex items-center gap-sm font-label-sm text-[11px]">
                    <span className="material-symbols-outlined text-[16px]">science</span>
                    Bypass Mode (deployment testing)
                  </span>
                  <span className={`w-9 h-5 rounded-full relative transition-colors ${testMode ? 'bg-amber-500' : 'bg-outline-variant'}`}>
                    <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all ${testMode ? 'left-4' : 'left-0.5'}`} />
                  </span>
                </button>
              )}
            </div>
            <div className="p-md bg-surface-container-lowest border-t border-surface-variant flex gap-md shrink-0">
              <button onClick={() => { setShowStopModal(false); stopEndCamera(); setEndSelfie(null);  }} className="flex-1 py-3 rounded-xl border border-outline text-on-surface font-label-sm hover:bg-surface-container-low">
                Batal
              </button>
              <button
                onClick={async () => {
                  if (!testMode && !(endSelfie?.data && ttdPetugas)) return;
                  const unsent = unsentPhotos.flatMap(u => u.photos).filter(p => p.status !== 'done').length;
                  if (stopConfirmRef.current) return;
                  stopConfirmRef.current = true;
                  try {
                    if (unsent > 0 && !(await showConfirm(`Masih ada ${unsent} foto laporan yang belum terkirim. Tetap selesaikan inspeksi?`))) return;
                    await handleStopTracking();
                  } finally { stopConfirmRef.current = false; }
                }}
                disabled={(!testMode && (!endSelfie?.data || !withinEndGeofence || !ttdPetugas)) || isStopping}
                className="flex-[2] py-3 rounded-xl bg-error text-on-error font-label-sm flex items-center justify-center gap-sm shadow-sm disabled:opacity-50"
              >
                <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>stop_circle</span>
                {isStopping ? 'Menghentikan...' : 'Konfirmasi Selesai'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Nav */}
      {status === 'pending' && (
        <nav className="fixed bottom-0 w-full z-50 pb-safe bg-surface/80 backdrop-blur-md shadow-[0px_-4px_20px_rgba(0,0,0,0.05)] flex justify-around items-center h-20 px-2 md:hidden">
          <Link href="/inspeksi" className="flex flex-col items-center justify-center bg-primary-container text-on-primary-container rounded-xl px-4 py-1.5 w-20 shadow-sm"><span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>map</span><span className="font-label-sm text-label-sm mt-1">Track</span></Link>
        </nav>
      )}
    </div>
  );
}
