// What each clip and effect costs the graphics card. Timer queries overlap on Apple's graphics (a frame of 30 ms adds
// up to 200), so single frames are drawn step by step instead: after every step it waits until the card is done.
// That frame is slower than usual, so only one now and then is measured (lib/playstats.ts).

export class GpuMeter {
  private id: string | null = null;
  private t = 0;
  private wait = 0; // what the waiting itself takes, ms
  private frame = new Map<string, number>();
  private sums = new Map<string, { ms: number; frames: number }>();
  private px = new Uint8Array(4);
  private wide = new Float32Array(4);
  constructor(private gl: WebGL2RenderingContext) {}

  /** Wait until what was drawn is there. Reading a pixel is the only wait every browser really does, and it must be one of the picture just drawn. */
  private done(): number {
    const { gl } = this, type = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) as number;
    const as = type === gl.HALF_FLOAT || type === gl.FLOAT ? gl.FLOAT : gl.UNSIGNED_BYTE;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, as, as === gl.FLOAT ? this.wide : this.px);
    return performance.now();
  }

  /** A frame starts. */
  start() {
    this.frame.clear();
    this.id = null;
    const a = this.done(), b = this.done();
    this.t = this.done();
    this.wait = Math.min(b - a, this.t - b);
  }

  /** From here on it draws `id`; null: nothing that is counted. */
  at(id: string | null) {
    const now = this.done();
    if (this.id !== null) this.frame.set(this.id, (this.frame.get(this.id) ?? 0) + Math.max(0, now - this.t - this.wait));
    this.id = id;
    this.t = performance.now();
  }

  /** The frame is drawn. */
  end() {
    this.at(null);
    for (const [id, ms] of this.frame) {
      const s = this.sums.get(id) ?? { ms: 0, frames: 0 };
      this.sums.set(id, { ms: s.ms + ms, frames: s.frames + 1 });
    }
  }

  clear() { this.sums.clear(); }

  /** ms per frame it was drawn in, the most first. */
  costs(): { id: string; ms: number }[] {
    return [...this.sums].map(([id, s]) => ({ id, ms: s.ms / s.frames })).sort((a, b) => b.ms - a.ms);
  }
}
