import { screen } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acrossSceneLoad } from "../test/acrossSceneLoad";
import fixture from "./__fixtures__/gravity-turn-east.json";
import { NavballComponent } from "./index";

describe("Navball while the game loads a scene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the dial and the throttle gauge", () => {
    const { container, load } = acrossSceneLoad(
      <NavballComponent config={{ controlMode: true }} id="n" w={12} h={20} />,
      fixture._stream.emits,
    );
    expect(screen.getByLabelText("Attitude indicator")).toBeTruthy();

    load();

    expect(screen.getByLabelText("Attitude indicator")).toBeTruthy();
    expect(container.textContent).toContain("THR80%");
    for (const figure of ["HDG", "PCH", "RLL"]) {
      expect(screen.getByText(figure).parentElement?.textContent).toMatch(
        /, loading/i,
      );
    }
  });
});
