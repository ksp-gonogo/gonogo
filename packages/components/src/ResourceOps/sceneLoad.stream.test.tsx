import { act } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acrossSceneLoad } from "../test/acrossSceneLoad";
import fixture from "./__fixtures__/vanilla-stock.json";
import { ResourceOpsComponent } from "./index";

describe("Resource Ops while the game loads a scene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the rates and run states, marked held", () => {
    const { container, load } = acrossSceneLoad(
      <ResourceOpsComponent config={{}} id="r" w={12} h={20} />,
      fixture._stream.emits,
    );
    expect(container.textContent).toContain("0.450");

    load();

    expect(container.textContent).toContain("0.450");
    expect(container.textContent).toContain("30.00");
    expect(container.textContent).toContain("7.50");
    expect(container.textContent).not.toContain("run state held");
    expect(container.textContent).toMatch(/0\.450[\s\S]*?, loading/i);
  });

  it("shows the run states on switches that send nothing", () => {
    const {
      container,
      fixture: stream,
      load,
    } = acrossSceneLoad(
      <ResourceOpsComponent config={{}} id="r" w={12} h={20} />,
      fixture._stream.emits,
    );
    const sides = () => [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label^="Run "] button',
      ),
    ];
    const lit = () =>
      sides().map((side) => side.getAttribute("aria-pressed") === "true");
    const before = lit();
    expect(before).toContain(true);

    load();

    expect(lit()).toEqual(before);
    for (const side of sides()) {
      expect(side.getAttribute("aria-disabled")).toBe("true");
      act(() => side.click());
    }
    expect(stream.transport.sentCommands).toEqual([]);
    expect(
      container.querySelector('[aria-label="Resource ops summary"]')
        ?.textContent,
    ).toMatch(/4, loading[\s\S]*active/i);
  });
});
