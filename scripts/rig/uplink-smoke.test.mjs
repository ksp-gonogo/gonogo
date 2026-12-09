/**
 * How the smoke script reads a host argument and tells a placeholder from a
 * figure.
 *
 *   node --test scripts/rig/uplink-smoke.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { hasFigures, parseHost } from "./uplink-smoke.mjs";

test("a host is read from a bare address, an address and port, or a ws URL", () => {
  assert.deepEqual(parseHost("deck"), { host: "deck", port: 8090 });
  assert.deepEqual(parseHost("192.0.2.5:8091"), {
    host: "192.0.2.5",
    port: 8091,
  });
  assert.deepEqual(parseHost("ws://deck:8090/"), { host: "deck", port: 8090 });
});

test("a tile showing only its title and a notice has no figures", () => {
  assert.equal(
    hasFigures("SPACE WEATHER Awaiting space weather", "SPACE WEATHER"),
    false,
  );
  assert.equal(
    hasFigures(
      "SHIP SYSTEMS No Kerbalism profile reported for this vessel yet.",
      "SHIP SYSTEMS",
    ),
    false,
  );
  assert.equal(hasFigures("ROBOTICS", "ROBOTICS"), false);
});

test("a tile showing a reading has figures", () => {
  assert.equal(hasFigures("ROTORS 2 rotors 120 rpm", "ROTORS"), true);
});
