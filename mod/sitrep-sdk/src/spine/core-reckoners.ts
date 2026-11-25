import type { ModelledField } from "../reading";
import { value } from "../unit-system/value";
import type { Vec3Of } from "../value";
import { deriveCelestialFacts } from "./celestial-facts";
import {
  keplerAdmissibility,
  loadedCoastEvidence,
  propagateVesselOrbit,
} from "./kepler-reckoning";
import { registerLiveRunReckoners } from "./live-run-reckoners";
import { CORE_RECKONER_OWNER, registerReckoner } from "./reckoners";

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

function metres(v: readonly [number, number, number]): Vec3Of<"m"> {
  return { x: value("m", v[0]), y: value("m", v[1]), z: value("m", v[2]) };
}

/** Root coverage plus one entry per moved field: see {@link ModelledField}. */
function movedFields(
  basis: ModelledField["basis"],
  ...paths: string[]
): readonly ModelledField[] {
  return [{ path: "", basis }, ...paths.map((path) => ({ path, basis }))];
}

/**
 * `vessel.orbit.truth.position` and `.velocity`: the state vector the same conic
 * produces.
 *
 * `frameRotating` is a declared input the model uses to decline, which is the
 * shape the contract mark spells out: when the truth vectors sit in a frame
 * co-rotating with the body's spin they are not comparable to a fixed-frame
 * propagator's output at all, so the honest answer names the input that ruled
 * the model out rather than quietly returning nothing.
 *
 * `trackingStation.bodies` is a DEP without being a contract input: the mark needs only
 * `@vessel.orbit#mu`, and the roster is wanted for the atmosphere floor. Being a
 * bare Topic dep makes an absent roster a decline here, which is stricter than
 * `vessel.orbit`'s posture on the same fact and deliberately so:
 * this channel is dev-only by convention, so a frame withheld while the
 * once-a-second body channel lands costs nothing, and the alternative is a conic
 * drawn through air with no way to know it.
 */
function registerOrbitTruthReckoner(): void {
  registerReckoner("vessel.orbit.truth", CORE_RECKONER_OWNER, {
    deps: [
      "vessel.orbit",
      "trackingStation.bodies",
      { reading: "vessel.propulsion" },
      { reading: "system.uplink.pending" },
    ],
    reckon(point, [orbitPoint, bodiesPoint, thrust, pending], { reckonUt }) {
      if (point.payload?.frameRotating === true) {
        return {
          declined: {
            reason: "model-inapplicable",
            input: "frameRotating",
            note: "these vectors are in a frame co-rotating with the body, not the fixed frame a conic solves in",
          },
        };
      }
      const admissible = keplerAdmissibility(
        orbitPoint,
        bodiesPoint?.payload ?? undefined,
        reckonUt,
        loadedCoastEvidence(thrust, pending),
      );
      if ("declined" in admissible || orbitPoint?.payload == null) {
        return "declined" in admissible
          ? admissible
          : { declined: { reason: "input-absent", input: "@vessel.orbit" } };
      }
      const orbit = orbitPoint.payload;
      if (propagateVesselOrbit(orbit, reckonUt) == null) {
        return {
          declined: {
            reason: "model-inapplicable",
            input: "@vessel.orbit",
            note: "parabolic elements: neither the closed nor the open solve has an answer for them",
          },
        };
      }
      return {
        modelled: movedFields("kepler-propagation", "position", "velocity"),
        reckon: (at) => {
          const state = propagateVesselOrbit(orbit, at);
          const p =
            state?.position ?? ([Number.NaN, Number.NaN, Number.NaN] as const);
          const v =
            state?.velocity ?? ([Number.NaN, Number.NaN, Number.NaN] as const);
          return {
            position: metres(p as readonly [number, number, number]),
            velocity: {
              x: value("m/s", v[0]),
              y: value("m/s", v[1]),
              z: value("m/s", v[2]),
            },
          };
        },
      };
    },
  });
}

export function registerCoreReckoners(): void {
  registerLiveRunReckoners();
  registerOrbitTruthReckoner();
}

registerCoreReckoners();
