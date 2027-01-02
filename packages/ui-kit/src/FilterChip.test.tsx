import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilterChip } from "./FilterChip";

const chips = () => (
  <div style={{ rowGap: "6px" }}>
    <FilterChip label="Probe" selected={false} onToggle={() => {}} />
    <FilterChip label="Relay" selected onToggle={() => {}} />
  </div>
);

/* jsdom lays nothing out, so each chip's row position is given by its label. */
function layOut(tops: Record<string, number>) {
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
    function (this: HTMLElement) {
      return tops[this.textContent ?? ""] ?? 0;
    },
  );
}

describe("FilterChip rows", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the full touch area while the chips sit in one row", () => {
    layOut({ Probe: 0, Relay: 0 });
    render(chips());
    for (const chip of screen.getAllByRole("button")) {
      expect(chip.hasAttribute("data-wrapped")).toBe(false);
    }
  });

  it("closes the rows up to the parent's gap once the chips wrap", () => {
    layOut({ Probe: 0, Relay: 32 });
    render(chips());
    for (const chip of screen.getAllByRole("button")) {
      expect(chip.hasAttribute("data-wrapped")).toBe(true);
      expect(chip.style.getPropertyValue("--filter-chip-row-gap")).toBe("6px");
    }
  });
});
