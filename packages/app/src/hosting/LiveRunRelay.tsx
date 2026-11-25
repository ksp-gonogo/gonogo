import type { RelayedRun } from "@ksp-gonogo/core";
import { useEffect } from "react";
import { subscribeLiveRun } from "../telemetry/liveRunBus";

/** The part of the peer host the live run is sent through. */
interface RunRelay {
  setLiveRun(run: RelayedRun | null): void;
}

/**
 * Sends the live run this screen flies to every station, so each reads the
 * same modelled figures of the craft with no simulation of its own. Renders
 * nothing. Mount it on the screen that hosts the mesh.
 */
export function LiveRunRelay({ host }: { host: RunRelay }) {
  useEffect(
    () =>
      subscribeLiveRun((run) => host.setLiveRun(run ? run.relayed() : null)),
    [host],
  );
  return null;
}
