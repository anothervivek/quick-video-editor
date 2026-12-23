// Spot files that are already in the media library (same bytes, any name)
// before importing them again, and ask whether to skip them.

import { createStore, useStore } from '../store';

const CHUNK = 1 << 20;

async function sha1(parts: BlobPart[]): Promise<string> {
  const buf = await new Blob(parts).arrayBuffer();
  const d = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Size plus first and last MiB; matches fingerprint() in server/review.js. */
export async function fingerprintFile(f: File): Promise<string> {
  const head = f.slice(0, Math.min(CHUNK, f.size));
  const tailLen = Math.min(CHUNK, Math.max(0, f.size - head.size));
  const tail = f.slice(f.size - tailLen, f.size);
  return sha1([String(f.size), head, tailLen ? tail : new Blob()]);
}

export interface Duplicate { file: File; existing: string; /** Another file in the same import, not the library. */ inBatch?: boolean }

/** Which of these files are already in the library, or repeated in this batch. */
export async function findDuplicates(files: File[]): Promise<Duplicate[]> {
  const out: Duplicate[] = [];
  const bySize = new Map<number, { name: string; fp: string }[]>();
  const seen = new Map<string, string>(); // fp -> file name in this batch
  for (const f of files) {
    let fp: string;
    try { fp = await fingerprintFile(f); } catch { continue; }
    if (!bySize.has(f.size)) {
      const list = await fetch(`/api/media/fingerprints?size=${f.size}`).then((r) => (r.ok ? r.json() : []), () => []);
      bySize.set(f.size, list);
    }
    const lib = bySize.get(f.size)!.find((x) => x.fp === fp);
    if (lib) out.push({ file: f, existing: lib.name });
    else if (seen.has(fp)) out.push({ file: f, existing: seen.get(fp)!, inBatch: true });
    else seen.set(fp, f.name);
  }
  return out;
}

// --- the "already imported" question

interface Ask { dups: Duplicate[]; total: number; resolve: (skip: boolean | null) => void }
const ask = createStore<{ q: Ask | null }>({ q: null });
export const useDuplicateAsk = () => useStore(ask, (s) => s.q);

/** true = skip them, false = import anyway, null = cancel the whole import. */
export function askAboutDuplicates(dups: Duplicate[], total: number): Promise<boolean | null> {
  return new Promise((resolve) => ask.set({ q: { dups, total, resolve: (v) => { ask.set({ q: null }); resolve(v); } } }));
}
