import { registerAugment } from "@ksp-gonogo/core";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActiveModePane } from "./ActiveModePane";

afterEach(() => {
  act(() => setModeLayer(undefined));
  vi.unstubAllGlobals();
});

describe("the pane of the mode the dashboard is in", () => {
  it("leaves its sections as they were when the layer is sent again", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    let renders = 0;
    registerAugment({
      id: "test-active-count.live",
      augments: "mode-sections.live",
      label: "Test Active Count",
      component: () => {
        renders++;
        return <p>counted</p>;
      },
    });
    const layer = (revision: number) =>
      ({
        mode: "planning",
        entry: 1,
        modelled: true,
        frames: [],
        revision,
      }) as never;
    render(
      <ModalProvider>
        <ActiveModePane titleFor={(mode) => mode.name} />
      </ModalProvider>,
    );
    act(() => setModeLayer(layer(1)));
    const before = renders;
    act(() => setModeLayer(layer(2)));
    act(() => setModeLayer(layer(3)));
    expect(renders - before).toBe(0);
  });
});
