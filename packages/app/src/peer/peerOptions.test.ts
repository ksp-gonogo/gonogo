import { describe, expect, it } from "vitest";
import { peerBrokerOptions } from "./peerOptions";

describe("the options a screen reaches the broker with", () => {
  it("sends no key of its own, so the public broker takes the library's", () => {
    expect(peerBrokerOptions()).not.toHaveProperty("key");
  });
});
