// One-click export presets. Sizes and rates follow each platform's published
// upload recommendations; labels are plain names (no logos).

import type { VideoFormat } from '../../lib/exporter';

export type Bitrate = 'low' | 'recommended' | 'high';

export interface ExportPreset {
  id: string;
  label: string;
  hint: string;
  icon: 'phone' | 'reel' | 'short' | 'wide' | 'uhd' | 'portrait' | 'square' | 'post' | 'custom';
  /** Canvas shape it is made for; null = keeps the edit's shape. */
  aspect: string | null;
  /** Output size; for aspect null, the short side (and the long side cap). */
  w: number;
  h: number;
  /** Frame rate cap (the edit's rate when lower), or a fixed rate. */
  fps: { max: number } | { fixed: number };
  format: VideoFormat;
  bitrate: Bitrate;
}

export const PRESETS: ExportPreset[] = [
  { id: 'tiktok', label: 'TikTok', hint: '9:16 · 1080×1920', icon: 'phone', aspect: '9:16', w: 1080, h: 1920, fps: { max: 60 }, format: 'h264', bitrate: 'high' },
  { id: 'reels', label: 'Instagram Reels', hint: '9:16 · 1080×1920', icon: 'reel', aspect: '9:16', w: 1080, h: 1920, fps: { max: 30 }, format: 'h264', bitrate: 'high' },
  { id: 'shorts', label: 'YouTube Shorts', hint: '9:16 · 1080×1920', icon: 'short', aspect: '9:16', w: 1080, h: 1920, fps: { max: 60 }, format: 'h264', bitrate: 'high' },
  { id: 'yt1080', label: 'YouTube 1080p', hint: '16:9 · 1920×1080', icon: 'wide', aspect: '16:9', w: 1920, h: 1080, fps: { max: 60 }, format: 'h264', bitrate: 'high' },
  { id: 'yt4k', label: 'YouTube 4K', hint: '16:9 · 3840×2160', icon: 'uhd', aspect: '16:9', w: 3840, h: 2160, fps: { max: 60 }, format: 'h264', bitrate: 'high' },
  { id: 'ig45', label: 'Instagram 4:5', hint: 'Feed · 1080×1350', icon: 'portrait', aspect: '4:5', w: 1080, h: 1350, fps: { max: 30 }, format: 'h264', bitrate: 'high' },
  { id: 'ig11', label: 'Instagram 1:1', hint: 'Feed · 1080×1080', icon: 'square', aspect: '1:1', w: 1080, h: 1080, fps: { max: 30 }, format: 'h264', bitrate: 'high' },
  { id: 'x', label: 'X / Twitter', hint: 'Any shape · up to 1080p', icon: 'post', aspect: null, w: 1080, h: 1920, fps: { max: 60 }, format: 'h264', bitrate: 'recommended' },
  { id: 'custom', label: 'Custom', hint: 'Format, size, rate', icon: 'custom', aspect: null, w: 0, h: 0, fps: { max: 120 }, format: 'h264', bitrate: 'recommended' },
];

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Output size of a preset for a canvas (shape-free presets keep the canvas shape). */
export function presetSize(p: ExportPreset, canvas: { w: number; h: number }): { w: number; h: number } {
  if (p.aspect) return { w: p.w, h: p.h };
  // Short side p.w, long side at most p.h, never larger than the canvas.
  const short = Math.min(canvas.w, canvas.h), long = Math.max(canvas.w, canvas.h);
  const k = Math.min(1, p.w / short, p.h / long);
  return { w: even(canvas.w * k), h: even(canvas.h * k) };
}

export function presetFps(p: ExportPreset, projectFps: number): number {
  return 'fixed' in p.fps ? p.fps.fixed : Math.min(p.fps.max, projectFps || 30);
}

/** Does the preset's shape differ from the canvas? */
export function shapeMismatch(p: ExportPreset, canvas: { w: number; h: number }): boolean {
  if (!p.aspect) return false;
  const [a, b] = p.aspect.split(':').map(Number);
  return Math.abs(canvas.w / canvas.h - a / b) > 0.01;
}

export const FORMAT_LABEL: Record<VideoFormat, string> = {
  h264: 'MP4 · H.264', hevc: 'MP4 · HEVC', av1: 'MP4 · AV1', prores: 'MOV · ProRes', gif: 'GIF',
  prores4444: 'MOV · ProRes 4444', webm: 'WebM · VP9', png: 'PNG sequence',
};
export const BITRATE_LABEL: Record<Bitrate, string> = { low: 'Smaller file', recommended: 'Recommended quality', high: 'High quality' };
