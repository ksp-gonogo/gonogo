import { act, renderHook } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import {
  baseIsSketch,
  useActivePalette,
  useDetailPencilBase,
  usePencilBase,
} from "./usePencilBase";

describe("usePencilBase", () => {
  it("has no sketch without a texture", () => {
    const { result } = renderHook(() => usePencilBase(null, undefined, 1, 800));
    expect(result.current).toBeNull();
  });

  it("hands the texture back to the caller where the platform cannot draw a sketch", () => {
    // jsdom has no 2D canvas, which is the same failure a tainted cross-origin texture raises.
    const texture = document.createElement("img");
    const { result } = renderHook(() =>
      usePencilBase(texture, "Duna", 0.3, 800),
    );
    expect(result.current).toBeNull();
  });
});

describe("useActivePalette", () => {
  it("keeps the same palette when the root style moves without changing a sketch colour", async () => {
    const { result, unmount } = renderHook(() => useActivePalette());
    const first = result.current;

    await act(async () => {
      document.documentElement.style.setProperty("--mode-top", "12px");
      await Promise.resolve();
    });

    expect(result.current).toBe(first);
    unmount();
    document.documentElement.removeAttribute("style");
  });

  it("hands out a new palette when a sketch colour changes", async () => {
    const { result, unmount } = renderHook(() => useActivePalette());
    const first = result.current;

    await act(async () => {
      document.documentElement.style.setProperty(
        "--color-text-primary",
        "#123456",
      );
      await Promise.resolve();
    });

    expect(result.current).not.toBe(first);
    expect(result.current.coast).toBe("#123456");
    unmount();
    document.documentElement.removeAttribute("style");
  });
});

describe("baseIsSketch", () => {
  it("draws the body's texture for a visited stock body", () => {
    expect(baseIsSketch(true, false)).toBe(false);
  });

  it("draws the sketch for a body the save has never reached", () => {
    expect(baseIsSketch(false, false)).toBe(true);
  });

  it("keeps the sketch as the base wherever a base layer is active, visited or not", () => {
    expect(baseIsSketch(true, true)).toBe(true);
    expect(baseIsSketch(false, true)).toBe(true);
    expect(baseIsSketch(undefined, true)).toBe(true);
  });

  it("draws the texture while the visit state has not arrived", () => {
    expect(baseIsSketch(undefined, false)).toBe(false);
  });
});

describe("useDetailPencilBase", () => {
  it("stops building where the platform cannot draw a sketch", async () => {
    const texture = document.createElement("img");
    const { result } = renderHook(() =>
      useDetailPencilBase(texture, "Kerbin", 1, true),
    );
    expect(result.current).toEqual({ sketch: null, building: true });
    await act(async () => {});
    expect(result.current).toEqual({ sketch: null, building: false });
  });

  it("builds nothing for a texture that is not drawn as a sketch", () => {
    const texture = document.createElement("img");
    const { result } = renderHook(() =>
      useDetailPencilBase(texture, "Kerbin", 1, false),
    );
    expect(result.current.building).toBe(false);
  });
});
