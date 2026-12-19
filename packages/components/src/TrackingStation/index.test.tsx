import { ContributionsProvider, WidgetMetaContext } from "@ksp-gonogo/core";
import { CatalogContact, Quality } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import {
  type StreamFixture,
  setupStreamFixture,
} from "../test/setupStreamFixture";
import { TrackingStationComponent } from "./index";

// `useContributions` needs both contexts mounted, as the app's `WidgetContributions` wrapper provides; without them it silently returns empty.
const CONTRIBUTIONS_META = {
  componentId: "tracking-station",
  contributionSlots: ["tracking-station.vessel-status"] as const,
};

function WithContributions({ children }: { children: ReactNode }) {
  return (
    <WidgetMetaContext.Provider value={CONTRIBUTIONS_META}>
      <ContributionsProvider>{children}</ContributionsProvider>
    </WidgetMetaContext.Provider>
  );
}

// Kerbin's GM: makes the client-side period / true-anomaly derivation land on real numbers so the predicted arc actually renders.
const KERBIN_MU = 3.5316e12;

// A Kerbin parking orbit that encounters the Mun (body index 1); `epoch` equals the pinned view-UT so mean anomaly reads cleanly.
function encounterOrbit() {
  return {
    referenceBodyIndex: 0,
    sma: 8_000_000,
    ecc: 0.4,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 100,
    mu: KERBIN_MU,
    horizon: ANALYTIC_UNBOUNDED_HORIZON,
    encounter: { transitionType: 2, transitionUt: 600, bodyIndex: 1 },
  };
}

// Kerbin as frame root (orbit null) with its GM, so children get a parent mu, plus Mun and Minmus with full orbits and almanac fields.
function kerbinSystem() {
  return {
    bodies: [
      {
        index: 0,
        name: "Kerbin",
        parentIndex: null,
        radius: 600_000,
        gravParameter: KERBIN_MU,
        mass: 5.2915158e22,
        surfaceGravity: 1,
        sphereOfInfluence: 84_159_286,
        rotationPeriod: 21_549.425,
        hasOcean: true,
        atmosphere: {
          depth: 70_000,
          hasOxygen: true,
          seaLevelPressure: 101.325,
        },
        orbit: null,
      },
      {
        index: 1,
        name: "Mun",
        parentIndex: 0,
        radius: 200_000,
        gravParameter: 6.5138398e10,
        rotationPeriod: 138_984.38,
        tidallyLocked: true,
        hasOcean: false,
        atmosphere: null,
        orbit: {
          sma: 12_000_000,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 100,
        },
      },
      {
        index: 2,
        name: "Minmus",
        parentIndex: 0,
        radius: 60_000,
        gravParameter: 1.7658e9,
        hasOcean: false,
        atmosphere: null,
        orbit: {
          sma: 47_000_000,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 100,
        },
      },
    ],
  };
}

