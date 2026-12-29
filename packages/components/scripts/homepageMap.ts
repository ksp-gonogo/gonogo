/**
 * The surface map the home page pictures draw, and the check that a map widget
 * drew it. A widget reads a body's map from the game, so a picture drawn with
 * no game has to be sent one.
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The Topic Ground Track reads Kerbin's map from. */
export const KERBIN_MAP_TOPIC = "bodies.texture.Kerbin";

/* Read from the v1.0.0 tag, whose tree carries Kerbin's map as a file. */
const KERBIN_MAP_IN_HISTORY =
  "v1.0.0:packages/app/public/bodies/Kerbin_Color.png";

/** Kerbin's map as a base64 PNG, read out of the repository's history. */
export function kerbinMapBase64(): string {
  try {
    return execFileSync("git", ["show", KERBIN_MAP_IN_HISTORY], {
      cwd: REPO_ROOT,
      maxBuffer: 32 * 1024 * 1024,
    }).toString("base64");
  } catch (cause) {
    throw new Error(
      `Kerbin's map is not in this checkout: ${KERBIN_MAP_IN_HISTORY} needs the full history and tags`,
      { cause },
    );
  }
}

/** What one map base canvas shows. */
export interface MapCanvas {
  /** What the widget says it painted: its `data-map-base`. */
  base: string;
  /** The share of its pixels that have a colour, from 0 to 1. */
  coloured: number;
}

/* A surface map is colour nearly everywhere; the sketch and the plain wash that stand in for one are grey. */
const IMAGERY_COLOURED = 0.5;

/** What is wrong with a picture whose map canvases are `canvases`, or `null` when every one shows the surface in colour. */
export function mapImageryFault(
  picture: string,
  canvases: readonly MapCanvas[],
): string | null {
  if (canvases.length === 0) return `${picture} has no map to draw imagery on`;
  const blank = canvases.find(
    (c) => c.base !== "textured" || c.coloured < IMAGERY_COLOURED,
  );
  if (!blank) return null;
  return `${picture} has a map that draws no imagery (${blank.base}, ${Math.round(blank.coloured * 100)}% of it in colour)`;
}

/** Waits for every map under `page` to show its imagery, and throws a sentence naming `picture` if one does not. */
export async function assertMapImagery(
  page: Page,
  picture: string,
  timeoutMs = 10_000,
): Promise<void> {
  const read = (): Promise<MapCanvas[]> =>
    page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLCanvasElement>("canvas[data-map-base]"),
        (canvas) => {
          const context = canvas.getContext("2d");
          const pixels =
            context && canvas.width > 0 && canvas.height > 0
              ? context.getImageData(0, 0, canvas.width, canvas.height).data
              : new Uint8ClampedArray(4);
          let coloured = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
            if (Math.max(r, g, b) - Math.min(r, g, b) > 12) coloured++;
          }
          return {
            base: canvas.dataset.mapBase ?? "",
            coloured: coloured / (pixels.length / 4),
          };
        },
      ),
    );
  const deadline = Date.now() + timeoutMs;
  let fault = mapImageryFault(picture, await read());
  while (fault !== null && Date.now() < deadline) {
    await page.waitForTimeout(100);
    fault = mapImageryFault(picture, await read());
  }
  if (fault !== null) throw new Error(fault);
}
