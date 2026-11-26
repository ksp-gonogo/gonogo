// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { act, render, setupStreamFixture, waitFor } from "../testing";
import {
  resetModeViewForTests,
  useModeControls,
  useModeState,
  useModeSync,
  useModeTimeline,
} from "./mode-view";
import {
  enterScreenMode,
  resetScreenModeForTests,
  setScreenModeRange,
} from "./screen-mode";

const PLANNING = {
  mode: "planning",
  name: "Planning",
  answers: "craft",
  modelled: true,
} as const;

const modState = (mode: string, entry: number) => ({
  mode,
  name: mode,
  answers: "nothing",
  modelled: false,
  inputs: [],
  timeline: null,
  noTimeline: "",
  entry,
});

let seen: {
  mode?: string;
  entry?: number;
  at?: number;
  marks?: readonly {
    ut: number;
    label: string;
    priority?: number;
    tone?: string;
    latestUt?: number;
    possible?: boolean;
  }[];
  seek?: (ut: number) => void;
  exit?: (mode: string) => void;
  sync?: (synced: boolean) => void;
} = {};

function Probe() {
  const state = useModeState();
  const timeline = useModeTimeline();
  const { exit } = useModeControls();
  const [, sync] = useModeSync();
  seen = {
    mode: state?.mode,
    entry: state ? Number(state.entry) : undefined,
    at: timeline?.at,
    marks: timeline?.marks,
    seek: timeline?.seek,
    exit,
    sync,
  };
  return null;
}

function mount() {
  const stream = setupStreamFixture({ pinnedUt: 1_000 });
  stream.subscribe("mode.state" as never);
  render(
    <stream.Provider>
      <Probe />
    </stream.Provider>,
  );
  return stream;
}

