'use client';
import { useCallback,useEffect,useRef,useState } from 'react';
import { CameraSession } from '../lib/cameraSession';
import { showToast } from '../lib/toast';
import { compressImage, type PickedPhoto } from '../lib/imageCompress';

export function useCamera(facingMode: 'user' | 'environment', onCapture: (photo: PickedPhoto) => void, onError?: () => void) {
  const [active, setActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const session = useRef(new CameraSession());
  const busy = useRef(false);
  const mounted = useRef(true);
  const stop = useCallback(() => { session.current.stop(); setActive(false); }, []);
  const open = async () => {
    try {
      const stream = await session.current.open(() => navigator.mediaDevices.getUserMedia({ video: { facingMode } }));
      if (stream) setActive(true);
    } catch { showToast('Kamera tidak dapat dibuka. Gunakan tombol Galeri.', 'error'); onError?.(); }
  };
  useEffect(() => {
    if (!active || !videoRef.current || !session.current.stream) return;
    const video = videoRef.current;
    video.srcObject = session.current.stream;
    void video.play().catch(() => {});
    return () => { video.srcObject = null; };
  }, [active]);
  useEffect(() => { mounted.current = true; const current = session.current; return () => { mounted.current = false; current.stop(); }; }, []);
  const capture = async () => {
    const video = videoRef.current;
    if (busy.current || !video?.videoWidth || !video.videoHeight) return;
    busy.current = true;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext('2d')?.drawImage(video, 0, 0);
      const data = await compressImage(canvas);
      if (mounted.current) onCapture({ data, sumber: 'kamera' });
    } catch { if (mounted.current) showToast('Foto gagal diproses. Coba ambil ulang.', 'error'); }
    finally { busy.current = false; }
    if (mounted.current) stop();
  };
  return { active, videoRef, open, stop, capture };
}
