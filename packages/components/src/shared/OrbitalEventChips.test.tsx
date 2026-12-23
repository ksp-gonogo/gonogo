import {
  PropagationHorizonKind,
  Quality,
  TrajectoryKind,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { OrbitalEventChips } from "./OrbitalEventChips";

/** An orbit whose SOI transition, an absolute UT, is twenty minutes after the view time. */
const VIEW_UT = 1_000_000;
const TRANSITION_UT = VIEW_UT + 1200;

function mountAt(
  transitionUt: number,
  // TransitionType.Encounter is 2: from Kerbin, into the Mun.
  transition = { referenceBodyIndex: 1, transitionType: 2, bodyIndex: 2 },
) {
  const fixture = setupStreamFixture({
    pinnedUt: VIEW_UT,
    suspendFrames: true,
  });
  const view = render(
    <fixture.Provider>
      <OrbitalEventChips />
    </fixture.Provider>,
  );
  // With the clock suspended each emit publishes, and renders, on the spot.
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [
        { name: "Kerbin", index: 1 },
        { name: "Mun", index: 2 },
      ],
    });
    fixture.emit("vessel.orbit", {
      referenceBodyIndex: transition.referenceBodyIndex,
      sma: 700_000,
      ecc: 0,
      inc: 0,
      lan: null,
      argPe: null,
      meanAnomalyAtEpoch: 0,
      epoch: VIEW_UT,
      mu: 3.5316e12,
      encounter: {
        transitionType: transition.transitionType,
        transitionUt,
        bodyIndex: transition.bodyIndex,
      },
      patches: [],
    });
  });
  return { fixture, view };
}

describe("OrbitalEventChips", () => {
  it("counts down the time REMAINING to an encounter, not the UT it happens at", async () => {
    mountAt(TRANSITION_UT);

    await screen.findByText(/ENC/);
    const text = visibleText();
    expect(text).toMatch(/20:00|20m/);
    expect(text).not.toContain("1000");
  });

  it("says a craft down on the water has splashed down", async () => {
    const { fixture } = mountAt(TRANSITION_UT);
    act(() => {
      fixture.emit("vessel.identity", { vesselId: "v1", situation: 1 });
    });

    expect(await screen.findByText("SPLASHED")).toBeInTheDocument();
    expect(screen.queryByText("LANDED")).toBeNull();
  });

  it("says an escape leads to the body it names, which is the one entered", async () => {
    // TransitionType.Escape is 3: the encounter's body is Kerbin, the body entered on leaving the Mun.
    mountAt(TRANSITION_UT, {
      referenceBodyIndex: 2,
      transitionType: 3,
      bodyIndex: 1,
    });

    await screen.findByText("ESCAPE TO");
    expect(visibleText()).toMatch(/escape to\s*kerbin/i);
  });

  it("shows nothing at all once the transition is in the past", () => {
    /* The apsis chip goes too: past the transition these elements describe the
       body the craft has left. The test above is the control that shows the
       same scene renders chips. */
    mountAt(VIEW_UT - 60);

    expect(visibleText()).toBe("");
  });
});

describe("OrbitalEventChips on a circular orbit", () => {
  it.each([
    { ecc: 0.0000002, shown: false },
    { ecc: 0.001, shown: true },
  ])("at eccentricity $ecc names a next apsis: $shown", async ({
    ecc,
    shown,
  }) => {
    const { fixture } = mountAt(TRANSITION_UT);
    act(() => {
      fixture.emit("vessel.orbit", {
        referenceBodyIndex: 1,
        sma: 700_000,
        ecc,
        inc: 0,
        lan: 0,
        argPe: 137,
        meanAnomalyAtEpoch: 1,
        epoch: VIEW_UT,
        mu: 3.5316e12,
        horizon: {
          kind: PropagationHorizonKind.Unbounded,
          trajectoryKind: TrajectoryKind.Analytic,
        },
        encounter: {
          transitionType: 2,
          transitionUt: TRANSITION_UT,
          bodyIndex: 2,
        },
        patches: [],
      });
    });

    await screen.findByText(/ENC/);
    if (shown) expect(visibleText()).toMatch(/(Ap|Pe) ·/);
    else expect(visibleText()).not.toMatch(/(Ap|Pe) ·/);
    await act(async () => {});
  });
});

describe("OrbitalEventChips under signal delay", () => {
  it("counts down from the received edge, with the conic's figure for the craft's present beside it", async () => {
    const owlt = 240;
    const fixture = setupStreamFixture({
      delaySeconds: owlt,
      suspendFrames: true,
    });
    render(
      <fixture.Provider>
        <OrbitalEventChips />
      </fixture.Provider>,
    );
    // The frames left the craft a light-time before its present of VIEW_UT.
    const meta = {
      validAt: VIEW_UT - owlt,
      deliveredAt: VIEW_UT,
      quality: Quality.OnRails,
    };
    act(() => {
      fixture.emit(
        "trackingStation.bodies",
        {
          bodies: [
            { name: "Kerbin", index: 1 },
            { name: "Mun", index: 2 },
          ],
        },
        meta,
      );
      fixture.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 1,
          sma: 700_000,
          ecc: 0,
          inc: 0,
          lan: null,
          argPe: null,
          meanAnomalyAtEpoch: 0,
          epoch: VIEW_UT - owlt,
          mu: 3.5316e12,
          horizon: {
            kind: PropagationHorizonKind.Unbounded,
            trajectoryKind: TrajectoryKind.Analytic,
          },
          encounter: {
            transitionType: 2,
            transitionUt: TRANSITION_UT,
            bodyIndex: 2,
          },
          patches: [],
        },
        meta,
      );
      fixture.emitFrame();
    });

    await screen.findByText(/ENC/);
    const modelled = document.querySelector("[data-held]");
    expect(modelled?.textContent).toMatch(/20m/);
    expect(modelled?.querySelector("[data-held-mark]")).not.toBeNull();
    expect(visibleText()).not.toMatch(/24m/);
  });

  it("names what the encounter chip's label stands for, to the keyboard as well as the pointer", async () => {
    const { view } = mountAt(TRANSITION_UT);

    const chip = (await screen.findByText("ENC")).closest("[tabindex]");
    expect(chip).toHaveAttribute(
      "aria-description",
      "Sphere of influence encounter",
    );
    await expectNoA11yViolations(view.container);
  });
});
