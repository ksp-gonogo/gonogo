import type { TopicPayload } from "../index";
import { magnitudeOr } from "../magnitude";
import type {
  ModelledField,
  ReckonerAnswer,
  UncertaintyBand,
} from "../reading";
import {
  atmosphericAdmissibility,
  atmosphericAltitudeAt,
  atmosphericAltitudeBandAt,
  DESCENT_WINDOW,
  localGravity,
  withinAtmosphere,
} from "../spine/atmospheric-reckoning";
import { catalogRelayOrbit } from "../spine/catalog-fallback";
import { deriveCelestialFacts } from "../spine/celestial-facts";
import {
  commsDelaySecondsAt,
  fitCommsDelay,
} from "../spine/comms-delay-reckoning";
import { firstHopPeer, locateCommsPeer } from "../spine/comms-path-geometry";
import { linearDockModel, linearTargetModel } from "../spine/core-span-models";
import { departureAt, meanAnomalySpread } from "../spine/departure-reckoning";
import {
  buildElements,
  isUnderThrust,
  keplerAdmissibility,
  keplerAdmissibilityAcrossPatches,
  loadedCoastEvidence,
  magnitude,
  propagateVesselOrbit,
  trySolveAnomalies,
} from "../spine/kepler-reckoning";
import { CORE_RECKONER_OWNER, registerReckoner } from "../spine/reckoners";
import type { TimelinePoint } from "../timeline";
import type { Value } from "../unit-system";
import { value } from "../unit-system/value";
import {
  poweredFlight,
  poweredFlightEvidence,
} from "./legacy-powered-reckoning";
import {
  knownCraftOrbits,
  knownCraftRangeAt,
} from "./legacy-target-range-reckoning";

/**
 * Core's vanilla forward models, registered through the same seam an Uplink
 * registers one through.
 *
 * This is the whole point of the file: core's models take no path a
 * third-party author cannot take.
 *
 * Everything below uses `registerReckoner` with declared inputs, reads the
 * conic in `kepler-reckoning.ts`, and could be written
 * verbatim by an Uplink against the published SDK. `reckoner-equivalence.test.ts`
 * is the proof rather than the claim: it registers one of these a second time
 * through `defineUplinkClient`, importing only the root barrel, and asserts the
 * two produce the same numbers at the same view times, withdrawal instants
 * included.
 */

/**
 * How much of `vessel.orbit`'s own record the burn model is handed: enough
 * recent element sets to measure which way the engines push and how fast that
 * direction turns. The conic ignores it; a cause needs one point.
 */
const POWERED_WINDOW = { spanUt: 10, maxSamples: 32 } as const;

/** Root coverage plus one entry per moved field: see {@link ModelledField}. */
function movedFields(
  basis: ModelledField["basis"],
  ...paths: string[]
): readonly ModelledField[] {
  return [{ path: "", basis }, ...paths.map((path) => ({ path, basis }))];
}

/**
 * The straight-line model of `vessel.target`, which the live run replaced. Useful for a test of what the model did. Registered by the test setup of the packages whose widgets read the target through the store.
 *
 * @category Testing
 */
export function registerLegacyTargetReckoner(): void {
  registerReckoner("vessel.target", CORE_RECKONER_OWNER, linearTargetModel);
}

/**
 * The straight-line model of `vessel.dock`, which the live run replaced. Useful for a test of what the model did. Registered by the test setup of the packages whose widgets read the dock through the store.
 *
 * @category Testing
 */
export function registerLegacyDockReckoner(): void {
  registerReckoner("vessel.dock", CORE_RECKONER_OWNER, linearDockModel);
}

/**
 * The burn model read as `vessel.flight`'s two moved fields: altitude above sea
 * level and orbital speed, off the integrated state rather than a conic.
 *
 * The bands come from the same perturbed burns that band the orbit's elements,
 * so a craft's altitude and its orbit are held to the same one-sigma spread.
 */
function poweredFlightModel(
  orbitPoint: TimelinePoint<TopicPayload<"vessel.orbit">>,
  orbitWindow: readonly TimelinePoint<TopicPayload<"vessel.orbit">>[],
  bodies: Parameters<typeof poweredFlight>[2],
  reckonUt: number,
  evidence: ReturnType<typeof poweredFlightEvidence>,
  seaLevel: number,
): ReckonerAnswer<
  TopicPayload<"vessel.flight">,
  Pick<TopicPayload<"vessel.flight">, "altitudeAsl" | "orbitalSpeed">
