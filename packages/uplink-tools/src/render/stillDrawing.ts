/**
 * The attribute an element carries while its picture is not finished, such as a
 * map whose surface is still loading. Its value says what is still being drawn,
 * in a few words. Useful for a widget that draws in the background after it
 * mounts. Read by the renderer, which takes no picture while an element of the
 * scene carries it.
 */
export const DRAWING_ATTR = "data-drawing";

/** The longest a picture waits for a scene to finish drawing, in milliseconds. */
export const DRAWING_LIMIT_MS = 30_000;

/** What `roots` are still drawing, one entry per marked element. */
export function stillDrawing(roots: readonly ParentNode[]): string[] {
  return roots.flatMap((root) =>
    [...root.querySelectorAll(`[${DRAWING_ATTR}]`)].map(
      (el) =>
        el.getAttribute(DRAWING_ATTR)?.trim() ||
        `an unnamed part of its <${el.tagName.toLowerCase()}>`,
    ),
  );
}

/**
 * Resolves once nothing under `roots` is marked {@link DRAWING_ATTR}, and
 * rejects after `limitMs` naming `subject` and what it was still drawing. A
 * scene with no mark resolves at once. `turn` runs once a frame while it waits.
 */
export async function whenDrawn(
  roots: readonly ParentNode[],
  subject: string,
  { turn, limitMs = DRAWING_LIMIT_MS }: WhenDrawnOptions = {},
): Promise<void> {
  let began: number | undefined;
  for (;;) {
    const left = stillDrawing(roots);
    if (left.length === 0) return;
    // The frame's own timestamp: the page's clocks are pinned, and its timers may be the scene's.
    const now = await new Promise<number>((resolve) => {
      requestAnimationFrame(resolve);
    });
    began ??= now;
    if (now - began > limitMs) {
      throw new Error(
        `${subject} was still drawing after ${limitMs / 1000} seconds: ` +
          `${[...new Set(left)].join(", ")}. An element marked ` +
          `"${DRAWING_ATTR}" holds its picture back until the mark comes off, ` +
          "so take it off when the drawing is finished and when it fails.",
      );
    }
    await turn?.();
  }
}

interface WhenDrawnOptions {
  turn?: () => void | Promise<void>;
  limitMs?: number;
}
