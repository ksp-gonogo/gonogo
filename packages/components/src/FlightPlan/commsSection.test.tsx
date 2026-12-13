import type { PlanningContacts } from "@ksp-gonogo/core";
import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import {
  ContactFigures,
  contactsReason,
  outOfContactLabel,
} from "./commsSection";
import { relayNotice } from "./relayNotice";

const contacts = (state: PlanningContacts["state"]): PlanningContacts => ({
  state,
  body: "Kerbin",
  spans: [],
  stations: [],
  relays: [],
  trace: [],
  uncertain: [],
  delay: [],
  linkRate: [],
  coveredSeconds: 0,
  contactSeconds: 0,
  lossCount: 0,
  longestGapSeconds: 0,
  flightEnds: false,
});

describe("the Planning Comms section", () => {
  it("says other craft are assumed to keep their charge only where one carries the signal somewhere in the flight", () => {
    const span = (inContact: boolean) => ({ startUt: 0, endUt: 60, inContact });
    expect(relayNotice(undefined)).toBeUndefined();
    expect(relayNotice(contacts("ready"))).toBeUndefined();
    expect(
      relayNotice({
        ...contacts("ready"),
        relays: [{ name: "Mun Probe", spans: [span(false)] }],
      }),
    ).toBeUndefined();
    expect(
      relayNotice({
        ...contacts("ready"),
        relays: [{ name: "Mun Probe", spans: [span(false), span(true)] }],
      })?.label,
    ).toBe("Other craft are assumed to keep their charge");
  });

  it("names why it has no figures", () => {
    expect(contactsReason(undefined)).toBe("No predicted run");
    expect(contactsReason(contacts("no-antenna"))).toBe("No antenna");
    expect(contactsReason(contacts("no-model"))).toBe("No comms model");
    expect(contactsReason(contacts("no-stations"))).toBe("No ground station");
    expect(contactsReason(contacts("not-heard"))).toBe("Not known yet.");
    expect(contactsReason(contacts("ready"))).toBeUndefined();
  });

  it("says the figures are not known yet, not that there is no run, while a run that has flown waits for its contacts", () => {
    expect(contactsReason(undefined, true)).toBe("Not known yet.");
    expect(contactsReason(undefined, false)).toBe("No predicted run");
    /* A finding about the craft or the comms model is the same whether or not the run has flown. */
    expect(contactsReason(contacts("no-antenna"), true)).toBe("No antenna");
    expect(contactsReason(contacts("ready"), true)).toBeUndefined();
  });

  it("writes how long a step is out of contact, and nothing when it is in contact throughout", () => {
    const ready: PlanningContacts = {
      ...contacts("ready"),
      spans: [
        { startUt: 0, endUt: 100, inContact: true },
        { startUt: 100, endUt: 220, inContact: false },
        { startUt: 220, endUt: 400, inContact: true },
      ],
    };
    expect(outOfContactLabel(ready, { from: 50, to: 400 })).toBe("2min");
    expect(outOfContactLabel(ready, { from: 150, to: 180 })).toBe("30s");
    expect(outOfContactLabel(ready, { from: 0, to: 90 })).toBeUndefined();
    expect(outOfContactLabel(undefined, { from: 0, to: 90 })).toBeUndefined();
    expect(
      outOfContactLabel(contacts("no-antenna"), { from: 0, to: 90 }),
    ).toBeUndefined();
  });
});

describe("the Comms section's figures", () => {
  const written = (figures: Partial<PlanningContacts>) =>
    render(<ContactFigures contacts={{ ...contacts("ready"), ...figures }} />)
      .container.textContent ?? "";

  it("are not zeros for a flight none of which has been swept", () => {
    expect(written({})).not.toMatch(/0/);
  });

  it("are not zeros where the unknown stretches leave a rounding remainder", () => {
    expect(
      written({ coveredSeconds: 1e-9, notKnown: [{ from: 0, to: 600 }] }),
    ).not.toMatch(/0/);
  });

  it("are written where the flight is known and never in contact", () => {
    expect(written({ coveredSeconds: 600, lossCount: 1 })).toContain("0s");
  });
});