> {
  if (!Number.isFinite(seaLevel)) {
    return {
      declined: {
        reason: "input-absent",
        input: "@trackingStation.bodies",
        note: "the reference body publishes no radius, so there is no sea level to measure from",
      },
    };
  }
  const powered = poweredFlight(
    orbitPoint,
    orbitWindow,
    bodies,
    reckonUt,
    evidence,
  );
  if ("declined" in powered) return powered;
  const { flight } = powered;
  return {
    modelled: movedFields("powered-integration", "altitudeAsl", "orbitalSpeed"),
    reckon: (at) => flight.flightAt(at, seaLevel),
    bandAt: (at) => flight.flightBandsAt(at, seaLevel),
  };
}

/**
 * The descent and powered models of `vessel.flight`, which the live run replaced. Useful for a test of what they did. Registered by the test setup of the packages whose widgets read the flight through the store.
 *
 * @category Testing
 */
export function registerLegacyFlightReckoner(): void {
  registerReckoner("vessel.flight", CORE_RECKONER_OWNER, {
    deps: [
      "vessel.orbit",
      "trackingStation.bodies",
      { reading: "vessel.propulsion" },
      { reading: "system.uplink.pending" },
      { reading: "dv.stages" },
      { reading: "vessel.structure" },
    ],
    window: DESCENT_WINDOW,
    depWindows: { "vessel.orbit": POWERED_WINDOW },
    /*
     * The opt-out is scoped to the AIR model and not to this registration,
     * because the registration returns two models and the reason is true of
     * only one of them.
     *
     * It became necessary the day `vessel.orbit` gained a model of its own and
     * the input-horizon rule went live for the first time. The conic branch is
     * rightly bound by it: a conic cannot outlive the elements it came from.
     * The rate-integration branch is not, and bounding it refused the reading
     * in the exact regime it exists to serve.
     */
    exempt: {
      perBasis: {
        "rate-integration": {
          horizon: {
            "vessel.orbit":
              "this model integrates the OBSERVED descent rate, which already carries whatever the installed aerodynamics did, so it does not derive from the conic and the conic running out says nothing about how far it reaches. It is the model that takes over WHERE the conic has stopped. It stays bound by `trackingStation.bodies`, whose atmosphere depth is the boundary between the two models.",
          },
        },
      },
    },
    reckon(
      point,
      [orbitWindow, bodiesPoint, thrust, pending, stages, structure],
      frame,
    ) {
      const { reckonUt, history } = frame;
      const bodies = bodiesPoint?.payload ?? undefined;
      /*
       * The conic asks this too, and identically. It is asked here as well
       * because the SELECTOR below needs the reference body index, so the frame
       * cannot be classified before the elements are known to have arrived.
       */
      const orbitPoint = orbitWindow[orbitWindow.length - 1];
      if (orbitPoint?.payload == null) {
        return { declined: { reason: "input-absent", input: "@vessel.orbit" } };
      }
      const orbit = orbitPoint.payload;
      const seaLevel = magnitudeOr(
        bodies?.bodies.find((b) => b.index === orbit.referenceBodyIndex)
          ?.radius,
        Number.NaN,
      );
      const observed = point.payload;
      /*
       * Solved ONCE, here, and handed to both halves of the handover and to the
       * conic branch's own emptiness check below. The selector needs it before
       * it can classify the frame, and a second solve for the same instant would
       * be a second chance for the two halves to disagree about where the craft
       * is.
       */
      const solvedAtView = propagateVesselOrbit(orbit, reckonUt);
      const conicRadiusAtView =
        solvedAtView == null ? undefined : magnitude(solvedAtView.position);
      if (
        observed != null &&
        withinAtmosphere(
          bodies,
          orbit.referenceBodyIndex,
          observed.altitudeAsl,
          conicRadiusAtView,
        )
      ) {
        const fit = atmosphericAdmissibility(
          point,
          history,
          bodies,
          orbit.referenceBodyIndex,
          /*
           * Both halves can be absent and neither is fatal here: the descent
           * works in altitude ASL, so it needs no sea level, and `localGravity`
           * answers `undefined` rather than NaN so the envelope is skipped
           * rather than compared against nothing.
           */
          localGravity(
            orbit.mu,
            seaLevel + magnitudeOr(observed.altitudeAsl, Number.NaN),
          ),
          frame,
          conicRadiusAtView,
        );
        if ("declined" in fit) return fit;
        return {
          modelled: movedFields("rate-integration", "altitudeAsl"),
          /*
           * Keyed at `"altitudeAsl"` and at no other path, because that is the
           * one field this branch MOVES. The orbital speed below is a verbatim
           * copy of the observation, and an interval around a copied
           * measurement would be a claim about how well the wire knows its own
           * number.
           *
           * `undefined` rather than an empty map wherever the fit has no
           * standard error: see `atmosphericAltitudeBandAt`.
           */
          bandAt: (at) => {
            const band = atmosphericAltitudeBandAt(fit, at);
            return band ? { altitudeAsl: band } : undefined;
          },
          reckon: (at) => ({
            altitudeAsl: value("m", atmosphericAltitudeAt(fit, at)),
            // Verbatim, absence included. A copy of the last observation is what
            // `Reckoning.modelled` promises for a path it does not name, and a
            // number substituted here would be a placeholder wearing a
            // measurement's clothes.
            orbitalSpeed: observed.orbitalSpeed,
          }),
        };
      }
      const admissible = keplerAdmissibility(
        orbitPoint,
        bodies,
        reckonUt,
        loadedCoastEvidence(thrust, pending),
      );
      if ("declined" in admissible) {
        const coldOrUnknown =
          thrust.value === undefined || !isUnderThrust(thrust.value);
        if (admissible.declined.reason !== "under-physics" || coldOrUnknown) {
          return admissible;
        }
        return poweredFlightModel(
          orbitPoint,
          orbitWindow,
          bodies,
          reckonUt,
          poweredFlightEvidence(thrust, stages, structure, pending),
          seaLevel,
        );
      }
      if (!Number.isFinite(seaLevel)) {
        return {
          declined: {
            reason: "input-absent",
            input: "@trackingStation.bodies",
            note: "the reference body publishes no radius, so there is no sea level to measure from",
          },
        };
      }
      if (solvedAtView == null) {
        return {
          declined: {
            reason: "model-inapplicable",
            input: "@vessel.orbit",
            note: "parabolic elements: neither the closed nor the open solve has an answer for them",
          },
        };
      }
      return {
        modelled: movedFields(
          "kepler-propagation",
          "altitudeAsl",
          "orbitalSpeed",
        ),
        /*
         * The radial error never exceeds the total error, so the stated drift
         * caps the altitude as it stands and needs no frame algebra.
         */
        bandAt: (at) => {
          const drift = departureAt(
            orbit.horizon?.departure,
            orbitPoint.validAt,
            at,
          );
          const state = propagateVesselOrbit(orbit, at);
          if (drift === undefined || state == null) return undefined;
          return {
            altitudeAsl: boundAround(
              value("m", magnitude(state.position) - seaLevel),
              drift.metres,
            ),
            orbitalSpeed: boundAround(
              value("m/s", magnitude(state.velocity)),
              drift.metresPerSecond,
            ),
          };
        },
        reckon: (at) => {
          const state = propagateVesselOrbit(orbit, at);
          const r = state == null ? Number.NaN : magnitude(state.position);
          const speed = state == null ? Number.NaN : magnitude(state.velocity);
          return {
            altitudeAsl: value("m", r - seaLevel),
            orbitalSpeed: value("m/s", speed),
          };
        },
      };
    },
  });
}

