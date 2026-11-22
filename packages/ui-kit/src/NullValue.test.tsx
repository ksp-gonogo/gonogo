import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { NULL_DISPLAY, NullValue } from "./NullValue";

describe("NULL_DISPLAY", () => {
  it("is a single em dash (U+2014)", () => {
    // Compared by code point, so nullDisplay.ts stays the one allowed literal occurrence.
    expect(NULL_DISPLAY).toHaveLength(1);
    expect(NULL_DISPLAY.codePointAt(0)).toBe(0x2014);
  });
});

describe("NullValue", () => {
  it("renders NULL_DISPLAY", () => {
    render(<NullValue />);
    expect(screen.getByText(NULL_DISPLAY)).toBeInTheDocument();
  });

  it("renders through Value's muted tone", () => {
    render(<NullValue />);
    const node = screen.getByText(NULL_DISPLAY);
    expect(node).toHaveStyle({ color: "var(--color-text-muted)" });
  });
});
