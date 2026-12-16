import { useMemo, useRef } from "react";
import {
  type EventCallback,
  type Layout,
  type LayoutItem,
  verticalCompactor,
} from "react-grid-layout";
import { COLS } from "./layoutNormalization";

/**
 * The `onResize` and `onResizeStop` to hand a vertically compacted grid, so
 * that a resize ends at the size of its last pointer move.
 */
export function useLastResize(): {
  onResize: EventCallback;
  onResizeStop: EventCallback;
} {
  /*
   * On release the grid settles on the layout it last rendered. A pointer
   * released before React has rendered its last moves would leave the tile at
   * an older size, or at the size it started from. The grid goes on to keep,
   * compare and report the very array it passes to `onResizeStop`, so that
   * array is corrected in place when the resized tile in it is behind.
   */
  const last = useRef<{ layout: Layout; tile: LayoutItem } | null>(null);
  return useMemo(
    () => ({
      onResize: (layout, _before, tile) => {
        last.current = tile && { layout, tile };
      },
      onResizeStop: (settled, _before, tile) => {
        const moved = last.current;
        last.current = null;
        if (!moved || !tile) return;
        if (
          tile.x === moved.tile.x &&
          tile.w === moved.tile.w &&
          tile.h === moved.tile.h
        )
          return;
        (settled as LayoutItem[]).splice(
          0,
          settled.length,
          ...verticalCompactor.compact(moved.layout, COLS),
        );
      },
    }),
    [],
  );
}
