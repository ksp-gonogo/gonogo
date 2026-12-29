import type { Page } from "@playwright/test";

/**
 * The tiles whose resize marks an operator can see, by the tile's id, with how
 * many of its marks are drawn. A mark counts as drawn when nothing from the
 * mark up to the page hides it, and it must be in the theme's muted text
 * colour, or this throws.
 */
export function drawnMarks(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--color-text-muted)";
    document.body.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();

    const drawn: Record<string, number> = {};
    for (const handle of document.querySelectorAll(".react-resizable-handle")) {
      const mark = getComputedStyle(handle, "::after");
      for (const colour of [mark.borderRightColor, mark.borderBottomColor])
        if (colour !== muted)
          throw new Error(`a resize mark is ${colour}, not ${muted}`);
      let opacity = Number(mark.opacity);
      for (let el: Element | null = handle; el; el = el.parentElement)
        opacity *= Number(getComputedStyle(el).opacity);
      if (opacity < 1 || mark.visibility !== "visible") continue;
      if (!handle.getClientRects().length) continue;
      const tile = handle.closest("[data-i]")?.getAttribute("data-i") ?? "";
      drawn[tile] = (drawn[tile] ?? 0) + 1;
    }
    return drawn;
  });
}