describe("a mode one screen is in by itself", () => {
  afterEach(() => {
    act(() => {
      resetScreenModeForTests();
      resetModeViewForTests();
    });
    seen = {};
  });

  it("is the mode the screen is in while the mod says live, and sends the mod nothing", async () => {
    const stream = mount();
    act(() =>
      stream.emit("mode.state" as never, modState("live", 3) as never, {
        validAt: 3,
      }),
    );
    await waitFor(() => expect(seen.mode).toBe("live"));

    act(() => enterScreenMode(PLANNING));
    expect(seen.mode).toBe("planning");
    expect(seen.entry).toBeLessThan(0);

    act(() =>
      setScreenModeRange({
        startUt: 100,
        endUt: 500,
        launchUt: null,
        marks: [],
        noTimeline: "",
      }),
    );
    expect(seen.at).toBe(100);
    act(() => seen.seek?.(250));
    expect(seen.at).toBe(250);
    /* Held inside its timeline. */
    act(() => seen.seek?.(9_000));
    expect(seen.at).toBe(500);

    act(() => seen.exit?.("planning"));
    expect(seen.mode).toBe("live");
    expect(
      stream.transport.sentCommands.filter((c) =>
        c.command.startsWith("mode."),
      ),
    ).toEqual([]);
  });

  it("gives way to a mode the mod puts every screen in, and comes back after it", async () => {
    const stream = mount();
    act(() =>
      stream.emit("mode.state" as never, modState("live", 1) as never, {
        validAt: 1,
      }),
    );
    await waitFor(() => expect(seen.mode).toBe("live"));
    act(() => enterScreenMode(PLANNING));
    act(() =>
      stream.emit("mode.state" as never, modState("replay", 2) as never, {
        validAt: 2,
      }),
    );
    await waitFor(() => expect(seen.mode).toBe("replay"));
    act(() =>
      stream.emit("mode.state" as never, modState("live", 3) as never, {
        validAt: 3,
      }),
    );
    await waitFor(() => expect(seen.mode).toBe("planning"));
  });

  it("starts a fresh entry each time it is entered", () => {
    mount();
    act(() => enterScreenMode(PLANNING));
    const first = seen.entry;
    act(() => enterScreenMode(PLANNING));
    expect(seen.entry).not.toBe(first);
  });

  const span = (startUt: number, endUt: number) =>
    act(() =>
      setScreenModeRange({
        startUt,
        endUt,
        launchUt: null,
        marks: [],
        noTimeline: "",
      }),
    );

  it.each([
    ["the same stretch", 100, 500, 500],
    ["a shorter one", 100, 400, 400],
    ["a longer one", 100, 900, 500],
    ["a later one", 600, 900, 600],
  ])("keeps its place across a stretch with no timeline, into %s", (_, start, end, at) => {
    mount();
    act(() => enterScreenMode(PLANNING));
    span(100, 500);
    act(() => seen.seek?.(500));
    span(100, 100);
    span(100, 100);
    expect(seen.at).toBeUndefined();
    span(start, end);
    expect(seen.at).toBe(at);
  });

  it("opens at the start when there is no earlier place, as after it is entered again", () => {
    mount();
    act(() => enterScreenMode(PLANNING));
    span(100, 100);
    span(100, 500);
    expect(seen.at).toBe(100);
    act(() => seen.seek?.(300));
    span(100, 100);
    act(() => enterScreenMode(PLANNING));
    span(100, 500);
    expect(seen.at).toBe(100);
  });

  it("keeps a screen's own place on the shared timeline across a stretch with none, when it is not following", async () => {
    const station = mount();
    const shared = (
      entry: number,
      timeline: { endUt: number; atUt: number } | null,
    ) =>
      act(() =>
        station.emit(
          "mode.state" as never,
          {
            ...modState("planning", entry),
            timeline: timeline && {
              startUt: 100,
              playing: false,
              rate: 1,
              rates: [],
              marks: [],
              launchUt: null,
              ...timeline,
            },
          } as never,
          { validAt: entry },
        ),
      );
    shared(4, { endUt: 500, atUt: 100 });
    await waitFor(() => expect(seen.at).toBe(100));
    act(() => seen.sync?.(false));
    act(() => seen.seek?.(450));

    shared(4, null);
    await waitFor(() => expect(seen.at).toBeUndefined());
    shared(4, { endUt: 400, atUt: 100 });
    await waitFor(() => expect(seen.at).toBe(400));

    shared(5, null);
    await waitFor(() => expect(seen.at).toBeUndefined());
    shared(5, { endUt: 500, atUt: 120 });
    await waitFor(() => expect(seen.at).toBe(120));
    act(() => seen.sync?.(true));
  });

  it("hands the Timeline the same marks, ranks included, as a screen the mod puts in the mode", async () => {
    const marks = [
      { ut: 120, label: "Stage 1" },
      {
        ut: 130,
        label: "The orbit stays outside the heights",
        priority: 2,
        tone: "no-go" as const,
      },
      {
        ut: 140,
        label: "Out of power",
        tone: "caution" as const,
        latestUt: 180,
      },
      { ut: 150, label: "Crew lost", tone: "no-go" as const, possible: true },
    ];
    const host = mount();
    act(() =>
      host.emit("mode.state" as never, modState("live", 1) as never, {
        validAt: 1,
      }),
    );
    await waitFor(() => expect(seen.mode).toBe("live"));
    act(() => enterScreenMode(PLANNING));
    act(() =>
      setScreenModeRange({
        startUt: 100,
        endUt: 500,
        launchUt: null,
        marks,
        noTimeline: "",
      }),
    );
    const own = seen.marks;
    expect(own).toEqual(marks);

    act(() => {
      resetScreenModeForTests();
      resetModeViewForTests();
    });
    seen = {};
    const station = mount();
    /* What the mod sends every other screen: the marks as the wire states them, a rank only on a mark that has one. */
    act(() =>
      station.emit(
        "mode.state" as never,
        {
          ...modState("planning", 4),
          timeline: {
            startUt: 100,
            endUt: 500,
            atUt: 100,
            playing: false,
            rate: 1,
            rates: [],
            marks: [
              { ut: 120, label: "Stage 1" },
              {
                ut: 130,
                label: "The orbit stays outside the heights",
                priority: 2,
                tone: "no-go",
              },
              {
                ut: 140,
                label: "Out of power",
                tone: "caution",
                latestUt: 180,
                possible: null,
              },
              {
                ut: 150,
                label: "Crew lost",
                tone: "no-go",
                latestUt: null,
                possible: true,
              },
            ],
            launchUt: null,
          },
        } as never,
        { validAt: 4 },
      ),
    );
    await waitFor(() => expect(seen.mode).toBe("planning"));
    expect(seen.marks).toEqual(own);
  });
});
