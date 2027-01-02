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
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bodiesAt,
  DOWN_AT,
  HEARD_AT,
  HEARD_LON,
  isAskedSite,
  LOSS_RUN,
  type LossEmit,
  linkAt,
  readingAt,
  terrainAnswer,
} from "../../scripts/landingLossModel";
import { registerLegacyReckoners } from "../test/legacyReckoners";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";
import { lookAtTheGround } from "./siteSurvey";

settlePathRequest();

/** Reads the link, as the dashboard's header does, so the store hears that it is down. */
function LinkReader() {
  useTelemetry("comms.link");
  return null;
}

describe("LandingStatus while contact with the craft is lost", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(async () => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
    stream = setupStreamFixture({ pinnedUt: HEARD_AT, suspendFrames: true });
    stream.transport.setCommandHandler((command, args) =>
      command === "system.terrain.site" && isAskedSite(args)
        ? { success: true, payload: terrainAnswer(args) }
        : undefined,
    );
    clearReckoners();
    registerCoreReckoners();
    setLiveRun(LOSS_RUN);
    render(
      <stream.Provider>
        <LinkReader />
        <DashboardItemContext.Provider value={{ instanceId: "lost" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="lost" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
  });

  afterEach(() => {
    restoreResizeObserver();
    setLiveRun(undefined);
    clearReckoners();
    registerLegacyReckoners();
  });

  const send = (emits: readonly LossEmit[]) =>
    act(async () => {
      for (const e of emits) stream.emit(e.channel, e.value, e.meta);
    });

  /** One look at the ground, with its answer drawn. */
  const look = () =>
    act(async () => {
      lookAtTheGround();
      await new Promise((done) => requestAnimationFrame(done));
    });

  async function showAt(ut: number) {
    await act(async () => stream.scrubTo(ut));
    await look();
    await look();
    await flushResizeObservers();
  }

  /** The craft in contact, its newest reading `delay` seconds old. */
  async function hear(delay: number) {
    const now = HEARD_AT + delay;
    await send([linkAt(now, true), bodiesAt(HEARD_AT)]);
    await act(async () => stream.scrubTo(now));
    await send(readingAt(HEARD_AT));
    await showAt(now);
    // A reading arriving is what has the plots worked out again, from the ground just read
    await send([bodiesAt(now)]);
    await flushResizeObservers();
  }

  /** Nothing more is heard of the craft. The bodies need no link to it, and go on arriving. */
  async function lostAt(ut: number) {
    await send([linkAt(ut, false)]);
    await showAt(ut);
    await send([bodiesAt(ut)]);
    await flushResizeObservers();
  }

  const PLOTS = ["Touchdown view", "Touchdown site", "Side view"];

  /** What each of the three plots draws. */
  const plots = () =>
    PLOTS.map((title) => {
      const plot = [...document.querySelectorAll("[data-plot-heading]")]
        .find((h) => h.textContent?.startsWith(title))
        ?.parentElement?.querySelector("[data-plot-square]");
      return [title, plot?.innerHTML];
    });
  const asked = () =>
    stream.transport.sentCommands
      .filter((c) => c.command === "system.terrain.site")
      .map((c) => c.args)
      .filter(isAskedSite);
  const downrange = () => /([\d.,]+ k?m) downrange/.exec(visibleText())?.[1];
  const chip = () =>
    /SAFE|MARGINAL|DIVERT|ABORT|NO SITE/.exec(visibleText())?.[0];

  it.each([
    0, 37,
  ])("keeps the plots, the downrange and the verdict as last heard, %s s of signal delay away", async (delay) => {
    await hear(delay);
    expect(chip()).toBe("MARGINAL");
    await lostAt(HEARD_AT + delay + 2);
    const before = plots();
    for (const [, drawn] of before)
      expect(drawn).toMatch(/<(path|image|canvas)/);
    expect(downrange()).toBe("26 km");
    // The ground is the ground about the craft as it was heard
    expect(asked().at(-1)?.fromLongitude).toBeCloseTo(HEARD_LON, 2);
    const questions = asked().length;

    for (const ut of [DOWN_AT - 8, DOWN_AT - 1, DOWN_AT + 10, DOWN_AT + 300]) {
      await showAt(ut);
      await send([bodiesAt(ut)]);
      await flushResizeObservers();
      expect(downrange()).toBe("26 km");
      expect(chip()).toBe("MARGINAL");
      expect(plots()).toEqual(before);
    }
    expect(asked()).toHaveLength(questions);
  });

  it("describes the last readings heard on a page opened after the predicted touchdown", async () => {
    const now = DOWN_AT + 10;
    await act(async () => stream.scrubTo(now));
    await send([
      linkAt(HEARD_AT + 2, false),
      bodiesAt(now),
      ...readingAt(HEARD_AT),
    ]);
    await showAt(now);
    expect(downrange()).toBe("26 km");
    expect(chip()).toBe("MARGINAL");
  });

  it("does not keep a verdict given before the engine was heard of", async () => {
    const engine = (e: LossEmit) => e.channel === "vessel.propulsion";
    const reading = readingAt(HEARD_AT);
    await send([linkAt(HEARD_AT, true), bodiesAt(HEARD_AT)]);
    await send(reading.filter((e) => !engine(e)));
    await showAt(HEARD_AT);
    expect(chip()).toBe("DIVERT");
    await lostAt(HEARD_AT + 2);
    await send(reading.filter(engine));
    await showAt(HEARD_AT + 2);
    expect(chip()).toBe("MARGINAL");
  });

  it("follows the craft again at its first news", async () => {
    await hear(0);
    await lostAt(HEARD_AT + 2);
    await send([linkAt(HEARD_AT + 25, true), ...readingAt(HEARD_AT + 25)]);
    await showAt(HEARD_AT + 25);
    expect(downrange()).toBe("13 km");
  });
});
