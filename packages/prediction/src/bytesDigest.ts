/** The bytes a typed array holds, read in place. */
export function bytesOf(value: ArrayBufferView): Uint8Array {
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

/**
 * A typed array, such as a biome map's pixels, as its kind, its length and a
 * digest of its bytes, and any other value as it is. Used as a
 * `JSON.stringify` replacer where a value is written out to be compared or
 * hashed: written plainly, a typed array becomes one number per byte, many
 * times its own size, which a worker then holds as garbage.
 */
export function bytesAsDigest(value: unknown): unknown {
  if (!ArrayBuffer.isView(value)) return value;
  const bytes = bytesOf(value);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    a = Math.imul(a ^ bytes[i], 0x01000193);
    b = Math.imul(b ^ bytes[i], 0x85ebca6b) ^ (b >>> 13);
  }
  return `bytes:${value.constructor.name}:${bytes.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}
