/**
 * Render configs for the widgets registered by this package, in the same shape
 * as the components package's `scripts/widgets.ts`. The components package's
 * visual gate reads them through `listAppWidgets`, so an app widget is diffed
 * like any other.
 */

/** Grid-size variant to render a widget at. Mirrors the components package's `SizeMode`. */
interface SizeMode {
  /** Slug used in the output filename. */
  name: string;
  w: number;
  h: number;
}

/** Mirrors the fields of the components package's `WidgetRenderConfig` this package sets. */
interface WidgetRenderConfig {
  /** Registered widget id. */
  widgetId: string;
  /** Fixtures directory path relative to this package's `src/`. */
  fixturesPath: string;
  /** Output directory path under `renders/`. */
  outPath: string;
  /** Grid-size variants to render every fixture at. */
  modes: SizeMode[];
  /** Lines of text beside a control the gate already reports for this widget, each as `"text" beside "control"`. */
  knownDeadTextTargets?: readonly string[];
}

const WIDGETS: WidgetRenderConfig[] = [
  {
    widgetId: "commcast",
    fixturesPath: "commcast/__fixtures__",
    outPath: "renders/commcast-widget",
    knownDeadTextTargets: [
      '"Station" beside "Kennedy"',
      '"New message" beside "Inbox"',
      '"Y2 D130 02:55:40" beside "Received by everyone"',
      '"❯" beside "Message"',
    ],
    modes: [
      { name: "default-11x9", w: 11, h: 9 },
      { name: "min-8x9", w: 8, h: 9 },
    ],
  },
];

export function listWidgets(): readonly WidgetRenderConfig[] {
  return WIDGETS;
}
