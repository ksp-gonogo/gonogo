import {
  BINARY_LANE_MAGIC,
  parseServerMessage,
  type ServerMessage,
} from "@ksp-gonogo/sitrep-sdk";

/**
 * The lane byte of a packed reply: a `command-response` whose path points travel
 * as numbers. It is the binary-lane magic byte, this lane byte, a big-endian u32
 * length, that many bytes of the envelope's JSON, then the points. In the JSON a
 * packed path's `states` is `{"packedStates":n}`, and its n points follow the
 * JSON in the order the paths appear, each seven little-endian doubles.
 */
export const PACKED_REPLY_LANE = 0x03;

/** Magic, lane and the four length bytes: the bytes before a packed reply's JSON. */
export const PACKED_REPLY_PREFIX_BYTES = 6;

/** The query parameter, set to 1 on the socket URL, that asks the mod for packed replies. */
export const PACKED_STATES_QUERY = "packed";

/** The bytes one point of a path takes in a packed reply: its time, place and velocity as seven doubles. */
export const PACKED_POINT_BYTES = 7 * Float64Array.BYTES_PER_ELEMENT;

/** `url` with the query parameter that tells the mod this client reads packed replies. */
export function withPackedStatesQuery(url: string): string {
  const hash = url.indexOf("#");
  const base = hash < 0 ? url : url.slice(0, hash);
  const fragment = hash < 0 ? "" : url.slice(hash);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}${PACKED_STATES_QUERY}=1${fragment}`;
}

/** Whether `bytes` is a packed reply. */
export function isPackedReply(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 2 &&
    bytes[0] === BINARY_LANE_MAGIC &&
    bytes[1] === PACKED_REPLY_LANE
  );
}

/** A packed reply as the message its JSON form would have been, or why it cannot be read. */
export type PackedReply =
  | { ok: true; message: ServerMessage }
  | { ok: false; reason: string };

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * Reads a packed reply, putting each path's points back as the objects the JSON
 * form carries. A frame whose points do not fill it exactly is unreadable, never
 * a shorter path.
 */
export function readPackedReply(
  bytes: Uint8Array,
  decoder: TextDecoder = new TextDecoder(),
): PackedReply {
  const unreadable = (what: string): PackedReply => ({
    ok: false,
    reason: `packed reply ${what}`,
  });
  if (bytes.length < PACKED_REPLY_PREFIX_BYTES) return unreadable("cut short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = PACKED_REPLY_PREFIX_BYTES + view.getUint32(2);
  if (at > bytes.length) return unreadable("cut short inside its JSON");
  let message: ServerMessage;
  try {
    message = parseServerMessage(
      decoder.decode(bytes.subarray(PACKED_REPLY_PREFIX_BYTES, at)),
    );
  } catch {
    return unreadable("has unreadable JSON");
  }
  if (message.type !== "command-response")
    return unreadable("is not a command response");
  const paths = record(message.result)?.paths;
  if (!Array.isArray(paths)) return unreadable("holds no paths");
  for (const entry of paths) {
    const path = record(entry);
    const count = record(path?.states)?.packedStates;
    if (path === undefined || typeof count !== "number") continue;
    if (at + count * PACKED_POINT_BYTES > bytes.length)
      return unreadable("has fewer points than it names");
    const states = new Array(count);
    for (let n = 0; n < count; n++, at += PACKED_POINT_BYTES) {
      states[n] = {
        ut: view.getFloat64(at, true),
        x: view.getFloat64(at + 8, true),
        y: view.getFloat64(at + 16, true),
        z: view.getFloat64(at + 24, true),
        vx: view.getFloat64(at + 32, true),
        vy: view.getFloat64(at + 40, true),
        vz: view.getFloat64(at + 48, true),
      };
    }
    path.states = states;
  }
  if (at !== bytes.length) return unreadable("has bytes no path names");
  return { ok: true, message };
}