/**
 * The range model of `target.available`, which the live run does not serve. Useful for a test of what it did. Registered by the test setup of the packages whose widgets read the roster through the store.
 *
 * @category Testing
 */
export function registerTargetRosterReckoner(): void {
  registerReckoner("target.available", CORE_RECKONER_OWNER, {
    deps: [
      "vessel.orbit",
      "trackingStation.bodies",
      { reading: "vessel.propulsion" },
      { reading: "system.uplink.pending" },
    ],
    reckon(point, [orbitPoint, bodiesPoint, thrust, pending], { reckonUt }) {
      const entries = point.payload?.entries;
      if (entries == null || entries.length === 0) {
        return {
          declined: {
            reason: "model-inapplicable",
            note: "an empty roster has no craft to place",
          },
        };
      }
      const admissible = keplerAdmissibility(
        orbitPoint,
        bodiesPoint?.payload ?? undefined,
        reckonUt,
        loadedCoastEvidence(thrust, pending),
      );
      if ("declined" in admissible) return admissible;
      if (orbitPoint?.payload == null) {
        return { declined: { reason: "input-absent", input: "@vessel.orbit" } };
      }
      const craft = orbitPoint.payload;
      const facts = deriveCelestialFacts(bodiesPoint?.payload?.bodies);
      const known = knownCraftOrbits(entries, facts).filter((k) =>
        Number.isFinite(knownCraftRangeAt(craft, k, facts, reckonUt)),
      );
      if (known.length === 0) {
        return {
          declined: {
            reason: "model-inapplicable",
            note: "no craft on this roster is known only by an orbit that can be carried forward",
          },
        };
      }
      const byIndex = new Map(known.map((k) => [k.index, k]));
      return {
        modelled: movedFields(
          "kepler-propagation",
          ...known.map((k) => `entries.${k.index}.distance`),
        ),
        reckon: (at) => ({
          entries: entries.map((entry, index) => {
            const placed = byIndex.get(index);
            return placed === undefined
              ? entry
              : {
                  ...entry,
                  distance: value(
                    "m",
                    knownCraftRangeAt(craft, placed, facts, at),
                  ),
                };
          }),
        }),
      };
    },
  });
}

