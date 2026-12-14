import type { SizeMode, WidgetRenderConfig } from "./widgetRenderHarness";

/**
 * One tile at the grid widths a laptop or desktop browser gives the dashboard:
 * viewports 1280, 1512 and 1600 px wide, less the screen's gutters.
 */
function viewportModes(w: number, h: number): SizeMode[] {
  return [1280, 1512, 1600].map((viewport) => ({
    name: `viewport-${viewport}-${w}x${h}`,
    w,
    h,
    gridWidth: viewport - 48,
  }));
}

/** Resolved against `src/`, as every fixtures path is. */
const FIXTURES = "../scripts/narrow-tile-fixtures";

/**
 * The narrow tiles as wide as a browser draws them, which the widgets' own
 * grid-unit modes do not: a tile there is 84 px at 1280 and 111 px at 1600.
 */
export const NARROW_TILE_CONFIGS: WidgetRenderConfig[] = [
  {
    widgetId: "comm-signal",
    fixturesPath: `${FIXTURES}/comm-signal`,
    outPath: "renders/narrow-tiles/comm-signal",
    modes: viewportModes(3, 6),
    mustNotScrollSideways: true,
    mustBeVisible: { selector: "[data-narrow-margin]" },
  },
  {
    widgetId: "ground-track",
    fixturesPath: `${FIXTURES}/ground-track`,
    outPath: "renders/narrow-tiles/ground-track",
    modes: viewportModes(4, 4),
    mustFitWidth: "[data-section-full] span",
  },
  {
    widgetId: "orbit-view",
    fixturesPath: `${FIXTURES}/orbit-view`,
    outPath: "renders/narrow-tiles/orbit-view",
    modes: viewportModes(3, 5),
    mustNotScrollSideways: true,
    mustFitWidth: "[data-figure], [data-unit]",
    mustBeVisible: { selector: "[data-figure]" },
  },
];
