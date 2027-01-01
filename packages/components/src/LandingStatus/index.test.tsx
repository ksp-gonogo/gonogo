import {
  DashboardItemContext,
  getComponent,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import "../OrbitView";
import { LandingStatusComponent } from "./index";

settlePathRequest();

/** A mostly-horizontal descent must not report a survivable burn-now touchdown: real physics through the stream pipeline, asserted at the DOM. */

const MUN = { index: 3, name: "Mun", radius: 200_000, mu: 6.5138398e10 };
const MINMUS = { index: 5, name: "Minmus", radius: 60_000, mu: 1.7658e9 };
const KERBIN = { index: 1, name: "Kerbin", radius: 600_000, mu: 3.5316e12 };

/** A planet-pack body absent from the stock table; every fact here is one `trackingStation.bodies` reports. */
const EARTH = {
  index: 1,
  name: "Earth",
  radius: 6_371_000,
  mu: 3.986004418e14,
  atmosphere: { depth: 140_000 },
};

function emitVessel(
  stream: ReturnType<typeof setupStreamFixture>,
  opts: {
    body: {
      index: number;
      name: string;
      radius: number;
      mu: number;
      /** The nested block `trackingStation.bodies` carries; `null` is the host saying airless. */
      atmosphere?: { depth: number } | null;
    };
    quality: number;
    descent?: {
      heightFromTerrain: number;
      verticalSpeed: number;
      surfaceSpeed: number;
      /** Metres above sea level; the descent default is sea level. */
      altitudeAsl?: number;
    };
    availableThrust?: number;
    /** The thrust the engines are giving now, kN; zero when omitted. */
    currentThrust?: number;
    /** Situation ordinal (0 = Landed, 6 = SubOrbital, the descending default). */
    situation?: number;
    /** The conic the craft flies, replacing the default near-circular one. */
    orbit?: { sma: number; ecc: number; meanAnomalyAtEpoch: number };
  },
) {
  stream.emit("trackingStation.bodies", {
    bodies: [
      {
        name: opts.body.name,
        index: opts.body.index,
        parentIndex: 0,
        radius: opts.body.radius,
        gravParameter: opts.body.mu,
        ...(opts.body.atmosphere === undefined
          ? {}
          : { atmosphere: opts.body.atmosphere }),
        orbit: null,
      },
    ],
  });
  stream.emit("vessel.identity", {
    vesselId: "test-vessel",
    name: "Test Vessel",
    vesselType: 0,
    situation: opts.situation ?? 6,
    parentBodyIndex: opts.body.index,
    launchUt: null,
  });
  stream.emit(
    "vessel.orbit",
    {
      referenceBodyIndex: opts.body.index,
      sma: opts.orbit?.sma ?? 250_000,
      // A craft with a descent to report is on an arc that meets the surface, not in an orbit that clears it.
      ecc: opts.orbit?.ecc ?? (opts.descent ? 0.3 : 0.01),
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: opts.orbit?.meanAnomalyAtEpoch ?? 0,
      epoch: 10,
      mu: opts.body.mu,
    },
    { quality: opts.quality },
  );
  if (opts.descent) {
    stream.emit("vessel.flight", {
      latitude: 0,
      longitude: 0,
      altitudeAsl: opts.descent.altitudeAsl ?? 0,
      altitudeTerrain: opts.descent.heightFromTerrain,
      verticalSpeed: -opts.descent.verticalSpeed,
      surfaceSpeed: opts.descent.surfaceSpeed,
      orbitalSpeed: opts.descent.surfaceSpeed,
      atmDensity: 0,
    });
  }
  if (opts.availableThrust !== undefined) {
    stream.emit("vessel.propulsion", {
      totalMass: 1,
      dryMass: 0.5,
      currentThrust: opts.currentThrust ?? 0,
      availableThrust: opts.availableThrust,
    });
  }
}

describe("the flight gate Landing Status stands behind", () => {
  it("is held open by the crash a flight ended in, and no other flight widget is", () => {
    expect(getComponent("landing-status")?.channels).toContain("vessel.flight");
    expect(getComponent("landing-status")?.heldOpenBy).toEqual([
      "crash-ending",
    ]);
    // Orbit View stays behind the gate, crash on record or not.
    expect(getComponent("orbit-view")?.channels).toContain("vessel.orbit");
    expect(getComponent("orbit-view")?.heldOpenBy).toBeUndefined();
  });
});

const REFUSED_PATH = {
  solved: false,
  stillWorking: false,
  refusal: "No propagation provider is installed.",
};

/** A coast the provider answers with: the radius against the instant, relative to the body at `centreBodyIndex`. */
function coastPath(centreBodyIndex: number, radii: [ut: number, r: number][]) {
  return {
    solved: true,
    seededAtUt: radii[0][0],
    stillWorking: false,
    path: {
      solved: true,
      kind: 2,
      centreBodyIndex,
      stillWorking: false,
      reachedUt: radii[radii.length - 1][0],
      states: radii.map(([ut, r]) => ({
        ut,
        x: r,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      })),
    },
  };
}

describe("LandingStatusComponent", () => {
  // A spec replays its scenario inside one rolling second, so the contribution budgets are reset between tests rather than raised.
  let stream: ReturnType<typeof setupStreamFixture>;

  // jsdom lays nothing out, so charts need a told size or every assertion is made against an empty frame.
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    stream = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
    // No propagation provider unless a test elects one: the ask is refused rather than left hanging.
    stream.transport.setCommandHandler(() => REFUSED_PATH);
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    restoreResizeObserver();
  });

  function renderWidget(size?: { w: number; h: number }) {
    return render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent
              config={{}}
              id="land"
              w={size?.w}
              h={size?.h}
            />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
  }

  it("shows the idle placeholder when no landing is in progress", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, { body: MUN, quality: Quality.OnRails });
    });
    expect(
      await screen.findByText("No landing in progress"),
    ).toBeInTheDocument();
  });

  it("has a landing vector when horizontal velocity dominates", async () => {
    renderWidget();
    act(() => {
      // A Mun descent from low orbit: h=5km, descending 50 m/s with 540 m/s surface speed, aMax=20 m/s^2, so about 538 m/s horizontal, which a burn of under half a minute removes long before the ground.
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 5000,
          verticalSpeed: 50,
          surfaceSpeed: 540,
        },
        availableThrust: 20,
      });
    });

    expect(await screen.findByText("BEST-BURN IMPACT")).toBeInTheDocument();
    // The horizontal component, from the Velocity readout; this scenario has no terrain patch, so there is no plot of the descent from the side.
    expect(visibleText()).toMatch(/538/);
    // A burn begun now stops the craft above the ground.
    expect(visibleText()).toMatch(/0 m\/s\s*BEST-BURN IMPACT/);
    expect(screen.queryByText("NO LANDING VECTOR")).toBeNull();
  });

  it("splits velocity into vertical and horizontal (the vector at a wide size)", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 5000,
          verticalSpeed: 50,
          surfaceSpeed: 540,
        },
        availableThrust: 20,
      });
    });
    // Horizontal (538) dominates the 50 m/s descent, read from the readout pair.
    await screen.findByText(/BEST-BURN IMPACT|SUICIDE BURN|BURN GO IN/);
    expect(visibleText()).toMatch(/538/);
    expect(visibleText()).toMatch(/50\.0/);
  });

  it("shows the plain vertical/horizontal split at a small size", async () => {
    renderWidget({ w: 4, h: 10 });
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 5000,
          verticalSpeed: 50,
          surfaceSpeed: 540,
        },
        availableThrust: 20,
      });
    });
    expect(await screen.findByText("Vertical")).toBeInTheDocument();
    expect(screen.getByText("Horizontal")).toBeInTheDocument();
    expect(visibleText()).toMatch(/538 m\/s/);
  });

  it("uses the lowest-point altitude from vessel.surface, not the CoM altitude", async () => {
    // Small size renders the plain Height readout (km-formatted AGL).
    const { container } = renderWidget({ w: 4, h: 10 });
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 2800,
          verticalSpeed: 42.5,
          surfaceSpeed: 50,
        },
        availableThrust: 3,
      });
      stream.emit("vessel.surface", {
        biome: "Highlands",
        landedAt: null,
        heightFromTerrain: 2755,
      });
    });
    // The number and unit are separate elements, so the container is searched. 2755 m rounds half-up to "2.76" through `Intl`.
    await screen.findByText("2.76");
    expect(visibleText(container)).toContain("2.76 km");
    // 2800 m is the CoM altitude this test exists to prove is NOT used.
    expect(visibleText(container)).not.toContain("2.80 km");
  });

  it("falls back to the CoM altitude when vessel.surface is absent", async () => {
    const { container } = renderWidget({ w: 4, h: 10 });
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 2800,
          verticalSpeed: 42.5,
          surfaceSpeed: 50,
        },
        availableThrust: 3,
      });
    });
    await screen.findByText("2.80");
    expect(visibleText(container)).toContain("2.80 km");
    expect(screen.getByText(/root-part/i)).toBeInTheDocument();
  });

  it("warns of an impact on the coast the provider integrates around Minmus before the craft is falling toward terrain", async () => {
    // The provider's path crosses 60 km at 11010 s, 11000 s after the pinned instant.
    stream.transport.setCommandHandler(() =>
      coastPath(MINMUS.index, [
        [10, 100_000],
        [10_010, 70_000],
        [12_010, 50_000],
      ]),
    );
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MINMUS,
        quality: Quality.Loaded,
        // Outbound at 1 rad of mean anomaly: the orbit dips to 20 km over a 60 km body, 11003 s ahead.
        orbit: { sma: 200_000, ecc: 0.9, meanAnomalyAtEpoch: 1 },
        descent: {
          heightFromTerrain: 100_000,
          altitudeAsl: 100_000,
          verticalSpeed: 0,
          surfaceSpeed: 100,
        },
      });
    });
    await screen.findByText(/minmus · vacuum/i);
    await waitFor(() => expect(visibleText()).toMatch(/IMPACT IN\s*3h\s*3m/i));
  });

  it("does not know the impact time while the provider refuses, and shows no countdown", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MINMUS,
        quality: Quality.Loaded,
        orbit: { sma: 200_000, ecc: 0.9, meanAnomalyAtEpoch: 1 },
        descent: {
          heightFromTerrain: 100_000,
          altitudeAsl: 100_000,
          verticalSpeed: 0,
          surfaceSpeed: 100,
        },
      });
    });
    await screen.findByText(/minmus · vacuum/i);
    await waitFor(() => expect(stream.transport.sentCommands.length).toBe(1));
    await act(async () => {});
    expect(visibleText()).not.toMatch(/IMPACT IN/i);
  });

  it("asks the provider about a coast whose conic clears the surface, and shows nothing when its path does too", async () => {
    stream.transport.setCommandHandler(() =>
      coastPath(MINMUS.index, [
        [10, 100_000],
        [10_010, 90_000],
        [12_010, 95_000],
      ]),
    );
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MINMUS,
        quality: Quality.Loaded,
        orbit: { sma: 400_000, ecc: 0.5, meanAnomalyAtEpoch: 1 },
        descent: {
          heightFromTerrain: 100_000,
          altitudeAsl: 100_000,
          verticalSpeed: 0,
          surfaceSpeed: 100,
        },
      });
    });
    await screen.findByText(/minmus · vacuum/i);
    await waitFor(() => expect(stream.transport.sentCommands).toHaveLength(1));
    await act(async () => {});
    expect(visibleText()).not.toMatch(/IMPACT IN/i);
  });

  it("keeps the empty terrain line under the NO SITE pill while the headline shows an impact time", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MINMUS,
        quality: Quality.Loaded,
        orbit: { sma: 300_000, ecc: 0.5, meanAnomalyAtEpoch: 1.2 },
        descent: {
          heightFromTerrain: 107_000,
          altitudeAsl: 107_000,
          verticalSpeed: 60,
          surfaceSpeed: 100,
        },
      });
    });
    await screen.findByText(/minmus · vacuum/i);
    const pill = screen.getByText("NO SITE");
    const terrainLine = pill.closest("div")?.parentElement?.nextElementSibling;
    expect(terrainLine?.textContent).toBe(NULL_DISPLAY);
  });

  it("says nothing of an impact when the craft's orbit stays above the surface", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MINMUS,
        quality: Quality.Loaded,
        orbit: { sma: 400_000, ecc: 0.5, meanAnomalyAtEpoch: 1 },
        descent: {
          heightFromTerrain: 100_000,
          altitudeAsl: 100_000,
          verticalSpeed: 0,
          surfaceSpeed: 100,
        },
      });
    });
    await screen.findByText(/minmus · vacuum/i);
    expect(visibleText()).not.toMatch(/IMPACT IN/i);
  });

  it("does not call a craft far above the air atmospheric", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: KERBIN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 46_600_000,
          altitudeAsl: 46_600_000,
          verticalSpeed: 0,
          surfaceSpeed: 1_000,
        },
      });
    });
    expect(await screen.findByText(/kerbin · vacuum/i)).toBeInTheDocument();
    expect(screen.queryByText(/kerbin · atmospheric/i)).toBeNull();
  });

  it("suppresses the vacuum burn numbers on atmospheric bodies", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: KERBIN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 3000,
          verticalSpeed: 80,
          surfaceSpeed: 220,
        },
      });
    });
    expect(
      await screen.findByText(/kerbin · atmospheric/i),
    ).toBeInTheDocument();
    // No terminal velocity: the estimate read, not "descent unmodelled".
    expect(
      screen.getByText("Atmospheric descent (estimate)"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/descent unmodelled/i)).toBeNull();
    // Vacuum burn section stays suppressed, not hedged.
    expect(screen.queryByText("Burn")).toBeNull();
    // The drag-independent velocity split still shows, inside the estimate.
    expect(screen.getByText("Horizontal")).toBeInTheDocument();
  });

  it("shows the atmosphere-aware descent estimate when vessel.landing carries one", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: KERBIN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 3000,
          verticalSpeed: 80,
          surfaceSpeed: 85,
        },
      });
      // The mod-side terminal-velocity model, delivered on vessel.landing.
      stream.emit("vessel.landing", {
        outcome: "atmospheric-aware",
        terminalVelocity: 85,
        projectedTouchdownSpeed: 62,
        atmosphericTimeToImpact: 41.5,
        descentRegime: "at-terminal",
        parachuteState: "armed",
      });
    });
    expect(
      await screen.findByText("Atmospheric descent (estimate)"),
    ).toBeInTheDocument();
    expect(visibleText()).toMatch(/85.0 m\/s/);
    expect(screen.getByText("at-terminal")).toBeInTheDocument();
    // The armed-chute caveat surfaces (terse); the unmodelled badge is gone.
    expect(screen.getByText(/excludes chute/i)).toBeInTheDocument();
    expect(screen.queryByText(/descent unmodelled/i)).toBeNull();
  });

  it("re-shows the terrain plots on an atmospheric board near touchdown (low + sampled)", async () => {
    renderWidget({ w: 12, h: 16 });
    act(() => {
      emitVessel(stream, {
        body: KERBIN,
        quality: Quality.Loaded,
        // 1.5 km AGL, below the atmospheric-plots altitude gate.
        descent: {
          heightFromTerrain: 1500,
          verticalSpeed: 9,
          surfaceSpeed: 11,
        },
      });
      stream.emit("vessel.landing", {
        outcome: "atmospheric-aware",
        sampleSource: "predicted",
        predictedLatitude: 0.01,
        predictedLongitude: 0.01,
        predictedSlopeAngle: 4,
        predictedBiome: "Grasslands",
        terminalVelocity: 9.5,
        projectedTouchdownSpeed: 8.2,
        atmosphericTimeToImpact: 160,
        descentRegime: "at-terminal",
        parachuteState: "deployed",
      });
    });
    // The top-down site plot appears near touchdown on an atmospheric board.
    expect(await screen.findByText("Touchdown site")).toBeInTheDocument();
    // ...alongside the atmospheric-aware descent read (both, near touchdown).
    expect(
      screen.getByText("Atmospheric descent (estimate)"),
    ).toBeInTheDocument();
  });

  it("keeps the terrain plots hidden high in the atmosphere (unsettled site)", async () => {
    renderWidget({ w: 12, h: 16 });
    act(() => {
      emitVessel(stream, {
        body: KERBIN,
        quality: Quality.Loaded,
        // 35 km AGL, above the gate; a single tick gives no stability signal.
        descent: {
          heightFromTerrain: 35000,
          verticalSpeed: 900,
          surfaceSpeed: 920,
        },
      });
      stream.emit("vessel.landing", {
        outcome: "atmospheric-aware",
        sampleSource: "predicted",
        predictedLatitude: 0.5,
        predictedLongitude: 0.5,
        terminalVelocity: 1400,
        projectedTouchdownSpeed: 8,
        atmosphericTimeToImpact: 55,
        descentRegime: "accelerating",
        parachuteState: "stowed",
      });
    });
    await flushResizeObservers();
    // The aware board shows, but NOT the pinpoint site plot (prediction unsettled).
    expect(
      await screen.findByText("Atmospheric descent (estimate)"),
    ).toBeInTheDocument();
    // The way down through the air is drawn in the terrain plots' place.
    expect(document.querySelector("[data-entry-plots]")).not.toBeNull();
    expect(screen.queryByText("Touchdown site")).toBeNull();
    expect(screen.queryByText(/slope/)).toBeNull();
  });

  it("renders the touchdown reticle + hazard verdict at a large size", async () => {
    renderWidget({ w: 12, h: 14 });
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 3000,
          verticalSpeed: 30,
          surfaceSpeed: 40,
        },
        availableThrust: 20,
      });
      stream.emit("vessel.landing", {
        outcome: "terrain-assessed",
        sampleSource: "predicted",
        predictedLatitude: 0.5,
        predictedLongitude: 0.5,
        predictedSlopeAngle: 20, // > 15 => DIVERT
        predictedSlopeHeading: 135,
        predictedRoughness: 30,
        predictedBiome: "Highlands",
      });
    });
    expect(
      await screen.findByRole("img", { name: /^Touchdown site;/ }),
    ).toBeInTheDocument();
    // The 20° slope trips a DIVERT verdict in a status banner.
    const statuses = screen.getAllByRole("status");
    expect(statuses.some((s) => /DIVERT/.test(s.textContent ?? ""))).toBe(true);
    // The source is surfaced honestly.
    expect(screen.getAllByText(/predicted/i).length).toBeGreaterThan(0);
  });

  it("shows a touchdown-confirmed view once landed: plots kept, countdowns gone", async () => {
    renderWidget({ w: 12, h: 20 });
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        situation: 0, // Landed
        descent: {
          heightFromTerrain: 0.4,
          verticalSpeed: 0,
          surfaceSpeed: 0,
        },
        availableThrust: 20,
      });
      stream.emit("vessel.landing", {
        outcome: "terrain-assessed",
        sampleSource: "predicted",
        predictedLatitude: 0.5,
        predictedLongitude: 0.5,
        predictedSlopeAngle: 3,
        predictedSlopeHeading: 80,
        predictedRoughness: 20,
        predictedBiome: "Lowlands",
      });
    });
    // Confident touchdown confirmation, not a blank panel.
    expect(await screen.findByText("LANDED")).toBeInTheDocument();
    expect(screen.getByText(/touchdown confirmed/i)).toBeInTheDocument();
    // The site and altitude plots still render with the vessel at the site; `findBy`, since the chart paints once the resize observer reports.
    expect(
      await screen.findByRole("img", { name: /^Touchdown site;/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("meter", { name: /altitude above terrain/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No landing in progress/i)).toBeNull();
  });

  it("keeps the speed it touched down at after landing, and the verdict agrees with it", async () => {
    renderWidget({ w: 12, h: 20 });
    const landing = {
      outcome: "terrain-assessed",
      sampleSource: "predicted",
      predictedLatitude: 0.5,
      predictedLongitude: 0.5,
      predictedSlopeAngle: 0,
      predictedSlopeHeading: 80,
      predictedRoughness: 0,
      predictedBiome: "Lowlands",
    };
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: { heightFromTerrain: 3, verticalSpeed: 4, surfaceSpeed: 5 },
        availableThrust: 20,
      });
      stream.emit("vessel.landing", landing);
    });
    await screen.findByText(/mun · vacuum/i);
    // The moment it is down, every speed reads zero.
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        situation: 0,
        descent: { heightFromTerrain: 0, verticalSpeed: 0, surfaceSpeed: 0 },
        availableThrust: 20,
      });
      stream.emit("vessel.landing", landing);
    });
    expect(await screen.findByText("LANDED")).toBeInTheDocument();
    // Held: the 5 m/s it came down at, not the 0 it reads now.
    expect(visibleText()).toMatch(/TOUCHDOWN SPEED\s*5(\.0+)?\s*m\/s/i);
    // 5 m/s is the verdict's MARGINAL band, the same figure the profile judged by the same rule.
    expect(screen.getByText("MARGINAL")).toBeInTheDocument();
  });

  it("judges the touchdown by the speed the craft survives, once it is down as well as on the way", async () => {
    renderWidget({ w: 12, h: 20 });
    const landing = {
      outcome: "terrain-assessed",
      sampleSource: "predicted",
      predictedLatitude: 0.5,
      predictedLongitude: 0.5,
      predictedSlopeAngle: 0,
      predictedSlopeHeading: 80,
      predictedRoughness: 0,
      predictedBiome: "Lowlands",
    };
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: { heightFromTerrain: 3, verticalSpeed: 4, surfaceSpeed: 5 },
        availableThrust: 20,
      });
      stream.emit("vessel.landing", { ...landing, touchdownLimit: 14 });
    });
    await screen.findByText(/mun · vacuum/i);
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        situation: 0,
        descent: { heightFromTerrain: 0, verticalSpeed: 0, surfaceSpeed: 0 },
        availableThrust: 20,
      });
      /* The channel no longer names the parts that would touch down first. */
      stream.emit("vessel.landing", landing);
    });
    expect(await screen.findByText("LANDED")).toBeInTheDocument();
    expect(screen.getByText("SAFE")).toBeInTheDocument();
  });

  it("writes a sub-metre altitude above sea level as no metres, never in scientific notation", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 0.1,
          verticalSpeed: 1,
          surfaceSpeed: 1,
        },
        availableThrust: 20,
      });
      // The site sits at sea level, so the altitude above it is a fraction of a metre.
      stream.emit("vessel.flight", {
        latitude: 0,
        longitude: 0,
        altitudeAsl: 0.0003,
        altitudeTerrain: 0.1,
        verticalSpeed: -1,
        surfaceSpeed: 1,
        orbitalSpeed: 1,
        atmDensity: 0,
      });
    });
    await screen.findByText(/mun · vacuum/i);
    expect(visibleText()).not.toMatch(/×10/);
    expect(visibleText()).toMatch(/ALTITUDE ASL\s*0\s*m/i);
  });

  it("writes a sub-metre downrange distance as no metres, never in scientific notation", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: { heightFromTerrain: 40, verticalSpeed: 1, surfaceSpeed: 1 },
        availableThrust: 20,
      });
      stream.emit("vessel.landing", {
        outcome: "terrain-assessed",
        sampleSource: "predicted",
        // 0.3 m of longitude on the Mun is a distance of a fraction of a metre.
        predictedLatitude: 0,
        predictedLongitude: 0.0000001,
        predictedTerrainElevation: 0,
        predictedSlopeAngle: 3,
        predictedBiome: "Lowlands",
      });
    });
    await screen.findByText(/mun · vacuum/i);
    expect(visibleText()).not.toMatch(/×10/);
  });

  describe("a craft with no engine", () => {
    const descent = {
      heightFromTerrain: 2800,
      verticalSpeed: 42.5,
      surfaceSpeed: 50,
    };

    it("has no burn rows when its engines give no thrust", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, {
          body: MUN,
          quality: Quality.Loaded,
          descent,
          availableThrust: 0,
        });
      });
      await screen.findByText(/mun · vacuum/i);
      expect(screen.queryByText("BEST-BURN IMPACT")).toBeNull();
      expect(screen.queryByText(/BURN GO IN|SUICIDE BURN/)).toBeNull();
    });

    it("has none with no propulsion reading at all", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, { body: MUN, quality: Quality.Loaded, descent });
      });
      await screen.findByText(/mun · vacuum/i);
      expect(screen.queryByText("BEST-BURN IMPACT")).toBeNull();
    });

    it("has them for a craft with an engine", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, {
          body: MUN,
          quality: Quality.Loaded,
          descent,
          availableThrust: 20,
        });
      });
      expect(await screen.findByText("BEST-BURN IMPACT")).toBeInTheDocument();
    });
  });

  describe("the headline while the engines are lit", () => {
    const descent = {
      heightFromTerrain: 2800,
      verticalSpeed: 42.5,
      surfaceSpeed: 50,
    };

    it("reads BURNING from thrust above zero, in place of the countdown", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, {
          body: MUN,
          quality: Quality.Loaded,
          descent,
          availableThrust: 20,
          currentThrust: 18,
        });
      });
      expect(await screen.findByText("BURNING")).toBeInTheDocument();
      expect(screen.queryByText("SUICIDE BURN")).toBeNull();
      expect(screen.getByText("BEST-BURN IMPACT")).toBeInTheDocument();
    });

    it("keeps the countdown with the engines off", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, {
          body: MUN,
          quality: Quality.Loaded,
          descent,
          availableThrust: 20,
          currentThrust: 0,
        });
      });
      // Whatever the solve says for this state, the headline is the countdown's own and not BURNING.
      expect(
        await screen.findByText(
          /SUICIDE BURN|BURN GO IN|BURN TIMING NEEDS|NO LANDING VECTOR/,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText("BURNING")).toBeNull();
    });

    it("never reads BURNING with no thrust reading at all", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, { body: MUN, quality: Quality.Loaded, descent });
      });
      await screen.findByText(/mun · vacuum/i);
      expect(screen.queryByText("BURNING")).toBeNull();
    });
  });

  it("shows the delayed regime banner off comms.delay", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 5000,
          verticalSpeed: 50,
          surfaceSpeed: 540,
        },
        availableThrust: 20,
      });
      // SignalDelay source with a 4s one-way: staged regime, 8s round trip.
      stream.emit("comms.delay", { source: 1, oneWaySeconds: 4 });
    });
    expect(await screen.findByText("STAGED")).toBeInTheDocument();
    // The regime is the widget's state, so it is a header badge, where its width cannot move the rows of the body; the round trip stays in the body, beside the clocks it qualifies.
    expect(
      screen.getByText("STAGED").closest("[data-panel-header]"),
    ).not.toBeNull();
    expect(screen.getByText(/^RT/).closest("[data-panel-header]")).toBeNull();
  });

  it("exposes no command controls: Landing is an instrument, not a command surface", async () => {
    renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 2800,
          verticalSpeed: 42.5,
          surfaceSpeed: 50,
        },
        availableThrust: 3,
      });
    });
    await screen.findByText(/mun · vacuum/i);
    // Gear/brakes are fired from the operator's own action-group widgets; the instrument itself must offer no toggle buttons.
    expect(screen.queryByRole("button", { name: /toggle gear/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /toggle brakes/i })).toBeNull();
  });

  it("escalates to role=alert on a no-landing-vector (ABORT-class) state", async () => {
    renderWidget();
    act(() => {
      // Falling at 300 m/s a kilometre over the Mun with aMax=20 m/s^2: stopping takes about 2.4 km, so NO LANDING VECTOR and an assertive role=alert.
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 1000,
          verticalSpeed: 300,
          surfaceSpeed: 300,
        },
        availableThrust: 20,
      });
    });
    const alert = await screen.findByRole("alert");
    expect(visibleText(alert)).toMatch(/NO LANDING VECTOR/);
  });

  /** Renders the widget, since `solveSuicideBurn` and `deriveBoard` take radius and atmosphere as arguments and cannot see where they came from. */
  describe("a body the stock table has never heard of", () => {
    const descent = {
      heightFromTerrain: 5000,
      verticalSpeed: 50,
      surfaceSpeed: 60,
    };

    it("calls the descent atmospheric on a body the pack renamed", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, {
          body: EARTH,
          quality: Quality.Loaded,
          descent,
          availableThrust: 20,
        });
      });
      expect(
        await screen.findByText(/earth · atmospheric/i),
      ).toBeInTheDocument();
    });

    it("solves the descent against the radius the stream reported", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, {
          body: EARTH,
          quality: Quality.Loaded,
          descent,
          availableThrust: 20,
        });
      });
      await screen.findByText(/earth · atmospheric/i);
      expect(visibleText()).not.toMatch(/no body data/i);
    });

    // An explicit airless null is a claim about the body and wins over the table; stated against a body the table calls atmospheric so the case proves something.
    it("takes an explicitly airless body as airless, table or no table", async () => {
      renderWidget();
      act(() => {
        emitVessel(stream, {
          body: { ...KERBIN, atmosphere: null },
          quality: Quality.Loaded,
          descent,
          availableThrust: 20,
        });
      });
      expect(await screen.findByText(/kerbin · vacuum/i)).toBeInTheDocument();
    });
  });

  it("has no axe violations", async () => {
    const { container } = renderWidget();
    act(() => {
      emitVessel(stream, {
        body: MUN,
        quality: Quality.Loaded,
        descent: {
          heightFromTerrain: 2800,
          verticalSpeed: 42.5,
          surfaceSpeed: 50,
        },
        availableThrust: 3,
      });
      stream.emit("vessel.control", { gear: false, brakes: false });
    });
    // The rail is up on every descent, whatever else is or is not known: a height above terrain is all it needs.
    await screen.findByRole("meter", { name: /altitude above terrain/i });
    await expectNoA11yViolations(container);
  });
});
