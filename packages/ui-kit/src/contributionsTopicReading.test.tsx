import {
  type Reading,
  type TopicCurrency,
  topicReading,
  type Value,
  value,
  withoutReckoning,
} from "@ksp-gonogo/sitrep-sdk";
import {
  clearContributions,
  registerContribution,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  screen,
  setupStreamFixture,
  stopArriving,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { useContributionsBySlotId } from "./contributionsRead";
import {
  ContributionsProvider,
  contributionReading,
} from "./contributionsRuntime";
import { WidgetMetaContext } from "./WidgetMetaContext";

declare module "@ksp-gonogo/sitrep-sdk" {
  interface ContributionRegistry {
    "topic-reading-probe.rows": {
      entry: {
        label: string;
        held?: Reading<unknown>;
        level?: Reading<Value<"units">> | Reading<Value<"ratio">>;
        payload?: Reading<unknown>;
      };
    };
  }
}

const SLOT = "topic-reading-probe.rows";

function Probe() {
  const entries = useContributionsBySlotId(SLOT) as readonly {
    label: string;
  }[];
  return <output>{entries.map((e) => e.label).join("|")}</output>;
}

/** Each distinct entry list the slot has held, oldest first. */
const writes: (readonly unknown[])[] = [];

function WriteProbe() {
  const entries = useContributionsBySlotId(SLOT) as readonly unknown[];
  if (writes.at(-1) !== entries) writes.push(entries);
  return null;
}

function mount() {
  const stream = setupStreamFixture();
  render(
    <stream.Provider>
      <WidgetMetaContext.Provider
        value={{
          componentId: "topic-reading-probe",
          contributionSlots: [SLOT],
        }}
      >
        <ContributionsProvider>
          <Probe />
          <WriteProbe />
        </ContributionsProvider>
      </WidgetMetaContext.Provider>
    </stream.Provider>,
  );
  return stream;
}

// beforeEach, never afterEach: clearing while the previous test's tree is still mounted notifies SlotAggregator's subscription outside act()
beforeEach(() => {
  clearContributions();
  writes.length = 0;
});

describe("a contribution's Topic dep", () => {
  it("receives the Topic's reading, so a value whose updates stopped arrives held", () => {
    registerContribution({
      id: "reading",
      contributes: SLOT,
      deps: ["crash.hasRecent"],
      compute: (topics) => {
        const reading = topics["crash.hasRecent"];
        return [
          {
            label:
              reading.state === "observed" || reading.state === "held"
                ? `${reading.state}:${String(reading.value.recent)}`
                : reading.state,
          },
        ];
      },
    });
    const stream = mount();
    expect(screen.getByRole("status")).toHaveTextContent("pending");

    act(() => {
      stream.emit("crash.hasRecent", { recent: true });
      stream.store.beginFrame();
    });
    expect(screen.getByRole("status")).toHaveTextContent("observed:true");

    act(() => stopArriving(stream));
    expect(screen.getByRole("status")).toHaveTextContent("held:true");
  });

  it("does not rewrite rows that carry their reading while it stays current and they draw the same", () => {
    registerContribution({
      id: "carries-reading",
      contributes: SLOT,
      deps: ["crash.hasRecent"],
      compute: (topics) => {
        const reading = topics["crash.hasRecent"];
        return reading.state === "observed" || reading.state === "held"
          ? [{ label: String(reading.value.recent), held: reading }]
          : [];
      },
    });
    const stream = mount();
    const arrive = (recent: boolean) =>
      act(() => {
        stream.emit("crash.hasRecent", { recent });
        stream.store.beginFrame();
      });
    arrive(true);
    const afterFirst = writes.length;

    for (let i = 0; i < 40; i++) arrive(true);
    expect(writes.length).toBe(afterFirst);

    arrive(false);
    expect(writes.length).toBe(afterFirst + 1);

    act(() => stopArriving(stream));
    const rows = writes.at(-1) as readonly { held?: Reading<unknown> }[];
    expect(writes.length).toBe(afterFirst + 2);
    expect(rows[0]?.held?.state).toBe("held");
  });

  it("receives a never-arrived reading for each declared Topic when no store is mounted", () => {
    registerContribution({
      id: "no-store",
      contributes: SLOT,
      deps: ["crash.hasRecent", "vessel.crew"],
      compute: (topics) => [
        {
          label: `${topics["crash.hasRecent"].state}|${topics["vessel.crew"].state}`,
        },
      ],
    });
    render(
      <WidgetMetaContext.Provider
        value={{
          componentId: "topic-reading-probe",
          contributionSlots: [SLOT],
        }}
      >
        <ContributionsProvider>
          <Probe />
        </ContributionsProvider>
      </WidgetMetaContext.Provider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("pending|pending");
  });
});

describe("a row that draws a figure out of a reading it carries", () => {
  const none = { status: "none" } as const;

  /** Registers one row built from each `crash.hasRecent` sample, numbered from 0, and returns how to send one. */
  function mountRow(
    row: (sample: number) => {
      held?: Reading<unknown>;
      level?: Reading<Value<"units">> | Reading<Value<"ratio">>;
      payload?: Reading<unknown>;
    },
  ) {
    let sample = 0;
    registerContribution({
      id: "draws-its-reading",
      contributes: SLOT,
      deps: ["crash.hasRecent"],
      compute: (topics) =>
        topics["crash.hasRecent"].state === "observed"
          ? [{ label: "tank", ...row(sample) }]
          : [],
    });
    const stream = mount();
    return (next: number) =>
      act(() => {
        sample = next;
        stream.emit("crash.hasRecent", { recent: next % 2 === 0 });
        stream.store.beginFrame();
      });
  }

  const lastRow = () => writes.at(-1)?.[0];

  it("reaches the reader when a tank's level falls and its reading stays current", () => {
    const arrive = mountRow((n) => ({
      level: {
        state: "observed",
        value: value("units", 180 - n),
        atUt: value("ut", n),
        reckoning: none,
      },
    }));
    arrive(0);
    arrive(1);
    expect(lastRow()).toHaveProperty("level.value.magnitude", 179);
    arrive(2);
    expect(lastRow()).toHaveProperty("level.value.magnitude", 178);
  });

  it("reaches the reader when a survival meter climbs, by its reading or only by its model", () => {
    const arrive = mountRow((n) => ({
      level: {
        state: "held",
        value: value("ratio", n < 2 ? 0.4 : 0.5),
        asOfUt: value("ut", 10),
        grade: "held",
        reckoning: {
          status: "available",
          atUt: value("ut", 10 + n),
          beyondReceived: true,
          modelled: value("ratio", 0.5 + n / 10),
          basis: "rate-integration",
        },
      } satisfies Reading<Value<"ratio">>,
    }));
    arrive(0);
    arrive(1);
    expect(lastRow()).toHaveProperty("level.reckoning.modelled.magnitude", 0.6);
    arrive(2);
    expect(lastRow()).toHaveProperty("level.value.magnitude", 0.5);
  });

  it("reaches the reader when a whole payload carried in a field of the author's own moves", () => {
    const arrive = mountRow((n) => ({
      payload: {
        state: "observed",
        value: { tanks: [{ level: value("units", 180 - n) }] },
        atUt: value("ut", n),
        reckoning: none,
      },
    }));
    arrive(0);
    arrive(1);
    expect(lastRow()).toHaveProperty("payload.value", {
      tanks: [{ level: value("units", 179) }],
    });
  });

  it("is not rewritten by newer samples whose figures are equal, nor by a payload it carries only to be marked held", () => {
    const arrive = mountRow((n) => ({
      held: {
        state: "observed",
        value: { undrawn: n },
        atUt: value("ut", n),
        reckoning: none,
      },
      level: {
        state: "observed",
        value: value("units", 180),
        atUt: value("ut", n),
        reckoning: none,
      },
      payload: {
        state: "observed",
        value: { tanks: [{ level: value("units", 180) }] },
        atUt: value("ut", n),
        reckoning: none,
      },
    }));
    arrive(0);
    const afterFirst = writes.length;
    for (let n = 1; n <= 40; n++) arrive(n);
    expect(writes.length).toBe(afterFirst);
  });
});

describe("contributionReading", () => {
  const observed = (recent: boolean, at: number) =>
    topicReading({
      state: "observed",
      value: { recent },
      atUt: value("ut", at),
      reckoning: { status: "none" },
    }) as TopicCurrency<unknown, { readonly status: "none" }>;
  const PAYLOAD = { recent: true };

  it("keeps the previous reading when only its model moved, so a modelled Topic does not re-run compute every frame", () => {
    const first = withoutReckoning(
      topicReading({
        state: "observed",
        value: PAYLOAD,
        atUt: value("ut", 10),
        reckoning: { status: "none" },
      }),
    ) as TopicCurrency<unknown, { readonly status: "none" }>;
    const second = withoutReckoning(
      topicReading({
        state: "observed",
        value: PAYLOAD,
        atUt: value("ut", 10),
        reckoning: { status: "none" },
      }),
    ) as TopicCurrency<unknown, { readonly status: "none" }>;
    expect(second).not.toBe(first);
    expect(contributionReading(first, second)).toBe(first);
  });

  it("hands over the new reading when the value, the instant or the state moved", () => {
    const first = observed(true, 10);
    expect(contributionReading(first, observed(false, 10))).not.toBe(first);
    expect(contributionReading(first, observed(true, 11))).not.toBe(first);
    const held = withoutReckoning(
      topicReading({
        state: "held",
        value: PAYLOAD,
        asOfUt: value("ut", 10),
        grade: "disconnected",
        reckoning: { status: "none" },
      }),
    ) as TopicCurrency<unknown, { readonly status: "none" }>;
    expect(contributionReading(first, held)).toBe(held);
  });
});
