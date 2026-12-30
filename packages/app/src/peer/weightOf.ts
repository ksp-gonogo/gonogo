const QUOTE = 0x22;
const BACKSLASH = 0x5c;

/** The length of `text` as a JSON string, quotes and escapes included. */
function textWeight(text: string): number {
  let weight = text.length + 2;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === QUOTE || code === BACKSLASH) {
      weight += 1;
      continue;
    }
    if (code < 0x20) {
      // \b \t \n \f \r are two characters, every other control character is \u00XX.
      weight +=
        code === 8 || code === 9 || code === 10 || code === 12 || code === 13
          ? 1
          : 5;
      continue;
    }
    if (code < 0xd800 || code > 0xdfff) continue;
    const next = code <= 0xdbff ? text.charCodeAt(i + 1) : Number.NaN;
    // A pair is written as it is, and half of one alone as \uXXXX.
    if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    else weight += 5;
  }
  return weight;
}

function numberWeight(value: number): number {
  if (!Number.isFinite(value)) return 4;
  if (Number.isInteger(value) && Math.abs(value) < 1e15) {
    let digits = 1;
    for (let rest = Math.abs(value); rest >= 10; rest = Math.floor(rest / 10))
      digits += 1;
    return value < 0 ? digits + 1 : digits;
  }
  return String(value).length;
}

function isBytes(value: object): value is ArrayBuffer | ArrayBufferView {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

/** Whether `value` takes a place in an object or array written as JSON. */
function isWritten(value: unknown): boolean {
  return (
    value !== undefined &&
    typeof value !== "function" &&
    typeof value !== "symbol"
  );
}

function weigh(value: unknown, open: Set<object>): number {
  if (value === null) return 4;
  if (typeof value === "string") return textWeight(value);
  if (typeof value === "number") return numberWeight(value);
  if (typeof value === "boolean") return value ? 4 : 5;
  if (typeof value === "bigint") throw new TypeError("a BigInt has no JSON");
  if (typeof value !== "object") return 0;
  if (isBytes(value)) return value.byteLength;
  if ("toJSON" in value && typeof value.toJSON === "function") {
    return weigh(value.toJSON(), open);
  }
  if (open.has(value)) throw new TypeError("a value inside itself has no JSON");
  open.add(value);
  let weight = 2;
  let entries = 0;
  if (Array.isArray(value)) {
    for (const item of value) {
      weight += isWritten(item) ? weigh(item, open) : 4;
      entries += 1;
    }
  } else {
    for (const key of Object.keys(value)) {
      const item = Reflect.get(value, key);
      if (!isWritten(item)) continue;
      weight += textWeight(key) + 1 + weigh(item, open);
      entries += 1;
    }
  }
  open.delete(value);
  return weight + Math.max(0, entries - 1);
}

/**
 * What `value` weighs on a link: the length of its JSON text, with every block
 * of bytes in it (a typed array or an `ArrayBuffer`, at any depth) counted as
 * its bytes. Nothing is written out to find it, so weighing a map of a body
 * costs nothing where its JSON text is four characters a byte. A value that
 * has no JSON (one inside itself, a BigInt, `undefined`) weighs 0.
 */
export function weightOf(value: unknown): number {
  try {
    return weigh(value, new Set());
  } catch {
    return 0;
  }
}
