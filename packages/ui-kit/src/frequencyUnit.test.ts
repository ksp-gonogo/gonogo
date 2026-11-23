import { describe, expect, it } from "vitest";
import { formatQuantity } from "./units";

describe("the hertz unit", () => {
  it("climbs the frequency ladder", () => {
    expect(formatQuantity(2.2e9, "Hz").symbol).toBe("GHz");
    expect(formatQuantity(1.5e6, "Hz").symbol).toBe("MHz");
    expect(formatQuantity(32e3, "Hz").symbol).toBe("kHz");
    expect(formatQuantity(440, "Hz").symbol).toBe("Hz");
  });

  it("is a frequency and not a data rate", () => {
    expect(formatQuantity(1e6, "Hz").symbol).not.toContain("bit");
    expect(formatQuantity(1e6, "bit/s").symbol).toBe("Mbit/s");
  });
});
