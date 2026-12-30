// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { DRAWING_ATTR, whenDrawn } from "./stillDrawing";

function drawing(what: string): { root: HTMLElement; part: HTMLElement } {
  const root = document.createElement("div");
  const part = document.createElement("canvas");
  part.setAttribute(DRAWING_ATTR, what);
  root.append(part);
  return { root, part };
}

describe("whenDrawn", () => {
  it("waits for the widget to take its mark off, however long that is", async () => {
    const { root, part } = drawing("the surface");
    let turns = 0;
    await whenDrawn([root], "a scene", {
      turn: () => {
        turns += 1;
        if (turns === 5) part.removeAttribute(DRAWING_ATTR);
      },
    });
    expect(turns).toBe(5);
  });

  it("waits on every screen of a scene", async () => {
    const { root, part } = drawing("the surface");
    const turn = vi.fn(() => part.removeAttribute(DRAWING_ATTR));
    await whenDrawn([document.createElement("div"), root], "a scene", { turn });
    expect(turn).toHaveBeenCalled();
  });

  it("takes no frame when nothing is marked", async () => {
    const turn = vi.fn();
    await whenDrawn([document.createElement("div")], "a scene", { turn });
    expect(turn).not.toHaveBeenCalled();
  });

  it("fails at the limit, naming the subject and what it was drawing", async () => {
    const { root } = drawing("the fine sketch");
    await expect(
      whenDrawn([root], "duna: widget ground-track", { limitMs: 20 }),
    ).rejects.toThrow(
      /duna: widget ground-track was still drawing.*the fine sketch/,
    );
  });

  it("names the element when the mark says nothing", async () => {
    const { root } = drawing("");
    await expect(whenDrawn([root], "s", { limitMs: 20 })).rejects.toThrow(
      /<canvas>/,
    );
  });
});
