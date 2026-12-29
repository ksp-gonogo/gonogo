import { DashboardItemContext, startLiveRun } from "@ksp-gonogo/core";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  liveRunNow,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import splashdown from "../../../core/src/liveRun/__fixtures__/splashdown-no-link.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { OrbitViewComponent } from "./index";

/** The last of a capsule's descent, in seconds, all of it under its parachutes. */
const UNDER_CHUTES = 90;
/** The share of the predicted speed the capsule falls at, so its readings leave each prediction as those under a parachute do. */
const SLOWER = 0.97;
/** The sea floor under the capsule, in metres, so the sea is the surface it comes down on. */
const SEA_FLOOR = -500;
/** The frames drawn to each second. */
const FRAMES = 10;
/** The shortest a countdown's mark stays on, in milliseconds: what two figures must agree for before it comes off. */
const AGREEMENT_MS = 5_000;

let stop: (() => void) | undefined;
beforeEach(() => {
  registerCoreReckoners();
  vi.useFakeTimers();
});
afterEach(() => {
  stop?.();
  setLiveRun(undefined);
  vi.useRealTimers();
});

/** One countdown as it is drawn: whether it carries the mark, by the mark itself and by the words beside it. */
interface Drawn {
  at: number;
  mark: boolean;
  words: boolean;
}

/** The figure beside `label`. */
function figureOf(container: HTMLElement, label: string): Element {
  const named = [...container.querySelectorAll("*")].find(
    (e) => e.childElementCount === 0 && e.textContent === label,
  );
  const figure = named?.nextElementSibling;
  if (!figure) throw new Error(`no figure is labelled ${label}`);
  return figure;
}

/** How long each spell of the mark lasted, in milliseconds, leaving out one the descent ended in. */
function spellsOf(drawn: Drawn[]): number[] {
  const turns = drawn.filter((d, n) => d.mark !== drawn[n - 1]?.mark);
  return turns.flatMap((d, n) =>
    d.mark && turns[n + 1] ? [turns[n + 1].at - d.at] : [],
  );
}

it.each([
  { delay: 5 },
  { delay: 30 },
])("each apsis countdown keeps its mark for five seconds at least under parachutes, with $delay s of delay", async ({
  delay,
}) => {
  const { ut, topics } = splashdown;
  const fixture = setupStreamFixture({
    delaySeconds: delay,
    suspendFrames: true,
  });
  stop = startLiveRun({
    watch: (topic, onValue) =>
      fixture.client.subscribeFrames(topic, (payload, meta) =>
        onValue(payload, meta?.validAt, true, meta?.deliveredAt),
      ),
    paths: () => keplerSource,
    readElsewhere: () => true,
    terrain: () => ({
      label: "terrain",
      heights: async (_body, points) => points.map(() => SEA_FLOOR),
    }),
    client: {
      predict: async (request) =>
        predict(request.input, {
          paths: request.paths,
          batches: request.batches,
          maxTime: request.maxTime,
        }),
    },
  });
  const settle = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  for (const [topic, payload] of Object.entries(topics))
    fixture.transport.emit(topic, payload, { validAt: ut, deliveredAt: ut });
  await settle(100);
  const down = liveRunNow();
  if (down?.outcome?.kind !== "impact")
    throw new Error("the capsule did not come down");

  const { container } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "orbit-descent" }}>
        <OrbitViewComponent id="orbit-descent" w={12} h={18} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  const from = down.endUt - UNDER_CHUTES;
  const drawn: Record<string, Drawn[]> = { "t-Ap": [], "t-Pe": [] };
  for (let second = 0; second < UNDER_CHUTES - 5; second++) {
    const at = from + second;
    const state = down.stateAt(from + second * SLOWER);
    if (!state) throw new Error(`the capsule is nowhere at ${at}`);
    const meta = { validAt: at, deliveredAt: at + delay };
    act(() => {
      if (second === 0)
        for (const [topic, payload] of Object.entries(topics))
          if (topic !== "vessel.orbit" && topic !== "vessel.flight")
            fixture.transport.emit(topic, payload, meta);
      fixture.transport.emit(
        "vessel.flight",
        {
          ...topics["vessel.flight"],
          altitudeAsl: state.altitudeAsl,
          altitudeAslCentreOfMass: state.altitudeAsl,
          altitudeTerrain: state.altitudeAsl - SEA_FLOOR,
          orbitalSpeed: state.orbitalSpeed,
        },
        meta,
      );
      fixture.transport.emit(
        "vessel.orbit",
        {
          ...topics["vessel.orbit"],
          sma: state.sma,
          ecc: state.ecc,
          inc: state.inc,
          lan: state.lan,
          argPe: state.argPe,
          meanAnomalyAtEpoch: state.meanAnomalyAtEpoch,
          epoch: at,
        },
        meta,
      );
    });
    for (let frame = 0; frame < FRAMES; frame++) {
      await settle(1_000 / FRAMES);
      act(() => {
        fixture.wall.advanceBy(1 / FRAMES);
        fixture.emitFrame();
      });
      for (const [label, frames] of Object.entries(drawn)) {
        const figure = figureOf(container, label);
        frames.push({
          at: second * 1_000 + (frame * 1_000) / FRAMES,
          mark: figure.querySelector("[data-held-mark]") !== null,
          words: figure.textContent?.includes("modelled to SCET") ?? false,
        });
      }
    }
  }
  for (const frames of Object.values(drawn)) {
    expect(frames.some((d) => d.mark)).toBe(true);
    expect(frames.filter((d) => d.mark !== d.words)).toEqual([]);
    /* A frame drawn a tenth of a second late is the most a spell can be short by. */
    expect(
      spellsOf(frames).filter((ms) => ms < AGREEMENT_MS - 1_000 / FRAMES),
    ).toEqual([]);
  }
}, 120_000);
