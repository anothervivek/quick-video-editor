// Writing files safely: whole or not at all, also when the app is killed, the
// disk fills up, an upload stops half way or (Windows) another program still
// has the file open.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES']);
/** Unfinished files: hidden, never listed as media, removed by cleanLeftovers(). */
export const tempName = (dir) => path.join(dir, `.qve-${crypto.randomBytes(6).toString('hex')}.uploading`);
const TEMP = /^\.qve-[0-9a-f]{12}\.uploading$/;

/** Rename, waiting a moment when Windows says the file is in use (virus scanner, player). */
export async function rename(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (err) {
      if (process.platform !== 'win32' || !BUSY.has(err.code) || i >= 10) throw err;
      await sleep(20 * (i + 1));
    }
  }
}

const writes = new Map(); // file -> the last write, so writes to one file never overlap

/**
 * Replace `file` with `data`. The old contents stay until the new ones are on
 * the disk, so a crash or a power cut leaves one or the other, never half.
 */
export function writeAtomic(file, data) {
  const job = (writes.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const tmp = tempName(path.dirname(file));
    try {
      const mode = fs.statSync(file, { throwIfNoEntry: false })?.mode; // a private file stays private
      const fh = await fs.promises.open(tmp, 'w', mode);
      try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
      await rename(tmp, file);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  });
  writes.set(file, job);
  const done = () => { if (writes.get(file) === job) writes.delete(file); };
  job.then(done, done);
  return job;
}

/**
 * Save a request body as a file. `dest` is a path, or a function that picks it
 * once everything has arrived (two uploads with one name then get two names).
 * An interrupted upload leaves nothing behind.
 */
export async function receiveFile(req, dir, dest) {
  const tmp = tempName(dir);
  try {
    await pipeline(req, fs.createWriteStream(tmp));
    const to = typeof dest === 'function' ? dest() : dest;
    await rename(tmp, to);
    return to;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    if (err.code === 'ERR_STREAM_PREMATURE_CLOSE' || err.code === 'ECONNRESET') throw Object.assign(new Error('The upload was interrupted'), { status: 400 });
    throw err;
  }
}

/** Download `url` to `dest`, whole or not at all. `check` gets the first bytes as text and says if they are right. */
export async function download(url, dest, check) {
  const tmp = tempName(path.dirname(dest));
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await pipeline(res.body, fs.createWriteStream(tmp));
    const size = Number(res.headers.get('content-length'));
    if (size && !res.headers.get('content-encoding') && fs.statSync(tmp).size !== size) throw new Error('it was cut off');
    if (check && !check(fs.readFileSync(tmp).toString('latin1', 0, 64))) throw new Error('the file is damaged');
    await rename(tmp, dest);
    return dest;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`Download failed: ${err.cause?.code === 'ENOTFOUND' ? 'no internet connection' : plainError(err)}`);
  }
}

/** Remove what a killed run left unfinished in our folders (older than an hour, only our own temporary names). */
export function cleanLeftovers(dirs) {
  for (const dir of dirs) {
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!TEMP.test(name)) continue;
      const file = path.join(dir, name);
      try { if (Date.now() - fs.statSync(file).mtimeMs > 3600_000) fs.rmSync(file, { force: true }); } catch { /* in use */ }
    }
  }
}

/** What to tell the user about an error (the common system ones in plain words). */
export function plainError(err) {
  if (err?.code === 'ENOSPC' || /No space left on device|not enough space on the disk/i.test(err?.message || '')) return 'The disk is full. Free up some space and try again.';
  return err?.message || String(err);
}
