/** Whether this browser can gzip and gunzip through streams. One that cannot sends and reads a mode's layer as plain JSON. */
export const canPack = (): boolean =>
  typeof CompressionStream !== "undefined" &&
  typeof DecompressionStream !== "undefined";

async function through(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  /* Not awaited: the stream takes the bytes as its other end is read, which is what the loop below does. Bytes it cannot take fail that read too, which is where the caller hears of it. */
  void writer
    .write(bytes as BufferSource)
    .then(() => writer.close())
    .catch(() => undefined);
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** `value` as gzipped JSON, for a peer message that carries a mode's layer. */
export async function pack(value: unknown): Promise<Uint8Array> {
  return through(
    new TextEncoder().encode(JSON.stringify(value)),
    new CompressionStream("gzip"),
  );
}

/** What {@link pack} was given, from its bytes as they arrive off the data channel. */
export async function unpack(
  bytes: ArrayBuffer | Uint8Array,
): Promise<unknown> {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return JSON.parse(
    new TextDecoder().decode(
      await through(raw, new DecompressionStream("gzip")),
    ),
  );
}

/**
 * The most the host lets itself have sent in any one second, everything
 * counted, when it sends a piece of a layer. Its budget for a second is
 * 200,000 bytes, and what is left is room for whatever is sent in the same
 * moment as the piece.
 */
export const LAYER_CEILING_BYTES = 150_000;

/** The size of one piece of a packed layer across every station it goes to. Small against the ceiling, so a piece never has to wait for most of a second to clear. */
export const LAYER_PIECE_BYTES = 25_000;

/** How far back the host adds up what it has sent. A little over a second, so two clocks a few milliseconds apart agree on what one second held. */
export const PACING_WINDOW_MS = 1_100;

/** How long the host waits between two looks at whether a piece can go. */
export const PACING_LOOK_MS = 50;

/** The longest a piece waits for room before it is sent anyway. */
export const LAYER_LONGEST_WAIT_MS = 5_000;

/**
 * The most of the live run the host lets itself have sent in any one second,
 * across every station. Its budget for a second is 60,000 bytes.
 */
export const LIVE_RUN_CEILING_BYTES = 50_000;

/** The bytes sent over the last {@link PACING_WINDOW_MS}, for pacing to add up. */
export class SentWindow {
  private sent: { at: number; bytes: number }[] = [];

  note(bytes: number, now: number): void {
    if (bytes <= 0) return;
    this.sent.push({ at: now, bytes });
    while (this.sent.length > 0 && now - this.sent[0].at > PACING_WINDOW_MS)
      this.sent.shift();
  }

  total(now: number): number {
    let bytes = 0;
    for (const sent of this.sent)
      if (now - sent.at <= PACING_WINDOW_MS) bytes += sent.bytes;
    return bytes;
  }
}

/** `bytes` as pieces of at most `size` bytes each, in order. */
export function pieces(bytes: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < bytes.byteLength; at += size)
    out.push(bytes.slice(at, at + size));
  return out;
}

/** The pieces {@link pieces} cut, as the whole they were cut from. */
export function joined(
  parts: readonly (ArrayBuffer | Uint8Array)[],
): Uint8Array {
  const views = parts.map((p) =>
    p instanceof Uint8Array ? p : new Uint8Array(p),
  );
  const out = new Uint8Array(views.reduce((n, v) => n + v.byteLength, 0));
  let at = 0;
  for (const view of views) {
    out.set(view, at);
    at += view.byteLength;
  }
  return out;
}

/**
 * The most of the planning run the host lets itself have sent in any one
 * second, across every station. Its budget for a second is 120,000 bytes.
 */
export const PLANNING_CEILING_BYTES = 100_000;