/**
 * The linear model of `science.lab`, which the live run replaced. Useful for a test of what it did. Registered by the test setup of the packages whose widgets read the labs through the store.
 *
 * @category Testing
 */
export function registerLegacyLabReckoner(): void {
  registerReckoner("science.lab", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point) {
      const labs = point.payload;
      if (labs == null || labs.length === 0) {
        return {
          declined: {
            reason: "model-inapplicable",
            note: "there is no lab to carry forward",
          },
        };
      }
      const running = new Set<number>();
      labs.forEach((lab, index) => {
        if (
          lab.partId != null &&
          lab.processingData === true &&
          lab.isOperational === true &&
          lab.scientistCount?.isPositive() === true &&
          lab.scienceRate?.isFinite() === true &&
          lab.storedScience?.isFinite() === true
        ) {
          running.add(index);
        }
      });
      if (running.size === 0) {
        return {
          declined: {
            reason: "model-inapplicable",
            note: "no lab is converting data, so every stored figure is exact as observed",
          },
        };
      }
      return {
        modelled: movedFields(
          "rate-integration",
          ...[...running].map((index) => `${index}.storedScience`),
        ),
        reckon: (at) =>
          labs.map((lab, index) => {
            if (!running.has(index) || !lab.scienceRate || !lab.storedScience) {
              return lab;
            }
            const gained = lab.scienceRate
              .times(value("s", Math.max(0, at - point.validAt)))
              .in("science");
            const grown = lab.storedScience.plus(gained);
            const cap = lab.scienceCap;
            /* A lab that already reports more than its cap keeps what was observed: the carried figure never falls below the last sample. */
            const limit =
              cap != null && lab.storedScience.greaterThan(cap)
                ? lab.storedScience
                : cap;
            return {
              ...lab,
              storedScience:
                limit != null && grown.greaterThan(limit) ? limit : grown,
            };
          }),
      };
    },
  });
}

/**
 * The conic and powered models of `vessel.orbit`, which the live run replaced. Useful for a test of what they did. Registered by the test setup of the packages whose widgets read the orbit through the store.
 *
 * @category Testing
 */
