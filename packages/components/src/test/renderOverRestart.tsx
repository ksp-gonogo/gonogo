import { TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { act, type RenderResult, render } from "@ksp-gonogo/test-utils";
import { type ReactNode, useState } from "react";
import type { StreamFixture } from "./setupStreamFixture";

/**
 * Renders `children` over the stream of `first`, in a tree that stays mounted
 * when `restart` puts another stream under it. That is what a restart of the
 * game does to a widget: a new client and a new store, with nothing carried
 * over, under the same mounted widget.
 */
export function renderOverRestart(
  children: ReactNode,
  first: StreamFixture,
): RenderResult & { restart: (next: StreamFixture) => void } {
  let swap: (next: StreamFixture) => void = () => {};
  function Host() {
    const [stream, setStream] = useState(first);
    swap = setStream;
    return (
      <TelemetryProvider client={stream.client} store={stream.store}>
        {children}
      </TelemetryProvider>
    );
  }
  return {
    ...render(<Host />),
    restart: (next: StreamFixture) => act(() => swap(next)),
  };
}
