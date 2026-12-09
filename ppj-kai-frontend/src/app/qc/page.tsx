'use client';
import TelemetryDetail from '../../components/admin/TelemetryDetail';
import { KENDALA_PPJ_KEY,KENDALA_PPJ_LABEL,petugasColor } from '../../../../shared/display';

import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useCallback,useEffect,useMemo,useState } from 'react';
import LiveStatusBadge from '../../components/map/LiveStatusBadge';
import CollapsiblePanel from '../../components/map/CollapsiblePanel';
import WarningReportPanel from '../../components/qc/WarningReportPanel';
import QcReportHistory from '../../components/qc/QcReportHistory';
import { useLivePositions } from '../../hooks/useLivePositions';
import LaporanPhotos from '../../components/common/LaporanPhotos';
import api from '../../lib/api';
import { STATIONS } from '../../lib/stations';

const AdminMap = dynamic(() => import('../../components/map/AdminMap'), { ssr: false });

// ─── Types ──────────────────────────────────────────────────────────────────

interface Tugas {
  id: number;
  jalur: string;
  tanggal: string;
  startPointLat: number;
  startPointLong: number;
  endPointLat: number;
  endPointLong: number;
  startPointName: string;
  endPointName: string;
  status: string;
  user: { nama: string; nipp: string };
  tracking?: {
    id: number;
    startTime: string;
    endTime: string;
    durasi: number;
    status: string;
    approvalStatus?: string;
    rejectionReason?: string | null;
    forcedStopAt?: string | null;
    laporan: Emergency[];
  }[];
}

interface Emergency {
  id: number;
  latitude: number;
  longitude: number;
  jenisTemuan: string;
  deskripsi: string;
  foto: string | null;
  fotoSumber?: string | null;
  fotoLain?: { id: number; urutan: number; sumber: string | null }[];
  _count?: { fotoLain: number };
  createdAt: string;
  tracking?: {
    tugas: {
      jalur: string;
      user: { nama: string; nipp: string };
    };
  };
}


interface Stats {
  totalPetugas: number;
  tugasAktif: number;
  tugasSelesai: number;
  laporanDarurat: number;
}

// ─── Helpers ────────────────────────────────────────────────────────────────



const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending',
  in_progress: 'Berlangsung',
  need_approval: 'Butuh Approval',
  completed: 'Selesai',
  rejected: 'Ditolak',
};
const STATUS_COLOR: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  in_progress: 'bg-blue-50 text-blue-700 border-blue-200',
  need_approval: 'bg-amber-100 text-amber-800 border-amber-300',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-700 border-rose-200',
};

const DEFAULT_JENIS_LABEL: Record<string, string> = {
  kerusakan_rel: 'Kerusakan Rel',
  gangguan_struktur: 'Gangguan Struktur Jalur',
  anjlokan_kecelakaan: 'Anjlokan atau Kecelakaan',
  lainnya: 'Lainnya',
  [KENDALA_PPJ_KEY]: KENDALA_PPJ_LABEL,
};

type QcMenu = 'live' | 'tugas' | 'riwayat';

// ─── Component ──────────────────────────────────────────────────────────────