export function registerLegacyOrbitReckoner(): void {
  registerReckoner("vessel.orbit", CORE_RECKONER_OWNER, {
    deps: [
      { reading: "trackingStation.bodies" },
      { reading: "vessel.propulsion" },
      { reading: "system.uplink.pending" },
      { reading: "dv.stages" },
      { reading: "vessel.structure" },
    ],
    window: POWERED_WINDOW,
    reckon(point, [roster, thrust, pending, stages, structure], frame) {
      const { reckonUt, history } = frame;
      const bodies =
        roster.state === "observed" || roster.state === "held"
          ? roster.value
          : undefined;
      const admissible = keplerAdmissibilityAcrossPatches(
        point,
        bodies,
        reckonUt,
        loadedCoastEvidence(thrust, pending),
      );
      if (point.payload == null) {
        return { declined: { reason: "input-absent", input: "@vessel.orbit" } };
      }
      /*
       * Past the transition that ends the current patch, the orbit carried is
       * the next patch of the chain the sample already holds, so every element
       * below is that patch's rather than the observation's.
       */
      const carried = "ok" in admissible && admissible.carried;
      const orbit = (
        "ok" in admissible ? admissible.orbit : point.payload
      ) as NonNullable<typeof point.payload>;
      /*
       * The constants of the orbit, copied verbatim on the conic branch: one
       * reading carries one projection over every marked field, and the conic
       * moves only the phase, so `modelled` names those two and the rest is the
       * observation itself.
       */
      const held = {
        referenceBodyIndex: orbit.referenceBodyIndex,
        sma: orbit.sma,
        ecc: orbit.ecc,
        inc: orbit.inc,
        lan: orbit.lan as Value<"°">,
        argPe: orbit.argPe as Value<"°">,
        mu: orbit.mu,
      };
      if ("declined" in admissible) {
        const coldOrUnknown =
          thrust.value === undefined || !isUnderThrust(thrust.value);
        if (admissible.declined.reason !== "under-physics" || coldOrUnknown) {
          return admissible;
        }
        const powered = poweredFlight(
          point,
          history,
          bodies,
          reckonUt,
          poweredFlightEvidence(thrust, stages, structure, pending),
        );
        if ("declined" in powered) return powered;
        const { flight } = powered;
        return {
          modelled: flight.modelled,
          reckon: (at) => flight.elementsAt(at),
          bandAt: (at) => flight.bandsAt(at),
        };
      }
      const elements = buildElements(orbit);
      if (trySolveAnomalies(elements, reckonUt) == null) {
        return {
          declined: {
            reason: "model-inapplicable",
            input: "ecc",
            note: "parabolic elements have no anomaly to advance",
          },
        };
      }
      return {
        modelled: carried
          ? movedFields(
              "kepler-propagation",
              "meanAnomalyAtEpoch",
              "epoch",
              "referenceBodyIndex",
              "sma",
              "ecc",
              "inc",
              "lan",
              "argPe",
              "mu",
            )
          : movedFields("kepler-propagation", "meanAnomalyAtEpoch", "epoch"),
        bandAt: (at) => {
          const drift = departureAt(
            orbit.horizon?.departure,
            point.validAt,
            at,
          );
          const anomalies = trySolveAnomalies(elements, at);
          const state = propagateVesselOrbit(orbit, at);
          if (drift === undefined || anomalies == null || state == null) {
            return undefined;
          }
          const spread = meanAnomalySpread(
            drift.metres,
            elements,
            magnitude(state.position),
          );
          return spread === undefined
            ? undefined
            : {
                meanAnomalyAtEpoch: boundAround(
                  value("rad", anomalies.meanAnomaly),
                  spread,
                ),
              };
        },
        reckon: (at) => {
          const anomalies = trySolveAnomalies(elements, at);
          return {
            ...held,
            meanAnomalyAtEpoch: value(
              "rad",
              anomalies?.meanAnomaly ?? Number.NaN,
            ),
            epoch: value("ut", at),
          };
        },
      };
    },
  });
}

/**
 * A `bound` band of plus or minus `half` about `centre`. A cap and not a
 * spread: the provider integrates the drift against the same force model as
 * the path and states the most it reaches.
 */
function boundAround(
  centre: Value<"m">,
  half: Value<"m">,
): UncertaintyBand<"m">;
function boundAround(
  centre: Value<"m/s">,
  half: Value<"m/s">,
): UncertaintyBand<"m/s">;
function boundAround(
  centre: Value<"rad">,
  half: Value<"rad">,
): UncertaintyBand<"rad">;
function boundAround(centre: Value, half: Value): UncertaintyBand {
  return {
    value: centre,
    lo: centre.minus(half),
    hi: centre.plus(half),
    kind: "bound",
  };
}

