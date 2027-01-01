// How close are two pictures? Mean absolute difference, PSNR and SSIM of two
// RGBA pictures of the same size.

export interface Likeness { mad: number; psnr: number; ssim: number }

const luma = (d: ArrayLike<number>, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

/** Mean SSIM over 8x8 windows (step 4) of the brightness: 1 = the same structure. */
export function ssim(a: ArrayLike<number>, b: ArrayLike<number>, w: number, h: number): number {
  const N = 8, C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2;
  let sum = 0, n = 0;
  for (let y = 0; y + N <= h; y += 4) for (let x = 0; x + N <= w; x += 4) {
    let sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = ((y + j) * w + x + i) * 4, p = luma(a, k), q = luma(b, k);
      sa += p; sb += q; aa += p * p; bb += q * q; ab += p * q;
    }
    const M = N * N, ma = sa / M, mb = sb / M, va = aa / M - ma * ma, vb = bb / M - mb * mb, cov = ab / M - ma * mb;
    sum += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)); n++;
  }
  return n ? sum / n : 1;
}

/** mad in levels (0..255); psnr in dB, 99 for the same picture. */
export function likeness(a: ArrayLike<number>, b: ArrayLike<number>, w: number, h: number): Likeness {
  let abs = 0, sq = 0;
  for (let i = 0; i < w * h * 4; i += 4) for (let c = 0; c < 3; c++) { const d = a[i + c] - b[i + c]; abs += Math.abs(d); sq += d * d; }
  const n = w * h * 3, mse = sq / n;
  return { mad: abs / n, psnr: mse > 0 ? Math.min(99, 10 * Math.log10((255 * 255) / mse)) : 99, ssim: ssim(a, b, w, h) };
}
