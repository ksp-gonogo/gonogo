/**
 * About how many characters `value` writes as JSON, or just past `most` once it
 * is past it, so a value of megabytes is not walked whole.
 */
export function writtenSize(value: unknown, most: number): number {
  let left = most;
  const walk = (v: unknown): boolean => {
    left -= sizeOfOwn(v);
    if (left < 0 || typeof v !== "object" || v === null) return left >= 0;
    if (Array.isArray(v)) return v.every(walk);
    if (isTypedArray(v)) {
      left -= sizeOfElements(v, left);
      return left >= 0;
    }
    for (const k of Object.keys(v)) {
      left -= k.length + 3;
      if (left < 0 || !walk(Reflect.get(v, k))) return false;
    }
    return left >= 0;
  };
  return walk(value) ? most - left : most + 1;
}

function isTypedArray(v: object): v is ArrayLike<unknown> {
  /* Nearly every object walked is a plain one, and reading its prototype costs a fraction of asking whether it is a view. */
  if (Object.getPrototypeOf(v) === Object.prototype) return false;
  return ArrayBuffer.isView(v) && !(v instanceof DataView);
}

/**
 * What the elements of a typed array count for, each under its index as a key,
 * or just past `most` once they exceed it.
 */
function sizeOfElements(view: ArrayLike<unknown>, most: number): number {
  /*
   * Counted a run of indices of the same number of digits at a time. Reading
   * the keys of a typed array builds every index as a string, which for a map
   * of millions of cells takes longer than a frame.
   */
  const each = typeof view[0] === "number" ? 8 : 0;
  let size = 0;
  let from = 0;
  for (let digits = 1; from < view.length; digits++) {
    const to = Math.min(view.length, 10 ** digits);
    size += (to - from) * (digits + 3 + each);
    if (size > most) return most + 1;
    from = to;
  }
  return size;
}

/* What `v` adds to its JSON before anything it holds: a string's characters and quotes, a number's few digits, a bracket pair. */
function sizeOfOwn(v: unknown): number {
  if (typeof v === "string") return v.length + 2;
  if (typeof v === "number" || typeof v === "boolean") return 8;
  return typeof v === "object" && v !== null ? 2 : 0;
}
