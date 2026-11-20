import { flightState } from "./flight";
import { DEG, length } from "./math";
import { stockSystem } from "./test/system";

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
  it("puts the craft over the latitude and longitude the game reported, at its height and speed", () => {
    const kerbin = stockSystem().bodies.find((b) => b.name === "Kerbin");
    if (!kerbin) throw new Error("no Kerbin");
    const { position, velocity } = flightState(ORBIT, kerbin, UT);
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
});
