// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { siteWorthPlotting } from "../src/LandingStatus/siteGate";
import { listAppWidgets } from "./appWidgets";
import { sceneFixtures, type WidgetRenderConfig } from "./widgetRenderHarness";
import { listWidgets } from "./widgets";

const SRC = resolve(__dirname, "../src");

/**
 * Drawn files that hold data but feed the widget none of it, by path under
 * `src`. A file leaves this list when it is given a stream or moved out of the
 * drawn folder, and none joins it.
 */
const KNOWN_UNFED: readonly string[] = [
  "KeplerPeriod/__fixtures__/no-body-data.json",
  "TrackingStation/__fixtures__/orbitGeometry-golden.json",
];

/**
 * Drawn Landing Status scenes whose landing group states no site, by path
 * under `src`. The game always sends a site with a landing, so a scene without
 * one is drawn with its site panels empty. None joins this list.
 */
const KNOWN_WITHOUT_SITE: readonly string[] = [
  "LandingStatus/__render_atmospheric__/at-terminal.json",
  "LandingStatus/__render_atmospheric__/chute-armed.json",
  "LandingStatus/__render_atmospheric__/chute-semi-deployed.json",
  "LandingStatus/__render_atmospheric__/decelerating.json",
];

/** What a fixture's stream block sends, empty when it sends nothing. */
function emitsOf(block: unknown): readonly unknown[] {
  if (typeof block !== "object" || block === null) return [];
  return "emits" in block && Array.isArray(block.emits) ? block.emits : [];
}

/**
 * Whether a drawn file holds data that reaches no widget. The harness feeds a
 * widget from `_stream` or `_series` alone, so any other content is drawn as
 * an empty widget. A file with nothing but its `_meta` is a scene of the empty
 * state and says so by holding nothing else.
 */
function isUnfed(data: Readonly<Record<string, unknown>>): boolean {
  if (emitsOf(data._stream).length > 0 || data._series !== undefined)
    return false;
  return Object.keys(data).some((key) => key !== "_meta");
}

/** The last value a scene sends on `channel`, or null where it sends none. */
function lastSent(
  data: Readonly<Record<string, unknown>>,
  channel: string,
): object | null {
  let last: object | null = null;
  for (const emit of emitsOf(data._stream)) {
    if (typeof emit !== "object" || emit === null) continue;
    if (!("channel" in emit && "value" in emit)) continue;
    if (emit.channel !== channel) continue;
    last = typeof emit.value === "object" ? emit.value : null;
  }
  return last;
}

/**
 * Whether a scene sends a landing group with no site in it, where the widget
 * would draw one. High in an atmosphere it draws the way down through the air
 * and no site, so a scene there needs none.
 */
function landsWithoutSite(data: Readonly<Record<string, unknown>>): boolean {
  const landing = lastSent(data, "vessel.landing");
  if (landing === null) return false;
  if ("siteHeights" in landing && "groundTrackElevations" in landing)
    return false;
  const inAir =
    "outcome" in landing &&
    typeof landing.outcome === "string" &&
    landing.outcome.startsWith("atmospher");
  const flight = lastSent(data, "vessel.flight");
  const height =
    flight !== null &&
    "altitudeTerrain" in flight &&
    typeof flight.altitudeTerrain === "number"
      ? flight.altitudeTerrain
      : 0;
  return siteWorthPlotting(inAir, height);
}

/** Every drawn file of `configs` that `faulty` picks out, by path under `src`. */
async function filesWhere(
  faulty: (data: Readonly<Record<string, unknown>>) => boolean,
  configs: readonly WidgetRenderConfig[],
): Promise<string[]> {
  const found = new Set<string>();
  for (const config of configs) {
    // The authored files, not the stress scenes derived from them.
    for (const scene of await sceneFixtures({ ...config, stress: undefined })) {
      if (faulty(scene.data)) found.add(relative(SRC, scene.file));
    }
  }
  return [...found].sort();
}

describe("the scenes the render harness draws", () => {
  const planted: string[] = [];
  afterAll(async () => {
    for (const dir of planted) await rm(dir, { recursive: true, force: true });
  });

  it("feed the widget the data they hold", async () => {
    const configs = [...listWidgets(), ...(await listAppWidgets())];
    expect(configs.length).toBeGreaterThan(40);
    expect(
      await filesWhere(isUnfed, configs),
      "A file in a drawn __fixtures__ folder has no _stream, so its widget is pictured empty. Give it a _stream, or move test data into a subfolder, which is not drawn.",
    ).toEqual([...KNOWN_UNFED]);
  });

  it("state the site of every landing they show", async () => {
    const landing = listWidgets().filter(
      (c) => c.widgetId === "landing-status",
    );
    expect(
      await filesWhere(landsWithoutSite, landing),
      "A Landing Status scene has a landing with no site, so its site panels are pictured empty. Give it the ground and site channels through scripts/gen-landing-status-fixtures.ts.",
    ).toEqual([...KNOWN_WITHOUT_SITE]);
  });

  it("catches a landing with no site and passes one with it", () => {
    const scene = (value: unknown) => ({
      _stream: { emits: [{ channel: "vessel.landing", value }] },
    });
    expect(landsWithoutSite(scene({ sampleSource: null }))).toBe(true);
    expect(
      landsWithoutSite(scene({ siteHeights: [], groundTrackElevations: [] })),
    ).toBe(false);
    expect(landsWithoutSite(scene(null))).toBe(false);
  });

  it.each([
    [
      "needs no site high in an atmosphere",
      "atmosphere-modelled",
      16_581,
      false,
    ],
    ["needs one low in an atmosphere", "atmosphere-modelled", 9_000, true],
    ["needs one at any height with no air", "terrain-assessed", 16_581, true],
  ])("%s", (_what, outcome, altitudeTerrain, faulty) => {
    const emits = [
      { channel: "vessel.flight", value: { altitudeTerrain } },
      { channel: "vessel.landing", value: { outcome } },
    ];
    expect(landsWithoutSite({ _stream: { emits } })).toBe(faulty);
  });

  it("catches a file of raw test data and passes a fed or deliberately empty one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scene-fixtures-"));
    planted.push(dir);
    const files = {
      "raw.json": { vacuum: { ut: 1 }, splashedUt: 2 },
      "no-emits.json": { _stream: { pinnedUt: 1, emits: [] } },
      "fed.json": {
        _stream: { emits: [{ channel: "vessel.flight", value: {} }] },
      },
      "series.json": { _series: {} },
      "empty-state.json": { _meta: { shows: "Nothing yet." } },
    };
    for (const [name, data] of Object.entries(files)) {
      await writeFile(join(dir, name), JSON.stringify(data));
    }
    const config = { ...listWidgets()[0], fixturesPath: dir };
    expect(
      (await filesWhere(isUnfed, [config])).map((f) => basename(f)),
    ).toEqual(["no-emits.json", "raw.json"]);
  });
});
