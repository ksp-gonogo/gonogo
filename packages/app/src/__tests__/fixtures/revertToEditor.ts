import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerMessage } from "@ksp-gonogo/sitrep-sdk";

/**
 * The frames a Steam Deck sent the main screen over a revert from a flight at
 * UT 365.58 to the VAB at UT 313.5, in the order they arrived, cut to a dozen
 * Topics and the fields the tests read. A second craft is opened at the end.
 */
export const REVERT_TO_EDITOR: ServerMessage[] = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "revert-to-editor.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
