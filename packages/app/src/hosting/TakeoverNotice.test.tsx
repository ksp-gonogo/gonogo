import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { TakeoverNotice } from "./TakeoverNotice";

describe("TakeoverNotice", () => {
  it("takes its own room on the page, so it covers no control", () => {
    render(<TakeoverNotice />);

    const style = getComputedStyle(screen.getByRole("status"));

    expect(["fixed", "absolute", "sticky"]).not.toContain(style.position);
  });
});
