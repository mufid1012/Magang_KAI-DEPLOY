'use client';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { isNativeApp } from '../../hooks/useGPS';

const TRIGGER_PX = 70;

/** Starts on something that is itself scrolled or is a map: let that element handle the drag. */
function blocked(target: EventTarget | null) {
  for (let el = target as HTMLElement | null; el && el !== document.body; el = el.parentElement) {
    if (el.scrollTop > 0 || el.classList.contains('leaflet-container')) return true;
  }
  return false;
}

/**
 * Pull down at the top of the page to reload, only in the Android app (its WebView has no pull-to-refresh,
 * unlike Chrome). Off on a running inspection page, where a reload would interrupt tracking.
 */
export default function PullToRefresh() {
  const pathname = usePathname();
  const [pull, setPull] = useState(0);
  const enabled = !/^\/inspeksi\/[^/]+/.test(pathname ?? '');

  useEffect(() => {
    if (!enabled || !isNativeApp()) return;
    let startY: number | null = null, distance = 0;
    const start = (e: TouchEvent) => {
      startY = e.touches.length === 1 && window.scrollY <= 0 && !blocked(e.target) ? e.touches[0].clientY : null;
      distance = 0;
    };
    const move = (e: TouchEvent) => {
      if (startY === null) return;
      distance = Math.max(0, Math.min((e.touches[0].clientY - startY) / 2, TRIGGER_PX + 20));
      setPull(distance);
    };
    const end = () => {
      if (startY !== null && distance >= TRIGGER_PX) window.location.reload();
      else setPull(0);
      startY = null;
    };
    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', end);
    window.addEventListener('touchcancel', end);
    return () => {
      window.removeEventListener('touchstart', start); window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', end); window.removeEventListener('touchcancel', end);
      setPull(0);
    };
  }, [enabled]);

  if (pull <= 0) return null;
  const ready = pull >= TRIGGER_PX;
  return (
    <div aria-hidden className="fixed left-1/2 z-[9999] -translate-x-1/2 rounded-full bg-white shadow-md p-2 pointer-events-none"
      style={{ top: pull - 24 }}>
      <span className={`material-symbols-outlined block ${ready ? 'text-[#005bac]' : 'text-slate-400'}`}
        style={{ transform: `rotate(${pull * 4}deg)` }}>refresh</span>
    </div>
  );
}
