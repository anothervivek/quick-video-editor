import { SVGProps } from 'react';

const base = (props: SVGProps<SVGSVGElement>) => ({
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  ...props,
});

type P = SVGProps<SVGSVGElement>;

export const Play = (p: P) => <svg {...base(p)}><path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" /></svg>;
export const Pause = (p: P) => <svg {...base(p)}><path d="M8 5v14M16 5v14" strokeWidth={2.4} /></svg>;
export const StepBack = (p: P) => <svg {...base(p)}><path d="M17 6l-7 6 7 6zM7 6v12" /></svg>;
export const StepFwd = (p: P) => <svg {...base(p)}><path d="M7 6l7 6-7 6zM17 6v12" /></svg>;
export const Undo = (p: P) => <svg {...base(p)}><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 010 12h-3" /></svg>;
export const Redo = (p: P) => <svg {...base(p)}><path d="M15 14l5-5-5-5" /><path d="M20 9H10a6 6 0 000 12h3" /></svg>;
export const Split = (p: P) => <svg {...base(p)}><rect x="3" y="5" width="18" height="14" rx="1.5" /><path d="M12 3v18" /></svg>;
export const Eye = (p: P) => <svg {...base(p)}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>;
export const Loop = (p: P) => <svg {...base(p)}><path d="M17 2l4 4-4 4" /><path d="M3 11V9a3 3 0 013-3h15" /><path d="M7 22l-4-4 4-4" /><path d="M21 13v2a3 3 0 01-3 3H3" /></svg>;
export const Folder = (p: P) => <svg {...base(p)}><path d="M3 6.5A1.5 1.5 0 014.5 5H9l2 2h8.5A1.5 1.5 0 0121 8.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z" /></svg>;
export const Plus = (p: P) => <svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>;
export const Trash = (p: P) => <svg {...base(p)}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>;
export const Search = (p: P) => <svg {...base(p)}><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>;
export const Reset = (p: P) => <svg {...base(p)}><path d="M3 12a9 9 0 109-9 9.7 9.7 0 00-6.7 2.7L3 8" /><path d="M3 3v5h5" /></svg>;
export const Export = (p: P) => <svg {...base(p)}><path d="M12 15V3M7 8l5-5 5 5" /><path d="M5 13v6a2 2 0 002 2h10a2 2 0 002-2v-6" /></svg>;
export const Film = (p: P) => <svg {...base(p)}><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4" /></svg>;
export const Lut = (p: P) => <svg {...base(p)}><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /></svg>;
export const Bookmark = (p: P) => <svg {...base(p)}><path d="M6 3h12v18l-6-4-6 4z" /></svg>;
export const Sliders = (p: P) => <svg {...base(p)}><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></svg>;
export const Curve = (p: P) => <svg {...base(p)}><path d="M4 20C10 20 9 4 20 4" /><path d="M4 4v16h16" strokeOpacity={0.4} /></svg>;
export const Wheel = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="9" /><circle cx="14.5" cy="9.5" r="2" fill="currentColor" /></svg>;
export const Sparkle = (p: P) => <svg {...base(p)}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6" /></svg>;
export const Crop = (p: P) => <svg {...base(p)}><path d="M6 2v14a2 2 0 002 2h14" /><path d="M18 22V8a2 2 0 00-2-2H2" /></svg>;
export const RotateCw = (p: P) => <svg {...base(p)}><path d="M20 4v5h-5" /><path d="M20 9a8 8 0 10-1.2 7" /></svg>;
export const RotateCcw = (p: P) => <svg {...base(p)}><path d="M4 4v5h5" /><path d="M4 9a8 8 0 111.2 7" /></svg>;
export const FlipH = (p: P) => <svg {...base(p)}><path d="M12 3v18" strokeDasharray="2 2.5" /><path d="M9 7L3 17h6zM15 7l6 10h-6z" /></svg>;
export const FlipV = (p: P) => <svg {...base(p)}><path d="M3 12h18" strokeDasharray="2 2.5" /><path d="M7 9L17 3v6zM7 15l10 6v-6z" /></svg>;
export const Close = (p: P) => <svg {...base(p)}><path d="M6 6l12 12M18 6L6 18" /></svg>;
export const Volume = (p: P) => <svg {...base(p)}><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M17 9a4 4 0 010 6" /></svg>;
export const Mute = (p: P) => <svg {...base(p)}><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M17 9l4 6M21 9l-4 6" /></svg>;
export const Scissors = (p: P) => <svg {...base(p)}><circle cx="6" cy="6" r="2.6" /><circle cx="6" cy="18" r="2.6" /><path d="M8.2 7.4L20 17M8.2 16.6L20 7M14 12h0" /></svg>;
export const Copy = (p: P) => <svg {...base(p)}><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5.5A1.5 1.5 0 0014.5 4h-9A1.5 1.5 0 004 5.5v9A1.5 1.5 0 005.5 16H8" /></svg>;
export const Magnet = (p: P) => <svg {...base(p)}><path d="M6 3v8a6 6 0 0012 0V3" /><path d="M6 7h4M14 7h4M10 3v8a2 2 0 004 0V3" /></svg>;
export const Ripple = (p: P) => <svg {...base(p)}><rect x="3" y="8" width="6" height="8" rx="1" /><rect x="15" y="8" width="6" height="8" rx="1" /><path d="M13.5 12H10M11.5 10l-2 2 2 2" /></svg>;
export const TextIcon = (p: P) => <svg {...base(p)}><path d="M5 6V4h14v2M12 4v16M9 20h6" /></svg>;
export const Music = (p: P) => <svg {...base(p)}><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></svg>;
export const ImageIcon = (p: P) => <svg {...base(p)}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-9 9" /></svg>;
export const EyeOff = (p: P) => <svg {...base(p)}><path d="M3 3l18 18" /><path d="M10.6 5.1A10 10 0 0112 5c6.5 0 10 7 10 7a17 17 0 01-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 005.4-1.6" /><path d="M9.9 9.9a3 3 0 004.2 4.2" /></svg>;
export const ChevUp = (p: P) => <svg {...base(p)}><path d="M6 15l6-6 6 6" /></svg>;
export const ChevDown = (p: P) => <svg {...base(p)}><path d="M6 9l6 6 6-6" /></svg>;
export const ZoomIn = (p: P) => <svg {...base(p)}><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2M8.5 11h5M11 8.5v5" /></svg>;
export const ZoomOut = (p: P) => <svg {...base(p)}><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2M8.5 11h5" /></svg>;
export const Fit = (p: P) => <svg {...base(p)}><path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" /></svg>;
export const Layers = (p: P) => <svg {...base(p)}><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 13l9 5 9-5" /></svg>;
export const Canvas = (p: P) => <svg {...base(p)}><rect x="3" y="6" width="18" height="12" rx="1.5" /><path d="M7 3v3M17 3v3M7 18v3M17 18v3" /></svg>;
export const Gap = (p: P) => <svg {...base(p)}><rect x="3" y="7" width="5" height="10" rx="1" /><rect x="16" y="7" width="5" height="10" rx="1" /><path d="M10 12h4M12 10l2 2-2 2" /></svg>;
export const Center = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="3" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /></svg>;
export const Stabilize = (p: P) => <svg {...base(p)}><rect x="6" y="7" width="12" height="10" rx="1.5" /><path d="M3 9v6M21 9v6" /><path d="M2 5l2 2M22 5l-2 2M2 19l2-2M22 19l-2-2" strokeOpacity={0.5} /></svg>;
export const Ratio = (p: P) => <svg {...base(p)}><rect x="3" y="6" width="18" height="12" rx="1.5" /><path d="M7 10v4h3M17 14v-4h-3" /></svg>;
export const Keyboard = (p: P) => <svg {...base(p)}><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6 10h0M9.5 10h0M13 10h0M16.5 10h0M7.5 14h9" strokeWidth={2} /></svg>;
