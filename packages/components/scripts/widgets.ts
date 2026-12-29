/**
 * Per-widget render configs consumed by the shared `widgetRenderHarness`.
 * Each entry maps a registered widget id to its fixtures directory, output
 * directory, and the grid-size modes the harness should screenshot.
 *
 * Adding a new widget = drop a new entry here. No new script file, no
 * package.json change. The `render-widget` CLI looks the entry up by id.
 *
 * Notes on modes:
 * - `name` becomes the filename slug (`<fixture>--<mode>.png`).
 * - `w` × `h` are grid units; the harness converts to pixels via the
 *   dashboard's COL_WIDTH / ROW_HEIGHT / GRID_MARGIN constants.
 * - `config` overrides the widget's defaultConfig for that mode only.
 */
import type {
  ScreenRenderConfig,
  SizeMode,
  WidgetRenderConfig,
} from "./widgetRenderHarness";

const MICRO_FIXTURES = [
  "gravity-turn-east",
  "gravity-turn-east-link-lost",
  "inverted-level",
  "steep-dive-west",
  "banked-90-right",
  "north-level",
  "fly-by-wire-already-armed",
] as const;

const WIDGETS: WidgetRenderConfig[] = [
  {
    // The rebooted Landing widget on a SYNTHETIC Mun descent (model-generated,
    // see scripts/synthesize-landing-descent.ts). Three _stream frames sweep
    // the UX: high (DIVERT site far downrange), ignition (burn band lit +
    // commit window, MARGINAL), final (SAFE, gear down, near touchdown). Large
    // size so the Touchdown Reticle + Descent Scope + Commit Layer all render.
    // NOTE: the four `landing-status/*` configs are all the SAME widget
    // (`landing-status`): four RENDER SCENARIOS of it, not four widgets.
    widgetId: "landing-status",
    label: "landing-status/descent-gif",
    fixturesPath: "LandingStatus/__render__",
    outPath: "renders/landing-widget",
    // Full-content capture at the real 12-col tile width, the whole tile, uncropped, so the composed instrument can actually be reviewed.
    modes: [
      { name: "full-w12", w: 12, h: 16 },
      // The wide-short extreme at this widget's minSize height, where the shared 18x5 falls below it.
      { name: "landscape-18x6", w: 18, h: 6 },
    ],
  },
  {
    // CURRENCY showcase: whether an operator can tell, at a glance, which numbers the board is asserting and which it is merely describing.
    //
    // The rule it renders is "describe from what we have, refuse to instruct
    // from what we do not": altitude, velocity and the delta-v margin are
    // descriptions and survive a stale input with a caption, while the
    // suicide-burn instant is an instruction and is withheld outright. Losing
    // contact mid-descent is the expected case rather than an edge, so the
    // interesting render is the stale one, not the live one.
    //
    // Both a wide and a narrow mode, because the caption competing with the hero for room is a small-breakpoint problem.
    widgetId: "landing-status",
    label: "landing-status/currency",
    fixturesPath: "LandingStatus/__render_currency__",
    outPath: "renders/landing-status/currency",
    fullContent: true,
    modes: [
      { name: "full-w12", w: 12, h: 16 },
      { name: "compact-4x6", w: 4, h: 6 },
      // The kit's tiny form, where a stale reading shows as held.
      { name: "tiny-3x3", w: 3, h: 3 },
      // The wide-short extreme at this widget's minSize height, where the shared 18x5 falls below it.
      { name: "landscape-18x6", w: 18, h: 6 },
    ],
  },
  {
    // Terrain-type showcase: the Touchdown Reticle relief across distinct
    // synthesized terrains (flat / slope / steep / crater / ridge / boulder),
    // one near-touchdown frame each so the hillshade + SAFE/MARGINAL/DIVERT
    // verdict tracks the terrain. Same widget, a dedicated fixtures dir.
    widgetId: "landing-status",
    label: "landing-status/terrains",
    fixturesPath: "LandingStatus/__render_terrains__",
    outPath: "renders/landing-status/terrains",
    fullContent: true,
    modes: [
      { name: "full-w12", w: 12, h: 16 },
      // The wide-short extreme at this widget's minSize height, where the shared 18x5 falls below it.
      { name: "landscape-18x6", w: 18, h: 6 },
    ],
  },
  {
    // Atmospheric descent showcase: the mod's terminal-velocity model (from
    // measured drag) rendered across every regime (accelerating / at-terminal /
    // decelerating / chute-deployed) plus the honest ESTIMATE fallback when the
    // mod ships no terminal velocity. Same widget, a dedicated fixtures dir.
    widgetId: "landing-status",
    label: "landing-status/atmospheric",
    fixturesPath: "LandingStatus/__render_atmospheric__",
    outPath: "renders/landing-status/atmospheric",
    fullContent: true,
    modes: [
      { name: "tall-8x12", w: 8, h: 12 },
      { name: "standard-6x9", w: 6, h: 9 },
      // The wide-short extreme at this widget's minSize height, where the shared 18x5 falls below it.
      { name: "landscape-18x6", w: 18, h: 6 },
    ],
  },
  {
    // GroundTrack paints to <canvas> (equirectangular body texture + coverage
    // overlay + vessel trail). The playwright harness captures the
    // canvas pixels directly: no parallel SVG renderer needed for
    // visual coverage, just the standard fixture/mode pattern. The DOM
    // snapshot test snaps the chrome around the canvas (which is the
    // useful structural-regression layer); canvas pixels live only in
    // the PNG harness, which we don't pixel-diff.
    widgetId: "ground-track",
    fixturesPath: "GroundTrack/__fixtures__",
    outPath: "renders/ground-track-widget",
    modes: [
      // Minimum size: chrome thin, body fill dominates.
      { name: "tiny-4x4", w: 4, h: 4 },
      // Square small: confirms aspect-fit doesn't squish the map.
      { name: "square-6x6", w: 6, h: 6 },
      // Default registered size.
      { name: "default-12x18", w: 12, h: 18 },
      // Wide landscape: equirectangular projection reads best here.
      { name: "wide-18x10", w: 18, h: 10 },
      // Body picker pinned to a NON-active body (Mun). Vessel marker +
      // trail + prediction all vanish; the label reads "Mun (pinned)".
      // Proves the picker decouples from v.body.
      {
        name: "pin-mun-14x12",
        w: 14,
        h: 12,
        config: { bodyOverride: "Mun" },
      },
      // Zoomed in on the craft, twice and four times: the track, the trail and the marker have to stay on the ground they cross while the map grows under them.
      ...[
        { name: "zoom-2x-12x18", steps: 5, w: 12, h: 18 },
        { name: "zoom-4x-12x18", steps: 10, w: 12, h: 18 },
        // The smallest tile that draws a map, where a mark has the least room.
        { name: "zoom-2x-6x6", steps: 5, w: 6, h: 6 },
        { name: "zoom-4x-6x6", steps: 10, w: 6, h: 6 },
      ].map(({ name, steps, w, h }) => ({
        name,
        w,
        h,
        zooms: [
          {
            selector: '[data-testid="ground-track-base-canvas"]',
            steps,
            // The craft in both scenes, as fractions of the map: longitude -132 on the equator.
            at: [0.383, 0.5] as const,
          },
        ],
        forFixtures: ["kerbin-over-desert", "kerbin-held-over-desert"],
      })),
      // The refusal caption under the pointer: its tip gives the provider's reason.
      {
        name: "refusal-tip-12x18",
        w: 12,
        h: 18,
        hovers: [{ selector: "[data-track-refused]", awaitMs: 800 }],
        forFixtures: [
          "kerbin-lko-equator-refused",
          "kerbin-lko-equator-unturned",
        ],
      },
    ],
  },
  {
    widgetId: "navball",
    fixturesPath: "Navball/__fixtures__",
    outPath: "renders/navball-widget",
    modes: [
      // The widget's own floor. Rendering it any smaller renders a size an
      // operator cannot select, and the three figures clip there.
      { name: "micro-3x3", w: 3, h: 3, forFixtures: MICRO_FIXTURES },
      { name: "micro-4x4", w: 4, h: 4, forFixtures: MICRO_FIXTURES },
      // The tallest tile that still takes the compact readout.
      { name: "tiny-4x5", w: 4, h: 5 },
      { name: "medium-4x7", w: 4, h: 7 },
      { name: "wide-5x8", w: 5, h: 8 },
      // Below the control-surface threshold (rows≥13, cols≥7) controlMode
      // degrades to dial-only: same display as a wide-mode widget. Useful
      // for catching regressions to the degrade path.
      { name: "degraded-7x12", w: 7, h: 12, config: { controlMode: true } },
      // The registered default size: control mode with the SAS mode and throttle sections folded, with and without a signal delay.
      {
        name: "default-8x15-control",
        w: 8,
        h: 15,
        config: { controlMode: true },
        forFixtures: ["control-delay", "north-level"],
      },
      // The same tile with both sections opened, which scrolls inside the tile.
      {
        name: "default-8x15-control-open",
        w: 8,
        h: 15,
        config: { controlMode: true },
        clicks: [
          { selector: 'button[aria-label="SAS Mode"]' },
          { selector: 'button[aria-label="Throttle controls"]' },
        ],
        forFixtures: ["control-delay", "north-level"],
      },
      // The panel's delay rail as the strip along the top edge after a throttle command on a delayed stream.
      {
        name: "default-8x15-control-rail-strip",
        w: 8,
        h: 15,
        config: { controlMode: true },
        clicks: [
          { selector: 'button[aria-label="Throttle controls"]' },
          {
            selector: '[role="group"]:not([aria-label^="Toggle "]) button',
            awaitMs: 800,
          },
        ],
        forFixtures: ["control-delay"],
      },
      // The panel's delay rail pinned open after a throttle command on a delayed stream, drawing the commanded axes as one graph.
      {
        name: "default-8x15-control-rail-pinned",
        w: 8,
        h: 15,
        config: { controlMode: true },
        clicks: [
          { selector: 'button[aria-label="Throttle controls"]' },
          {
            selector: '[role="group"]:not([aria-label^="Toggle "]) button',
            awaitMs: 800,
          },
          { selector: 'button[aria-label="Signal-delay detail"]' },
        ],
        forFixtures: ["control-delay"],
      },
      // Only the SAS mode section opened.
      {
        name: "default-8x15-sas-open",
        w: 8,
        h: 15,
        config: { controlMode: true },
        clicks: [{ selector: 'button[aria-label="SAS Mode"]' }],
        forFixtures: ["north-level"],
      },
      // Only the throttle section opened.
      {
        name: "default-8x15-throttle-open",
        w: 8,
        h: 15,
        config: { controlMode: true },
        clicks: [{ selector: 'button[aria-label="Throttle controls"]' }],
        forFixtures: ["control-delay"],
      },
      // A short tile with one section opened, which scrolls rather than clips.
      {
        name: "short-8x13-sas-open",
        w: 8,
        h: 13,
        config: { controlMode: true },
        clicks: [{ selector: 'button[aria-label="SAS Mode"]' }],
        forFixtures: ["north-level"],
      },
      // The Flight layout's tile in control mode: seven columns and fourteen rows hold the control surface.
      {
        name: "flight-7x14-control",
        w: 7,
        h: 14,
        config: { controlMode: true },
        forFixtures: ["control-delay"],
      },
      // A tall control-mode tile with both sections opened.
      {
        name: "full-7x20-open",
        w: 7,
        h: 20,
        config: { controlMode: true },
        clicks: [
          { selector: 'button[aria-label="SAS Mode"]' },
          { selector: 'button[aria-label="Throttle controls"]' },
        ],
        forFixtures: ["control-delay"],
      },
      { name: "full-7x20", w: 7, h: 20, config: { controlMode: true } },
      // The smallest tile that carries the control surface, folded and with both sections opened.
      { name: "smallest-7x13", w: 7, h: 13, config: { controlMode: true } },
      {
        name: "smallest-7x13-sas-open",
        w: 7,
        h: 13,
        config: { controlMode: true },
        clicks: [{ selector: 'button[aria-label="SAS Mode"]' }],
        forFixtures: ["north-level"],
      },
      {
        name: "smallest-7x13-open",
        w: 7,
        h: 13,
        config: { controlMode: true },
        clicks: [
          { selector: 'button[aria-label="SAS Mode"]' },
          { selector: 'button[aria-label="Throttle controls"]' },
        ],
        forFixtures: ["north-level"],
      },
      // Generous control-mode size that lets every group breathe.
      { name: "xl-9x24", w: 9, h: 24, config: { controlMode: true } },
      {
        name: "xl-9x24-open",
        w: 9,
        h: 24,
        config: { controlMode: true },
        clicks: [
          { selector: 'button[aria-label="SAS Mode"]' },
          { selector: 'button[aria-label="Throttle controls"]' },
        ],
        forFixtures: ["north-level"],
      },
      // Control mode on a fixture carrying a non-zero comms.delay.
      {
        name: "control-delay-7x20",
        w: 7,
        h: 20,
        config: { controlMode: true },
        forFixtures: ["control-delay"],
      },
      // A tile past the delay strip's row floor, and the same under a fly-by-wire delay warning.
      {
        name: "control-delay-7x21",
        w: 7,
        h: 21,
        config: { controlMode: true },
        forFixtures: ["control-delay", "fly-by-wire-delayed"],
      },
    ],
  },
  {
    widgetId: "orbit-view",
    fixturesPath: "OrbitView/__fixtures__",
    outPath: "renders/orbit-view-widget",
    modes: [
      // Minimum size (3x5): the figures alone, Ap and Pe.
      { name: "tiny-3x5", w: 3, h: 5 },
      // 4x6: adds t-Ap, t-Pe and inclination. No diagram.
      { name: "compact-4x6", w: 4, h: 6 },
      // 5x5: still figures alone, with inclination.
      { name: "square-5x5", w: 5, h: 5 },
      // 5x8: the shortest portrait tile the diagram opens in, above the figures.
      { name: "medium-5x8", w: 5, h: 8 },
      // Shortest wide tile the diagram opens in, with the figures beside it.
      { name: "wide-12x5", w: 12, h: 5 },
      // Wide and shallow: the figures sit beside the diagram.
      { name: "landscape-12x6", w: 12, h: 6 },
      // Default registered size for the widget.
      { name: "default-9x18", w: 9, h: 18 },
      // Generous size: body, orbit, and labels have plenty of room.
      { name: "large-14x22", w: 14, h: 22 },
    ],
  },
  {
    widgetId: "twr",
    fixturesPath: "Twr/__fixtures__",
    outPath: "renders/twr-widget",
    modes: [
      // The tiny size: the kit's arc dial with the ratio under its hub, no title.
      { name: "small-3x3", w: 3, h: 3 },
      // Default: the gauge over its trend strip, in one frame.
      { name: "default-4x5", w: 4, h: 5 },
      // Wider room for the gauge to fill space.
      { name: "wide-6x8", w: 6, h: 8 },
      // Portrait: the frame is taller than the gauge wants, so the trend strip takes the slack.
      { name: "portrait-4x9", w: 4, h: 9 },
    ],
  },
  {
    widgetId: "flight-plan",
    fixturesPath: "FlightPlan/__fixtures__",
    outPath: "renders/flight-plan-widget",
    modes: [
      // The small form: the current step, the Δv margin, and the next intent.
      { name: "small-9x5", w: 9, h: 5 },
      // Default: every step with its intents, over the Δv figures.
      { name: "default-9x10", w: 9, h: 10 },
      // Tall and as narrow as the widget goes.
      { name: "portrait-9x18", w: 9, h: 18 },
    ],
  },
  {
    widgetId: "kepler-period",
    fixturesPath: "KeplerPeriod/__fixtures__",
    outPath: "renders/kepler-period-widget",
    modes: [
      // Documented minimum: confirms the graph doesn't overflow.
      { name: "min-5x4", w: 5, h: 4 },
      // Default size: the most common operator view.
      { name: "default-10x8", w: 10, h: 8 },
      // Tall narrow: useful for a sidebar column.
      { name: "tall-6x12", w: 6, h: 12 },
      // Wide short: approximates a bottom-bar placement.
      { name: "wide-14x6", w: 14, h: 6 },
      // Large: confirms the Kepler curve stays proportional.
      { name: "xl-14x12", w: 14, h: 12 },
    ],
  },
  {
    widgetId: "semi-major-axis",
    fixturesPath: "SemiMajorAxis/__fixtures__",
    outPath: "renders/semi-major-axis-widget",
    modes: [
      // The tiny size: the figure and its unit, no title.
      { name: "tiny-3x3", w: 3, h: 3 },
      // One column short of the body: still the tiny form.
      { name: "narrow-3x4", w: 3, h: 4 },
      // Default: subtitle + sparkline both visible.
      { name: "default-4x4", w: 4, h: 4 },
      // Extra vertical room: sparkline has more breathing space.
      { name: "medium-5x6", w: 5, h: 6 },
      // Generous width: sparkline fully expanded.
      { name: "wide-8x8", w: 8, h: 8 },
    ],
  },
  {
    widgetId: "atmosphere-profile",
    fixturesPath: "AtmosphereProfile/__fixtures__",
    outPath: "renders/atmosphere-profile-widget",
    modes: [
      // Minimum widget size: tests that the chart area doesn't collapse.
      { name: "min-5x4", w: 5, h: 4 },
      // Comfortable single-column size.
      { name: "medium-6x8", w: 6, h: 8 },
      // Default dashboard size.
      { name: "default-8x8", w: 8, h: 8 },
      // Taller layout: good for reading the log Y axis clearly.
      { name: "tall-6x12", w: 6, h: 12 },
      // Wide layout with custom altitudeCeiling override.
      {
        name: "wide-ceiling-12x8",
        w: 12,
        h: 8,
        config: { altitudeCeiling: 200_000 },
      },
    ],
  },
  {
    widgetId: "escape-profile",
    fixturesPath: "EscapeProfile/__fixtures__",
    outPath: "renders/escape-profile-widget",
    modes: [
      { name: "tiny-5x4", w: 5, h: 4 },
      { name: "small-5x6", w: 5, h: 6 },
      { name: "default-10x8", w: 10, h: 8 },
      { name: "wide-14x10", w: 14, h: 10 },
    ],
  },
  {
    widgetId: "rendezvous",
    captionsClearOfShapes: true,
    fixturesPath: "Rendezvous/__fixtures__",
    outPath: "renders/rendezvous-widget",
    modes: [
      // The kit's tiny form: range and closing rate.
      { name: "tiny-3x3", w: 3, h: 3 },
      {
        name: "tiny-3x5",
        w: 3,
        h: 5,
        config: { autoSwitch: true, hudMode: "hud" },
      },
      {
        name: "compact-4x5",
        w: 4,
        h: 5,
        config: { autoSwitch: true, hudMode: "hud" },
      },
      {
        name: "default-6x9",
        w: 6,
        h: 9,
        config: { autoSwitch: true, hudMode: "hud" },
      },
      {
        name: "wide-8x12",
        w: 8,
        h: 12,
        config: { autoSwitch: true, hudMode: "hud" },
      },
      // Tiles with room the circle leaves empty: the orbit-frame readout takes it.
      {
        name: "tall-6x16",
        w: 6,
        h: 16,
        config: { autoSwitch: true, hudMode: "hud" },
        forFixtures: ["approach-closing", "far-approach-vessel"],
      },
      {
        name: "wide-16x7",
        w: 16,
        h: 7,
        config: { autoSwitch: true, hudMode: "hud" },
        forFixtures: ["approach-closing", "far-approach-vessel"],
      },
    ],
  },
  {
    // The distinct-state scenario matrix (final-approach / suicide-burn /
    // landed / atmospheric / no-landing-vector). Full-content so tall states
    // aren't cropped: the modes vary the WIDTH + the height-gated rows the
    // widget shows, and fullContent captures the whole result uncropped.
    widgetId: "landing-status",
    label: "landing-status/scenarios",
    fixturesPath: "LandingStatus/__fixtures__",
    outPath: "renders/landing-status/scenarios",
    fullContent: true,
    modes: [
      // Minimum size: suicide-burn row only.
      { name: "compact-4x6", w: 4, h: 6 },
      // Subtitle appears + impact/speed rows begin.
      { name: "medium-6x7", w: 6, h: 7 },
      // Altitude + descent rows added (rows>=8).
      { name: "standard-6x9", w: 6, h: 9 },
      // Default size: full metric grid + best-impact-inline.
      { name: "default-8x11", w: 8, h: 11 },
      // Tall atmospheric view: rows>=9 unlocks the ambient section.
      { name: "tall-atm-8x12", w: 8, h: 12 },
      // The wide-short extreme at this widget's minSize height, where the shared 18x5 falls below it.
      { name: "landscape-18x6", w: 18, h: 6 },
    ],
  },
  {
    widgetId: "comm-signal",
    fixturesPath: "CommSignal/__fixtures__",
    outPath: "renders/comm-signal-widget",
    modes: [
      // Minimum size: bars + headline only, no subtitle or detail grid
      // (rows<4 suppresses both). Catches overflow at tight sizes.
      { name: "min-3x3", w: 3, h: 3 },
      // The registered minimum.
      { name: "min-3x4", w: 3, h: 4 },
      // Default registered size: bars, subtitle, and full detail grid.
      { name: "default-6x6", w: 6, h: 6 },
      // Tall narrow: detail grid wraps in a single column layout.
      { name: "tall-4x7", w: 4, h: 7 },
      // Wide short: subtitle visible, grid has generous horizontal room.
      { name: "wide-9x4", w: 9, h: 4 },
      // Generous size: full content, comfortable spacing.
      { name: "large-8x8", w: 8, h: 8 },
    ],
  },
  {
    widgetId: "space-center-status",
    fixturesPath: "SpaceCenterStatus/__fixtures__",
    outPath: "renders/space-center-status-widget",
    modes: [
      { name: "tiny-3x3", w: 3, h: 3 },
      // minSize: the kit's tiny form, the balance over the pad word.
      { name: "tiny-3x4", w: 3, h: 4 },
      // Four columns is still the tiny form, however tall: the facility grid needs five.
      { name: "compact-4x7", w: 4, h: 7 },
      // Default registered size: 3-col facility grid, subtitle with funds.
      { name: "default-6x7", w: 6, h: 7 },
      // Wide: 3-col grid has room to breathe; tier text bodies appear.
      { name: "wide-9x10", w: 9, h: 10 },
      // Tall: scroll area gets plenty of vertical room for tier descriptions.
      { name: "tall-6x14", w: 6, h: 14 },
    ],
  },
  {
    // Astronaut Complex: header (funds, next-hire cost, active/max crew cap)
    // above the Applicants | Active tabs. Applicants renders each candidate
    // through the shared crew-stat row (trait, courage, stupidity, no rank)
    // with an arm-then-confirm Hire button. Active is itself tabbed, one
    // sub-tab per distinct situation auto-derived from the hired-crew roster.
    widgetId: "astronaut-complex",
    fixturesPath: "AstronautComplex/__render__",
    outPath: "renders/astronaut-complex-widget",
    fullContent: true,
    modes: [
      // Default registered size, Applicants tab (the initial tab).
      { name: "default-6x8", w: 6, h: 8 },
      // Narrow: rows compress; confirms the Hire button doesn't clip.
      { name: "narrow-5x8", w: 5, h: 8 },
      // Tall: full pool with room to breathe.
      { name: "tall-6x12", w: 6, h: 12 },
      // The registered minimum, where the sandbox state has the least room.
      { name: "min-5x4", w: 5, h: 4, forFixtures: ["sandbox"] },
      /*
       * Switch to the Active tab: default fixtures carry no crewRoster
       * sample, so this captures the empty state; the multi-situation
       * fixture (below) captures the populated, auto-derived sub-tabs.
       */
      {
        name: "active-tab-6x8",
        w: 6,
        h: 8,
        forFixtures: [
          "active-crew-multi-situation",
          "active-crew-multi-situation-link-lost",
          "mid-career-pool",
          "unlimited-cap",
        ],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
        ],
      },
      // Active tab, default sub-tab (Available, the first standing present),
      // derived from active-crew-multi-situation's roster. Ludrey and Nedcas
      // are the two kerbals free to fly, and Nedcas is the row whose readings
      // never arrived: rank, courage, stupidity and progress all read as a
      // dash rather than as an L0 rookie's stats. Lodan sits beside them held
      // back by a mod backend, with its reason and a date. Bill is standing
      // down and sits in a tab of his own.
      {
        name: "active-tab-available-6x12",
        w: 6,
        h: 12,
        forFixtures: ["active-crew-multi-situation"],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
        ],
      },
      // Same Available sub-tab, Fire armed: proves the arm-then-confirm
      // sequence flips the row's control to the go-toned Confirm state.
      // Fire also renders on the Resting tab, because the roster accepts a
      // sacking there and firing is not flying; it never renders on Assigned
      // or on a kerbal off the books.
      {
        name: "active-tab-available-fire-armed-6x12",
        w: 6,
        h: 12,
        forFixtures: ["active-crew-multi-situation"],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
          {
            selector: 'button[aria-label^="Fire "]',
            awaitMs: 100,
          },
        ],
      },
      // Active tab, Assigned sub-tab: a crewed-out kerbal (Jeb), unavailable with the "On mission" reason badge.
      {
        name: "active-tab-assigned-6x12",
        w: 6,
        h: 12,
        forFixtures: ["active-crew-multi-situation"],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
          {
            selector: 'button[aria-controls$="standing-3-panel"]',
            awaitMs: 100,
          },
        ],
      },
      // Active tab, Resting sub-tab: Bill after a flight. Available to KSP,
      // unavailable here, and STILL fireable, because the roster accepts a
      // sacking from a stand-down and firing is not flying.
      {
        name: "active-tab-resting-6x12",
        w: 6,
        h: 12,
        forFixtures: ["active-crew-multi-situation"],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
          {
            selector: 'button[aria-controls$="standing-4-panel"]',
            awaitMs: 100,
          },
        ],
      },
      /*
       * Active tab, Dead sub-tab: proves Dead/Missing get their own tabs rather
       * than folding into a stock-style "Lost" tab.
       */
      {
        name: "active-tab-dead-6x12",
        w: 6,
        h: 12,
        forFixtures: ["active-crew-multi-situation"],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
          {
            selector: 'button[aria-controls$="standing-5-panel"]',
            awaitMs: 100,
          },
        ],
      },
      // Active tab, Missing sub-tab: the max-rank kerbal (L5), whose experience-toward-next-rank chip reads MAX rather than a redundant 100%.
      {
        name: "active-tab-missing-max-rank-6x12",
        w: 6,
        h: 12,
        forFixtures: ["active-crew-multi-situation"],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
          {
            selector: 'button[aria-controls$="standing-6-panel"]',
            awaitMs: 100,
          },
        ],
      },
      /*
       * Active tab, Available sub-tab, with Ludrey Kerman's per-row info
       * popover open: the stock role description + current-rank effects
       * (ExperienceTrait.Description/DescriptionEffects), portalled so the
       * ScrollArea around the row can't clip it.
       */
      {
        name: "info-popover-open-6x12",
        w: 6,
        h: 12,
        forFixtures: ["active-crew-multi-situation"],
        clicks: [
          {
            selector: 'button[aria-controls$="active-panel"]',
            awaitMs: 100,
          },
          {
            selector: 'button[aria-label="Role info for Ludrey Kerman"]',
            awaitMs: 150,
          },
        ],
      },
    ],
  },
  {
    widgetId: "thermal-status",
    fixturesPath: "ThermalStatus/__fixtures__",
    outPath: "renders/thermal-status-widget",
    modes: [
      { name: "tiny-3x3", w: 3, h: 3 },
      // minSize: the kit's tiny form, the worst band's word over the hottest part.
      { name: "tiny-3x4", w: 3, h: 4 },
      // One row taller, the hottest engine joins them.
      { name: "tiny-3x5", w: 3, h: 5 },
      // 4×5: hottest-part row unlocks (rows>=5), engine still hidden.
      { name: "hottest-only-4x5", w: 4, h: 5 },
      // 5×6: engine row added (rows>=6). Just below the cols>=6 threshold
      // for the inline alert note (only 5 cols), so alert is pill-only.
      { name: "two-rows-5x6", w: 5, h: 6 },
      // Default size: all rows when shield data present (rows>=7). cols>=6 so inline alert note renders in critical fixtures.
      { name: "default-8x7", w: 8, h: 7 },
      // Larger: generous scroll area for all rows + breathing room.
      { name: "large-10x10", w: 10, h: 10 },
    ],
  },
  {
    widgetId: "contract-manager",
    fixturesPath: "ContractManager/__fixtures__",
    outPath: "renders/contract-manager-widget",
    modes: [
      { name: "tiny-3x3", w: 3, h: 3 },
      // minSize: the kit's tiny form, the active count and the nearest deadline.
      { name: "tiny-3x4", w: 3, h: 4 },
      // One row taller, the offered count joins them.
      { name: "tiny-3x5", w: 3, h: 5 },
      // Compact: title + subtitle; contract cards start rendering.
      { name: "compact-4x5", w: 4, h: 5 },
      // Default registered size: subtitle + full card list + scroll.
      { name: "default-6x8", w: 6, h: 8 },
      // Wider layout: lets long contract titles + reward rows breathe.
      { name: "wide-8x10", w: 8, h: 10 },
      // Tall layout: more contracts visible without scrolling.
      { name: "tall-6x16", w: 6, h: 16 },
      // Scrolled-ghost coverage: a standard-header widget whose card list
      // overflows, scrolled to the bottom so the real title is out of view and
      // the condensing title ghost (Panel Option 5) fades in at the top edge.
      // The at-rest probe never captures this, so it is the ONLY gate on the
      // ghost's scrolled-in appearance. Scoped to the multi-contract fixture
      // that actually overflows a 6×8 tile.
      {
        name: "ghost-scrolled-6x8",
        w: 6,
        h: 8,
        scroll: 800,
        forFixtures: ["multiple-active-contracts"],
      },
      // The Completed and Failed state chips, pressed.
      {
        name: "completed-filter-default-6x8",
        w: 6,
        h: 8,
        forFixtures: ["finished-contracts"],
        clicks: [
          {
            selector:
              '[role="group"][aria-label="Filter contracts by state"] button:nth-child(4)',
            awaitMs: 100,
          },
        ],
      },
      {
        name: "completed-filter-compact-4x5",
        w: 4,
        h: 5,
        forFixtures: ["finished-contracts"],
        clicks: [
          {
            selector:
              '[role="group"][aria-label="Filter contracts by state"] button:nth-child(4)',
            awaitMs: 100,
          },
        ],
      },
      {
        name: "failed-filter-default-6x8",
        w: 6,
        h: 8,
        forFixtures: ["finished-contracts"],
        clicks: [
          {
            selector:
              '[role="group"][aria-label="Filter contracts by state"] button:nth-child(5)',
            awaitMs: 100,
          },
        ],
      },
      {
        name: "failed-filter-compact-4x5",
        w: 4,
        h: 5,
        forFixtures: ["finished-contracts"],
        clicks: [
          {
            selector:
              '[role="group"][aria-label="Filter contracts by state"] button:nth-child(5)',
            awaitMs: 100,
          },
        ],
      },
    ],
  },
  {
    widgetId: "warp-control",
    fixturesPath: "WarpControl/__fixtures__",
    outPath: "renders/warp-control-widget",
    modes: [
      // The kit's tiny form: the warp level over the reset-to-1× button.
      { name: "tiny-3x3", w: 3, h: 3 },
      // minSize 4×4, below the full-ladder threshold (cols*rows=16 < 20):
      // stepper only (cols≥3, rows≥3). Mode caption visible (rows=4≥4).
      { name: "minimal-4x4", w: 4, h: 4 },
      // Default registered size: full 8-button ladder, mode caption, the alarm button and delay line under a delay, and the warp-to row.
      { name: "default-6x9", w: 6, h: 9 },
      // Wide short: ladder reflows to 8×1 single row; mode caption visible.
      { name: "wide-10x4", w: 10, h: 4 },
      // Tall narrow: cols=4, rows=8 → cols*rows=32≥20 → full ladder; auto-fit wraps buttons; mode caption visible.
      { name: "tall-4x8", w: 4, h: 8 },
      // Large: generous room for all elements.
      { name: "large-8x7", w: 8, h: 7 },
      // The phone list's half-width and full-width tiles at the default height, in the grid units it hands the widget.
      { name: "phone-half-4x6", w: 4, h: 6 },
      // The Flight layout's tile, under a delay with no alarm set.
      { name: "flight-5x14", w: 5, h: 14, forFixtures: ["delayed-no-alarm"] },
      { name: "phone-full-8x6", w: 8, h: 6 },
      // The alarm requirement switched off: a delayed craft with no alarm set warps freely, exactly as it did before the requirement existed.
      {
        name: "alarm-gate-off-6x5",
        w: 6,
        h: 5,
        config: { requireAlarmUnderDelay: false },
        forFixtures: ["delayed-no-alarm"],
      },
      // The warp-to row opened on its duration target, which it leads with; it needs rows>=7 to appear at all.
      {
        name: "warp-to-for-open-8x7",
        w: 8,
        h: 7,
        clicks: [{ selector: "button[aria-expanded]" }],
        forFixtures: ["realtime-1x"],
      },
      // The absolute UT target, kept behind the duration.
      {
        name: "warp-to-ut-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(3), :nth-child(3) button)',
          },
        ],
        forFixtures: ["realtime-1x"],
      },
      // The signal-return target, which arms an alarm at the instant the catalog expects the craft back.
      {
        name: "warp-to-contact-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(4), :nth-child(4) button)',
          },
        ],
        forFixtures: ["signal-lost-soi-ahead"],
      },
      // The signal-return target when the catalog has no expectation: the contact plan's next acquisition plus the one-way delay.
      {
        name: "warp-to-contact-plan-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(4), :nth-child(4) button)',
          },
        ],
        forFixtures: ["signal-lost-plan-acquisition"],
      },
      // The SOI-change target, from the end of the first patch of the solved trajectory.
      {
        name: "warp-to-soi-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(5), :nth-child(5) button)',
          },
        ],
        forFixtures: ["signal-lost-soi-ahead"],
      },
      // The loss-of-signal target, which arms an alarm at the instant the mod predicts the whole route closes.
      {
        name: "warp-to-loss-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(6), :nth-child(6) button)',
          },
        ],
        forFixtures: ["loss-and-light-ahead"],
      },
      // The sunrise target, from the sweep of the craft's line to the star.
      {
        name: "warp-to-sunrise-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(7), :nth-child(7) button)',
          },
        ],
        forFixtures: ["loss-and-light-ahead"],
      },
      // The sunset target, the other half of the same sweep.
      {
        name: "warp-to-sunset-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(8), :nth-child(8) button)',
          },
        ],
        forFixtures: ["loss-and-light-ahead"],
      },
      // An event target with nothing published for it: drawn absent, with nothing to arm.
      {
        name: "warp-to-soi-absent-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(5), :nth-child(5) button)',
          },
        ],
        forFixtures: ["realtime-1x"],
      },
      // The node target with no maneuver node planned: the state with nothing to arm.
      {
        name: "warp-to-node-open-8x7",
        w: 8,
        h: 7,
        clicks: [
          { selector: "button[aria-expanded]" },
          {
            selector:
              '[aria-label="Warp target"] > :is(button:nth-child(2), :nth-child(2) button)',
          },
        ],
        forFixtures: ["realtime-1x"],
      },
    ],
  },
  {
    widgetId: "launch-director",
    fixturesPath: "LaunchDirector/__fixtures__",
    outPath: "renders/launch-director-widget",
    modes: [
      // Minimum registered size: subtitle visible (h>=4), compact pad list.
      { name: "min-5x6", w: 5, h: 6 },
      // Default registered size: pad list plus the open pad's craft and crew.
      { name: "default-7x10", w: 7, h: 10 },
      // Tall narrow: the whole pad list plus a long craft list under the open one.
      { name: "tall-5x14", w: 5, h: 14 },
      // Wide landscape: buttons and rows have horizontal breathing room.
      { name: "wide-10x7", w: 10, h: 7 },
      // The open pad's craft in launch order with the picked one's side view: drawn from the default size up, here at a tile a little larger and well above.
      {
        name: "craft-map-8x12",
        w: 8,
        h: 12,
        forFixtures: ["pad-craft-parts"],
      },
      {
        name: "craft-map-14x16",
        w: 14,
        h: 16,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: ["pad-craft-parts"],
      },
      // The expander icon on a crowded ring of parts: hovered, the parts show in a popover beside it, off the widget.
      {
        name: "cluster-hover-14x16",
        w: 14,
        h: 16,
        clicks: [{ selector: "[data-ship-row]" }],
        hovers: [{ selector: '[data-role="cluster-expand"]' }],
        forFixtures: ["pad-craft-parts"],
      },
      // A craft the mod has sent no parts for: the map draws the absence dash.
      {
        name: "craft-map-no-data-14x16",
        w: 14,
        h: 16,
        // The fourth craft in launch order, which the fixture sends no parts for.
        clicks: [{ selector: "[data-ship-row]:nth-child(4)" }],
        forFixtures: ["pad-craft-parts"],
      },
      // A greyed-out craft row under the pointer: the row's own tip gives the reason.
      {
        name: "blocked-row-tip-7x10",
        w: 7,
        h: 10,
        hovers: [
          { selector: "[data-ship-row][aria-disabled='true']", awaitMs: 800 },
        ],
        forFixtures: ["pre-launch-insufficient-funds"],
      },
      // Click-driven modes: capture the arm-then-confirm sequences
      // that are otherwise invisible to the static probe. Scoped to
      // in-flight fixtures via `forFixtures` since arm-recover /
      // arm-revert buttons only render when a recoverable vessel is
      // active. Targets `data-launch-action` attributes on
      // ArmedButton.
      {
        name: "armed-recover-7x10",
        w: 7,
        h: 10,
        clicks: [{ selector: '[data-launch-action="arm-recover"]' }],
        /*
         * reverted-after-a-crash is here because the button it arms is the one a
         * crash chip would have disabled: the scene's whole claim is that
         * recovery is still available after the crash was reverted away, and a
         * disabled button cannot be armed, so arming it is the check.
         */
        forFixtures: [
          "in-flight-at-12-km",
          "pad-occupied",
          "reverted-after-a-crash",
        ],
      },
      // The Tracking Station's two exits: arm the Space Center confirm, and open the fly list.
      {
        name: "armed-space-center-7x10",
        w: 7,
        h: 10,
        clicks: [{ selector: 'button[data-tooltip^="Space Center: saves"]' }],
        forFixtures: ["in-tracking-station"],
      },
      {
        name: "fly-list-7x10",
        w: 7,
        h: 10,
        clicks: [
          { selector: 'button[data-tooltip^="Saves the game, then flies"]' },
        ],
        forFixtures: ["in-tracking-station"],
      },
      {
        name: "armed-revert-7x10",
        w: 7,
        h: 10,
        clicks: [{ selector: '[data-launch-action="arm-revert"]' }],
        forFixtures: ["in-flight-at-12-km", "pad-occupied"],
      },
      // A long craft list narrowed by typing into the search field.
      {
        name: "craft-search-7x14",
        w: 7,
        h: 14,
        fills: [{ selector: 'input[type="search"]', text: "station" }],
        forFixtures: ["pre-launch-long-craft-list"],
      },
      // A narrowed list with its first craft picked: the crew and the launch control open under it.
      {
        name: "craft-search-picked-7x14",
        w: 7,
        h: 14,
        fills: [{ selector: 'input[type="search"]', text: "station" }],
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: ["pre-launch-long-craft-list"],
      },
      // The crew grid and the launch control only render once a craft is
      // picked, so click the first craft row under the open pad to reveal
      // them. The three crew fixtures are here for the same reason: each is a
      // different availability state and none of them is visible until a craft
      // is open.
      {
        name: "craft-picked-7x18",
        w: 7,
        h: 18,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: [
          "pre-launch-mixed",
          "pre-launch-long-craft-list",
          "crew-mixed-standings",
          "crew-all-available",
          "crew-roster-unread",
        ],
      },
      // The same picked craft at every OTHER size the widget is laid out at.
      // Without these the crew section had exactly one render, a 7x18 tile
      // twice as tall as the default, so the sizes where it does not fit were
      // invisible: the auto-appended mobile / portrait / landscape modes carry
      // no click, and a widget with no craft picked never draws crew at all.
      {
        name: "crew-min-5x6",
        w: 5,
        h: 6,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: ["crew-mixed-standings"],
      },
      /* All three rosters at the default size, not just the mixed one: a tile
         this short folds the grid away, so the folded line is all the operator
         reads, and it has to be right for a roster with no exceptions and for
         one that could not be read at all (which is offered no expander,
         because it has nothing to open). */
      {
        name: "crew-default-7x10",
        w: 7,
        h: 10,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: [
          "crew-mixed-standings",
          "crew-all-available",
          "crew-roster-unread",
        ],
      },
      {
        name: "crew-mobile-9x8",
        w: 9,
        h: 8,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: ["crew-mixed-standings"],
      },
      {
        name: "crew-wide-10x7",
        w: 10,
        h: 7,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: ["crew-mixed-standings"],
      },
      {
        name: "crew-landscape-18x6",
        w: 18,
        h: 6,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: ["crew-mixed-standings"],
      },
      {
        name: "crew-portrait-5x18",
        w: 5,
        h: 18,
        clicks: [{ selector: "[data-ship-row]" }],
        forFixtures: ["crew-mixed-standings"],
      },
      // The folded crew section OPENED, which is the only way to see the
      // compact one-line chips a short tile switches to. The static probe
      // cannot reach it: below the height threshold the grid starts folded, so
      // without this click the compact chips have no render at all and the
      // reason each kerbal cannot fly is unchecked at exactly the size where it
      // is most likely to be clipped.
      {
        name: "crew-opened-7x10",
        w: 7,
        h: 10,
        clicks: [
          { selector: "[data-ship-row]" },
          { selector: '[aria-expanded="false"]' },
        ],
        forFixtures: ["crew-mixed-standings"],
      },
      {
        name: "crew-opened-18x6",
        w: 18,
        h: 6,
        clicks: [
          { selector: "[data-ship-row]" },
          { selector: '[aria-expanded="false"]' },
        ],
        forFixtures: ["crew-mixed-standings"],
      },
      // A SELECTED crew, which nothing rendered until these three modes: every
      // shot of this widget showed the unselected branch of the chip's
      // ternary, so a selection widget had no picture of a selection, and the
      // manifest count in the launch label and the selected term in the tally
      // were both unrendered paths. Two kerbals, because one selected chip
      // beside one available chip does not show that the two read apart.
      {
        name: "crew-selected-7x18",
        w: 7,
        h: 18,
        clicks: [
          { selector: "[data-ship-row]" },
          { selector: '[data-crew-chip="Jebediah Kerman"]' },
          { selector: '[data-crew-chip="Bill Kerman"]' },
        ],
        forFixtures: ["crew-mixed-standings"],
      },
      // The same selection on a tile too short for the grid, folded back down:
      // the tally has to carry the count, because a fold that hid a standing
      // selection would be worse than the overflow it replaced. This is the
      // ONLY render that can show that rule holding.
      {
        name: "crew-selected-folded-7x10",
        w: 7,
        h: 10,
        clicks: [
          { selector: "[data-ship-row]" },
          { selector: '[aria-expanded="false"]' },
          { selector: '[data-crew-chip="Jebediah Kerman"]' },
          { selector: '[data-crew-chip="Bill Kerman"]' },
          { selector: '[aria-expanded="true"]' },
        ],
        forFixtures: ["crew-mixed-standings"],
      },
      /* Selected and still open at a short height: the compact one-line chip in
         its selected state, next to the disabled chips it has to read apart
         from. */
      {
        name: "crew-selected-compact-7x10",
        w: 7,
        h: 10,
        clicks: [
          { selector: "[data-ship-row]" },
          { selector: '[aria-expanded="false"]' },
          { selector: '[data-crew-chip="Jebediah Kerman"]' },
          { selector: '[data-crew-chip="Bill Kerman"]' },
        ],
        forFixtures: ["crew-mixed-standings"],
      },
      // A second pad opened: the runway, whose craft are the spaceplanes the VAB pad above does not offer.
      {
        name: "runway-opened-7x14",
        w: 7,
        h: 14,
        clicks: [{ selector: '[data-pad-row][aria-pressed="false"]' }],
        forFixtures: ["pre-launch-mixed"],
      },
      // More kerbals picked than the craft has seats: the launch control is dark and says so.
      {
        name: "crew-over-seats-7x24",
        w: 7,
        h: 24,
        clicks: [
          { selector: "[data-ship-row]:not([aria-disabled='true'])" },
          { selector: '[data-crew-chip="Jebediah Kerman"]' },
          { selector: '[data-crew-chip="Bill Kerman"]' },
        ],
        forFixtures: ["pre-launch-mixed"],
      },
      // Scrolled a little: the rows passing under the pinned header fade out at its lower edge.
      {
        name: "scrolled-7x10",
        w: 7,
        h: 10,
        scroll: 100,
        forFixtures: ["pre-launch-mixed"],
      },
      // The wide-short extreme at this widget's minSize height, where the shared 18x5 falls below it.
      { name: "landscape-18x6", w: 18, h: 6 },
    ],
  },
  /*
   * deployed-science / robotics-console moved to
   * @ksp-gonogo/gonogo-breaking-ground-uplink/scripts/widgets.ts alongside
   * the Breaking Ground uplink extraction.
   */
  {
    widgetId: "objectives",
    fixturesPath: "Objectives/__fixtures__",
    outPath: "renders/objectives-widget",
    modes: [
      // Minimum registered width: tight list, source tags wrap.
      { name: "min-6x4", w: 6, h: 4 },
      // Default registered size: unified contract-parameter list.
      { name: "default-6x8", w: 6, h: 8 },
      // Tall: several active contracts.
      { name: "tall-6x16", w: 6, h: 16 },
      // The narrow extreme at this widget's minSize, where the shared 5x18 falls below it.
      { name: "portrait-6x18", w: 6, h: 18 },
    ],
  },
  /*
   * rotor-tachometer moved to
   * @ksp-gonogo/gonogo-breaking-ground-uplink/scripts/widgets.ts alongside
   * the Breaking Ground uplink extraction.
   */
  {
    widgetId: "action-group",
    fixturesPath: "ActionGroup/__fixtures__",
    outPath: "renders/action-group-widget",
    modes: [
      // The smallest tiny size: the kit's tiny form, the group's name over its toggle button.
      { name: "tiny-3x3", w: 3, h: 3 },
      // 3×4: still tiny bucket (w<5), so the same tiny form.
      { name: "compact-3x4", w: 3, h: 4 },
      // 6×4: normal bucket: OfficialName visible (cols>=5), state-pill toggle present.
      { name: "normal-6x4", w: 6, h: 4 },
      // Default registered size (6×6): the full body.
      { name: "default-6x6", w: 6, h: 6 },
      // Wide: label + OfficialName strip have generous horizontal room.
      { name: "wide-9x6", w: 9, h: 6 },
    ],
  },
  {
    widgetId: "fuel-status",
    fixturesPath: "FuelStatus/__fixtures__",
    outPath: "renders/fuel-status-widget",
    modes: [
      // The kit's tiny form: ΔV and burn time.
      { name: "tiny-3x3", w: 3, h: 3 },
      // rows=4, cols=4, the registered minimum: showSubtitle still false (rows<5).
      // TotalsRow appears, resource list + stage stack still hidden.
      { name: "compact-4x4", w: 4, h: 4 },
      // rows=7, cols=5: showSubtitle + showResourceList both true.
      // Stage stack still hidden (rows<10). Resource bars first appear here.
      { name: "medium-5x7", w: 5, h: 7 },
      // defaultSize (8×14): all sections live. Stage stack + resources both on.
      { name: "default-8x14", w: 8, h: 14 },
      // Wide generous size with VAC ΔV mode to exercise the deltaVMode column.
      { name: "wide-vac-10x18", w: 10, h: 18, config: { deltaVMode: "vac" } },
    ],
  },
  {
    widgetId: "power-systems",
    fixturesPath: "PowerSystems/__fixtures__",
    outPath: "renders/power-systems-widget",
    mustFitBoxes: true,
    modes: [
      // The tiny size: the net rate of the picked resource, no title.
      { name: "tiny-3x3", w: 3, h: 3 },
      // Compact with header visible (rows>=4 → showHeader=true, still !showFullList).
      { name: "compact-4x5", w: 4, h: 5 },
      // Exactly on the full-list threshold (cols=6, rows=8), full layout.
      { name: "threshold-6x8", w: 6, h: 8 },
      // Default registered size: totals row, all three sections visible.
      { name: "default-8x12", w: 8, h: 12 },
      // Generous size: every section breathes; STORED cell visible when present.
      { name: "wide-12x16", w: 12, h: 16 },
    ],
  },
  {
    widgetId: "resource-ops",
    fixturesPath: "ResourceOps/__fixtures__",
    outPath: "renders/resource-ops-widget",
    modes: [
      // Registered default size: the converter recipes (inputs → outputs) must be fully readable here, wrapping rather than clipping.
      { name: "default-6x8", w: 6, h: 8 },
      // Generous width: recipes fit on one line, nothing wraps.
      { name: "wide-12x8", w: 12, h: 8 },
    ],
  },
  {
    widgetId: "administration-building",
    fixturesPath: "AdministrationBuilding/__fixtures__",
    outPath: "renders/administration-building-widget",
    // Activate spends career funds, so the balance (or the statement standing in for it) has to be readable at every size the widget is rendered at.
    mustBeVisible: { selector: "[data-balance-row]" },
    modes: [
      { name: "tiny-3x3", w: 3, h: 3 },
      // minSize: the kit's tiny form, the balance over the tally and the standing rate.
      { name: "tiny-3x4", w: 3, h: 4 },
      // The short form at the smallest tile that shows the widget's own body: one line per strategy.
      { name: "short-5x4", w: 5, h: 4 },
      // The short form with room for a few lines beneath the balance.
      { name: "short-5x6", w: 5, h: 6 },
      // compact normal: full panel with tight vertical room; tests ScrollArea overflow when Active + Available sections both have entries.
      { name: "compact-5x7", w: 5, h: 7 },
      // default registered size: the most common operator view.
      { name: "default-5x9", w: 5, h: 9 },
      // tall: generous vertical room; long effect lists and all three sections (Active / Available / Locked) can breathe without scrolling.
      { name: "tall-6x16", w: 6, h: 16 },
      // wide: exercises the horizontal layout at normal bucket; header meta bar (funds / rep / sci readouts) has more room to spread.
      { name: "wide-9x12", w: 9, h: 12 },
      /*
       * The full roster is the one fixture whose strategy blurbs run past a
       * thousand characters, so it is the only one where a description is cut
       * and there is anything to expand. Presses the first card's control so
       * the shot shows the whole blurb rather than the cut.
       */
      {
        name: "description-expanded-6x16",
        w: 6,
        h: 16,
        forFixtures: ["full-administration-building"],
        clicks: [{ selector: "[data-expandable-toggle]" }],
      },
    ],
  },
  // ── Widgets fixtured from a live career capture (Kerbin orbit, Mk1 pod) ──
  {
    widgetId: "crew-status",
    fixturesPath: "CrewStatus/__fixtures__",
    outPath: "renders/crew-status-widget",
    modes: [
      // minSize 3×3: single-crew row, tightest placement.
      { name: "tiny-3x3", w: 3, h: 3 },
      /*
       * narrowest roster width (showRoster's own w>=4 floor): exercises the
       * per-crew-row badge WRAP behaviour (a badge that doesn't fit next to
       * the name drops to its own line instead of truncating it).
       */
      { name: "narrow-4x10", w: 4, h: 10 },
      // defaultSize 6×8: the common operator view.
      { name: "default-6x8", w: 6, h: 8 },
      // wide/tall: roomy crew list.
      { name: "wide-9x10", w: 9, h: 10 },
    ],
  },
  {
    widgetId: "experiments",
    fixturesPath: "Experiments/__fixtures__",
    outPath: "renders/experiments-widget",
    modes: [
      // minSize 6×4: instrument list, tight.
      { name: "min-6x4", w: 6, h: 4 },
      // The narrow extreme at this widget's minSize, where the shared 5x18 falls below it.
      { name: "portrait-6x18", w: 6, h: 18 },
      // defaultSize 6×7: the common view.
      { name: "default-6x7", w: 6, h: 7 },
      // wide: instrument rows + status have room.
      { name: "wide-9x10", w: 9, h: 10 },
    ],
  },
  {
    widgetId: "research-and-development",
    fixturesPath: "ResearchAndDevelopment/__fixtures__",
    outPath: "renders/research-and-development-widget",
    modes: [
      { name: "tiny-3x3", w: 3, h: 3 },
      // The kit's tiny form: researchable count over the science balance.
      { name: "tiny-3x4", w: 3, h: 4 },
      // defaultSize 6×9: the common operator view.
      { name: "default-6x9", w: 6, h: 9 },
      // tall: more of the tree visible without scrolling.
      { name: "tall-6x16", w: 6, h: 16 },
      // wide landscape: closest to an in-game tech tree aspect.
      { name: "wide-16x10", w: 16, h: 10 },
      // large: generous room for a node-graph layout.
      { name: "xl-18x16", w: 18, h: 16 },
      // the graph with a researchable node picked: its detail pane and Unlock.
      {
        name: "graph-selected-16x10",
        w: 16,
        h: 10,
        clicks: [
          { selector: 'button[aria-label^="General Rocketry"]', awaitMs: 200 },
        ],
      },
      // the list with the first researchable node opened: Unlock beside its price.
      {
        name: "list-open-6x9",
        w: 6,
        h: 9,
        clicks: [{ selector: 'button[aria-expanded="false"]', awaitMs: 200 }],
      },
      // the smallest list tile with a node opened.
      {
        name: "list-open-6x4",
        w: 6,
        h: 4,
        clicks: [{ selector: 'button[aria-expanded="false"]', awaitMs: 200 }],
      },
    ],
  },
  {
    widgetId: "tracking-station",
    fixturesPath: "TrackingStation/__fixtures__",
    outPath: "renders/tracking-station-widget",
    modes: [
      // minSize 6×8: smallest diagram.
      { name: "min-6x8", w: 6, h: 8 },
      // square: confirms the system diagram doesn't squish.
      { name: "square-8x8", w: 8, h: 8 },
      // defaultSize 10×12: the common operator view.
      { name: "default-10x12", w: 10, h: 12 },
      // wide landscape.
      { name: "wide-14x10", w: 14, h: 10 },
      // The full-width tile a main screen gives it, wide enough that the header shows the comms link badge contributed into it.
      {
        name: "full-width-24x12",
        w: 24,
        h: 12,
        asDashboard: true,
        forFixtures: ["kerbin-orbit-no-contact-held"],
      },
      // The default tile, whose header folds that badge into the status dot.
      {
        name: "dashboard-10x12",
        w: 10,
        h: 12,
        asDashboard: true,
        forFixtures: ["kerbin-orbit-no-contact-held"],
      },
      /*
       * The selection payoff: clicks the Munar Transfer Stage's own orbit
       * ring (a relayed CommNet route, home -> Comsat Relay-1 -> Munar
       * Transfer Stage), showing the brightened orbit, the two-hop path
       * highlight coloured by that craft's own Partial control state, and
       * the swapped vessel info panel, against multi-vessel-orbits.json's
       * existing fleet and relay graph.
       */
      {
        name: "vessel-selected",
        w: 10,
        h: 12,
        forFixtures: ["multi-vessel-orbits"],
        clicks: [
          {
            selector: '[data-entity-id="vessel-orbit:v-munar-transfer"]',
            awaitMs: 200,
          },
        ],
      },
      // The projection seam, under a frame that is not the identity: the bodies,
      // their rings and the craft's curve all turn with the bearing to Kerbol,
      // which is what "hold the parent still" always claimed and never did.
      // Scoped to the one inclined fixture, because a coplanar-circular system
      // under a rotating frame is a picture whose foreshortening is zero.
      {
        name: "parent-direction-10x12",
        w: 10,
        h: 12,
        forFixtures: ["kerbin-orbit-inclined"],
        config: {
          frame: "Kerbin",
          projection: "tracking-station.parent-direction.1",
        },
      },
      // A craft about Kerbin in a frame centred on the star: the craft is drawn where Kerbin is, not left off the picture.
      {
        name: "craft-in-star-frame-10x12",
        w: 10,
        h: 12,
        forFixtures: ["kerbin-orbit-no-target"],
        config: { frame: "Kerbol" },
      },
      // A craft on a flyby of the Mun in a frame centred on Kerbin: its open arc is drawn at the Mun, inside the Mun's sphere of influence.
      {
        name: "open-orbit-in-parent-frame-10x12",
        w: 10,
        h: 12,
        forFixtures: ["mun-flyby-open-orbit"],
        config: { frame: "Kerbin" },
      },
      // The aspect extremes at this widget's minSize, where the shared 5x18 and 18x5 fall below it.
      { name: "portrait-6x18", w: 6, h: 18 },
      { name: "landscape-18x8", w: 18, h: 8 },
      /*
       * "Follow the in-game view", pinned against
       * the one fixture whose system.frame elects a RotatingPulsating Control
       * Frame no stock install ever reports. resolveReadFrame turns that into
       * the same Kerbin-Mun pulsating picture a hand-authored contribution
       * draws, so this is the render that proves the seam is reachable end to
       * end.
       */
      {
        name: "follow-control-frame-10x12",
        w: 10,
        h: 12,
        forFixtures: ["rotating-kerbin-mun-frame"],
        config: {
          frame: "Kerbin",
          projection: "tracking-station.follow-control-frame.1",
        },
      },
    ],
  },
  {
    widgetId: "graph",
    fixturesPath: "Graph/__fixtures__",
    outPath: "renders/graph-widget",
    // Graph is config-driven: the per-mode `config` carries the series list +
    // render options; the fixture supplies the `_series` data those keys plot
    // against. This matrix exercises EVERY render type / variant the widget
    // supports: line/step/scatter/band, chart/readout/auto, time-X vs
    // phase-space X, thresholds, log scale, and aspect stress. All series get
    // explicit `id`s (used as React keys + ChartSeries ids) and explicit
    // `axis` so the "3+ units → AxisWarning" auto path doesn't fire unasked.
    modes: (() => {
      const WINDOW = 600;
      // Dual-axis line: altitude (left) + orbital speed (right).
      const dualLine = {
        windowSec: WINDOW,
        series: [
          {
            id: "alt",
            key: "vessel.flight.altitudeAsl",
            label: "Altitude",
            axis: "primary",
          },
          {
            id: "ospd",
            key: "vessel.flight.orbitalSpeed",
            label: "Orbital speed",
            axis: "secondary",
          },
        ],
      };
      return [
        // ── WARMUP (slot 1 is sacrificial) ───────────────────────────────
        // The first render in a harness batch is a throwaway, so a cold-start artifact in it costs no real scene.
        { name: "warmup-ignore-10x8", w: 10, h: 8, config: dualLine },
        // ── line ────────────────────────────────────────────────────────
        // Single-series line (explicit chart so it doesn't downgrade).
        {
          name: "line-single-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude",
                type: "line",
                axis: "primary",
              },
            ],
          },
        },
        // Dual-axis line, primary + secondary.
        { name: "line-dual-10x8", w: 10, h: 8, config: dualLine },

        // ── step ────────────────────────────────────────────────────────
        {
          name: "step-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            series: [
              {
                id: "vs",
                key: "vessel.flight.verticalSpeed",
                label: "V. speed (step)",
                type: "step",
                axis: "primary",
              },
            ],
          },
        },

        // ── scatter ─────────────────────────────────────────────────────
        {
          name: "scatter-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude (scatter)",
                type: "scatter",
                axis: "primary",
              },
            ],
          },
        },

        /*
         * Short-window scatter so only the most-recent handful of samples
         * fall in-window and the discrete dots are visibly separated (the
         * 600s-window scatter above merges 154 dense samples into a near-
         * continuous run, this proves the points actually draw discretely).
         */
        {
          name: "scatter-sparse-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: 25,
            variant: "chart",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude (sparse scatter)",
                type: "scatter",
                axis: "primary",
              },
            ],
          },
        },

        /*
         * ── band ────────────────────────────────────────────────────────
         * Synthetic ±(10%+200m) envelope around altitude (see fixture _meta),
         * plus the real altitude line overlaid inside the band.
         */
        {
          name: "band-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            series: [
              {
                id: "altband",
                key: "synthetic.altBandLow",
                keyHigh: "synthetic.altBandHigh",
                label: "Altitude envelope",
                type: "band",
                axis: "primary",
              },
              {
                id: "altline",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude",
                type: "line",
                axis: "primary",
              },
            ],
          },
        },

        // ── variant: readout / chart / auto at a tiny size ───────────────
        // readout: explicit, single series → number + sparkline.
        {
          name: "readout-6x5",
          w: 6,
          h: 5,
          config: {
            windowSec: WINDOW,
            variant: "readout",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude",
                axis: "primary",
              },
            ],
          },
        },
        // auto at small bucket (w<8) + single series → downgrades to readout.
        {
          name: "auto-small-6x6",
          w: 6,
          h: 6,
          config: {
            windowSec: WINDOW,
            variant: "auto",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude",
                axis: "primary",
              },
            ],
          },
        },
        // chart forced at the same tiny size, proves the chart still draws when not allowed to downgrade.
        {
          name: "chart-tiny-6x6",
          w: 6,
          h: 6,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude",
                axis: "primary",
              },
            ],
          },
        },

        // ── xKey = data key (phase-space) ────────────────────────────────
        // Altitude on X, vertical speed on Y, classic ascent profile.
        {
          name: "phase-space-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            xKey: "vessel.flight.altitudeAsl",
            series: [
              {
                id: "vs",
                key: "vessel.flight.verticalSpeed",
                label: "V. speed vs altitude",
                type: "line",
                axis: "primary",
              },
            ],
          },
        },

        // ── thresholds (a limit the trace stays under, one it goes past, a target it reaches) ───
        {
          name: "thresholds-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude",
                axis: "primary",
              },
            ],
            thresholds: [
              {
                id: "atmo",
                value: 70000,
                axis: "primary",
                label: "Atmosphere top",
                kind: "limit",
                bad: "above",
              },
              {
                id: "tower",
                value: 10000,
                axis: "primary",
                label: "Tower clear",
                kind: "target",
              },
              {
                id: "ceiling",
                value: 50000,
                axis: "primary",
                label: "Planned ceiling",
                kind: "limit",
                bad: "above",
              },
            ],
          },
        },

        // ── yScale log ───────────────────────────────────────────────────
        // Altitude (all positive, 77 → 67k) on a log primary axis.
        {
          name: "log-primary-10x8",
          w: 10,
          h: 8,
          config: {
            windowSec: WINDOW,
            variant: "chart",
            yScalePrimary: "log",
            series: [
              {
                id: "alt",
                key: "vessel.flight.altitudeAsl",
                label: "Altitude (log)",
                type: "line",
                axis: "primary",
              },
            ],
          },
        },

        // ── aspect stress ────────────────────────────────────────────────
        // Wide-short: stresses legend-drop + x-axis tick density.
        { name: "wide-16x5", w: 16, h: 5, config: dualLine },
        // Tall-narrow: stresses y-tick density + legend stacking.
        { name: "tall-7x16", w: 7, h: 16, config: dualLine },
        // Default operator view, both axes (safely past slot 1).
        { name: "default-10x8", w: 10, h: 8, config: dualLine },
        // minSize 5x4: the tightest tile the widget allows, two series so it stays a chart.
        { name: "min-5x4", w: 5, h: 4, config: dualLine },
        // The auto-appended breakpoint modes carry no config, which draws this config-driven widget's empty state.
        { name: "mobile-9x8", w: 9, h: 8, config: dualLine },
        { name: "portrait-5x18", w: 5, h: 18, config: dualLine },
        { name: "landscape-18x5", w: 18, h: 5, config: dualLine },
      ];
    })(),
  },
  {
    // BLACKOUT showcase: what a chart does with a span it has no readings
    // for. Same widget, a dedicated fixtures dir, and the only surface in
    // the tree that turns `Meta.GapSinceUt` into something an operator can
    // see (`useDataSeries` -> `SeriesRange.breaks` -> `Graph`).
    //
    // The three scenes differ by ONE field between them, deliberately: the
    // first states the hole and the second does not, off byte-identical
    // samples, so the pair is a controlled comparison rather than two
    // drawings of two datasets. The third is the outage with nothing
    // recorded behind it.
    //
    // Plots a RAW field-subtopic (`vessel.flight.altitudeTerrain`): a raw
    // topic keeps its stored range, and the per-sample `meta` that carries
    // the gap rides it. A derived topic's series is replayed through
    // `sampleProcessorRange`, where that meta does not survive.
    //
    // The X TICK LABELS in these renders are wrong and are not the scene's
    // doing: `Graph`'s default time formatter reads its domain as unix
    // milliseconds, and `useDataSeries` hands back UT
    // seconds, so a twenty-minute descent is labelled "0:01". The domain
    // itself is fixed; the labels need the basis
    // DECLARED rather than guessed, which is a `useDataSeries` change and not
    // one to make from a render config.
    widgetId: "graph",
    label: "graph/blackout",
    fixturesPath: "Graph/__render_blackout__",
    outPath: "renders/blackout/chart-hole",
    /* Every mode carries the same config, the auto-appended breakpoint sweep
       included: a Graph left on its default config has no series at all, so an
       un-overridden `mobile-`/`portrait-`/`landscape-` mode renders "Configure
       series to begin graphing" and reports it as a scene. */
    modes: (() => {
      const descent = {
        windowSec: 1200,
        variant: "chart",
        yUnit: "m",
        series: [
          {
            id: "alt",
            key: "vessel.flight.altitudeTerrain",
            label: "Terrain altitude",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [
        { name: "descent-12x9", w: 12, h: 9, config: descent },
        { name: "landscape-18x5", w: 18, h: 5, config: descent },
        { name: "mobile-9x8", w: 9, h: 8, config: descent },
        { name: "portrait-5x18", w: 5, h: 18, config: descent },
      ];
    })(),
  },
  {
    // WARP BREAKS: what a chart draws between two samples no observation
    // covers. Six scenes, one per entry because the window is per mode: a
    // dead-reckoned distance at 1x and at 100,000x, an on-rails conic
    // altitude at 1000x and at 100,000x, and an electric charge no model
    // claims at 1x and at 100,000x. Only the warped distance and the warped
    // charge may break.
    widgetId: "graph",
    label: "graph/warp-dock-1x",
    fixturesPath: "Graph/__render_warp_dock_1x__",
    outPath: "renders/warp-breaks/warp-dock-1x",
    modes: (() => {
      const config = {
        windowSec: 600,
        variant: "chart",
        yUnit: "m",
        series: [
          {
            id: "s",
            key: "vessel.dock.distance",
            label: "Target distance",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [
        { name: "default-12x9", w: 12, h: 9, config },
        { name: "landscape-18x5", w: 18, h: 5, config },
        { name: "mobile-9x8", w: 9, h: 8, config },
        { name: "portrait-5x18", w: 5, h: 18, config },
      ];
    })(),
  },
  {
    // A y axis with no unit over a range of a few hundred metres around 100 km.
    widgetId: "graph",
    label: "graph/narrow-range",
    fixturesPath: "Graph/__render_narrow_range__",
    outPath: "renders/narrow-range",
    modes: (() => {
      const config = {
        windowSec: 600,
        variant: "chart",
        series: [
          {
            id: "s",
            key: "vessel.dock.distance",
            label: "Distance",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [{ name: "default-12x9", w: 12, h: 9, config }];
    })(),
  },
  {
    // A y axis in metres over a one-metre span and over an ordinary 8 km climb.
    widgetId: "graph",
    label: "graph/axis-units",
    fixturesPath: "Graph/__render_axis_units__",
    outPath: "renders/axis-units",
    modes: (() => {
      const config = {
        windowSec: 600,
        variant: "chart",
        yUnit: "m",
        yLabel: "Altitude",
        series: [
          {
            id: "s",
            key: "vessel.flight.altitudeAsl",
            label: "Altitude",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [{ name: "default-12x9", w: 12, h: 9, config }];
    })(),
  },
  {
    // See graph/warp-dock-1x.
    widgetId: "graph",
    label: "graph/warp-dock-fast",
    fixturesPath: "Graph/__render_warp_dock_fast__",
    outPath: "renders/warp-breaks/warp-dock-fast",
    modes: (() => {
      const config = {
        windowSec: 200000,
        variant: "chart",
        yUnit: "m",
        series: [
          {
            id: "s",
            key: "vessel.dock.distance",
            label: "Target distance",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [
        { name: "default-12x9", w: 12, h: 9, config },
        { name: "landscape-18x5", w: 18, h: 5, config },
        { name: "mobile-9x8", w: 9, h: 8, config },
        { name: "portrait-5x18", w: 5, h: 18, config },
      ];
    })(),
  },
  {
    // See graph/warp-dock-1x.
    widgetId: "graph",
    label: "graph/warp-conic-1000x",
    fixturesPath: "Graph/__render_warp_conic_1000x__",
    outPath: "renders/warp-breaks/warp-conic-1000x",
    modes: (() => {
      const config = {
        windowSec: 4000,
        variant: "chart",
        yUnit: "m",
        series: [
          {
            id: "s",
            key: "vessel.flight.altitudeAsl",
            label: "Altitude",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [
        { name: "default-12x9", w: 12, h: 9, config },
        { name: "landscape-18x5", w: 18, h: 5, config },
        { name: "mobile-9x8", w: 9, h: 8, config },
        { name: "portrait-5x18", w: 5, h: 18, config },
      ];
    })(),
  },
  {
    // See graph/warp-dock-1x.
    widgetId: "graph",
    label: "graph/warp-conic-fast",
    fixturesPath: "Graph/__render_warp_conic_fast__",
    outPath: "renders/warp-breaks/warp-conic-fast",
    modes: (() => {
      const config = {
        windowSec: 200000,
        variant: "chart",
        yUnit: "m",
        series: [
          {
            id: "s",
            key: "vessel.flight.altitudeAsl",
            label: "Altitude",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [
        { name: "default-12x9", w: 12, h: 9, config },
        { name: "landscape-18x5", w: 18, h: 5, config },
        { name: "mobile-9x8", w: 9, h: 8, config },
        { name: "portrait-5x18", w: 5, h: 18, config },
      ];
    })(),
  },
  {
    // See graph/warp-dock-1x.
    widgetId: "graph",
    label: "graph/warp-charge-1x",
    fixturesPath: "Graph/__render_warp_charge_1x__",
    outPath: "renders/warp-breaks/warp-charge-1x",
    modes: (() => {
      const config = {
        windowSec: 600,
        variant: "chart",
        series: [
          {
            id: "s",
            key: "vessel.resources.resources.ElectricCharge.current",
            label: "Electric charge",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [
        { name: "default-12x9", w: 12, h: 9, config },
        { name: "landscape-18x5", w: 18, h: 5, config },
        { name: "mobile-9x8", w: 9, h: 8, config },
        { name: "portrait-5x18", w: 5, h: 18, config },
      ];
    })(),
  },
  {
    // See graph/warp-dock-1x.
    widgetId: "graph",
    label: "graph/warp-charge-fast",
    fixturesPath: "Graph/__render_warp_charge_fast__",
    outPath: "renders/warp-breaks/warp-charge-fast",
    modes: (() => {
      const config = {
        windowSec: 200000,
        variant: "chart",
        series: [
          {
            id: "s",
            key: "vessel.resources.resources.ElectricCharge.current",
            label: "Electric charge",
            type: "line",
            axis: "primary",
          },
        ],
      };
      return [
        { name: "default-12x9", w: 12, h: 9, config },
        { name: "landscape-18x5", w: 18, h: 5, config },
        { name: "mobile-9x8", w: 9, h: 8, config },
        { name: "portrait-5x18", w: 5, h: 18, config },
      ];
    })(),
  },
  {
    widgetId: "orbital-ascent",
    fixturesPath: "OrbitalAscent/__fixtures__",
    outPath: "renders/orbital-ascent-widget",
    modes: [
      // minSize 5×4: phase-space plot at its tightest.
      { name: "min-5x4", w: 5, h: 4 },
      // defaultSize 10×8: the common operator view.
      { name: "default-10x8", w: 10, h: 8 },
      // tall: more vertical room for the velocity axis.
      { name: "tall-8x12", w: 8, h: 12 },
      // wide-short: stresses the chart's bottom-vs-side reflow.
      { name: "wide-16x6", w: 16, h: 6 },
    ],
  },
  {
    widgetId: "maneuver-planner",
    fixturesPath: "ManeuverPlanner/__fixtures__",
    outPath: "renders/maneuver-planner-widget",
    // Scoped to the INSTANT rows, and deliberately NOT the conformance rows, which do clip at 6x9 now that four sections stack above them.
    //
    // The two differ in how cropping harms them, and that is the whole
    // criterion. Three instants share one axis, so losing the third changes what
    // the other two MEAN: a reader sees a two-instant burn and is not told
    // otherwise. A conformance row is self-contained ("180 of 300, 60%"), so
    // below the fold it is hidden and scrollable, not distorted.
    //
    // Recording the temptation because it was real: widening the selector and
    // then exempting 6x9 would have made the check pass and would have quietly
    // given up the one mode the instants are still checked at.
    //
    // A burn's three instants are a COMPARISON: "burn in 4min" is true of
    // whichever of them it came from and wrong about the other two, so a row
    // rendered below the panel edge is missing from the thing the section
    // exists to show, and every DOM assertion still passes on it. jsdom
    // computes no boxes, so this cannot live in the unit suite; it is only
    // answerable after a real browser has laid the widget out.
    mustBeVisible: {
      selector: "[data-burn-instant-row]",
      // TWO earned exemptions, and the interesting one is what is NOT here.
      // The 18x5 letterbox and the 9x8 mobile tile genuinely cannot hold three
      // rows and scroll, which is the accepted degradation: a row one scroll
      // down is legible, a row silently cropped is not. The 6x9 MINIMUM does
      // hold all three, so it stays checked. Copying the vessel-tracker list
      // wholesale would have exempted it too and quietly excused a mode that
      // passes, hiding the next regression there.
      //
      // Established per-mode by removing every exemption and reading what
      // actually failed, and the check itself was watched FAILING at a
      // deliberately-tiny 6x3 tile first, because a check never seen to fail is
      // not evidence of anything.
      //
      // min-6x9 was NOT exempt and did hold all three rows. The Plan/Conformance
      // tab strip is a fixed ~40px above the content and that was the whole
      // margin, so the cutoff row now sits below the fold. It stays reachable
      // (Panel's body is the scroller, so this is below-the-fold rather than
      // clipped-and-unreachable), which is the same accepted degradation as the
      // two sizes above, and the gate is what reported it rather than a reading
      // of the render.
      mayScroll: ["landscape-18x9", "mobile-9x9", "min-7x9"],
    },
    modes: [
      // The three shapes the panel lays its sections out for: one column, a grid, and a row of columns.
      { name: "shape-tall-7x20", w: 7, h: 20 },
      { name: "shape-square-12x12", w: 12, h: 12 },
      { name: "shape-wide-24x9", w: 24, h: 9 },
      { name: "tiny-3x3", w: 3, h: 3 },
      // minSize: the kit's tiny form, the next burn against the budget.
      { name: "tiny-3x4", w: 3, h: 4 },
      // The body's own floor: node editor at its tightest.
      { name: "min-7x9", w: 7, h: 9 },
      // defaultSize 14×22: the common operator view, with the plan and the flight plan side by side and nothing below the fold.
      { name: "default-14x22", w: 14, h: 22 },
      // wide landscape.
      { name: "wide-14x12", w: 14, h: 12 },
      /*
       * The target presets, which open on `circularize-apo` and so are never
       * reached by any mode above. Their description line is the only place
       * `vessel.target.orbit` reaches a screen, and without a fixture carrying
       * one they all render "No target selected in-game." instead.
       */
      {
        name: "rendezvous-10x18",
        w: 10,
        h: 18,
        config: { defaultPreset: "hohmann-rendezvous-target" },
        forFixtures: ["kerbin-rendezvous-target"],
      },
      // The custom burn's three components, which open on a preset that takes none.
      {
        name: "custom-burn-10x18",
        w: 10,
        h: 18,
        config: { defaultPreset: "custom-apo" },
        forFixtures: ["kerbin-rendezvous-target"],
      },
      {
        name: "custom-burn-7x18",
        w: 7,
        h: 18,
        config: { defaultPreset: "custom-apo" },
        forFixtures: ["kerbin-rendezvous-target"],
      },
      // The mobile tile and aspect extremes at this widget's minSize, where the shared 9x8, 5x18 and 18x5 fall below it.
      { name: "mobile-9x9", w: 9, h: 9 },
      { name: "portrait-7x18", w: 7, h: 18 },
      { name: "landscape-18x9", w: 18, h: 9 },
    ],
  },
  {
    widgetId: "science-data",
    fixturesPath: "ScienceData/__fixtures__",
    outPath: "renders/science-data-widget",
    modes: [
      // minSize 6×4: Aboard tab, tight.
      {
        name: "min-6x4",
        w: 6,
        h: 4,
        forFixtures: ["kerbin-flight-partial-science"],
      },
      {
        name: "compact-6x7",
        w: 6,
        h: 7,
        forFixtures: ["kerbin-flight-partial-science"],
      },
      // The narrow extreme at this widget's minSize, where the shared 5x18 falls below it.
      { name: "portrait-6x18", w: 6, h: 18 },
      // defaultSize 8×10: the common operator view, Aboard tab (default-active).
      {
        name: "aboard-8x10",
        w: 8,
        h: 10,
        forFixtures: ["kerbin-flight-partial-science"],
      },
      {
        name: "aboard-wide-12x10",
        w: 12,
        h: 10,
        forFixtures: ["kerbin-flight-partial-science"],
      },
      /*
       * Archive tab: clicks the second tablist entry, scoped to the
       * cross-mission fixture so the body -> experiment grouping (and the
       * divergence from the Aboard tab's single-vessel breakdown) is visible.
       */
      {
        name: "archive-8x10",
        w: 8,
        h: 10,
        clicks: [{ selector: '[role="tablist"] [role="tab"]:nth-of-type(2)' }],
        forFixtures: ["career-archive-multi-body"],
      },
      {
        name: "archive-wide-12x14",
        w: 12,
        h: 14,
        clicks: [{ selector: '[role="tablist"] [role="tab"]:nth-of-type(2)' }],
        forFixtures: ["career-archive-multi-body"],
      },
    ],
  },
  {
    // BLACKOUT showcase: the three states a topic's currency can be in
    // across a loss of signal, on the one widget in the tree that renders a
    // `StreamStatusBadge` (its header aside, off
    // `science.experimentBreakdown`). Link up, then the last sample that got
    // out before the outage, then the recorded replay.
    //
    // The career science figure shares that aside and is space-centre-
    // sourced, so it stays live through all three: the RECORDED pill sits
    // beside a value that genuinely IS current, which is the only way to see
    // that `recorded` is info and not a degradation.
    widgetId: "science-data",
    label: "science-data/blackout",
    fixturesPath: "ScienceData/__render_blackout__",
    outPath: "renders/blackout/status-badge",
    // Wider than the base set's 8x10 so the aside has room for the badge and the science figure side by side, which is the whole comparison.
    modes: [
      { name: "aboard-10x10", w: 10, h: 10 },
      { name: "portrait-6x18", w: 6, h: 18 },
    ],
  },
  {
    // Target Picker. Fixtures are SYNTHETIC (no live capture). Reads only the
    // `"data"` source (tar.* / b.* / o.* keys).
    // The widget is a single scrolling view, not a tablist: the Suggested +
    // categorised sections (Bodies / Vessels / Parts / Other) plus the
    // current-target summary all render AT ONCE, so every list appears in a
    // static render with no reveal-clicks needed.
    widgetId: "target-picker",
    fixturesPath: "TargetPicker/__fixtures__",
    outPath: "renders/target-picker-widget",
    modes: [
      // The tiny size: the current target's name over its range, no title.
      { name: "tiny-3x3", w: 3, h: 3 },
      // Below the picker threshold (rows<6 || cols<4): the same tiny form on a tile one row taller.
      { name: "compact-3x4", w: 3, h: 4 },
      // defaultSize 6×11: the full sectioned picker (Suggested + Bodies + Vessels + Parts + Other) with the current-target summary when set.
      { name: "default-6x11", w: 6, h: 11 },
      // wide: the sections have horizontal room.
      { name: "wide-9x12", w: 9, h: 12 },
    ],
  },
  {
    // Transfer Window: client-derived interplanetary planner. Fixtures emit an
    // RSS Sun/Earth/Mars/Venus system + a LEO vessel + Mars targeted. Two states:
    // GO (phase on the Hohmann ideal) and HOLD (phase far off). The two modes
    // exercise the responsive reflow: default (stacked: dial + list, chart
    // below) and wide (side-by-side: list left, chart flowing right), and the
    // auto-appended portrait/landscape modes catch the aspect extremes.
    widgetId: "transfer-window",
    fixturesPath: "TransferWindow/__fixtures__",
    outPath: "renders/transfer-window",
    modes: [
      { name: "default-12x20", w: 12, h: 20 },
      { name: "wide-18x18", w: 18, h: 18 },
      // minSize 6x10, and the reach list is a TABLE: five columns at the
      // tightest placement the widget allows is where a table either wraps
      // legibly or overflows its panel. Rendered for the reach fixtures only,
      // since the older two carry no budget and so no verdict column to squeeze.
      {
        name: "min-6x10",
        w: 6,
        h: 10,
        forFixtures: ["earth-mars-reach-band", "earth-mars-no-budget"],
      },
      // The mobile tile and aspect extremes at this widget's minSize, where the shared 9x8, 5x18 and 18x5 fall below it.
      { name: "mobile-9x10", w: 9, h: 10 },
      { name: "portrait-6x18", w: 6, h: 18 },
      { name: "landscape-18x10", w: 18, h: 10 },
    ],
  },
  {
    // VesselSchematic: part diagram + the spec §13.4 self-contribution flagship
    // (`vessel-schematic.part-meters` / `vessel-schematic.part-meta`). A dedicated
    // `probe/` subfolder under the widget's own `__fixtures__/`, separate
    // from the SSR-only legacy `{ "v.topology": ... }` fixtures the
    // `render-vessel-schematic` script + snapshot tests use: those carry no
    // `_stream` block, so the probe would render them as a permanent
    // "Waiting for vessel topology" placeholder. These two are authored
    // straight in the modern `vessel.parts` wire shape instead.
    widgetId: "vessel-schematic",
    fixturesPath: "VesselSchematic/__fixtures__/probe",
    /*
     * The folder name says "colour" because the fills these renders show come
     * from the resource-colour system, so a reader comparing them against an
     * older render set knows which palette they are looking at.
     */
    outPath: "renders/kerbalism-vessel-schematic-colour",
    modes: [
      // Registered default.
      { name: "default-8x10", w: 8, h: 10 },
      // The widget's minSize, where the stage column has to give way to the diagram.
      {
        name: "min-5x5",
        w: 5,
        h: 5,
        forFixtures: [
          "staged-rocket",
          "engine-burning",
          "engine-burned-out",
          "chutes-packed",
          "chutes-deployed",
          "craft-destroyed",
        ],
      },
      // Wide enough for the stage column beside a diagram that keeps its rotate controls.
      {
        name: "wide-12x10",
        w: 12,
        h: 10,
        forFixtures: ["staged-rocket", "engine-burning", "craft-destroyed"],
      },
      // Wider/taller: the colour-spread fixture stacks four parts with several meters each, the default size crops it.
      {
        name: "colour-spread-10x16",
        w: 10,
        h: 16,
        forFixtures: ["many-resource-colours"],
      },
      /*
       * Water-family review shot: Water, WasteWater, Waste, CarbonDioxide,
       * and Oxygen (for contrast) across two parts, three meters on the
       * taller one, so all five bars read uncropped at once.
       */
      {
        name: "water-family-10x14",
        w: 10,
        h: 14,
        forFixtures: ["water-family"],
      },
      /*
       * The hover readout, which is where a part's own meters are drawn. Every
       * mode above renders the diagram with no pointer on it, so the bars this
       * widget's contribution slot exists to place, and the figures beside
       * them, had never appeared in a render at all.
       */
      {
        name: "hovered-tank-18x14",
        w: 18,
        h: 14,
        hovers: [{ selector: 'g[aria-label^="FL-T400 Fuel Tank"]' }],
        forFixtures: ["fuel-tank-bars-only", "fuel-tank-bars-only-link-lost"],
      },
    ],
  },
  {
    // VesselCatalog: fleet-wide roster TABLE (one row per known vessel),
    // reading the real `trackingStation.catalog`/`trackingStation.bodies` Topics (stream
    // fixtures). Mixed-fleet exercises direct/relay/no-link/unknown comms
    // plus known/unknown crew; all-linked is the quiet-day baseline; empty
    // exercises the confirmed-zero-vessels state. There is no per-vessel
    // reliability/health signal here: TrackingStation owns the spatial view.
    widgetId: "vessel-catalog",
    fixturesPath: "VesselCatalog/__fixtures__",
    outPath: "renders/vessel-catalog-widget",
    modes: [
      { name: "tiny-3x3", w: 3, h: 3 },
      // Registered default: full table incl. Body column + the
      // vessel-catalog.updates augment slot (empty until an uplink binds).
      { name: "default-8x10", w: 8, h: 10 },
      // Wide: generous room for long vessel names + the coverage footer.
      { name: "wide-11x10", w: 11, h: 10 },
      // Compact: sheds the Body column + per-vessel update lines.
      { name: "compact-5x7", w: 5, h: 7 },
      // Minimum size: tightest plausible placement.
      { name: "tiny-4x4", w: 4, h: 4 },
    ],
  },
];

/**
 * Mobile portrait approximation in grid units. 9w × 8h converts to
 * roughly 349 × 244 px via the harness's COL_WIDTH=21 / ROW_HEIGHT=13
 * / GRID_MARGIN=20 constants: close to a typical phone width (375 px
 * minus chrome) and an aspect ratio that matches the
 * `mobileHeight: 240`-shaped widgets the MobileDashboard renders.
 *
 * Appended automatically to every widget's `modes` array. New widgets get mobile DOM-snapshot +
 * PNG coverage without remembering to add an entry. Widgets with
 * mobile-specific layout quirks can opt out by declaring their own
 * `mobile-*` mode in widgets: the helper skips appending when any
 * existing mode name starts with `mobile-`.
 *
 * Reported as needed in the 2026-05-18 self-test: the CameraFeed
 * `mobileHeight: 240` regression (gone unnoticed because no test
 * exercised mobile sizing) prompted this scaffolding addition.
 */
/**
 * Auto-appended modes every widget gets unless it already defines a mode with
 * the same name-prefix. Beyond `mobile-`, two ASPECT-EXTREME modes force the
 * portrait-vs-landscape reflow decisions that ordinary near-square modes never
 * exercise: a widget that docks a detail panel, legend, or secondary readout
 * has to flow it to the *bottom* in tall-narrow and to the *side* in
 * wide-short, and these catch when it doesn't.
 *
 * - `portrait-5x18` : tall + narrow (aspect ≈ 0.28): single-column, panel below
 * - `landscape-18x5`: wide + short (aspect ≈ 3.6): row layout, panel beside
 *
 * A widget with genuine aspect-specific layout can opt a given auto-mode out by
 * declaring its own mode with that name-prefix (`mobile-`/`portrait-`/`landscape-`).
 */
const AUTO_MODES: readonly SizeMode[] = [
  { name: "mobile-9x8", w: 9, h: 8 },
  { name: "portrait-5x18", w: 5, h: 18 },
  { name: "landscape-18x5", w: 18, h: 5 },
];

function autoModePrefix(name: string): string {
  return name.split("-")[0];
}

function withAutoModes(config: WidgetRenderConfig): WidgetRenderConfig {
  const existingPrefixes = new Set(
    config.modes.map((m) => autoModePrefix(m.name)),
  );
  const toAppend = AUTO_MODES.filter(
    (m) => !existingPrefixes.has(autoModePrefix(m.name)),
  );
  if (toAppend.length === 0) return config;
  return { ...config, modes: [...config.modes, ...toAppend] };
}

export function listWidgets(): readonly WidgetRenderConfig[] {
  return WIDGETS.map(withAutoModes);
}

export function getWidget(id: string): WidgetRenderConfig | undefined {
  const found = WIDGETS.find((w) => (w.label ?? w.widgetId) === id);
  return found ? withAutoModes(found) : undefined;
}

/**
 * Screen-level render entries, the screen analog of widgets. Each renders a
 * full-viewport view at several device breakpoints and visual states through
 * the shared `renderScreens` harness path (page-viewport resize + coarse
 * pointer emulation, so the screen's own `@media` rules engage). Driven from
 * the same `render-widget` CLI via `--screen <id>` / `--screens`.
 *
 * Why screens live here and not in `@ksp-gonogo/app`: the harness tooling
 * (playwright / esbuild / tsx) and the probe entries all live in
 * `@ksp-gonogo/components`, and app→components is the existing dependency edge,
 * a screen driver in app would have no harness to call. The screen view
 * (`StationConnectView`) is a pure presentational component exported from
 * `@ksp-gonogo/ui` and imported by app's StationScreen, so there is
 * a single source of the markup the harness verifies.
 */
const SCREENS: ScreenRenderConfig[] = [
  {
    isScreen: true,
    screenId: "station-connect",
    outPath: "renders/station-connect-screen",
    /*
     * 375×667 (iPhone SE / 8 class), 480×812 (the inclusive boundary of the
     * max-width:480px rule on a tallish phone), 810×1080 (an iPad-class TOUCH
     * device above the 480 breakpoint: proves the coarse-pointer rules don't
     * break the still-horizontal Row), 768×1024 (the non-touch desktop
     * control proving the wide layout still reads).
     */
    breakpoints: [
      { name: "iphone-375x667", width: 375, height: 667 },
      { name: "phone-480x812", width: 480, height: 812 },
      // Coarse pointer + wide: max-width:480 is OFF (Row stays horizontal) but
      // pointer:coarse is ON. Guards against a full-width button overflowing
      // the row beside the input: the case the 768 non-touch control misses.
      { name: "tablet-touch-810x1080", width: 810, height: 1080, touch: true },
      // Above the 480px breakpoint and explicitly non-touch: the desktop
      // control. If the wide layout regresses this is where it shows.
      { name: "tablet-768x1024", width: 768, height: 1024, touch: false },
    ],
    states: [
      // Fresh station, nothing typed: idle.
      {
        name: "idle",
        props: {
          hostInput: "",
          connStatus: "idle",
          hostNotFound: false,
          everConnected: false,
        },
      },
      // Code typed, connecting: button shows "Connecting..." + disabled.
      {
        name: "connecting",
        props: {
          hostInput: "AB3K",
          connStatus: "connecting",
          hostNotFound: false,
          everConnected: false,
        },
      },
      // Wrong / dead code, never connected: the hard nogo error.
      {
        name: "not-found",
        props: {
          hostInput: "ZZ9Q",
          connStatus: "disconnected",
          hostNotFound: true,
          everConnected: false,
        },
      },
      // Previously connected, host mid-reclaim: the softer reconnect notice.
      {
        name: "reconnecting",
        props: {
          hostInput: "AB3K",
          connStatus: "reconnecting",
          hostNotFound: true,
          everConnected: true,
        },
      },
    ],
  },
];

export function listScreens(): readonly ScreenRenderConfig[] {
  return SCREENS;
}

export function getScreen(id: string): ScreenRenderConfig | undefined {
  return SCREENS.find((s) => s.screenId === id);
}
