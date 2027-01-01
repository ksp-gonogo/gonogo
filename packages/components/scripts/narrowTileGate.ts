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

const GRID_GUTTER = 20.4;

/**
 * One tile `px` wide, for the widths between the narrowest rule and the layouts
 * the kit leaves alone (8rem to 12rem), where a Deck drags a tile to.
 */
function tileModes(w: number, h: number, px: number): SizeMode {
  return {
    name: `tile-${px}-${w}x${h}`,
    w,
    h,
    // The dashboard's 36 columns with its 20.4 px gutters: a `w` column tile is w / 36 of the grid less the gutters
    gridWidth: Math.round(((px - GRID_GUTTER * (w / 36 - 1)) * 36) / w),
  };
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
    modes: [...viewportModes(3, 6), tileModes(3, 6, 143), tileModes(3, 6, 175)],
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
  {
    /* A phone's list draws the widget at 0.8, so half of a 390 px screen gives it 209 px. */
    widgetId: "landing-status",
    fixturesPath: `${FIXTURES}/landing-status`,
    outPath: "renders/narrow-tiles/landing-status",
    modes: [
      tileModes(4, 30, 206),
      tileModes(4, 30, 209),
      tileModes(4, 30, 240),
    ],
    mustNotScrollSideways: true,
  },
  {
    widgetId: "landing-status",
    fixturesPath: `${FIXTURES}/landing-status`,
    outPath: "renders/narrow-tiles/landing-status",
    modes: [54, 62, 84, 119, 144].map((px) => tileModes(4, 30, px)),
    mustFitWidth: "[data-grid-clipped] > *, [data-grid-clipped] [data-unit]",
  },
];
