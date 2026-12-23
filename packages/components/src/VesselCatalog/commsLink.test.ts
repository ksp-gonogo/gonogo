import {
  CatalogContact,
  RosterCommsControlSource,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { catalogCommsLink, catalogRoute } from "./fleet";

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

describe("catalogRoute", () => {
  const linked = {
    contact: CatalogContact.InContact,
    commsConnected: true,
    commsControlSource: null,
  };

  it("reads the route from its hops, for a craft whose control is not read", () => {
    expect(
      catalogRoute({ ...linked, commsRouteHops: value("count", 1) }),
    ).toEqual({ link: "direct", hops: 1 });
    expect(
      catalogRoute({ ...linked, commsRouteHops: value("count", 3) }),
    ).toEqual({ link: "relay", hops: 3 });
  });

  it("keeps a craft nobody has reported unknown", () => {
    expect(catalogRoute({})).toEqual({ link: "unknown", hops: null });
  });
});
