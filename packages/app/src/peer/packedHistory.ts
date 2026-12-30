import type { StreamData } from "@ksp-gonogo/sitrep-sdk";
import { canPack, pack, unpack } from "./packLayer";
import { decodeWideNumbers, encodeWideNumbers } from "./wideNumbers";

/** The frames of a history answer as the link carries them. */
export interface PackedHistory {
  /** The frames as JSON text, oldest first. */
  json: Uint8Array;
  /** Set when `json` is gzipped. */
  gzipped?: true;
  /** Set when a number JSON cannot write rides in `json` as a tagged string (see `wideNumbers.ts`). */
  wide?: true;
}

/* Whether `value` holds bytes at any depth, which JSON text would write as an object of index keys. */
function holdsBytes(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return true;
  if (Array.isArray(value)) return value.some(holdsBytes);
  for (const key of Object.keys(value)) {
    if (holdsBytes(Reflect.get(value, key))) return true;
  }
  return false;
}

/**
 * The frames of a history answer as bytes, gzipped where this browser can.
 * Useful for sending a station a long run of a Topic without holding the
 * host's page, since the link's packer writes bytes in one copy and writes
 * objects one value at a time. Used by the host's answer to a station's
 * history request.
 *
 * Resolves to `undefined` for frames that hold bytes themselves, such as a
 * body's map, which JSON text cannot carry: send those as they are. A quantity
 * arrives as its magnitude beside its unit, which is how the link's packer
 * delivers one.
 */
export async function packHistory(
  frames: readonly StreamData<unknown>[],
): Promise<PackedHistory | undefined> {
  if (holdsBytes(frames)) return undefined;
  const safe = encodeWideNumbers(frames);
  const wide = safe === frames ? {} : ({ wide: true } as const);
  if (canPack()) {
    try {
      return { json: await pack(safe), gzipped: true, ...wide };
    } catch {
      /* Sent as plain text below. */
    }
  }
  return { json: new TextEncoder().encode(JSON.stringify(safe)), ...wide };
}

/** The frames {@link packHistory} was given. `json` may be the plain `ArrayBuffer` a link hands a sent `Uint8Array` back as. Rejects when the bytes are not a list of frames. */
export async function unpackHistory(packed: {
  json: Uint8Array | ArrayBuffer;
  gzipped?: true;
  wide?: true;
}): Promise<StreamData<unknown>[]> {
  const bytes =
    packed.json instanceof Uint8Array
      ? packed.json
      : new Uint8Array(packed.json);
  const frames: unknown = packed.gzipped
    ? await unpack(bytes)
    : JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(frames))
    throw new Error("a history answer held no list of frames");
  return (
    packed.wide ? decodeWideNumbers(frames) : frames
  ) as StreamData<unknown>[];
}
