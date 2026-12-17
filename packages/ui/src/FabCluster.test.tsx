import { act, fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Fab } from "./Fab";
import {
  FabClusterProvider,
  fabsPerColumn,
  packFab,
  placeFab,
} from "./FabCluster";
import { FabClusterToggle } from "./FabClusterToggle";

function stubPointer(coarse: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (
      query: string,
    ): Pick<
      MediaQueryList,
      "matches" | "media" | "addEventListener" | "removeEventListener"
    > => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  );
}

describe("Fab focus ring", () => {
  it("leaves the outline to the glyph, so a hidden focused FAB shows no box of its own", () => {
    render(
      <FabClusterProvider>
        <Fab bottom={84} aria-label="Ring">
          r
        </Fab>
      </FabClusterProvider>,
    );
    const fab = screen.getByRole("button", { name: "Ring", hidden: true });
    /* jsdom reports "none" for an unset outline, so the rule itself is read. */
    const rules = Array.from(document.styleSheets).flatMap((sheet) =>
      Array.from(sheet.cssRules),
    );
    const own = rules.filter(
      (rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule &&
        fab.classList.contains(rule.selectorText.replace(/^\./, "")),
    );
    expect(own.map((rule) => rule.style.outline)).toContain("none");
  });
});

function renderCluster() {
  render(
    <FabClusterProvider>
      <Fab bottom={84} aria-label="Settings">
        s
      </Fab>
    </FabClusterProvider>,
  );
  return screen.getByRole("button", { name: "Settings" });
}

describe("FabCluster", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps secondaries hidden until hover on a fine pointer", () => {
    stubPointer(false);
    const button = renderCluster();
    expect(button).toHaveAttribute("tabindex", "-1");
    fireEvent.mouseEnter(button);
    expect(button).toHaveAttribute("tabindex", "0");
  });

  it("still opens the cluster when the caller passes its own focus handler", () => {
    stubPointer(false);
    const onFocus = vi.fn();
    render(
      <FabClusterProvider>
        <Fab bottom={84} aria-label="Settings" onFocus={onFocus}>
          s
        </Fab>
      </FabClusterProvider>,
    );
    const button = screen.getByRole("button", { name: "Settings" });
    act(() => button.focus());
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute("tabindex", "0");
  });

  it("stays closed when focus is handed back after a pointer press, and opens after a key", () => {
    stubPointer(false);
    const button = renderCluster();
    fireEvent.pointerDown(document.body);
    act(() => button.focus());
    expect(button).toHaveAttribute("tabindex", "-1");

    act(() => button.blur());
    fireEvent.keyDown(document.body, { key: "Escape" });
    act(() => button.focus());
    expect(button).toHaveAttribute("tabindex", "0");
  });

  it("runs the action when the label text is clicked", async () => {
    stubPointer(false);
    const onClick = vi.fn();
    render(
      <FabClusterProvider>
        <Fab bottom={84} aria-label="Settings" onClick={onClick}>
          s
        </Fab>
      </FabClusterProvider>,
    );
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Settings" }));
    await userEvent.click(screen.getByText("Settings"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  describe("on a coarse pointer", () => {
    function renderTouch() {
      stubPointer(true);
      render(
        <FabClusterProvider>
          <FabClusterToggle />
          <Fab bottom={84} aria-label="Settings">
            s
          </Fab>
        </FabClusterProvider>,
      );
      return {
        toggle: screen.getByRole("button", { name: "Menu" }),
        settings: screen.getByRole("button", { name: "Settings" }),
      };
    }

    it("keeps secondaries hidden until the toggle is tapped, whatever hover or focus a touch synthesises", async () => {
      const { toggle, settings } = renderTouch();
      expect(settings).toHaveAttribute("tabindex", "-1");
      fireEvent.mouseEnter(toggle);
      act(() => toggle.focus());
      expect(settings).toHaveAttribute("tabindex", "-1");

      await userEvent.setup().click(toggle);

      expect(settings).toHaveAttribute("tabindex", "0");
      expect(screen.getByText("Settings", { selector: "span" })).toBeVisible();
    });

    it("closes when the toggle is tapped again", async () => {
      const user = userEvent.setup();
      const { toggle, settings } = renderTouch();
      await user.click(toggle);
      await user.click(toggle);
      expect(settings).toHaveAttribute("tabindex", "-1");
    });

    it("closes after a button in the cluster is chosen", async () => {
      const user = userEvent.setup();
      const { toggle, settings } = renderTouch();
      await user.click(toggle);
      await user.click(settings);
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(settings).toHaveAttribute("tabindex", "-1");
    });
  });

  describe("toggle", () => {
    function renderWithToggle() {
      stubPointer(false);
      render(
        <FabClusterProvider>
          <FabClusterToggle />
          <Fab bottom={84} aria-label="Settings">
            s
          </Fab>
        </FabClusterProvider>,
      );
      return {
        toggle: screen.getByRole("button", { name: "Menu" }),
        settings: screen.getByRole("button", { name: "Settings" }),
      };
    }

    it("opens and closes the cluster by click, with no hover involved", async () => {
      const user = userEvent.setup();
      const { toggle, settings } = renderWithToggle();
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(settings).toHaveAttribute("tabindex", "-1");

      await user.click(toggle);
      await user.unhover(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(settings).toHaveAttribute("tabindex", "0");

      await user.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "false");
    });

    it("opens on Enter and Space and points aria-controls at the cluster", async () => {
      const user = userEvent.setup();
      const { toggle } = renderWithToggle();
      expect(
        document.getElementById(toggle.getAttribute("aria-controls") ?? ""),
      ).not.toBeNull();

      act(() => toggle.focus());
      await user.keyboard("{Enter}");
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      await user.keyboard(" ");
      expect(toggle).toHaveAttribute("aria-expanded", "false");
    });

    it("closes on Escape and returns focus to the toggle", async () => {
      const user = userEvent.setup();
      const { toggle, settings } = renderWithToggle();
      await user.click(toggle);
      act(() => settings.focus());

      await user.keyboard("{Escape}");

      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(toggle).toHaveFocus();
    });

    it("closes when a pointer lands outside the cluster", async () => {
      const user = userEvent.setup();
      const { toggle } = renderWithToggle();
      await user.click(toggle);

      await user.click(document.body);

      expect(toggle).toHaveAttribute("aria-expanded", "false");
    });

    it("closes for a pointer on something that stops the event for itself", async () => {
      const user = userEvent.setup();
      const { toggle } = renderWithToggle();
      render(
        <button type="button" onPointerDown={(e) => e.stopPropagation()}>
          part window
        </button>,
      );
      await user.click(toggle);

      await user.click(screen.getByRole("button", { name: "part window" }));

      expect(toggle).toHaveAttribute("aria-expanded", "false");
    });
  });
});

describe("placeFab", () => {
  it("leaves every button where it asked while the cluster fits the window", () => {
    expect(placeFab(84, 844)).toEqual({ bottom: 84, offset: 0 });
    expect(placeFab(444, 844)).toEqual({ bottom: 444, offset: 0 });
  });

  it("wraps the buttons that do not fit into a column to the left", () => {
    const perColumn = fabsPerColumn(390);
    expect(perColumn).toBe(4);
    expect(placeFab(84 + 60 * (perColumn - 1), 390).offset).toBe(0);
    expect(placeFab(84 + 60 * perColumn, 390)).toEqual({
      bottom: 84,
      offset: 232,
    });
  });

  it("keeps at least one button per column in a very short window", () => {
    expect(fabsPerColumn(100)).toBe(1);
  });
});

describe("packFab", () => {
  it("stacks the mounted FABs from the first slot with no gap for an absent one", () => {
    const mounted = [144, 264, 324];
    expect(packFab(144, mounted)).toBe(84);
    expect(packFab(264, mounted)).toBe(144);
    expect(packFab(324, mounted)).toBe(204);
  });

  it("puts a FAB that asks for less than the first slot next to the toggle", () => {
    expect(packFab(60, [84, 60, 144])).toBe(84);
    expect(packFab(84, [84, 60, 144])).toBe(144);
  });

  it("leaves a FAB nobody registered where it asked to be", () => {
    expect(packFab(444, [144])).toBe(444);
  });
});

describe("a cluster missing a FAB", () => {
  it("draws the one above it in the gap", async () => {
    render(
      <FabClusterProvider>
        <Fab bottom={84} aria-label="First">
          a
        </Fab>
        <Fab bottom={204} aria-label="Third">
          c
        </Fab>
      </FabClusterProvider>,
    );
    await act(async () => {});
    const third = screen.getByRole("button", { name: "Third", hidden: true });
    expect(getComputedStyle(third).bottom).toContain("144px");
  });
});
