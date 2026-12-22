const SCALES = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9];

/* Past this a number holds no fraction worth rounding, and its product with a scale is not known to the unit. */
const MOST_SCALED = 2 ** 51;

/* A product is off by at most half a unit in its last place, 1.2e-16 of itself. */
const PRODUCT_ERROR = 4e-16;

/**
 * `n` rounded to `places` decimal places: the number `Number(n.toFixed(places))`
 * gives, for every `n`, without writing it out as text. A track of thousands
 * of points is rounded four times a point on the page's own thread.
 */
export function roundedTo(n: number, places: number): number {
  if (n === 0) return 0;
  const scale = SCALES[places];
  const scaled = n * scale;
  if (scale === undefined || !(Math.abs(scaled) < MOST_SCALED))
    return Number(n.toFixed(places));
  /*
   * `toFixed` rounds the number's exact value, and the product here is only
   * near it, so a value too close to halfway between two results to be told
   * apart by the product is rounded by `toFixed` itself.
   */
  const fromHalf = Math.abs(scaled - Math.floor(scaled) - 0.5);
  if (fromHalf <= Math.abs(scaled) * PRODUCT_ERROR)
    return Number(n.toFixed(places));
  /* A whole number over a power of ten divides to the double nearest the decimal, which is what reading the text back gives. */
  return Math.round(scaled) / scale;
}
