import { GRID_GAP, rowHeightFor } from "./gridMetrics";
import { COLS } from "./layoutNormalization";

/**
 * The react-grid-layout configuration of the desktop dashboard for a grid
 * `width` px wide. The grid keeps {@link GRID_GAP} between tiles and above its
 * first row, where the first row's grab bars are drawn. Used by the grid
 * dashboard and by any render that has to show tiles where the grid puts them.
 */
export function dashboardGridConfig(width: number) {
  return {
    cols: COLS,
    rowHeight: rowHeightFor(width),
    margin: [GRID_GAP, GRID_GAP] as [number, number],
    containerPadding: [0, GRID_GAP] as [number, number],
  };
}
