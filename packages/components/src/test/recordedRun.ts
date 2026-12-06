import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RelayedRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { installRecordedLiveRun } from "@ksp-gonogo/sitrep-sdk/testing";

/**
 * The live run the controller flew from one of the scenes kept beside it in
 * `@ksp-gonogo/core`, installed as the run the store reads, so a widget under
 * test reads the modelled figures the app does. Returns the function that takes
 * it away again. Scenes are `space-weather-climb`, `kerbin-coast`,
 * `kerbin-steady-burn` and `kerbin-target-ahead`; each starts at the game time
 * its scene names in `recordings.test.ts`.
 */
export function installRecordedRun(scene: string): () => void {
  const recorded: RelayedRun = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        "..",
        "core",
        "src",
        "liveRun",
        "recordings",
        `${scene}.json`,
      ),
      "utf8",
    ),
  );
  return installRecordedLiveRun(recorded);
}
