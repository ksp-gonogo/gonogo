// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { act, render, StubTransport } from "../testing";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import {
  type LastKnownPathQuery,
  useLastKnownPath,
} from "./use-last-known-path";

let query: LastKnownPathQuery;
function Probe() {
  query = useLastKnownPath();
  return null;
}

describe("useLastKnownPath", () => {
  it("gives no reply of the game before once the game restarts", async () => {
    const answered = new StubTransport();
    answered.setCommandHandler(() => ({ solved: false, refusal: "no path" }));
    const { rerender } = render(
      <TelemetryProvider client={new TelemetryClient(answered)}>
        <Probe />
      </TelemetryProvider>,
    );
    await act(async () => {
      await query.solve({} as never);
    });
    expect(query.reply).toMatchObject({ refusal: "no path" });

    rerender(
      <TelemetryProvider client={new TelemetryClient(new StubTransport())}>
        <Probe />
      </TelemetryProvider>,
    );
    expect(query.reply).toBeNull();
    expect(query.pending).toBe(false);
  });
});
