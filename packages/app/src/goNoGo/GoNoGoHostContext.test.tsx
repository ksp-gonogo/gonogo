import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asHostService } from "../test/peerFakes";
import { queuedUpdates } from "../test/queuedUpdates";
import { GoNoGoHostProvider, useGoNoGoSnapshot } from "./GoNoGoHostContext";
import { GoNoGoHostService } from "./GoNoGoHostService";

type Listener = (...args: unknown[]) => void;

/** A peer host that tells the poll about the stations the test names. */
class ScenePeers {
  private listeners = new Map<string, Set<Listener>>();

  private on(event: string, cb: Listener): () => void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(cb);
    this.listeners.set(event, set);
    return () => set.delete(cb);
  }

  fire(event: string, ...args: unknown[]): void {
    for (const cb of this.listeners.get(event) ?? []) cb(...args);
  }

  onPeerConnect = (cb: Listener) => this.on("connect", cb);
  onPeerDisconnect = (cb: Listener) => this.on("disconnect", cb);
  onStationInfo = (cb: Listener) => this.on("info", cb);
  onGonogoVote = (cb: Listener) => this.on("vote", cb);
  onGonogoAbort = (cb: Listener) => this.on("abort", cb);
  broadcast = () => {};
  sendToPeer = () => {};
}

const services: GoNoGoHostService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
});

function Probe() {
  useGoNoGoSnapshot();
  return <div data-testid="probe" />;
}

let tickOther: () => void = () => {};
/* Any render elsewhere in the tree is what moves a bailed-out update onto its hook's queue, and the probe, which never renders again, never drains it. */
function Other() {
  const [n, setN] = useState(0);
  tickOther = () => setN((v) => v + 1);
  return <span>{n}</span>;
}

describe("useGoNoGoSnapshot", () => {
  it("does not queue an update for a notification that says what the last one said", () => {
    const peers = new ScenePeers();
    const service = new GoNoGoHostService(asHostService(peers));
    services.push(service);

    const { getByTestId } = render(
      <GoNoGoHostProvider service={service}>
        <Probe />
        <Other />
      </GoNoGoHostProvider>,
    );

    // The service builds a fresh snapshot on every notification, and a screen joining again changes nothing in it.
    for (let i = 0; i < 300; i++) {
      act(() => peers.fire("connect", "peer-1"));
    }

    act(() => tickOther());
    expect(queuedUpdates(getByTestId("probe"))).toBeLessThan(5);
  });
});
