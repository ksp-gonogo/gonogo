import { applyPalette, GIFEncoder, quantize } from "gifenc";
import { decodePng } from "./png";

/** The most one GIF frame can last, in hundredths of a second, by the format's 16-bit field. */
const LONGEST_FRAME_CS = 0xffff;

/** The colour index of a pixel the frame before already shows. */
const UNCHANGED = 0;

/**
 * Stitches PNG frames into a GIF at `fps`, in plain JavaScript with no system
 * tools needed. With `pingPong` the frames play forward and then back. Throws
 * on an empty list. A run of identical frames is written once with the time of
 * all of them, and each frame after the first holds only the pixels that changed.
 *
 * Useful for showing the operator a motion scene on an Uplink's README, where
 * a GIF embeds and a video does not. Used by the render driver for each motion
 * scene. `--frames` keeps the numbered PNGs.
 *
 * @category Rendering scenes
 */
export function encodeGif(
  frames: readonly Buffer[],
  opts: { fps: number; pingPong: boolean },
): Buffer {
  if (frames.length === 0) {
    throw new Error("encodeGif: no frames");
  }
  const ordered = opts.pingPong
    ? [...frames, ...[...frames].slice(1, -1).reverse()]
    : frames;
  const delay = Math.max(2, Math.round(1000 / opts.fps));
  const encoder = GIFEncoder();
  let shown: DecodedPng | undefined;
  let pending: { png: DecodedPng; delay: number } | undefined;
  const flush = () => {
    if (!pending) return;
    writeChange(encoder, shown, pending.png, pending.delay);
    shown = pending.png;
  };
  for (const frame of ordered) {
    const png = decodePng(frame);
    const first = pending?.png ?? png;
    if (png.width !== first.width || png.height !== first.height) {
      throw new Error(
        `encodeGif: frame sizes differ (${png.width}x${png.height} after ` +
          `${first.width}x${first.height}). Every frame of one scene has to be ` +
          "the same box, or the animation is a slideshow of crops.",
      );
    }
    if (
      pending &&
      samePixels(pending.png, png) &&
      pending.delay + delay <= LONGEST_FRAME_CS * 10
    ) {
      pending.delay += delay;
      continue;
    }
    flush();
    pending = { png, delay };
  }
  flush();
  encoder.finish();
  return Buffer.from(encoder.bytes());
}

type DecodedPng = ReturnType<typeof decodePng>;

function samePixels(a: DecodedPng, b: DecodedPng): boolean {
  return Buffer.compare(a.data, b.data) === 0;
}

/**
 * One frame over the one before it. The pixels that did not change are written
 * as transparent, which the frame before shows through, so a screen where one
 * line moves costs that line.
 */
function writeChange(
  encoder: ReturnType<typeof GIFEncoder>,
  before: DecodedPng | undefined,
  png: DecodedPng,
  delay: number,
): void {
  const { width, height } = png;
  if (!before) {
    const palette = quantize(png.data, 256);
    const index = applyPalette(png.data, palette);
    encoder.writeFrame(index, width, height, { palette, delay, dispose: KEEP });
    return;
  }
  const now = pixelsOf(png);
  const was = pixelsOf(before);
  const at: number[] = [];
  for (let i = 0; i < now.length; i++) if (now[i] !== was[i]) at.push(i);
  const changed = Uint32Array.from(at, (i) => now[i]);
  const rgba = new Uint8Array(changed.buffer);
  const colours = quantize(rgba, 255);
  const found = applyPalette(rgba, colours);
  const index = new Uint8Array(now.length).fill(UNCHANGED);
  at.forEach((i, n) => {
    index[i] = found[n] + 1;
  });
  encoder.writeFrame(index, width, height, {
    palette: [[0, 0, 0], ...colours],
    delay,
    transparent: true,
    transparentIndex: UNCHANGED,
    dispose: KEEP,
  });
}

/** The GIF disposal that leaves a frame on screen under the next one. */
const KEEP = 1;

function pixelsOf(png: DecodedPng): Uint32Array {
  const { data } = png;
  return new Uint32Array(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
  );
}
