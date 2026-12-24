import { useEffect, useRef } from 'react';
import { editor } from '../../lib/editor';
import * as engine from '../../lib/engine';
import './audio.css';

const FLOOR = -60; // dB at the bottom of a meter
const TOP = 6;

/** 0..1 position of a level in dB on the meter scale. */
export const meterPos = (db: number) => Math.max(0, Math.min(1, (db - FLOOR) / (TOP - FLOOR)));
const toDb = (g: number) => (g > 1e-6 ? 20 * Math.log10(g) : -120);

interface Hold { level: [number, number]; peak: [number, number]; peakAt: [number, number]; clip: number }

const CLIP_MS = 1500; // how long the clip light stays on

/** Smooth fall and peak hold, as level meters do. Runs while playing, then until everything has fallen. */
function useLevels(id: string, draw: (h: Hold) => void) {
  const hold = useRef<Hold>({ level: [-120, -120], peak: [-120, -120], peakAt: [0, 0], clip: -CLIP_MS });
  const paint = useRef(draw);
  paint.current = draw;
  const wake = useRef(() => {});
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const m = engine.meterLevels(id);
      const h = hold.current;
      for (let i = 0; i < 2; i++) {
        const db = toDb(m ? m[i] : 0);
        h.level[i] = db > h.level[i] ? db : Math.max(db, h.level[i] - 24 * dt); // falls 24 dB/s
        if (db >= h.peak[i]) { h.peak[i] = db; h.peakAt[i] = now; }
        else if (now - h.peakAt[i] > 1200) h.peak[i] = Math.max(-120, h.peak[i] - 30 * dt);
        if (db > -0.1) h.clip = now;
      }
      paint.current(h);
      const moving = editor.get().playing || Math.max(...h.level, ...h.peak) > FLOOR || now - h.clip < CLIP_MS;
      raf = moving ? requestAnimationFrame(loop) : 0;
    };
    wake.current = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
    const unsub = editor.subscribe(() => { if (!raf && editor.get().playing) wake.current(); });
    return () => { unsub(); cancelAnimationFrame(raf); };
  }, [id]);
  useEffect(() => wake.current()); // a new size needs one more drawing
}

function gradient(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, '#20d0da');
  g.addColorStop(meterPos(-12), '#32d7a0');
  g.addColorStop(meterPos(-6), '#ffd60a');
  g.addColorStop(meterPos(-1), '#ff9f0a');
  g.addColorStop(meterPos(0), '#ff453a');
  g.addColorStop(1, '#ff453a');
  return g;
}

/** Vertical stereo meter with peak hold and a clip light. */
export function Meter({ id, height }: { id: string; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const W = 14;
  useLevels(id, (h) => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const H = Math.max(20, height);
    if (c.width !== W * dpr || c.height !== H * dpr) { c.width = W * dpr; c.height = H * dpr; }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const lamp = 4;
    const bh = H - lamp - 2;
    const g = gradient(ctx, 0, H, 0, lamp + 2);
    for (let i = 0; i < 2; i++) {
      const x = i * 7;
      ctx.fillStyle = '#ffffff10';
      ctx.fillRect(x, lamp + 2, 6, bh);
      const y = lamp + 2 + bh * (1 - meterPos(h.level[i]));
      ctx.fillStyle = g;
      ctx.fillRect(x, y, 6, lamp + 2 + bh - y);
      if (h.peak[i] > FLOOR) {
        const py = lamp + 2 + bh * (1 - meterPos(h.peak[i]));
        ctx.fillStyle = h.peak[i] > -0.1 ? '#ff453a' : '#ffffffcc';
        ctx.fillRect(x, py, 6, 1.5);
      }
    }
    ctx.fillStyle = performance.now() - h.clip < CLIP_MS ? '#ff453a' : '#ffffff14';
    ctx.fillRect(0, 0, 13, lamp);
  });
  return <canvas ref={ref} className="ax-meter" style={{ width: W, height }} />;
}

/** Thin horizontal stereo meter (timeline toolbar). */
export function MiniMeter({ id = 'master', width = 64 }: { id?: string; width?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const H = 10;
  useLevels(id, (h) => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== width * dpr) { c.width = width * dpr; c.height = H * dpr; }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, H);
    const g = gradient(ctx, 0, 0, width, 0);
    for (let i = 0; i < 2; i++) {
      const y = i * 5;
      ctx.fillStyle = '#ffffff12';
      ctx.fillRect(0, y, width, 4);
      ctx.fillStyle = g;
      ctx.fillRect(0, y, width * meterPos(h.level[i]), 4);
      if (h.peak[i] > FLOOR) {
        ctx.fillStyle = h.peak[i] > -0.1 ? '#ff453a' : '#ffffffcc';
        ctx.fillRect(width * meterPos(h.peak[i]) - 1, y, 1.5, 4);
      }
    }
  });
  return <canvas ref={ref} className="ax-mini-meter" style={{ width, height: H }} />;
}
