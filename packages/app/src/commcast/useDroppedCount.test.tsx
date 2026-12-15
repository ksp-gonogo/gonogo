import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { queuedUpdates } from "../test/queuedUpdates";
import { CommcastLog } from "./CommcastLog";
import { useDroppedCount } from "./useDroppedCount";

let tickOther: () => void = () => {};
/* Any render elsewhere in the tree is what moves a bailed-out update onto its hook's queue, and the probe, which never renders again, never drains it. */
function Other() {
  const [n, setN] = useState(0);
  tickOther = () => setN((v) => v + 1);
  return <span>{n}</span>;
}

function Probe({ log }: { log: CommcastLog }) {
  useDroppedCount(log);
  return <div data-testid="probe" />;
}

describe("useDroppedCount", () => {
  it("queues nothing for a log change that leaves the count where it was", () => {
    const log = new CommcastLog({
      screenKey: "dropped-count",
      storage: undefined,
    });

    const { getByTestId } = render(
      <>
        <Probe log={log} />
        <Other />
      </>,
    );
    for (let i = 0; i < 300; i++) {
      act(() => log.replaceForTesting({}));
    }
    act(() => tickOther());
    expect(queuedUpdates(getByTestId("probe"))).toBeLessThan(5);
  });
});
