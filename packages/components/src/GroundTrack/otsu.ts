/** The value, 0 to 1, that best parts the grid's values under `below` into a low and a high group (Otsu's method). */
export function otsu(f: Float32Array, below = 1): number {
  const bins = 64;
  const h = new Float64Array(bins);
  let total = 0;
  for (const v of f) {
    if (v >= below) continue;
    h[Math.min(bins - 1, Math.floor(v * bins))]++;
    total++;
  }
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * h[i];
  let wB = 0;
  let sB = 0;
  let best = 0;
  let thr = bins / 2;
  for (let i = 0; i < bins; i++) {
    wB += h[i];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sB += i * h[i];
    const mB = sB / wB;
    const mF = (sum - sB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      thr = i;
    }
  }
  return (thr + 1) / bins;
}
