import type { ModeTimeline } from "@ksp-gonogo/sitrep-sdk";
import {
  act,
  fireEvent,
  render,
  screen,
  setupStreamFixture,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { INTERVAL_DASH } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Timeline } from "./Timeline";

describe("Timeline", () => {
  it("moves the mode to the moment dragged to or the mark pressed, in mission time", async () => {
    const seek = vi.fn();
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 1_400,
      at: 1_112,
      launchUt: 1_000,
      seek,
      marks: [{ ut: 1_058, label: "1" }],
    };
    const { container } = render(<Timeline timeline={timeline} />);
    expect(screen.getByText("T+1min 52s")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("slider", { name: "Timeline" }), {
      target: { value: "1200" },
    });
    expect(seek).toHaveBeenLastCalledWith(1_200);
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    expect(seek).toHaveBeenLastCalledWith(1_058);
    await expectNoA11yViolations(container);
  });

  it("says only that event's label when one mark's bar is hovered, and colours a mark by its tone", async () => {
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 1_400,
      at: 1_000,
      seek: vi.fn(),
      marks: [
        { ut: 1_100, label: "Out of power", tone: "caution" },
        {
          ut: 1_200,
          label: "The orbit stays outside the heights",
          priority: 2,
          tone: "no-go",
        },
        { ut: 1_300, label: "Step 3" },
      ],
    };
    render(<Timeline timeline={timeline} />);
    const bar = screen.getByRole("button", { name: "Out of power" });
    expect(bar).toHaveAttribute("data-tone", "caution");
    expect(
      screen.getByRole("button", {
        name: "The orbit stays outside the heights",
      }),
    ).toHaveAttribute("data-tone", "no-go");
    expect(screen.getByRole("button", { name: "Step 3" })).not.toHaveAttribute(
      "data-tone",
    );
    await userEvent.hover(bar);
    await waitFor(
      () =>
        expect(document.querySelector("[data-tooltip-tip]")).toHaveTextContent(
          /^Out of power$/,
        ),
      { timeout: 3_000 },
    );
  });

  it("shades a mark that can arrive over a range to its latest moment, and draws one that may never come at its earliest like any other", async () => {
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 30_000,
      at: 1_000,
      launchUt: 1_000,
      seek: vi.fn(),
      marks: [
        { ut: 2_793, label: "Out of power", tone: "caution", latestUt: 4_822 },
        {
          ut: 17_527,
          label: "Crew lost",
          tone: "no-go",
          possible: true,
          latestUt: 25_000,
        },
        { ut: 20_000, label: "Step 6" },
      ],
    };
    const { container } = render(<Timeline timeline={timeline} />);
    const ranged = screen.getByRole("button", {
      name: `Out of power, T+29min 53s ${INTERVAL_DASH} T+1h 3min`,
    });
    /* Its name is the event's own, and its latest moment is neither said nor shaded. */
    expect(
      screen.getByRole("button", { name: "Crew lost" }),
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/possible/i);
    const spans = container.querySelectorAll("[data-ends]");
    expect(spans).toHaveLength(1);
    expect(spans[0]).toHaveAttribute("data-tone", "caution");
    await userEvent.hover(ranged);
    await waitFor(
      () =>
        expect(document.querySelector("[data-tooltip-tip]")).toHaveTextContent(
          new RegExp(
            `^Out of power, T\\+29min 53s ${INTERVAL_DASH} T\\+1h 3min$`,
          ),
        ),
      { timeout: 3_000 },
    );
    await userEvent.unhover(ranged);
    await userEvent.hover(screen.getByRole("button", { name: "Crew lost" }));
    await waitFor(
      () =>
        expect(document.querySelector("[data-tooltip-tip]")).toHaveTextContent(
          /^Crew lost$/,
        ),
      { timeout: 3_000 },
    );
    await expectNoA11yViolations(container);
  });

  it("shows the bar under the thumb as a shadow that leaves the press to the thumb", () => {
    // jsdom lays nothing out, so the track is given the width a screen would.
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(800);
    try {
      const timeline: ModeTimeline = {
        start: 1_000,
        end: 1_400,
        at: 1_100,
        seek: vi.fn(),
        marks: [
          { ut: 1_100, label: "Under the thumb" },
          { ut: 1_104, label: "Beside the thumb" },
          { ut: 1_300, label: "Clear of the thumb" },
        ],
      };
      render(<Timeline timeline={timeline} />);
      const bar = (name: string) => screen.getByRole("button", { name });
      expect(bar("Under the thumb")).toHaveAttribute("data-covered", "true");
      expect(bar("Beside the thumb")).toHaveAttribute("data-covered", "true");
      expect(bar("Clear of the thumb")).not.toHaveAttribute("data-covered");
      // The mask follows the thumb: how far its centre is from each bar's, in px.
      expect(bar("Under the thumb").style.getPropertyValue("--dx")).toBe("0px");
      expect(
        Number.parseFloat(
          bar("Beside the thumb").style.getPropertyValue("--dx"),
        ),
      ).toBeCloseTo(-7.84, 2);
    } finally {
      width.mockRestore();
    }
  });

  it("shades each band along the track, named for a screen reader, and clips one that runs past the end", async () => {
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 1_400,
      at: 1_000,
      seek: vi.fn(),
    };
    const { container } = render(
      <Timeline
        timeline={timeline}
        bands={[
          { startUt: 1_100, endUt: 1_200, label: "No contact", tone: "no-go" },
          { startUt: 1_300, endUt: 1_900, label: "Care", tone: "caution" },
          {
            startUt: 2_000,
            endUt: 2_100,
            label: "Past the end",
            tone: "no-go",
          },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: "No contact" })).toHaveAttribute(
      "data-tone",
      "no-go",
    );
    expect(screen.getByRole("img", { name: "Care" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Past the end" })).toBeNull();
    await expectNoA11yViolations(container);
  });

  it("says what a band is when it is hovered", async () => {
    render(
      <Timeline
        timeline={{ start: 1_000, end: 1_400, at: 1_000, seek: vi.fn() }}
        bands={[
          {
            startUt: 1_100,
            endUt: 1_200,
            label: "No control: no unit left on the craft",
            tone: "no-go",
          },
        ]}
      />,
    );
    await userEvent.hover(
      screen.getByRole("img", {
        name: "No control: no unit left on the craft",
      }),
    );
    await waitFor(
      () =>
        expect(document.querySelector("[data-tooltip-tip]")).toHaveTextContent(
          "No control: no unit left on the craft",
        ),
      { timeout: 3_000 },
    );
  });

  it("says both times of a band that ends, and none after one still open, which runs to the end of the track", async () => {
    const { container } = render(
      <Timeline
        timeline={{
          start: 1_000,
          end: 30_000,
          at: 1_000,
          launchUt: 1_000,
          seek: vi.fn(),
        }}
        bands={[
          {
            startUt: 19_603,
            endUt: 19_642,
            label: "Loss of signal: behind Kerbin",
            endLabel: "Acquisition of signal",
            tone: "no-go",
          },
          {
            startUt: 29_000,
            endUt: 29_500,
            label: "Loss of signal: out of range",
            endLabel: "No acquisition in the plan",
            open: true,
            tone: "no-go",
          },
        ]}
      />,
    );
    const closed = screen.getByRole("img", {
      name: "Loss of signal: behind Kerbin, T+5h 10min 3s. Acquisition of signal, T+5h 10min 42s",
    });
    expect(closed).not.toHaveAttribute("data-open");
    const open = screen.getByRole("img", {
      name: "Loss of signal: out of range, T+1d 1h 46min 40s. No acquisition in the plan",
    });
    expect(open).toHaveAttribute("data-open", "true");
    expect(open.style.right).toBe("0px");
    await userEvent.hover(closed);
    await waitFor(
      () =>
        expect(document.querySelector("[data-tooltip-tip]")?.textContent).toBe(
          "Loss of signal: behind Kerbin, T+5h 10min 3s\nAcquisition of signal, T+5h 10min 42s",
        ),
      { timeout: 3_000 },
    );
    await expectNoA11yViolations(container);
  });

  it("draws overlapping bands with the more critical in front, and names every one where they overlap", async () => {
    render(
      <Timeline
        timeline={{ start: 1_000, end: 1_400, at: 1_000, seek: vi.fn() }}
        bands={[
          { startUt: 1_100, endUt: 1_300, label: "No control", tone: "no-go" },
          {
            startUt: 1_050,
            endUt: 1_200,
            label: "Out of contact",
            tone: "no-go",
            routine: true,
          },
          {
            startUt: 1_150,
            endUt: 1_250,
            label: "Contact not known",
            tone: "caution",
            notKnown: true,
          },
          { startUt: 1_160, endUt: 1_170, label: "Held", tone: "caution" },
        ]}
      />,
    );
    // The later of two positioned siblings is drawn over the earlier.
    expect(
      screen.getAllByRole("img").map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Out of contact", "Contact not known", "Held", "No control"]);
    const all = document.querySelector('[data-overlap="4"]') as HTMLElement;
    await userEvent.hover(all);
    await waitFor(
      () =>
        expect(document.querySelector("[data-tooltip-tip]")?.textContent).toBe(
          "No control\nHeld\nContact not known\nOut of contact",
        ),
      { timeout: 3_000 },
    );
  });

  it("moves the Timeline to where a band is pressed, as the track under it would", () => {
    const seek = vi.fn();
    render(
      <Timeline
        timeline={{ start: 1_000, end: 1_400, at: 1_000, seek }}
        bands={[
          {
            startUt: 1_100,
            endUt: 1_300,
            label: "Loss of signal: behind Kerbin",
            endLabel: "Acquisition of signal",
            tone: "no-go",
            routine: true,
          },
        ]}
      />,
    );
    const band = screen.getByRole("img", { name: /^Loss of signal/ });
    expect(band).toHaveAttribute("data-routine", "true");
    const track = band.parentElement as HTMLElement;
    vi.spyOn(track, "getBoundingClientRect").mockReturnValue({
      left: 0,
      width: 416,
    } as DOMRect);
    fireEvent.pointerDown(band, { clientX: 208, pointerId: 1 });
    expect(seek).toHaveBeenLastCalledWith(1_200);
  });

  it.each([
    ["a whole number of tenths long", 20.1],
    ["between two tenths", 20.14],
    ["shorter than a tenth", 0.04],
  ])("stops at the exact end of a run %s", (_, length) => {
    const start = 1_350_000.3;
    const end = start + length;
    const seek = vi.fn();
    const { rerender } = render(
      <Timeline timeline={{ start, end, at: start, seek }} />,
    );
    const slider = screen.getByRole<HTMLInputElement>("slider", {
      name: "Timeline",
    });
    // A browser holds a stepped slider to whole steps from its start, which this DOM does not.
    expect(slider.step).toBe("any");
    fireEvent.change(slider, { target: { value: String(end - 1e-9) } });
    expect(seek).toHaveBeenLastCalledWith(end);
    rerender(<Timeline timeline={{ start, end, at: end, seek }} />);
    expect(Number(slider.value)).toBe(end);
  });

  it("moves a tenth of a second with each arrow key, stopping at either end", () => {
    const seek = vi.fn();
    const at = (moment: number) => (
      <Timeline timeline={{ start: 1_000, end: 1_020, at: moment, seek }} />
    );
    const { rerender } = render(at(1_010));
    const slider = screen.getByRole("slider", { name: "Timeline" });
    for (const [key, to] of [
      ["ArrowRight", 1_010.1],
      ["ArrowUp", 1_010.1],
      ["ArrowLeft", 1_009.9],
      ["ArrowDown", 1_009.9],
    ] as const) {
      // A key the Timeline answers is not also the browser's to answer.
      expect(fireEvent.keyDown(slider, { key })).toBe(false);
      expect(seek).toHaveBeenLastCalledWith(to);
    }
    rerender(at(1_019.95));
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(seek).toHaveBeenLastCalledWith(1_020);
    rerender(at(1_000.05));
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(seek).toHaveBeenLastCalledWith(1_000);
    expect(fireEvent.keyDown(slider, { key: "End" })).toBe(true);
  });

  it("ticks each stage the craft fired on the track beside the mode's marks, each once, and moves to the one pressed", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 1_300 });
    const seek = vi.fn();
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 1_400,
      at: 1_300,
      seek,
      // The mode marks one of the stages itself, a moment before the craft's next sample says so.
      marks: [
        { ut: 1_058, label: "Step 1" },
        { ut: 1_249.6, label: "Stage 1" },
      ],
    };
    const { container } = render(
      <fixture.Provider>
        <Timeline timeline={timeline} />
      </fixture.Provider>,
    );
    await act(async () => {
      fixture.emit("vessel.structure", { currentStage: 3 }, { validAt: 1_010 });
      fixture.emit("vessel.structure", { currentStage: 2 }, { validAt: 1_100 });
      fixture.emit("vessel.structure", { currentStage: 1 }, { validAt: 1_250 });
    });
    const labels = () =>
      Array.from(container.querySelectorAll("[data-timeline-event]")).map(
        (el) => el.getAttribute("data-timeline-event"),
      );
    await waitFor(() =>
      expect(labels()).toEqual(["Step 1", "Stage 2", "Stage 1"]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Stage 2" }));
    expect(seek).toHaveBeenLastCalledWith(1_100);
    fireEvent.click(screen.getByRole("button", { name: "Stage 1" }));
    expect(seek).toHaveBeenLastCalledWith(1_249.6);
    await expectNoA11yViolations(container);
    await act(async () => {});
  });

  it("plays a recording back, with its rate and a way out", () => {
    const play = vi.fn();
    const exit = vi.fn();
    const setRate = vi.fn();
    render(
      <Timeline
        timeline={{
          start: 100,
          end: 254,
          at: 161,
          seek: () => {},
          playback: {
            playing: false,
            rate: 1,
            rates: [0.5, 1, 2],
            play,
            pause: () => {},
            setRate,
            exit,
          },
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Play replay" }));
    expect(play).toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "Playback rate" }), {
      target: { value: "2" },
    });
    expect(setRate).toHaveBeenLastCalledWith(2);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Exit replay and return to live data",
      }),
    );
    expect(exit).toHaveBeenCalled();
  });

  it("says why there is nothing to move through while there is no timeline", () => {
    render(<Timeline timeline={undefined} empty="No predicted run" />);
    expect(screen.getByText("No predicted run")).toBeInTheDocument();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("has a screen reader read a clock written short as its whole time, with no tab stop", () => {
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 1_000 + 22_645,
      at: 1_000 + 22_645,
      launchUt: 1_000,
      seek: vi.fn(),
      marks: [],
    };
    const { container } = render(<Timeline timeline={timeline} />);
    const written = screen.getAllByText("T+1d");
    expect(written).toHaveLength(2);
    for (const clock of written) {
      expect(clock.closest("[aria-hidden='true']")).not.toBeNull();
    }
    expect(
      screen.getAllByText("T+1 day 0 hours 17 minutes 25 seconds"),
    ).toHaveLength(2);
    expect(container.querySelectorAll("span[tabindex]")).toHaveLength(0);
  });

  it("leaves a clock that already says all of its time as written", () => {
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 1_400,
      at: 1_112,
      launchUt: 1_000,
      seek: vi.fn(),
      marks: [],
    };
    render(<Timeline timeline={timeline} />);
    expect(screen.getByText("T+1min 52s").closest("[aria-hidden]")).toBeNull();
  });

  it("counts down to lift-off through a wait before it", () => {
    const timeline: ModeTimeline = {
      start: 1_000,
      end: 1_400,
      at: 1_000,
      launchUt: 1_060,
      seek: vi.fn(),
      marks: [],
    };
    render(<Timeline timeline={timeline} />);
    expect(screen.getByText("T−1min")).toBeInTheDocument();
    expect(screen.getByText("T+5min 40s")).toBeInTheDocument();
  });
});
