import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  useTelemetry,
} from "@ksp-gonogo/core";
import {
  clearReckoners,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bodiesAt,
  DOWN_AT,
  HEARD_AT,
  LOSS_RUN,
  type LossEmit,
  linkAt,
  readingAt,
} from "../../scripts/landingLossModel";
import {
  AIR_DOWN_AT,
  AIR_HEARD_AT,
  AIR_RUN,
  airReadingAt,
} from "../../scripts/unheardTouchdownModel";
import { registerLegacyReckoners } from "../test/legacyReckoners";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

settlePathRequest();

/** Reads the link, as the dashboard's header does, so the store hears that it is down. */
function LinkReader() {
  useTelemetry("comms.link");
  return null;
}

describe("LandingStatus headline once the predicted touchdown has passed unheard", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
    clearReckoners();
    registerCoreReckoners();
  });

  afterEach(() => {
    restoreResizeObserver();
    setLiveRun(undefined);
    clearReckoners();
    registerLegacyReckoners();
  });

  /** Does `change` and waits for the animation frame that draws it. */
  const drawn = (change: () => void) =>
    act(async () => {
      change();
      await new Promise((done) => requestAnimationFrame(done));
    });

  const send = (emits: readonly LossEmit[]) =>
    drawn(() => {
      for (const e of emits) stream.emit(e.channel, e.value, e.meta);
    });

  async function showAt(ut: number) {
    await drawn(() => stream.scrubTo(ut));
    await flushResizeObservers();
  }

  async function mount(heardAt: number, reading: readonly LossEmit[]) {
    stream = setupStreamFixture({ pinnedUt: heardAt, suspendFrames: true });
    render(
      <stream.Provider>
        <LinkReader />
        <DashboardItemContext.Provider value={{ instanceId: "unheard" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="unheard" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    await send([linkAt(heardAt, true), ...reading]);
    await showAt(heardAt);
  }

  /** What the row that gives the time of the touchdown says, label and figure. */
  const impactRow = () =>
    [
      ...screen.queryAllByText("Impact in"),
      ...screen.queryAllByText("Impact expected"),
    ].map(
      (label) =>
        `${label.textContent} ${label.nextElementSibling?.textContent}`,
    );

  /** The headline's own block, which is the first the widget announces. */
  const headline = () => screen.getAllByRole("status")[0]?.textContent;

  it.each([
    { craft: "with no engine", options: {} },
    { craft: "with an engine", options: { thrust: 200 } },
  ])("says how long ago it was in the air for a craft $craft", async ({
    options,
  }) => {
    setLiveRun(AIR_RUN);
    await mount(AIR_HEARD_AT, airReadingAt(AIR_HEARD_AT, options));
    await send([linkAt(AIR_HEARD_AT + 2, false)]);
    await showAt(AIR_DOWN_AT - 10);
    expect(headline()).toMatch(/^10s\s*IMPACT ETA/);

    await showAt(AIR_DOWN_AT + 1);
    expect(headline()).toMatch(/^now\s*IMPACT EXPECTED/);
    await showAt(AIR_DOWN_AT + 294);
    expect(headline()).toMatch(/^4min 54s ago\s*IMPACT EXPECTED/);
    await showAt(AIR_DOWN_AT + 7_200);
    expect(headline()).toMatch(/^2h.* ago\s*IMPACT EXPECTED/);
    expect(headline()).not.toMatch(/LANDED/);
  });

  it.each([
    {
      where: "through air",
      run: AIR_RUN,
      heardAt: AIR_HEARD_AT,
      downAt: AIR_DOWN_AT,
      reading: airReadingAt(AIR_HEARD_AT),
    },
    {
      where: "where there is no air",
      run: LOSS_RUN,
      heardAt: HEARD_AT,
      downAt: DOWN_AT,
      reading: [bodiesAt(HEARD_AT), ...readingAt(HEARD_AT)],
    },
  ])("gives the same figure in the row below, $where", async ({
    run,
    heardAt,
    downAt,
    reading,
  }) => {
    setLiveRun(run);
    await mount(heardAt, reading);
    await send([linkAt(heardAt + 2, false)]);
    await showAt(downAt - 10);
    expect(impactRow()).toEqual([expect.stringMatching(/^Impact in (9|10)s/)]);

    await showAt(downAt + 1);
    expect(impactRow()).toEqual(["Impact expected now"]);
    await showAt(downAt + 294);
    expect(impactRow()).toEqual([
      expect.stringMatching(/^Impact expected 4min 54s.* ago$/),
    ]);
    expect(headline()).toMatch(/^4min 54s ago\s*IMPACT EXPECTED/);
  });

  it("says so in place of what the parachutes were last heard to be doing", async () => {
    setLiveRun(AIR_RUN);
    await mount(AIR_HEARD_AT, airReadingAt(AIR_HEARD_AT, { parachute: true }));
    expect(headline()).toMatch(/^CHUTE DEPLOYED/);
    await send([linkAt(AIR_HEARD_AT + 2, false)]);
    await showAt(AIR_DOWN_AT + 294);
    expect(headline()).toMatch(/^4min 54s ago\s*IMPACT EXPECTED/);
  });

  it("says how long ago it was where there is no air", async () => {
    setLiveRun(LOSS_RUN);
    await mount(HEARD_AT, [bodiesAt(HEARD_AT), ...readingAt(HEARD_AT)]);
    await send([linkAt(HEARD_AT + 2, false)]);
    await showAt(DOWN_AT + 294);
    expect(headline()).toMatch(/^4min 54s ago\s*IMPACT EXPECTED/);
  });

  it.each([
    { news: "on the ground", reading: { landed: true }, says: /^LANDED/ },
    {
      news: "in the air",
      reading: { height: 3_000 },
      says: /^1min 40s\s*IMPACT ETA/,
    },
  ])("ends at the first news of the craft, $news", async ({
    reading,
    says,
  }) => {
    setLiveRun(AIR_RUN);
    await mount(AIR_HEARD_AT, airReadingAt(AIR_HEARD_AT));
    await send([linkAt(AIR_HEARD_AT + 2, false)]);
    const now = AIR_DOWN_AT + 60;
    await showAt(now);
    expect(headline()).toMatch(/^1min.* ago/);

    await send([linkAt(now, true), ...airReadingAt(now, reading)]);
    await showAt(now);
    expect(headline()).toMatch(says);
    expect(headline()).not.toMatch(/ago|now/);
  });
});