/**
 * `comms.delay.oneWaySeconds`, by re-measuring the first hop of the observed
 * route and carrying the rest of it forward unchanged. The model a test of
 * that arithmetic registers; the live run's pass over the route is the
 * model the store runs.
 *
 * The arithmetic and the reasoning behind it are in `comms-delay-reckoning.ts`;
 * what this adds is the join from published channels to the two positions that
 * arithmetic needs. `comms.path` names the far end of hop zero,
 * `commandCentre.roster` says where that end is when it is a ground station
 * (body-fixed, so it also needs the body's rotation phase off `trackingStation.bodies`),
 * `trackingStation.catalog` where it is when it is a relay, and `vessel.orbit`
 * propagates the craft.
 *
 * ## The newest route pairs with the newest delay, and the gate is why
 *
 * The model scales by the observed delay over the observed route, which is the
 * only way to recover the speed the mod divided by (`lightSpeedScale` is a
 * career setting and is not on the wire). A ratio of two quantities observed at
 * different instants would not be that speed, and the two points can carry
 * different instants: both are published from one capture, but the engine
 * compares each payload by value and suppresses an identical rebuild, so either
 * can be gated out of a tick the other survives.
 *
 * Each of those gaps is a positive statement that nothing changed. A tick with
 * no path point is a tick whose route is the one already held; a tick with no
 * delay point is a tick whose total length did not move, which is the only
 * thing the delay is a function of. So the newest of each is the current value
 * of each, and their ratio is the speed in force, whichever tick each last
 * arrived on. Demanding one instant would refuse the model on exactly the ticks
 * the gate is working.
 *
 * ## A relay first hop is placed from the catalog
 *
 * A route whose first hop ends at a relay places the relay from its entry on
 * `trackingStation.catalog`: the orbit the command centre last heard for that
 * craft, about the body whose gravitational parameter `trackingStation.bodies` carries.
 *
 * @category Testing
 */
export function registerLegacyCommsDelayReckoner(): void {
  registerReckoner("comms.delay", CORE_RECKONER_OWNER, {
    deps: [
      "comms.path",
      "vessel.orbit",
      "trackingStation.bodies",
      "commandCentre.roster",
      // A reading rather than a required dep: a direct route never needs it.
      { reading: "trackingStation.catalog" },
      { reading: "vessel.propulsion" },
      { reading: "system.uplink.pending" },
    ],
    reckon(
      point,
      [
        pathPoint,
        orbitPoint,
        bodiesPoint,
        rosterPoint,
        catalog,
        thrust,
        pending,
      ],
      { reckonUt },
    ) {
      const observed = point.payload;
      if (observed == null) {
        return {
          declined: {
            reason: "model-inapplicable",
            note: "no delay was observed, so there is nothing to carry forward",
          },
        };
      }
      const path = pathPoint?.payload;
      if (path == null) {
        return { declined: { reason: "input-absent", input: "@comms.path" } };
      }
      const admissible = keplerAdmissibility(
        orbitPoint,
        bodiesPoint?.payload ?? undefined,
        reckonUt,
        loadedCoastEvidence(thrust, pending),
      );
      if ("declined" in admissible) return admissible;
      if (orbitPoint?.payload == null) {
        return { declined: { reason: "input-absent", input: "@vessel.orbit" } };
      }
      const peer = firstHopPeer(path.hops);
      if (peer === null) {
        return {
          declined: {
            reason: "model-inapplicable",
            input: "@comms.path",
            note: "no path home, so there is no route to re-measure a leg of",
          },
        };
      }
      const located = locateCommsPeer(
        peer,
        rosterPoint?.payload ?? undefined,
        (vesselId) =>
          catalogRelayOrbit(
            catalog.state === "observed" || catalog.state === "held"
              ? catalog.value
              : undefined,
            bodiesPoint?.payload,
            vesselId,
          ),
      );
      if (located === null) {
        /*
         * Which channel failed depends on which kind of endpoint it is, and
         * saying the wrong one sends a reader to the wrong place: a station is
         * placed from the roster, a relay from its catalog entry.
         */
        return {
          declined: peer.isHome
            ? {
                reason: "input-absent",
                input: "@commandCentre.roster",
                note: `the roster carries no position for ${peer.id}`,
              }
            : {
                reason: "input-absent",
                input: "@trackingStation.catalog",
                note: `the route home starts at ${peer.id}, whose orbit the catalog does not carry`,
              },
        };
      }
      const fit = fitCommsDelay({
        hops: path.hops,
        observed,
        craft: orbitPoint.payload,
        peer: located,
        facts: deriveCelestialFacts(bodiesPoint?.payload?.bodies),
      });
      if ("declined" in fit) return fit;
      if (!Number.isFinite(commsDelaySecondsAt(fit, reckonUt))) {
        return {
          declined: {
            reason: "model-inapplicable",
            note: `nothing places ${peer.id} at the view time, so there is no path to measure`,
          },
        };
      }
      return {
        modelled: movedFields("kepler-propagation", "oneWaySeconds"),
        reckon: (at) => ({
          oneWaySeconds: value("s", commsDelaySecondsAt(fit, at)),
        }),
      };
    },
  });
}