describe("TrackingStationComponent", () => {
  let fixture: StreamFixture;

  beforeEach(() => {
    fixture = setupStreamFixture({
      pinnedUt: 100,
      suspendFrames: true,
    });
  });

  function primeStream(orbit?: unknown) {
    act(() => {
      fixture.emit("trackingStation.bodies", kerbinSystem());
      fixture.emit("vessel.identity", {
        vesselId: "v",
        name: "Tester",
        vesselType: 0,
        situation: 3,
        parentBodyIndex: 0,
      });
      if (orbit !== undefined) fixture.emit("vessel.orbit", orbit);
    });
  }

  /** What each contact state may announce: a running countdown must not sit in a live region, overdue and lost are polite. */
  describe("contact state", () => {
    const SILENT = {
      contact: CatalogContact.Silent,
      lastContactUt: 50,
      expectedReturnUt: 400,
      overdueAfterUt: 400,
    };

    async function renderWithContact(contact: Record<string, unknown>) {
      render(
        <fixture.Provider>
          <WithContributions>
            <TrackingStationComponent config={{}} id="sv" />
          </WithContributions>
        </fixture.Provider>,
      );
      primeStream();
      await screen.findAllByText(/Kerbin/i);
      act(() => {
        fixture.emit("trackingStation.catalog", {
          entries: [
            {
              vesselId: "v",
              name: "V",
              vesselType: 0,
              situation: 3,
              ...contact,
            },
          ],
        });
      });
    }

    it("counts down to the expected return without announcing it", async () => {
      await renderWithContact(SILENT);

      // pinned UT 100, expected 400 => 5 minutes out
      const caption = await screen.findByText(/reacquire expected/i);
      expect(caption).toBeInTheDocument();
      // A per-tick clock inside a live region would be read aloud forever.
      expect(caption.closest("[role='status']")).toBeNull();
      expect(caption.closest("[role='status']")).toBeNull();
    });

    it("announces overdue politely, and does not call it lost", async () => {
      await renderWithContact({
        ...SILENT,
        contact: CatalogContact.Overdue,
        expectedReturnUt: 60,
        overdueAfterUt: 60,
      });

      const caption = await screen.findByText(/overdue by/i);
      expect(caption.closest("[role='status']")).not.toBeNull();
      expect(screen.queryByText(/officially lost/i)).toBeNull();
    });

    it("announces an official loss politely", async () => {
      await renderWithContact({ ...SILENT, contact: CatalogContact.Lost });

      const caption = await screen.findByText(/officially lost/i);
      expect(caption.closest("[role='status']")).not.toBeNull();
    });

    it("shows no countdown for a craft with no expected return", async () => {
      await renderWithContact({
        ...SILENT,
        expectedReturnUt: null,
        overdueAfterUt: null,
      });

      expect(await screen.findByText(/no contact/i)).toBeInTheDocument();
      expect(screen.queryByText(/reacquire expected/i)).toBeNull();
      expect(screen.queryByText(/overdue/i)).toBeNull();
    });
  });

  it("goes out to the system's root body from a planet, and Reset view comes back", async () => {
    const user = userEvent.setup();
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{}} id="sv" />
      </fixture.Provider>,
    );
    act(() => {
      const { bodies } = kerbinSystem();
      fixture.emit("trackingStation.bodies", {
        bodies: [
          ...bodies.map((b) => (b.index === 0 ? { ...b, parentIndex: 3 } : b)),
          {
            index: 3,
            name: "Sun",
            parentIndex: null,
            radius: 261_600_000,
            gravParameter: 1.172e18,
            hasOcean: false,
            atmosphere: null,
            orbit: null,
          },
        ],
      });
      fixture.emit("vessel.identity", {
        vesselId: "v",
        name: "Tester",
        vesselType: 0,
        situation: 3,
        parentBodyIndex: 0,
      });
    });
    await screen.findByText(/Frame: Kerbin/);

    await user.click(screen.getByRole("button", { name: "System view" }));
    expect(await screen.findByText(/Frame: Sun/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "System view" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reset view" }));
    expect(await screen.findByText(/Frame: Kerbin/)).toBeInTheDocument();
  });

  it("waits for body data before rendering anything", () => {
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{}} id="sv" />
      </fixture.Provider>,
    );
    expect(screen.getByText(/Waiting for body data/i)).toBeInTheDocument();
  });

  it("renders the almanac panel for the vessel's body when nothing is hovered", async () => {
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{}} id="sv" />
      </fixture.Provider>,
    );
    primeStream();
    // "Kerbin" in both the SVG parent label and the almanac title confirms the panel landed on the vessel's body.
    await waitFor(() =>
      expect(screen.getAllByText("Kerbin").length).toBeGreaterThanOrEqual(2),
    );
  });

  it("renders almanac fields when they're available", async () => {
    const { container } = render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    primeStream();
    await waitFor(() => expect(screen.getByText("Radius")).toBeInTheDocument());

    // Assert the values, not just the labels, so the SI ladders are covered.
    await waitFor(() => expect(visibleText(container)).toContain("600.0 km"));
    // Kerbin's mass, derived from mu. 5.29e22 kg is 5.29e25 g, so Yg, not Zg.
    expect(visibleText(container)).toMatch(/52\.\d+ Yg/);
  });

  it("renders the child bodies of the frame in the diagram", async () => {
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    primeStream();
    // Mun + Minmus are Kerbin's children (parentIndex 0), drawn in the diagram.
    await waitFor(() =>
      expect(screen.getAllByText("Minmus").length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText("Mun").length).toBeGreaterThan(0);
  });

  it("client-propagates the current orbit into a predicted arc from vessel.orbit + view-UT", async () => {
    const { container } = render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    primeStream(encounterOrbit());
    // The single client-reconstructed conic renders as one predicted arc; the post-encounter conic is not on the wire.
    await waitFor(() =>
      expect(container.querySelectorAll("path").length).toBeGreaterThanOrEqual(
        1,
      ),
    );
  });

  it("renders without crashing on a hyperbolic (escape) orbit", async () => {
    // ecc >= 1 makes the Kepler solver throw, which the derivation must degrade to null scalars rather than crash the widget.
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    primeStream({
      referenceBodyIndex: 0,
      sma: -8_000_000, // negative sma: a hyperbolic conic
      ecc: 1.3,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 100,
      mu: KERBIN_MU,
      horizon: ANALYTIC_UNBOUNDED_HORIZON,
      encounter: { transitionType: 3, transitionUt: 600, bodyIndex: 1 },
    });
    // The widget rendered, and the escape surfaces from the raw `vessel.orbit.encounter` scalar.
    await waitFor(() =>
      expect(screen.getByText(/next escape:\s*Mun/i)).toBeInTheDocument(),
    );
  });

  it("surfaces the next encounter body in the subtitle from vessel.orbit.encounter", async () => {
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    primeStream(encounterOrbit());
    await waitFor(() =>
      expect(screen.getByText(/next encounter:\s*Mun/i)).toBeInTheDocument(),
    );
  });

  // The vessel marker must never fabricate a position: no `vessel.orbit` sample, or a non-numeric `sma`, draws nothing rather than a dot at the origin.
  it("draws no vessel marker before vessel.orbit has ever been emitted", async () => {
    const { container } = render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    // primeStream() with no orbit arg never emits vessel.orbit at all.
    primeStream();
    await waitFor(() =>
      expect(screen.getAllByText("Kerbin").length).toBeGreaterThanOrEqual(1),
    );
    expect(container.querySelectorAll("[data-vessel-mark]")).toHaveLength(0);
  });

  it("draws the craft held at its last place, not at periapsis, when its orbit is held and nothing solves it", async () => {
    const { container } = render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    primeStream();
    act(() => {
      // A quarter of the way round a circular orbit, on a loaded craft: the model declines under physics, so once the link drops nothing solves the orbit.
      fixture.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 0,
          sma: 8_000_000,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: Math.PI / 2,
          epoch: 100,
          mu: KERBIN_MU,
          horizon: ANALYTIC_UNBOUNDED_HORIZON,
        },
        { quality: Quality.Loaded },
      );
    });
    await waitFor(() =>
      expect(container.querySelectorAll("[data-vessel-mark]")).toHaveLength(1),
    );
    act(() => {
      fixture.store.setTransportConnected(false);
      fixture.store.beginFrame();
    });
    await waitFor(() =>
      expect(fixture.store.sampleReading("vessel.orbit").state).toBe("held"),
    );
    const mark = container.querySelector("[data-vessel-mark]");
    expect(mark).toHaveAttribute("data-vessel-mark", "held");
    // Periapsis lies along the x axis from the body; a quarter of the way round is off it.
    const [x, y] = (mark?.getAttribute("transform") ?? "")
      .replace(/^translate\(|\)$/g, "")
      .split(" ")
      .map(Number);
    expect(Math.abs(y)).toBeGreaterThan(Math.abs(x));
    await act(async () => {});
  });

  it("draws exactly one vessel marker, at a real (non-origin) position, once vessel.orbit lands", async () => {
    const { container } = render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    primeStream({
      referenceBodyIndex: 0,
      sma: 8_000_000,
      ecc: 0.4,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 100,
      mu: KERBIN_MU,
      horizon: ANALYTIC_UNBOUNDED_HORIZON,
    });
    await waitFor(() => {
      const dots = container.querySelectorAll("[data-vessel-mark]");
      expect(dots).toHaveLength(1);
      const [dot] = Array.from(dots);
      // The kit's vessel mark carries its point as the group's translate.
      const [x, y] = (dot.getAttribute("transform") ?? "")
        .replace(/^translate\(|\)$/g, "")
        .split(" ")
        .map(Number);
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(x !== 0 || y !== 0).toBe(true);
    });
  });

  /** The next-apsis countdown is withheld wherever the orbit model refuses to advance the elements, as under physics where they are osculating. */
  describe("the next-apsis countdown", () => {
    const orbit = {
      referenceBodyIndex: 0,
      sma: 8_000_000,
      ecc: 0.4,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0.5,
      epoch: 100,
      mu: KERBIN_MU,
      horizon: ANALYTIC_UNBOUNDED_HORIZON,
    };
    const scene = (quality: number) => {
      render(
        <fixture.Provider>
          <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
        </fixture.Provider>,
      );
      primeStream();
      act(() => {
        fixture.emit("vessel.orbit", orbit, { quality });
      });
    };

    it("counts down to the next apsis while the craft is on rails", async () => {
      scene(0);
      await waitFor(() => expect(visibleText()).toMatch(/Next (Ap|Pe)/));
    });

    it("withholds it while the craft is under physics", async () => {
      scene(1);
      await waitFor(() =>
        expect(screen.getAllByText("Kerbin").length).toBeGreaterThanOrEqual(1),
      );
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      });
      expect(visibleText()).not.toMatch(/Next (Ap|Pe)/);
    });
  });
});
