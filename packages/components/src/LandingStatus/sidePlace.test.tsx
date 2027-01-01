import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  useContributions,
} from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mergePlots } from "../Plots/mergePlots";
import {
  type RigFixture,
  rigFixture,
  startRigReplay,
  wireFixture,
} from "../test/replayRig";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

/** The side view and the cross-section share one place on the board: whichever of them fills it, and whatever its frame holds, the place is twice as wide as tall from the first reading to the last. */

interface Moment {
  /** The plot in the place. */
  title: string;
  /** The shape it is drawn at. */
  shape: string;
  /** How many times as wide as tall its picture is, with any stretch of the height that it states taken out. */
  picture: number;
  /** Whether any of its width is hatched, as ground that was not sampled. */
  hatched: boolean;
}

const SUBJECT = "landing-cross-section";
const STRETCH = /^height ×(\d+\.\d)$/;

async function play(fixture: RigFixture): Promise<Moment[]> {
  const replay = startRigReplay(fixture);
  let plot: ReturnType<typeof useSidePlot>;
  const Watch = () => {
    plot = useSidePlot();
    return null;
  };
  const { container, unmount } = render(
    <replay.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "rig" }}>
        <WidgetContributions Widget={LandingStatusComponent}>
          <Watch />
          <LandingStatusComponent id="rig" w={14} h={24} />
        </WidgetContributions>
      </DashboardItemContext.Provider>
    </replay.Provider>,
  );
  const moments: Moment[] = [];
  for (let second = 0; second <= Math.ceil(replay.duration); second++) {
    for (const b of PerfBudget.getAll()) b.reset();
    await act(async () => {
      replay.advanceTo(second);
      await new Promise((r) => setTimeout(r, 60));
    });
    const heading = [
      ...container.querySelectorAll("[data-plot-heading] [data-tooltip]"),
    ].find((el) => el.getAttribute("data-tooltip") === plot?.title);
    const drawn = heading
      ?.closest("[data-plot-cell]")
      ?.querySelector<HTMLElement>("[data-plot-square]");
    if (!plot?.frame || !drawn) continue;
    const [x0, x1] = plot.frame.xDomain;
    const [y0, y1] = plot.frame.yDomain;
    const stretch = plot.layers.flatMap((l) =>
      l.kind === "caption" ? [Number(STRETCH.exec(l.text)?.[1] ?? 1)] : [],
    );
    moments.push({
      title: plot.title,
      shape: drawn.style.aspectRatio,
      picture:
        (Number(x1) - Number(x0)) /
        (Number(y1) - Number(y0)) /
        Math.max(1, ...stretch),
      hatched: plot.layers.some((l) => l.kind === "region" && l.hatched),
    });
  }
  unmount();
  return moments;
}

function useSidePlot() {
  return mergePlots(useContributions("plots")).find(
    (p) => p.subject === SUBJECT,
  );
}

const raised = (heights: unknown, by: number): unknown =>
  Array.isArray(heights)
    ? heights.map((h) => (typeof h === "number" ? h + by : h))
    : typeof heights === "number"
      ? heights + by
      : heights;

/** A recorded fall to the sea with the sea floor raised into land for the first half of it, so the site passes from land to sea on the way down. */
function overTheCoast(fixture: RigFixture): RigFixture {
  const half = fixture.frames.length / 2;
  return {
    ...fixture,
    frames: fixture.frames.map((raw, i) => {
      const frame = JSON.parse(raw);
      if (i > half || frame.topic !== "vessel.landing" || !frame.payload) {
        return raw;
      }
      const payload = { ...frame.payload };
      for (const key of [
        "siteHeights",
        "viewHeights",
        "groundTrackElevations",
        "predictedTerrainElevation",
      ]) {
        payload[key] = raised(payload[key], 900);
      }
      return JSON.stringify({ ...frame, payload });
    }),
  };
}

const FALLS: [string, () => RigFixture, string[]][] = [
  [
    "a fast descent to the sea",
    () => wireFixture("landing-sea-descent"),
    ["Cross-section"],
  ],
  [
    "a fall to the sea under parachutes",
    () => wireFixture("landing-sea-chute"),
    ["Cross-section"],
  ],
  [
    "a parachute opening over the sea",
    () => wireFixture("landing-canopy-open"),
    ["Cross-section", "Side view"],
  ],
  [
    "a fall to the ground that ends in a crash",
    () => rigFixture("landing-crashfall"),
    ["Side view"],
  ],
  [
    "a fall that crosses a coast",
    () => overTheCoast(wireFixture("landing-canopy-open")),
    ["Side view", "Cross-section"],
  ],
];

describe("the place of the side view and the cross-section", () => {
  let restore: () => void;
  beforeAll(() => {
    restore = installSizedResizeObserver({ w: 720, h: 640 });
    registerStockBodies();
  });
  afterAll(() => restore());

  it.each(FALLS)(
    "is twice as wide as tall from first to last in %s",
    async (_, recording, drawn) => {
      const moments = await play(recording());
      const kinds = new Set(moments.map((m) => m.title.split(",")[0]));
      expect([...kinds].sort()).toEqual([...drawn].sort());
      expect(new Set(moments.map((m) => m.shape))).toEqual(new Set(["2 / 1"]));
      for (const { picture, title, hatched } of moments) {
        expect(hatched, title).toBe(false);
        // The stretch is stated to one decimal place.
        expect(picture, title).toBeGreaterThan(1.9);
        expect(picture, title).toBeLessThan(2.11);
      }
    },
    240_000,
  );
});
