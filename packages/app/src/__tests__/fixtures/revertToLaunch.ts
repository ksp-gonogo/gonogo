import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerMessage } from "@ksp-gonogo/sitrep-sdk";

/*
 * A revert to the launch pad with signal delay on, as a running game sent it.
 * The launch save is stamped a moment before the craft's first readings, so
 * what stands at the save is the Space Center with no active vessel. The
 * `spaceCenter.scene` frames are written by hand: the recording did not carry
 * that Topic, which the mod resets with every other subscribed Topic.
 */
function frames(stage: "flying" | "loading" | "loaded"): ServerMessage[] {
  return readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      `revert-to-launch-${stage}.jsonl`,
    ),
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

/** From the Space Center, through the launch, to the craft in flight. */
export const REVERT_TO_LAUNCH_FLYING = frames("flying");

/** The load: the reset back to the launch save and what was owed after it. */
export const REVERT_TO_LAUNCH_LOADING = frames("loading");

/** The craft on the pad, its readings arriving again. */
export const REVERT_TO_LAUNCH_LOADED = frames("loaded");
