// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { useValueCommand } from "./command-value";
import { useLatestValue } from "./spine/use-stream";
import { act, render, screen } from "./testing";
import { installTestHost } from "./testing/install-test-host";
import { setupStreamFixture } from "./testing/stream-fixture";
import { value } from "./unit-system/value";

describe("useValueCommand and the clock", () => {
  it("leaves its caller alone until this screen sets a value, then drops that value once its round trip has passed", () => {
    installTestHost({ useLatestValue });
    const fixture = setupStreamFixture();
    const { clock } = fixture.store;
    clock.suspendFrames();
    clock.observeSample(100, 100, 0);
    let renders = 0;
    function Control({ ownAt }: { ownAt?: number }) {
      const { commanded } = useValueCommand("robotics.setTarget", {
        received: 1,
        own: ownAt === undefined ? null : { value: 7, at: value("ut", ownAt) },
      });
      renders += 1;
      return <span>commanded:{commanded}</span>;
    }
    const { rerender } = render(<Control />, { wrapper: fixture.Provider });
    const tick = (seconds: number) =>
      act(() => {
        fixture.wall.advanceBy(seconds);
        clock.emitFrame();
      });

    const still = renders;
    tick(1);
    tick(1);
    expect(renders).toBe(still);

    rerender(<Control ownAt={102} />);
    expect(screen.getByText("commanded:7")).toBeTruthy();
    tick(98);
    expect(screen.getByText("commanded:1")).toBeTruthy();

    const passed = renders;
    tick(1);
    expect(renders).toBe(passed);
  });
});