export default function QCPage() {
  const router = useRouter();
  const [user, setUser] = useState<{
    nama: string;
    role: string;
    wilayahAssignments?: { wilayah: { kode: string; nama: string; stations: string } }[];
  } | null>(null);
  const [refreshingDashboard, setRefreshingDashboard] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [tugas, setTugas] = useState<Tugas[]>([]);
  const [emergencies, setEmergencies] = useState<Emergency[]>([]);
  const [activeMenu, setActiveMenu] = useState<QcMenu>('live');
  const { positions: livePositions, error: liveError, lastUpdatedAt: liveUpdatedAt } = useLivePositions(!!user && activeMenu === 'live');
  const [telemetryId, setTelemetryId] = useState<number | null>(null);
  const [selectedJalur, setSelectedJalur] = useState<string>('__all__');
  const [selectedEmergency, setSelectedEmergency] = useState<Emergency | null>(null);
  const [loading, setLoading] = useState(true);
  const [jenisLabel, setJenisLabel] = useState<Record<string, string>>(DEFAULT_JENIS_LABEL);
  const [showWarnings, setShowWarnings] = useState(false);
  const closeWarnings = useCallback(() => setShowWarnings(false), []);

  // ─── Data Fetching ──────────────────────────────────────────────────────
  const fetchAll = useCallback(async () => {
    setRefreshingDashboard(true);
    try {
      const results = await Promise.allSettled([
        api.get('/admin/stats', { timeout: 12000 }).then(res => setStats(res.data.data)),
        api.get('/admin/tugas', { params: { summary: true }, timeout: 12000 }).then(res => setTugas(res.data.data)),
        api.get('/admin/emergency', { timeout: 12000 }).then(res => setEmergencies(res.data.data)),
        ]);
      for (const result of results) if (result.status === 'rejected') console.error('QC refresh failed:', result.reason);
    } finally { setLoading(false); setRefreshingDashboard(false); }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([
      api.get('/auth/me', { signal: controller.signal }).then(res => setUser(res.data.user)),
      api.get('/kategori-temuan', { signal: controller.signal }).then(res => {
        const categories: {key:string;label:string}[] = res.data.data;
        if (categories.length) setJenisLabel({ [KENDALA_PPJ_KEY]: KENDALA_PPJ_LABEL, ...Object.fromEntries(categories.map(category => [category.key, category.label])) });
      }),
    ]);
    return () => controller.abort();
  }, []);

  useEffect(() => { void fetchAll(); }, [fetchAll]);

  const handleMapEmergencyClick = useCallback((em: {id: number}) => { setSelectedEmergency(emergencies.find(e => e.id === em.id) || null); }, [emergencies]);

  const handleLogout = () => {
    setUser(null);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    router.replace('/login');
  };

  // ─── Derived Data ─────────────────────────────────────────────────────────

  // Build unique jalur list from user's wilayahAssignments
  const wilayahList = useMemo(() => {
    if (!user?.wilayahAssignments) return [];
    return user.wilayahAssignments.map(a => ({
      kode: a.wilayah.kode,
      nama: a.wilayah.nama,
      stations: JSON.parse(a.wilayah.stations || '[]') as string[],
      label: `${a.wilayah.kode} ${a.wilayah.nama}`,
    })).sort((a, b) => a.kode.localeCompare(b.kode));
  }, [user]);

  // Filter tugas by selected wilayah
  const filteredTugas = useMemo(() => {
    if (selectedJalur === '__all__') return tugas;
    const selectedWilayah = wilayahList.find(w => w.kode === selectedJalur);
    if (!selectedWilayah) return tugas;
    return tugas.filter(t => selectedWilayah.stations.some(s => t.jalur.includes(s)));
  }, [tugas, selectedJalur, wilayahList]);

  // Filter emergencies by selected wilayah
  const filteredEmergencies = useMemo(() => {
    if (selectedJalur === '__all__') return emergencies;
    const selectedWilayah = wilayahList.find(w => w.kode === selectedJalur);
    if (!selectedWilayah) return emergencies;
    return emergencies.filter(e => {
      const jalur = e.tracking?.tugas?.jalur;
      if (!jalur) return false;
      return selectedWilayah.stations.some(s => jalur.includes(s));
    });
  }, [emergencies, selectedJalur, wilayahList]);

  // Map data props
  const mapEmergencies = useMemo(() => filteredEmergencies.map(e => ({
    id: e.id,
    latitude: e.latitude,
    longitude: e.longitude,
    jenisTemuan: e.jenisTemuan,
    deskripsi: e.deskripsi,
    foto: e.foto,
    createdAt: e.createdAt,
    petugasNama: e.tracking?.tugas?.user?.nama,
    jalur: e.tracking?.tugas?.jalur,
  })), [filteredEmergencies]);

  const mapTasks = useMemo(() => filteredTugas.map(t => ({
    id: t.id,
    jalur: t.jalur,
    startPointLat: t.startPointLat,
    startPointLong: t.startPointLong,
    endPointLat: t.endPointLat,
    endPointLong: t.endPointLong,
    startPointName: t.startPointName,
    endPointName: t.endPointName,
    status: t.status,
    petugasNama: t.user?.nama,
    petugasNipp: t.user?.nipp,
  })), [filteredTugas]);

  // Filter live positions by selected wilayah
  const filteredLivePositions = useMemo(() => {
    if (selectedJalur === '__all__') return livePositions;
    const selectedWilayah = wilayahList.find(w => w.kode === selectedJalur);
    if (!selectedWilayah) return livePositions;
    return livePositions.filter(p =>
      selectedWilayah.stations.some(s => p.jalur.includes(s))
    );
  }, [livePositions, selectedJalur, wilayahList]);

  // Compute maxBounds from QC's wilayah stations
  const maxBounds = useMemo<[[number, number], [number, number]] | undefined>(() => {
    if (!user?.wilayahAssignments || user.wilayahAssignments.length === 0) return undefined;

    let targetStations: string[] = [];
    if (selectedJalur === '__all__') {
      // Collect all station names from all wilayah assignments
      for (const a of user.wilayahAssignments) {
        try {
          const parsed = JSON.parse(a.wilayah.stations || '[]') as string[];
          targetStations.push(...parsed);
        } catch { /* skip */ }
      }
    } else {
      const selectedWilayah = wilayahList.find(w => w.kode === selectedJalur);
      if (selectedWilayah) {
        targetStations = selectedWilayah.stations;
      }
    }

    if (targetStations.length === 0) return undefined;
    // Match station names to coordinates
    const matchedStations = STATIONS.filter(s => targetStations.includes(s.name));
    if (matchedStations.length === 0) return undefined;
    // Compute bounding box with padding
    const PAD = 0.04; // ~4.4 km padding
    const lats = matchedStations.map(s => s.lat);
    const lngs = matchedStations.map(s => s.lng);
    return [
      [Math.min(...lats) - PAD, Math.min(...lngs) - PAD],
      [Math.max(...lats) + PAD, Math.max(...lngs) + PAD],
    ];
  }, [user, selectedJalur, wilayahList]);

  // Stats summary for active filtered view
  const filteredStats = useMemo(() => {
    const aktif = filteredTugas.filter(t => t.status === 'in_progress').length;
    const pending = filteredTugas.filter(t => t.status === 'pending').length;
    const selesai = filteredTugas.filter(t => t.status === 'completed').length;
    const darurat = filteredEmergencies.length;
    return { aktif, pending, selesai, darurat };
  }, [filteredTugas, filteredEmergencies]);

  // ─── Render ───────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#F8FAFC]">
        <div className="flex flex-col items-center gap-4">
          <span className="material-symbols-outlined text-primary text-[48px] animate-spin">refresh</span>
          <p className="text-slate-500 font-medium text-sm">Memuat data Quality Control...</p>
        </div>
      </div>
    );
  }

  const navButton = (key: QcMenu, icon: string, label: string, title: string) => (
    <button
      key={key}
      onClick={() => setActiveMenu(key)}
      aria-current={activeMenu === key ? 'page' : undefined}
      className={`w-16 h-12 md:w-14 md:h-14 rounded-2xl flex flex-col items-center justify-center gap-0.5 transition-all duration-200 ${
        activeMenu === key
          ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/25'
          : 'bg-transparent text-slate-500 hover:bg-slate-100 hover:text-slate-700'
      }`}
      title={title}
    >
      <span className="material-symbols-outlined text-[20px] md:text-[22px]">{icon}</span>
      <span className="text-[9px] font-bold uppercase tracking-wider leading-none">{label}</span>
    </button>
  );

  const wilayahSelect = (
    <select
      value={selectedJalur}
      onChange={e => setSelectedJalur(e.target.value)}
      aria-label="Filter wilayah"
      className="border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800 bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none font-medium shadow-sm cursor-pointer"
    >
      <option value="__all__">Semua Jalur ({tugas.length} tugas)</option>
      {wilayahList.map(w => {
        const count = tugas.filter(t => w.stations.some(s => t.jalur.includes(s))).length;
        return <option key={w.kode} value={w.kode}>{w.label} ({count} tugas)</option>;
      })}
    </select>
  );

  return (
    <div className="h-screen flex flex-col bg-[#F8FAFC] font-sans overflow-hidden">
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <header className="h-14 bg-white/95 backdrop-blur-md border-b border-slate-200 flex items-center justify-between px-5 shrink-0 z-50 shadow-sm">
        <div className="flex items-center gap-3">
          <img src="/logo-kai.png" alt="KAI Logo" className="h-7 w-auto object-contain" />
          <div className="h-5 w-px bg-slate-200 hidden sm:block"></div>
          <h1 className="font-extrabold text-slate-800 tracking-tight text-sm hidden sm:block">
            Quality Control <span className="text-primary">PPJ</span>
          </h1>
          <span className="ml-1 px-2 py-0.5 text-white font-bold text-[9px] rounded uppercase tracking-widest shadow-sm bg-indigo-600">
            QC
          </span>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 bg-indigo-100 text-indigo-700 rounded-full flex items-center justify-center font-bold text-xs border border-indigo-200">
              {user?.nama?.substring(0, 2).toUpperCase() || 'QC'}
            </div>
            <span className="hidden md:block font-bold text-slate-700 text-sm">{user?.nama}</span>
          </div>
          <div className="w-px h-5 bg-slate-200"></div>
          <button onClick={() => setShowWarnings(true)} title="Laporan warning PPJ" className="flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-900">
            <span className="material-symbols-outlined text-[18px]">campaign</span><span className="hidden sm:inline">Warning</span>
          </button>
          <button disabled={refreshingDashboard} onClick={() => void fetchAll()} title="Segarkan tugas dan laporan" className="text-xs font-semibold text-slate-500 disabled:opacity-50">{refreshingDashboard ? 'Memuat…' : 'Segarkan'}</button>
          <button onClick={handleLogout} className="flex items-center gap-1.5 text-slate-400 hover:text-rose-600 transition-colors" title="Logout">
            <span className="material-symbols-outlined text-[20px]">logout</span>
          </button>
        </div>
      </header>

      <WarningReportPanel open={showWarnings} onClose={closeWarnings} />

      <div className="flex flex-col-reverse md:flex-row flex-1 overflow-hidden relative pb-[60px] md:pb-0">
        {/* ── Bottom / Vertical Sidebar Nav (same pattern as Super Admin) ── */}
        <nav className="fixed md:static bottom-0 left-0 right-0 h-[60px] md:h-auto md:w-[72px] bg-white border-t md:border-t-0 md:border-r border-slate-200 flex flex-row md:flex-col items-center justify-center md:justify-start py-2 md:py-4 px-1 md:px-0 gap-2 shrink-0 z-40">
          {navButton('live', 'map', 'Live', 'Live View')}
          {navButton('tugas', 'assignment', 'Tugas', 'Daftar Tugas')}
          {navButton('riwayat', 'history', 'Riwayat', 'Riwayat Laporan')}
        </nav>

        {/* ── LIVE VIEW ──────────────────────────────────────────────────── */}
        {activeMenu === 'live' && (
          <main className="flex-1 overflow-hidden relative isolate m-3 md:m-4 bg-white rounded-xl border border-slate-200 shadow-sm">
            <AdminMap
              emergencies={mapEmergencies}
              tasks={mapTasks}
              livePositions={filteredLivePositions} monitoringError={liveError}
              maxBounds={maxBounds}
              onEmergencyClick={handleMapEmergencyClick}
            />

            {/* Filter Jalur + Stats */}
            <div className="absolute top-4 left-4 z-[1000] flex flex-col gap-3 max-w-[340px]">
              <div className="bg-white/95 backdrop-blur-md rounded-xl shadow-lg border border-slate-200 p-3 flex flex-col">
                <label className="text-[9px] font-bold text-slate-500 uppercase tracking-widest mb-1.5 flex items-center gap-1">
                  <span className="material-symbols-outlined text-indigo-600 text-[14px]">route</span>
                  Filter Jalur
                </label>
                {wilayahSelect}
                <div className="flex items-center gap-2 mt-2.5 flex-wrap">
                  <div className="flex items-center gap-1 bg-blue-50 border border-blue-100 rounded-md px-2 py-1">
                    <div className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></div>
                    <span className="text-[10px] font-bold text-blue-700">{filteredStats.aktif} Aktif</span>
                  </div>
                  <div className="flex items-center gap-1 bg-amber-50 border border-amber-100 rounded-md px-2 py-1">
                    <div className="w-1.5 h-1.5 rounded-full bg-amber-500"></div>
                    <span className="text-[10px] font-bold text-amber-700">{filteredStats.pending} Pending</span>
                  </div>
                  <div className="flex items-center gap-1 bg-emerald-50 border border-emerald-100 rounded-md px-2 py-1">
                    <div className="w-1.5 h-1.5 rounded-full bg-emerald-500"></div>
                    <span className="text-[10px] font-bold text-emerald-700">{filteredStats.selesai} Selesai</span>
                  </div>
                  {filteredStats.darurat > 0 && (
                    <div className="flex items-center gap-1 bg-rose-50 border border-rose-100 rounded-md px-2 py-1">
                      <span className="text-rose-500 text-[10px]">⚠</span>
                      <span className="text-[10px] font-bold text-rose-700">{filteredStats.darurat} Insiden</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="absolute top-4 right-4 z-[1000]">
              <LiveStatusBadge lastUpdatedAt={liveUpdatedAt} error={liveError} />
            </div>

            <CollapsiblePanel title="Legenda Visual" icon="legend_toggle" className="absolute bottom-4 left-4 z-[1000]">
            <div className="bg-white/95 backdrop-blur-md rounded-xl p-3 pr-9 shadow-md border border-slate-200">
              <p className="text-slate-500 uppercase font-bold text-[9px] tracking-widest mb-2">Legenda Visual</p>
              <div className="flex flex-col gap-2">
                {[
                  ['#94a3b8', 'Tugas Pending'],
                  ['#005bac', 'Tugas Aktif'],
                  ['#22c55e', 'Selesai'],
                ].map(([c, l]) => (
                  <div key={l} className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-sm shadow-sm" style={{ background: c }} />
                    <span className="text-slate-700 text-[11px] font-semibold">{l}</span>
                  </div>
                ))}
                <div className="flex items-center gap-2 mt-1 pt-2 border-t border-slate-100">
                  <span className="text-rose-500 font-bold text-[14px] leading-none w-3 text-center">⚠</span>
                  <span className="text-slate-700 text-[11px] font-semibold">Laporan Darurat</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full bg-indigo-500 shadow-sm relative">
                    <div className="absolute inset-0 rounded-full bg-indigo-400 animate-ping opacity-40"></div>
                  </div>
                  <span className="text-slate-700 text-[11px] font-semibold">Posisi Petugas (Live)</span>
                </div>
              </div>
            </div>
            </CollapsiblePanel>

            <div className="absolute bottom-4 right-4 bg-white/95 backdrop-blur-md rounded-xl shadow-md border border-slate-200 z-[1000]">
              <div className="flex items-center divide-x divide-slate-100">
                {[
                  { icon: 'group', value: stats?.totalPetugas ?? '-', label: 'Petugas', color: 'text-blue-600' },
                  { icon: 'task_alt', value: stats?.tugasAktif ?? '-', label: 'Aktif', color: 'text-amber-600' },
                  { icon: 'check_circle', value: stats?.tugasSelesai ?? '-', label: 'Selesai', color: 'text-emerald-600' },
                  { icon: 'emergency', value: stats?.laporanDarurat ?? '-', label: 'Darurat', color: 'text-rose-600' },
                ].map(s => (
                  <div key={s.label} className="flex flex-col items-center px-4 py-2.5">
                    <span className={`material-symbols-outlined text-[16px] ${s.color} mb-0.5`}>{s.icon}</span>
                    <p className="font-extrabold text-slate-800 text-sm leading-none">{s.value}</p>
                    <p className="text-[8px] text-slate-500 uppercase tracking-widest font-bold mt-0.5">{s.label}</p>
                  </div>
                ))}
              </div>
            </div>
          </main>
        )}

        {/* ── TUGAS VIEW ─────────────────────────────────────────────────── */}
        {activeMenu === 'tugas' && (
          <main className="flex-1 overflow-y-auto m-3 md:m-4 bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="p-4 md:p-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
                <div>
                  <h2 className="text-lg font-extrabold text-slate-800 mb-1 tracking-tight">Daftar Tugas</h2>
                  <p className="text-sm text-slate-500">
                    {filteredTugas.length} tugas · {filteredStats.aktif} aktif · {filteredStats.pending} pending · {filteredStats.selesai} selesai
                  </p>
                </div>
                {wilayahSelect}
              </div>
              {filteredTugas.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <span className="material-symbols-outlined text-slate-200 text-6xl mb-4">assignment</span>
                  <p className="text-slate-500 font-medium">Belum ada tugas pada jalur ini.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                  {filteredTugas.map(t => (
                    <div key={t.id} className="bg-slate-50 rounded-xl p-4 border border-slate-200 flex flex-col gap-2">
                      <div className="flex justify-between items-start gap-2">
                        <p className="font-bold text-slate-800 text-sm leading-snug flex-1">{t.jalur}</p>
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider border shrink-0 ${STATUS_COLOR[t.status] ?? 'bg-slate-50 text-slate-600 border-slate-200'}`}>
                          {STATUS_LABEL[t.status] ?? t.status}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div
                          className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[8px] font-bold shrink-0"
                          style={{ background: petugasColor(t.user?.nipp || '') }}
                        >
                          {t.user?.nama?.substring(0, 2).toUpperCase()}
                        </div>
                        <span className="text-xs text-slate-600 font-medium truncate">{t.user?.nama} · {t.user?.nipp}</span>
                      </div>
                      <div className="flex items-center justify-between text-xs text-slate-500 font-medium">
                        <span>{new Date(t.tanggal).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span>
                        {t.tracking?.[0]?.id && (
                          <button className="flex items-center gap-1 text-indigo-700 font-semibold hover:underline" onClick={() => setTelemetryId(t.tracking![0].id)}>
                            <span className="material-symbols-outlined text-[16px]">speed</span>Kecepatan
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </main>
        )}

        {/* ── RIWAYAT LAPORAN VIEW ───────────────────────────────────────── */}
        {activeMenu === 'riwayat' && (
          <main className="flex-1 overflow-y-auto m-3 md:m-4 bg-white rounded-xl border border-slate-200 shadow-sm">
            <QcReportHistory tugas={filteredTugas} wilayahFilter={wilayahSelect} />
          </main>
        )}
      </div>

      {/* ── Emergency Detail Modal ──────────────────────────────────────── */}
      {selectedEmergency && (
        <div className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="bg-rose-600 px-6 py-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-white flex items-center gap-3 tracking-wide">
                <span className="material-symbols-outlined text-[20px]">warning</span> DETAIL INSIDEN
              </h3>
              <button onClick={() => setSelectedEmergency(null)} className="text-white/70 hover:text-white transition-colors">
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <LaporanPhotos key={selectedEmergency.id} laporanId={selectedEmergency.id} first={{ data: selectedEmergency.foto, sumber: selectedEmergency.fotoSumber ?? null }} extra={selectedEmergency.fotoLain ?? []} source="admin" />
            <div className="p-6 space-y-5">
              <div className="flex justify-between items-center border-b border-slate-100 pb-3">
                <span className="bg-rose-100 text-rose-700 px-3 py-1 rounded-md text-xs font-extrabold uppercase tracking-widest">
                  {jenisLabel[selectedEmergency.jenisTemuan] ?? selectedEmergency.jenisTemuan}
                </span>
                <span className="text-xs font-semibold text-slate-500">
                  {new Date(selectedEmergency.createdAt).toLocaleString('id-ID')}
                </span>
              </div>
              {selectedEmergency.deskripsi && (
                <div className="bg-slate-50 rounded-xl p-4 border border-slate-200">
                  <p className="text-sm text-slate-700 leading-relaxed font-medium">{selectedEmergency.deskripsi}</p>
                </div>
              )}
              <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 shadow-inner space-y-3">
                <div className="flex justify-between items-center">
                  <p className="text-[10px] text-slate-500 uppercase tracking-widest font-bold">Pelapor</p>
                  <p className="text-sm font-bold text-slate-800">{selectedEmergency.tracking?.tugas?.user?.nama}</p>
                </div>
                <div className="flex justify-between items-center">
                  <p className="text-[10px] text-slate-500 uppercase tracking-widest font-bold">Jalur</p>
                  <p className="text-sm font-bold text-slate-800 text-right">{selectedEmergency.tracking?.tugas?.jalur}</p>
                </div>
                <div className="flex justify-between items-center">
                  <p className="text-[10px] text-slate-500 uppercase tracking-widest font-bold">GPS</p>
                  <p className="text-xs font-bold text-slate-700 font-mono bg-white border border-slate-200 px-2 py-0.5 rounded shadow-sm">
                    {selectedEmergency.latitude.toFixed(6)}, {selectedEmergency.longitude.toFixed(6)}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {telemetryId !== null && <div className="fixed inset-0 z-[9999] bg-slate-900/60 flex items-center justify-center p-4">
        <div className="bg-white p-4 rounded-xl w-full max-w-lg max-h-[80vh] overflow-auto">
          <button onClick={() => setTelemetryId(null)} className="float-right text-sm underline">Tutup</button>
          <h2 className="font-bold">Detail kecepatan</h2><TelemetryDetail key={telemetryId} trackingId={telemetryId} />
        </div>
      </div>}
    </div>
  );
}
