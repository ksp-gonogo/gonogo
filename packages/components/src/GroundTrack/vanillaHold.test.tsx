import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { VanillaHoldProbe } from "./VanillaSuppressionProbe";

describe("VanillaHoldProbe", () => {
  it("holds the stock texture until the Domain has answered", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const calls: boolean[] = [];
    const { unmount } = render(
      <fixture.Provider>
        <VanillaHoldProbe
          id="fake-base"
          domain="scansat"
          onPendingChange={(_, pending) => calls.push(pending)}
        />
      </fixture.Provider>,
    );
    expect(calls.at(-1)).toBe(true);

    act(() => {
      fixture.emit("scansat.available", true);
    });
    await waitFor(() => expect(calls.at(-1)).toBe(false));
    unmount();
  });
});
