'use client';
import { useState } from 'react';
import { PAUSE_REASONS } from '../../../../shared/display';

const MAX_NOTE = 500;

/** Pick a pause reason with one tap; the pause is recorded on the phone immediately, server later. */
export default function PauseSheet({ open, onClose, onConfirm }: {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string, note: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  if (!open) return null;

  const close = () => { setReason(''); setNote(''); onClose(); };
  const confirm = () => {
    if (!reason) return;
    const picked = reason, text = note.trim();
    setReason(''); setNote('');
    onConfirm(picked, text);
  };

  return (
    <div className="fixed inset-0 z-[60] bg-on-surface/50 backdrop-blur-sm flex flex-col items-center justify-end md:justify-center p-0 md:p-container-padding pointer-events-auto">
      <div role="dialog" aria-modal="true" aria-labelledby="pause-title" className="bg-surface w-full max-w-lg rounded-t-xl md:rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="bg-slate-700 px-md py-sm flex items-center justify-between">
          <h3 id="pause-title" className="font-h3 text-h3 text-white flex items-center gap-sm">
            <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>pause_circle</span> Jeda Inspeksi
          </h3>
          <button onClick={close} aria-label="Tutup" className="text-white/80 hover:text-white"><span className="material-symbols-outlined">close</span></button>
        </div>
        <div className="p-md flex flex-col gap-md max-h-[60vh] overflow-y-auto">
          <p className="text-[13px] text-on-surface-variant">GPS dan waktu inspeksi berhenti selama jeda. Jeda tetap tercatat walau tanpa sinyal.</p>
          <div className="flex flex-col gap-xs">
            <span className="font-label-sm text-label-sm text-on-surface-variant uppercase">Alasan jeda</span>
            <div className="grid grid-cols-2 gap-sm">
              {PAUSE_REASONS.map(r => (
                <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
                  className={`p-md rounded-xl border-2 font-body-md text-on-surface text-center active:scale-95 transition-colors ${reason === r ? 'border-slate-700 bg-slate-100 font-semibold' : 'border-outline-variant bg-surface-container-lowest'}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-xs">
            <label htmlFor="pause-note" className="font-label-sm text-label-sm text-on-surface-variant uppercase">Catatan (opsional)</label>
            <textarea id="pause-note" maxLength={MAX_NOTE} value={note} onChange={e => setNote(e.target.value)} placeholder="Contoh: berteduh di gardu km 3"
              className="bg-surface-container-low border-outline-variant rounded-lg font-body-md text-on-surface focus:ring-2 focus:ring-primary p-sm min-h-[70px] resize-none" />
            <span className="text-[11px] text-on-surface-variant self-end">{note.length}/{MAX_NOTE}</span>
          </div>
        </div>
        <div className="p-md bg-surface-container-lowest border-t border-surface-variant flex gap-md">
          <button onClick={close} className="flex-1 py-3 rounded-xl border border-outline text-on-surface font-label-sm hover:bg-surface-container-low">Batal</button>
          <button onClick={confirm} disabled={!reason} className="flex-[2] h-[52px] rounded-xl bg-slate-700 text-white font-h3 flex items-center justify-center gap-sm shadow-sm disabled:opacity-50">
            <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>pause</span>
            Jeda Sekarang
          </button>
        </div>
      </div>
    </div>
  );
}
