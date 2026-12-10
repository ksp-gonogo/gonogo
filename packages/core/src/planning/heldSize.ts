/**
 * About how many characters `value` writes as JSON, or just past `most` once it
 * is past it, so a value of megabytes is not walked whole. What planning keeps
 * between predictions is bounded by this figure.
 */
export function heldSize(value: unknown, most: number): number {
  let left = most;
  const walk = (v: unknown): boolean => {
    left -= sizeOfOwn(v);
    if (left < 0 || typeof v !== "object" || v === null) return left >= 0;
    if (ArrayBuffer.isView(v)) {
      left -= v.byteLength;
      return left >= 0;
    }
    if (Array.isArray(v)) return v.every(walk);
    for (const k of Object.keys(v)) {
      left -= k.length + 3;
      if (left < 0 || !walk(Reflect.get(v, k))) return false;
    }
    return left >= 0;
  };
  return walk(value) ? most - left : most + 1;
}

/* What `v` adds to its JSON before anything it holds: a string's characters and quotes, a number's few digits, a bracket pair. */
function sizeOfOwn(v: unknown): number {
  if (typeof v === "string") return v.length + 2;
  if (typeof v === "number" || typeof v === "boolean") return 8;
  return typeof v === "object" && v !== null ? 2 : 0;
}
