import { BINARY_LANE_MAGIC } from "@ksp-gonogo/sitrep-sdk";

/**
 * The lane byte of a frame part: one slice of a larger frame the mod sent in
 * pieces so smaller frames, a pong among them, can travel between them. A part
 * is the binary-lane magic byte, this lane byte, a flags byte, then the slice.
 */
export const FRAME_PART_LANE = 0x02;

/** Magic, lane and flags: the bytes before a part's slice. */
export const FRAME_PART_PREFIX_BYTES = 3;

/** The flags bit that marks the last part of a frame. */
export const FRAME_PART_FINAL = 0x01;

/** The query parameter, set to 1 on the socket URL, that asks the mod for parts. */
export const FRAME_PARTS_QUERY = "parts";

/** `url` with the query parameter that tells the mod this client joins frame parts. */
export function withFramePartsQuery(url: string): string {
  const hash = url.indexOf("#");
  const base = hash < 0 ? url : url.slice(0, hash);
  const fragment = hash < 0 ? "" : url.slice(hash);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}${FRAME_PARTS_QUERY}=1${fragment}`;
}

/** Whether `bytes` is a frame part rather than a whole frame. */
export function isFramePart(bytes: Uint8Array): boolean {
  return (
    bytes.length >= FRAME_PART_PREFIX_BYTES &&
    bytes[0] === BINARY_LANE_MAGIC &&
    bytes[1] === FRAME_PART_LANE
  );
}

/**
 * Joins the parts of one frame, in the order they arrive. The mod sends the
 * parts of a frame with no part of another frame between them, so one buffer
 * is enough. One joiner serves one socket: a socket that drops mid-frame takes
 * its partial frame with it.
 */
export class FramePartJoiner {
  private parts: Uint8Array[] = [];
  private length = 0;

  /** Adds a part, and returns the whole frame when this part was its last, else null. */
  push(part: Uint8Array): Uint8Array | null {
    const slice = part.subarray(FRAME_PART_PREFIX_BYTES);
    this.parts.push(slice);
    this.length += slice.length;
    if ((part[2] & FRAME_PART_FINAL) === 0) return null;

    const frame = new Uint8Array(this.length);
    let offset = 0;
    for (const piece of this.parts) {
      frame.set(piece, offset);
      offset += piece.length;
    }
    this.parts = [];
    this.length = 0;
    return frame;
  }
}
