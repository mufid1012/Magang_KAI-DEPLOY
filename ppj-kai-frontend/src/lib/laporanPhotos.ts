import type { PickedPhoto } from './imageCompress';

export interface DraftPhoto extends PickedPhoto {
  clientId: string;
  status: 'pending' | 'sending' | 'done' | 'failed';
}

export function newDraftPhoto(photo: PickedPhoto): DraftPhoto {
  return { ...photo, clientId: crypto.randomUUID().replace(/-/g, ''), status: 'pending' };
}

function httpStatus(err: unknown): number | undefined {
  return (err as { response?: { status?: number } } | null)?.response?.status;
}

/**
 * Send photos one by one, in order. Photos already `done` are skipped; `failed` ones are retried.
 * A failure marks that photo `failed` and continues; HTTP 409 (laporan/tracking closed) stops everything.
 */
export async function uploadPending(
  photos: DraftPhoto[],
  send: (p: DraftPhoto) => Promise<void>,
  onUpdate: (photos: DraftPhoto[]) => void,
): Promise<{ photos: DraftPhoto[]; closed: boolean }> {
  let current = photos.map(p => ({ ...p }));
  const set = (i: number, status: DraftPhoto['status']) => {
    current = current.map((p, idx) => (idx === i ? { ...p, status } : p));
    onUpdate(current);
  };
  for (let i = 0; i < current.length; i++) {
    if (current[i].status === 'done') continue;
    set(i, 'sending');
    try {
      await send(current[i]);
      set(i, 'done');
    } catch (err) {
      if (httpStatus(err) === 409) {
        set(i, 'pending');
        return { photos: current, closed: true };
      }
      set(i, 'failed');
    }
  }
  return { photos: current, closed: false };
}
