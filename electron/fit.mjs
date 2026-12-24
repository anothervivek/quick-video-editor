// How big the window starts on this screen. A 1920x1080 laptop scaled to 150%
// has only about 1280x670 left above the taskbar.

const WANTED = { width: 1480, height: 920 };
const LEAST = { width: 1100, height: 680 }; // below this the panels get cramped

/** `area` is the display's work area (without the taskbar or menu bar), in the same units as window sizes. */
export function windowSize(area) {
  const { minWidth, minHeight } = leastSize(area);
  return {
    width: Math.max(minWidth, Math.min(WANTED.width, area.width)),
    height: Math.max(minHeight, Math.min(WANTED.height, area.height)),
    minWidth,
    minHeight,
    fills: area.width < WANTED.width || area.height < WANTED.height, // no room around it
  };
}

/** The smallest the window may get: never more than the screen has. */
export function leastSize(area) {
  return { minWidth: Math.min(LEAST.width, area.width), minHeight: Math.min(LEAST.height, area.height) };
}
