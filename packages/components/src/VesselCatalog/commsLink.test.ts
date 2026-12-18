import {
  CatalogContact,
  RosterCommsControlSource,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { catalogCommsLink } from "./fleet";

describe("catalogCommsLink", () => {
  it("grades a craft in contact by the control its link carries", () => {
    expect(
      catalogCommsLink({
        contact: CatalogContact.InContact,
        commsConnected: true,
        commsControlSource: RosterCommsControlSource.Full,
      }),
    ).toBe("connected");
    expect(
      catalogCommsLink({
        contact: CatalogContact.InContact,
        commsConnected: true,
        commsControlSource: RosterCommsControlSource.Partial,
      }),
    ).toBe("relay");
  });

  it.each([
    CatalogContact.Silent,
    CatalogContact.Overdue,
    CatalogContact.Lost,
    CatalogContact.Gone,
  ])("reads no link for a craft out of contact (%s), whatever control it last reported", (contact) => {
    expect(
      catalogCommsLink({
        contact,
        commsConnected: true,
        commsControlSource: RosterCommsControlSource.Full,
      }),
    ).toBe("none");
  });

  it("reads no link for a crewed craft that has full control and no link home", () => {
    expect(
      catalogCommsLink({
        contact: CatalogContact.InContact,
        commsConnected: false,
        commsControlSource: RosterCommsControlSource.Full,
      }),
    ).toBe("none");
  });

  it("keeps a link nobody has reported unknown, never none", () => {
    expect(catalogCommsLink({})).toBe("unknown");
    expect(catalogCommsLink({ contact: null, commsControlSource: null })).toBe(
      "unknown",
    );
  });
});
