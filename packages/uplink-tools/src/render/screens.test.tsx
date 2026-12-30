// @vitest-environment jsdom
import { registerComponent, useScreenName } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  installRenderProbe,
  type RenderProbeApi,
  type ScenePayload,
} from "../render-probe";
import { OTHER_SCREEN_ATTR } from "./probe-global";
import { sceneClockIsSealed } from "./sceneClock";
import { DRAWING_ATTR } from "./stillDrawing";

const SLICES = 200;

/** A widget that draws over many zero-length timers and marks itself until it is done. */
function SlowSketch() {
  const ref = useRef<HTMLParagraphElement>(null);
  const name = useScreenName();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.setAttribute(DRAWING_ATTR, "the sketch");
    let left = SLICES;
    let timer: ReturnType<typeof setTimeout>;
    const slice = () => {
      left -= 1;
      if (left > 0) {
        timer = setTimeout(slice, 0);
        return;
      }
      el.removeAttribute(DRAWING_ATTR);
      el.dataset.done = "";
    };
    const start = () => {
      left = SLICES;
      delete el.dataset.done;
      el.setAttribute(DRAWING_ATTR, "the sketch");
      timer = setTimeout(slice, 0);
    };
    start();
    el.addEventListener("click", start);
    return () => {
      clearTimeout(timer);
      el.removeEventListener("click", start);
    };
  }, []);
  return (
    <p ref={ref} className="sketch">
      {name ?? "no name"}
    </p>
  );
}

const PAYLOAD: ScenePayload = {
  target: { kind: "widget", id: "probe-slow-sketch" },
  fixture: "slow",
  pinnedUt: 1000,
  declaredTopics: [],
  emits: [],
  config: {},
  slotProps: {},
  dataSources: {},
  w: 4,
  h: 4,
  pxW: 200,
  pxH: 200,
  starve: false,
};

// The probe drives React as a page does; inside `act` nothing would commit until the scope closed.
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");

describe("a scene in the render probe", () => {
  let probe: RenderProbeApi;

  beforeAll(async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
    // jsdom builds its frames on the page's own setInterval, which the scene clock takes; a browser's frames are not timers.
    const later = globalThis.setTimeout.bind(globalThis);
    let at = 0;
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
      later(() => {
        at += 16;
        fn(at);
      }, 1),
    );
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    probe = await installRenderProbe();
    registerComponent({
      id: "probe-slow-sketch",
      name: "Slow sketch",
      description: "Draws in slices.",
      tags: [],
      component: SlowSketch,
    });
  });

  afterAll(async () => {
    await probe.unmountScene();
    document.getElementById("root")?.remove();
    vi.unstubAllGlobals();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  });

  it("is reported only once its widget has finished drawing", async () => {
    await probe.renderScene(PAYLOAD);
    expect(document.querySelector(".sketch")?.hasAttribute("data-done")).toBe(
      true,
    );
  });

  it("finishes a drawing that starts while the scene clock is stopped", async () => {
    await probe.renderScene({ ...PAYLOAD, sceneClock: true });
    expect(sceneClockIsSealed()).toBe(true);
    await probe.stepScene({ click: ".sketch" }, 0);
    expect(document.querySelector(".sketch")?.hasAttribute("data-done")).toBe(
      true,
    );
  });

  it("mounts each other screen under its own name, outside the picture", async () => {
    const report = await probe.renderScene({
      ...PAYLOAD,
      screens: ["FIDO", "Flight"],
    });
    expect(report.elements.join("\n")).toContain("FIDO");
    expect(report.elements.join("\n")).not.toContain("Flight");
    const other = document.querySelector(`[${OTHER_SCREEN_ATTR}="Flight"]`);
    expect(other?.textContent).toBe("Flight");
  });

  it("takes the other screens away with the scene", async () => {
    await probe.renderScene({ ...PAYLOAD, screens: ["FIDO", "Flight"] });
    await probe.renderScene(PAYLOAD);
    expect(document.querySelector(`[${OTHER_SCREEN_ATTR}]`)).toBeNull();
    expect(document.querySelector(".sketch")?.textContent).toBe("no name");
  });
});
