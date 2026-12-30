// Connections in a plain browser (npm start). It opens at most six to one address, and the player's videos and the
// decoders of an export each keep one: with enough videos on screen the export's own requests would wait for ever.
// So exports use more ports of the server: the first for short requests, five decoders on each of the others.
// The desktop app has no such limit (electron/main.mjs) and stays on its own address.

const DESKTOP = typeof location === 'undefined' || new URLSearchParams(location.search).has('desktop');
const PER = 5;
let first: Promise<number[]> | null = null;
let ports: number[] = [];
const taken: boolean[] = [];

async function ask(n: number, base = '') {
  const got = (await (await fetch(`${base}/api/lanes?n=${n}`)).json()) as { ports: number[] };
  if (got.ports.length > ports.length) ports = got.ports;
  return ports;
}
const at = (port: number) => `http://${location.hostname}:${port}`;
/** Asked for once, early: later the page's own address may be busy. */
export const openLanes = () => { if (!DESKTOP) (first ??= ask(4)).catch(() => { first = null; }); };

/** Where an export's short requests go. */
export async function shortLane(): Promise<string> {
  if (DESKTOP) return '';
  return at((await (first ??= ask(4)))[0]);
}

/** A place for one long read. Give it back with free(). */
export async function longLane(): Promise<{ base: string; free: () => void }> {
  if (DESKTOP) return { base: '', free: () => {} };
  let i = taken.findIndex((t) => !t);
  if (i < 0) i = taken.length;
  taken[i] = true;
  const free = () => { taken[i] = false; };
  try {
    const n = 1 + Math.floor(i / PER);
    await (first ??= ask(4));
    if (n >= ports.length) await ask(n + 1, at(ports[0]));
    return { base: at(ports[n]), free };
  } catch (e) { first = null; free(); throw e; }
}
