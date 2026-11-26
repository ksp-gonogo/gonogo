import { carryStart, flightState } from "./ephemeris";
import { DEG, length } from "./math";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerSource } from "./testing/keplerPaths";

/* One moment of a craft coming down to Kerbin's sea, as the game sent `vessel.orbit` and `vessel.flight` together. */
const UT = 637_584_390.6491523;
const ORBIT = {
  sma: 304_790.81930140377,
  ecc: 0.9838836350448348,
  inc: 1.1430154151497376,
  lan: 215.5383273059914,
  argPe: 6.1065425447092,
  meanAnomalyAtEpoch: 3.2227750180027837,
  epoch: 637_584_390.6291523,
  mu: 3_531_599_999_999.9995,
};
const FLIGHT = {
  latitude: -0.12577407369357568,
  longitude: -74.00117352063603,
  altitudeAsl: 4_418.441209138022,
  orbitalSpeed: 314.6130739821804,
};

describe("a flying craft's state on a run's axes", () => {
  it("puts the craft over the latitude and longitude the game reported, at its height and speed, once the provider carries it to the run's start", async () => {
    const system = stockSystem(UT);
    const kerbin = system.bodies.find((b) => b.name === "Kerbin");
    if (!kerbin) throw new Error("no Kerbin");
    const held = flightState(ORBIT, kerbin, UT);
    expect(held.epoch).toBe(ORBIT.epoch);
    const carried = await carryStart(
      {
        ...munCraft(),
        body: { ...munCraft().body, name: "Kerbin" },
        system: { ut: UT, bodies: system.bodies },
        start: { ...held, stage: 1 },
        plan: { steps: [] },
      },
      keplerSource,
    );
    if (!carried.start) throw new Error("no start");
    expect(carried.start.epoch).toBeUndefined();
    const { position, velocity } = carried.start;
    const r = length(position);
    expect(Math.asin(position[2] / r) / DEG).toBeCloseTo(FLIGHT.latitude, 2);
    /* The run's +X is the prime meridian at the moment it starts, so the longitude is read straight off the axes. */
    expect(Math.atan2(position[1], position[0]) / DEG).toBeCloseTo(
      FLIGHT.longitude,
      2,
    );
    expect(r - kerbin.radius).toBeCloseTo(FLIGHT.altitudeAsl, -1);
    expect(length(velocity)).toBeCloseTo(FLIGHT.orbitalSpeed, 0);
  });
  it("waits for a provider that is still working on the path that carries the craft", async () => {
    const system = stockSystem(UT);
    const kerbin = system.bodies.find((b) => b.name === "Kerbin");
    if (!kerbin) throw new Error("no Kerbin");
    let asks = 0;
    const carried = await carryStart(
      {
        ...munCraft(),
        body: { ...munCraft().body, name: "Kerbin" },
        system: { ut: UT, bodies: system.bodies },
        start: { ...flightState(ORBIT, kerbin, UT), stage: 1 },
        plan: { steps: [] },
      },
      {
        ...keplerSource,
        paths: async (asked) =>
          ++asks === 1
            ? asked.map(() => ({
                kind: "refused" as const,
                refusal: "The path is still being integrated.",
                stillWorking: true,
              }))
            : keplerSource.paths(asked),
      },
    );
    expect(asks).toBe(2);
    expect(carried.start?.epoch).toBeUndefined();
  });
});
