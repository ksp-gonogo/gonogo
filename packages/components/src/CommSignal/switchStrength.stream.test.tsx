import { DelayAuthority } from "@ksp-gonogo/sitrep-client";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { startRigReplay } from "../test/replayRig";
import { CommSignalComponent } from "./index";

const ORBITER = "9f9f0343-ff26-40b5-a8ed-6827ac23cb67";
const LANDER = "bd9910e7-90fc-4f08-89d5-dfc9ef800d72";
const BEFORE_UT = 277760.86000169953;
const SWITCH_UT = 277762.68000170123;

let seq = 0;

function frame(
  topic: string,
  payload: object,
  at: { validAt: number; deliveredAt?: number; source: string },
): string {
  const { validAt, deliveredAt = validAt, source } = at;
  return JSON.stringify({
    type: "stream-data",
    topic,
    payload,
    meta: {
      source,
      validAt,
      deliveredAt,
      seq: ++seq,
      vantage: "ground:Kerbin: KSC",
      active: true,
      staleness: 0,
      timelineEpoch: 3,
      sampleId: seq,
    },
  });
}

function delay(craft: string, oneWaySeconds: number, validAt: number): string {
  return frame(
    "comms.delay",
    { oneWaySeconds, source: 1, meta: { source: `vessel:${craft}` } },
    { validAt, source: "addressed" },
  );
}

function named(vesselId: string, name: string, validAt: number): string {
  return frame(
    "ksp.activeVessel",
    { vesselId, name },
    { validAt, source: "system" },
  );
}

/**
 * What a real game sent for a switch to a craft one light-minute away, in the
 * order it arrived. The strength carries the same game time as the statement
 * that names the craft, and the next one came 30 s of game time later.
 */
const SWITCH = [
  named(ORBITER, "Orbiter", BEFORE_UT),
  delay(ORBITER, 60.068316382006536, BEFORE_UT),
  delay(LANDER, 62.64404810648508, SWITCH_UT),
  named(LANDER, "LanderB", SWITCH_UT),
  frame(
    "comms.signal",
    {
      strength: 0.98138627667652067,
      quantity: 1,
      modelled: false,
      otherPath: false,
      measuredPath: null,
    },
    { validAt: SWITCH_UT, source: "addressed" },
  ),
  frame(
    "comms.link",
    { connected: true, meta: { source: `vessel:${LANDER}` } },
    {
      validAt: 277680.88000162505,
      deliveredAt: SWITCH_UT,
      source: `fleet.${LANDER}`,
    },
  ),
  frame(
    "vessel.comms",
    {
      connected: true,
      signalStrength: 0.9798052762967404,
      signalQuantity: 0,
      controlState: 7,
      meta: { source: `vessel:${LANDER}` },
    },
    {
      validAt: 277680.9400016251,
      deliveredAt: SWITCH_UT,
      source: `fleet.${LANDER}`,
    },
  ),
];

describe("CommNet Signal after a switch to a craft one light-minute away", () => {
  it("shows the strength sent at the moment of the switch, not a dash until it is next sent", () => {
    const replay = startRigReplay(
      { frames: SWITCH },
      { delayAuthority: new DelayAuthority() },
    );
    render(
      <replay.Provider>
        <CommSignalComponent config={{}} id="comms" w={12} h={16} />
      </replay.Provider>,
    );

    act(() => replay.advanceTo(replay.duration));

    expect(document.body.textContent).toContain("Signal98%");
  });
});
