import { value } from "@ksp-gonogo/sitrep-sdk";
import "./chargeRate";
import { render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { chargeRun } from "./__fixtures__/chargeRun";
import { ChargeTrendBox, chargeTrendBadges } from "./ChargeTrendBox";
import { type ChargeTrend, chargeOutlook } from "./chargeTrend";

describe("chargeOutlook", () => {
  it("is absent with no run, no instant, or a run that keeps no charge", () => {
    const run = chargeRun([
      [1000, 100],
      [2000, 100],
    ]);
    expect(chargeOutlook(undefined, 1000, 200)).toBeUndefined();
    expect(chargeOutlook(run, undefined, 200)).toBeUndefined();
    expect(chargeOutlook(run, 3000, 200)).toBeUndefined();
    expect(
      chargeOutlook({ ...run, storeAt: () => undefined }, 1000, 200),
    ).toBeUndefined();
  });

  it("gives the time to the predicted loss of power, however the charge is moving now", () => {
    /* Full and holding in sunlight, then four units a second in shadow from 1600. */
    const run = chargeRun(
      [
        [1000, 200],
        [1600, 200],
        [1650, 0],
        [2000, 0],
      ],
      { emptyAt: [1650] },
    );
    expect(chargeOutlook(run, 1000, 200)).toMatchObject({
      stored: 200,
      runsOut: true,
      trend: { direction: "draining", secondsToEmpty: 650, atLimit: false },
    });
  });

  it("says since when the charge has been gone once the loss is behind now", () => {
    const run = chargeRun(
      [
        [1000, 100],
        [1050, 0],
        [2000, 0],
      ],
      { emptyAt: [1050] },
    );
    const held = chargeOutlook(run, 1200, 200, { caption: "held" });
    expect(held?.trend).toMatchObject({
      direction: "draining",
      atLimit: true,
      modelled: true,
      modelledCaption: "held",
    });
    expect(Number(held?.trend.emptySinceUt)).toBe(1050);
    expect(held?.stored).toBe(0);
  });

  it("says nothing of a store the run has empty while a current report has charge in it", () => {
    const run = chargeRun(
      [
        [1000, 100],
        [1050, 0],
        [2000, 0],
      ],
      { emptyAt: [1050] },
    );
    expect(chargeOutlook(run, 1200, 200, undefined, 16)).toBeUndefined();
    /* A report at zero agrees with the run, and one still ahead of the loss keeps its time. */
    expect(chargeOutlook(run, 1200, 200, undefined, 0)?.trend).toMatchObject({
      direction: "draining",
      atLimit: true,
    });
    expect(chargeOutlook(run, 1040, 200, undefined, 16)?.trend).toMatchObject({
      secondsToEmpty: 10,
    });
  });

  it("reads a store whose reports are falling as draining, never as filling or level, where the run has it last the shadow", () => {
    /*
     * The run of a craft in Kerbin's shadow with 96.8 of 150 units: it has the
     * store fall to 65.8 by sunrise eight minutes on and fill 25 minutes on,
     * while the reports give 0.17 a second leaving the store.
     */
    const run = chargeRun(
      [
        [0, 96.8],
        [480, 65.8],
        [540, 65.8],
        [1517, 150],
        [1800, 150],
      ],
      { fullAt: [1517] },
    );
    expect(chargeOutlook(run, 500, 150)?.trend).toMatchObject({
      direction: "charging",
      secondsToFull: 1017,
    });
    const falling = chargeOutlook(run, 0, 150, undefined, 96.5, -0.17);
    expect(falling?.trend).toEqual({
      direction: "draining",
      secondsToEmpty: undefined,
      secondsToFull: undefined,
      atLimit: false,
    });
    expect(chargeTrendBadges(falling?.trend)?.[0].label).toBe("Draining");
    expect(
      render(<ChargeTrendBox trend={falling?.trend} />).container.textContent,
    ).toBe("Chargedraining, predicted");
    /* Level in the run at sunrise, and still falling in the reports. */
    expect(
      chargeOutlook(run, 500, 150, undefined, 14.7, -0.17)?.trend.direction,
    ).toBe("draining");
    /* A loss of power the run has ahead keeps its time. */
    const dying = chargeRun(
      [
        [0, 96.8],
        [570, 0],
        [1800, 0],
      ],
      { emptyAt: [570] },
    );
    expect(
      chargeOutlook(dying, 0, 150, undefined, 96.5, -0.17)?.trend,
    ).toMatchObject({ secondsToEmpty: 570 });
  });

  it("reads a held store the run has falling now as draining, though the run fills it after the shadow", () => {
    /* 924 of 960 units in shadow during a blackout, with the store full 1020 s on. */
    const run = chargeRun(
      [
        [1000, 924],
        [1500, 844],
        [2020, 960],
      ],
      { fullAt: [2020] },
    );
    const held = { caption: "held" };
    expect(chargeOutlook(run, 1000, 960, held)?.trend).toMatchObject({
      direction: "draining",
      secondsToFull: undefined,
      secondsToEmpty: undefined,
    });
    /* Once the run has it rising, the time to full is given. */
    expect(chargeOutlook(run, 1600, 960, held)?.trend).toMatchObject({
      direction: "charging",
      secondsToFull: 420,
    });
  });

  it("gives the time to full while the store fills and no loss is ahead", () => {
    const run = chargeRun(
      [
        [1000, 100],
        [1025, 200],
        [2000, 200],
      ],
      { fullAt: [1025] },
    );
    expect(chargeOutlook(run, 1000, 200)).toMatchObject({
      runsOut: false,
      trend: { direction: "charging", secondsToFull: 25 },
    });
    expect(chargeOutlook(run, 1500, 200)?.trend).toMatchObject({
      direction: "charging",
      secondsToFull: undefined,
      atLimit: true,
    });
  });

  it("reads a store a current report has full as full, never a time to full the run is still behind on", () => {
    /* The live check: the game at 150 of 150 and a run still filling from 141, full 57 s on. */
    const run = chargeRun(
      [
        [1000, 141],
        [1057, 150],
        [2000, 150],
      ],
      { fullAt: [1057] },
    );
    expect(chargeOutlook(run, 1000, 150, undefined, 150, 0)?.trend).toEqual({
      direction: "charging",
      secondsToEmpty: undefined,
      secondsToFull: undefined,
      atLimit: true,
    });
    /* A report short of full keeps the run's time. */
    expect(
      chargeOutlook(run, 1000, 150, undefined, 141, 0.11)?.trend,
    ).toMatchObject({ secondsToFull: 57 });
  });

  it("gives a direction and no time when the charge neither runs out nor fills in the run", () => {
    const falling = chargeRun([
      [1000, 150],
      [2000, 50],
    ]);
    expect(chargeOutlook(falling, 1000, 200)).toMatchObject({
      runsOut: false,
      trend: {
        direction: "draining",
        secondsToEmpty: undefined,
        atLimit: false,
      },
    });
    const level = chargeRun([
      [1000, 150],
      [2000, 150],
    ]);
    expect(chargeOutlook(level, 1000, 200)?.trend.direction).toBe("steady");
  });
});

describe("a store whose net flow reads as 0.00", () => {
  /** What the badge and the box say of a trend. */
  const words = (trend: ChargeTrend | undefined) => ({
    badge: chargeTrendBadges(trend)?.[0].label,
    box: render(<ChargeTrendBox trend={trend} />).container.textContent,
  });

  it("is steady and holding in a loss of contact, though the run has it creep up", () => {
    /* A craft dark for 15 minutes at 33 of 55, which its run has gain 0.4 in that time. */
    const run = chargeRun([
      [0, 33],
      [900, 33.4],
      [1800, 33.8],
    ]);
    const { trend } = chargeOutlook(run, 900, 55, { caption: "held" }) ?? {};
    expect(trend).toMatchObject({ direction: "steady", atLimit: false });
    expect(words(trend)).toEqual({
      badge: "Steady",
      box: "Chargeholding, held",
    });
  });

  it("is full, not draining, where the store reads as its capacity", () => {
    /* Recorded with SAS holding the craft still. */
    const run = chargeRun([
      [0, 54.98669],
      [1800, 54.93],
    ]);
    const { trend } =
      chargeOutlook(run, 10, 55, undefined, 54.98669, -3.2054e-5) ?? {};
    expect(trend).toMatchObject({ direction: "charging", atLimit: true });
    expect(words(trend)).toEqual({
      badge: "Full",
      box: "Chargefull, predicted",
    });
  });

  it("is steady, not draining, short of full", () => {
    /* Recorded with the craft still again after a turn. */
    const run = chargeRun([
      [0, 32.958],
      [1800, 32.7],
    ]);
    const { trend } =
      chargeOutlook(run, 10, 55, undefined, 32.958, -0.00014) ?? {};
    expect(words(trend)).toEqual({
      badge: "Steady",
      box: "Chargeholding, predicted",
    });
  });

  it("still gives the time of a slow drain that runs out inside the run", () => {
    const run = chargeRun(
      [
        [0, 4],
        [1000, 0],
        [1800, 0],
      ],
      { emptyAt: [1000] },
    );
    expect(
      chargeOutlook(run, 0, 55, undefined, 4, -0.004)?.trend,
    ).toMatchObject({ direction: "draining", secondsToEmpty: 1000 });
  });

  it("is draining again from the first flow that reads as one", () => {
    const run = chargeRun([
      [0, 33],
      [1800, 20],
    ]);
    const at = (net: number) =>
      chargeOutlook(run, 0, 55, undefined, 33, net)?.trend.direction;
    expect(at(-0.0049)).toBe("steady");
    expect(at(-0.0051)).toBe("draining");
    expect(at(0.0051)).toBe("charging");
  });
});

describe("ChargeTrendBox", () => {
  const none = { secondsToEmpty: undefined, secondsToFull: undefined };

  it("draws nothing with no trend", () => {
    expect(
      render(<ChargeTrendBox trend={undefined} />).container.textContent,
    ).toBe("");
  });

  it("shows the time to empty while draining", () => {
    render(
      <ChargeTrendBox
        trend={{
          ...none,
          direction: "draining",
          secondsToEmpty: 436,
          atLimit: false,
        }}
      />,
    );
    expect(screen.getByText(/empty in/).textContent).toContain("7min 16s");
  });

  it("shows the time to full while charging", () => {
    render(
      <ChargeTrendBox
        trend={{
          ...none,
          direction: "charging",
          secondsToFull: 90,
          atLimit: false,
        }}
      />,
    );
    expect(screen.getByText(/full in/).textContent).toContain("1min 30s");
  });

  it("says charging, not full, for a store that rises with no time to give", () => {
    const { container } = render(
      <ChargeTrendBox
        trend={{ ...none, direction: "charging", atLimit: false }}
      />,
    );
    expect(container.textContent).toBe("Chargecharging, predicted");
  });

  it("says holding when level and full when already full, with no time", () => {
    const { container, rerender } = render(
      <ChargeTrendBox
        trend={{ ...none, direction: "steady", atLimit: false }}
      />,
    );
    expect(container.textContent).toContain("holding");
    rerender(
      <ChargeTrendBox
        trend={{ ...none, direction: "charging", atLimit: true }}
      />,
    );
    expect(container.textContent).not.toContain(" in ");
    expect(container.textContent).toContain("full");
  });
});

describe("chargeTrendBadges", () => {
  const none = { secondsToEmpty: undefined, secondsToFull: undefined };

  it("is absent with no trend", () => {
    expect(chargeTrendBadges(undefined)).toBeUndefined();
  });

  it("reads a drain as the time to empty, in the warning tone", () => {
    expect(
      chargeTrendBadges({
        direction: "draining",
        ...none,
        secondsToEmpty: 450,
        atLimit: false,
      }),
    ).toMatchObject([
      { label: expect.stringMatching(/^Empty in 7/), tone: "warn" },
    ]);
  });

  it("writes a fractional time to empty the same on the badge and in the charge box", () => {
    const trend = {
      ...none,
      direction: "draining" as const,
      secondsToEmpty: 187.5,
      atLimit: false,
    };
    render(<ChargeTrendBox trend={trend} />);
    const box = screen.getByText(/empty in/).textContent ?? "";
    const badge = chargeTrendBadges(trend)?.[0].label ?? "";
    expect(box.replace(/^empty in /, "")).toBe("3min 7s");
    expect(badge.replace(/^Empty in /, "")).toBe("3min 7s");
  });

  it("reads a measured zero as empty, in the red tone", () => {
    expect(
      chargeTrendBadges({ direction: "draining", ...none, atLimit: true }),
    ).toMatchObject([{ label: "Empty", tone: "nogo" }]);
  });

  it("marks a carried-forward time as approximate and blue, and a crossed zero as likely empty", () => {
    expect(
      chargeTrendBadges({
        direction: "draining",
        ...none,
        secondsToEmpty: 790,
        atLimit: false,
        modelled: true,
      }),
    ).toMatchObject([
      { label: expect.stringMatching(/^Empty in ~13/), tone: "info" },
    ]);
    expect(
      chargeTrendBadges({
        direction: "draining",
        ...none,
        atLimit: true,
        modelled: true,
        emptySinceUt: value("ut", 5),
      }),
    ).toMatchObject([{ label: "Likely empty", tone: "nogo" }]);
  });

  it("names a charge and a level store by their direction", () => {
    expect(
      chargeTrendBadges({ direction: "charging", ...none, atLimit: false }),
    ).toMatchObject([{ label: "Charging", tone: "go" }]);
  });
});
