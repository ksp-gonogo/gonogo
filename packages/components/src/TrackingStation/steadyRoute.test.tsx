import type { PathSource } from "@ksp-gonogo/prediction";
import { CatalogContact } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import recording from "./__replays__/encounter-burn-samples.json";
import { TrackingStationComponent } from "./index";
import { RECORD_LEADS_MS } from "./useRecordDrawn";

/*
 * A craft on its way to an encounter with the Mun, coasting and then through a
 * large burn, reporting about once a second. `at` is when each report reached
 * the page. `listAt` is each moment the recorded picture turned to the held
 * style, which is when the centre's list had the coming report's instant
 * before the report itself arrived. The list also follows every report.
 */
type Part = typeof recording.burn;
type Sample = Part["samples"][number];

const STEP_MS = 100;
const ANSWER_MS = 300;

const BODIES = {
  bodies: [
    {
      index: 0,
      name: "Sun",
      parentIndex: null,
      radius: 261_600_000,
      gravParameter: 1.1723328e18,
      orbit: null,
    },
    {
      index: 1,
      name: "Kerbin",
      parentIndex: 0,
      radius: 600_000,
      gravParameter: 3.5316e12,
      sphereOfInfluence: 84_159_286,
      orbit: circle(13_599_840_256),
    },
    {
      index: 2,
      name: "Mun",
      parentIndex: 1,
      radius: 200_000,
      gravParameter: 6.5138398e10,
      sphereOfInfluence: 2_429_559,
      orbit: circle(12_000_000),
    },
  ],
};

function circle(sma: number) {
  return {
    sma,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
  };
}

const slowly = (source: PathSource): PathSource => ({
  ...source,
  paths: (asks) =>
    new Promise((resolve) =>
      setTimeout(() => resolve(source.paths(asks)), ANSWER_MS),
    ),
});

function scene(start: number) {
  const fixture = setupStreamFixture({
    pinnedUt: start,
    suspendFrames: true,
    pathsThrough: slowly,
  });
  const { container } = render(
    <fixture.Provider>
      <TrackingStationComponent
        config={{ frame: "Kerbin" } as never}
        id="sv-steady"
        w={10}
        h={12}
      />
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", BODIES);
    fixture.emit("vessel.identity", {
      vesselId: "v-active",
      name: "Active Craft",
      vesselType: 0,
      situation: 5,
      parentBodyIndex: 1,
    });
  });
  const report = (sample: Sample) =>
    fixture.emit("vessel.orbit", sample.orbit, {
      validAt: sample.validAt,
      deliveredAt: sample.validAt,
    });
  const list = (sample: Sample, contact = CatalogContact.InContact) =>
    fixture.emit(
      "trackingStation.catalog",
      {
        entries: [
          {
            vesselId: "v-active",
            name: "Active Craft",
            vesselType: 0,
            situation: 5,
            bodyIndex: 1,
            placeAsOfUt: sample.validAt,
            contact,
            orbit: sample.orbit,
          },
        ],
      },
      { validAt: sample.validAt, deliveredAt: sample.validAt },
    );
  /** One step of the page's clock, with whatever arrives in it, and whether the route is then drawn held. */
  const step = async (ut: number, arrivals: () => void = () => {}) => {
    await act(async () => {
      arrivals();
      fixture.scrubTo(ut);
      await vi.advanceTimersByTimeAsync(STEP_MS);
    });
    return container.querySelector("[data-route-held]") !== null;
  };
  return { container, report, list, step };
}

/** The leg the craft is on, the one drawn unbroken. */
const LEG = '[data-patch-body][stroke="var(--color-accent-fg)"]';

const changes = (seen: readonly boolean[]) =>
  seen.filter((held, i) => i > 0 && held !== seen[i - 1]).length;

/** The recorded part played as it arrived: whether the route was held at each step, and the steps with no leg drawn. */
async function play({ samples, listAt }: Part) {
  const [first] = samples;
  const { container, report, list, step } = scene(first.validAt);
  for (let i = 0; i < 10; i++) {
    await step(first.validAt, () => {
      if (i > 0) return;
      report(first);
      list(first);
    });
  }
  const seen: boolean[] = [];
  const blankAt: number[] = [];
  const last = samples[samples.length - 1].at;
  for (let at = first.at; at < last; at += STEP_MS / 1000) {
    const now = (t: number) => t > at && t <= at + STEP_MS / 1000;
    seen.push(
      await step(first.validAt + at - first.at + 0.5, () => {
        for (const t of listAt.filter(now)) {
          const next = samples.find((s) => s.at > t);
          if (next) list(next);
        }
        for (const s of samples.filter((one) => now(one.at))) {
          report(s);
          list(s);
        }
      }),
    );
    if (container.querySelector(LEG) === null) blankAt.push(at);
  }
  return { seen, blankAt };
}

describe("the system view's route while the craft keeps reporting", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps one style through a recorded coast", async () => {
    expect(changes((await play(recording.coast)).seen)).toBe(0);
  });

  it("keeps one style through a recorded burn", async () => {
    expect(changes((await play(recording.burn)).seen)).toBe(0);
  });

  it("keeps the craft's own leg drawn while the burn gains and loses encounters", async () => {
    expect((await play(recording.burn)).blankAt).toEqual([]);
  });

  it("is held at once when the list says the contact has ended", async () => {
    const [first, second] = recording.coast.samples;
    const { report, list, step } = scene(first.validAt);
    for (let i = 0; i < 10; i++) {
      await step(first.validAt, () => i === 0 && report(first));
    }
    const seen: boolean[] = [];
    for (let i = 0; i < 10; i++) {
      seen.push(
        await step(
          second.validAt,
          () => i === 0 && list(second, CatalogContact.Silent),
        ),
      );
    }
    expect(seen.at(-1)).toBe(true);
    expect(changes(seen)).toBeLessThanOrEqual(1);
  });

  it("is held once the list has led the reports of a craft in contact for five seconds, until a report catches up", async () => {
    const [first, second] = recording.coast.samples;
    const { report, list, step } = scene(first.validAt);
    for (let i = 0; i < 10; i++) {
      await step(first.validAt, () => i === 0 && report(first));
    }
    const seen: boolean[] = [];
    for (let i = 0; i < RECORD_LEADS_MS / STEP_MS + 10; i++) {
      seen.push(await step(second.validAt, () => i === 0 && list(second)));
    }
    expect(seen.indexOf(true)).toBeGreaterThanOrEqual(
      RECORD_LEADS_MS / STEP_MS - 1,
    );
    expect(changes(seen)).toBe(1);
    expect(await step(second.validAt, () => report(second))).toBe(false);
  });
});
