import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type EditorCraft,
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  type WireOf,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";

import type { LaunchBodyFigures } from "./editorAdapter";

interface EditorWire {
  craft: WireOf<EditorCraft>;
  parts: WireOf<EditorParts>;
  physics: WireOf<EditorPhysics>;
  launch: WireOf<EditorLaunch>;
  /** The launch body's radius, gravitational parameter and rotation period, as the game lists them with its bodies. */
  body: LaunchBodyFigures;
}

/**
 * The four editor payloads for the craft a recorded flight flew, as the mod
 * sends them: the part rows are the game's own from that flight, stocked as
 * they stood on the pad.
 */
/** The craft a fixture holds: the single-stage craft built by hand from a recorded flight, or the two-stage craft exactly as a real game sent it from the editor. */
export type EditorFixture = "editor-scripted-launch" | "editor-two-stage";

export function editorWire(
  fixture: EditorFixture = "editor-scripted-launch",
): EditorWire {
  // Read from the package root, where the test runner stands: a jsdom test has no file address of its own.
  return JSON.parse(
    readFileSync(
      join(process.cwd(), `src/planning/__fixtures__/${fixture}.json`),
      "utf8",
    ),
  );
}

/** The same payloads as a widget reads them, with each quantity carrying its unit. */
export function editorReadings(
  fixture: EditorFixture = "editor-scripted-launch",
): {
  craft: EditorCraft;
  parts: EditorParts;
  physics: EditorPhysics;
  launch: EditorLaunch;
  body: LaunchBodyFigures;
} {
  const wire = editorWire(fixture);
  return {
    craft: wrapTopicPayload<EditorCraft>("editor.craft", wire.craft),
    parts: wrapTopicPayload<EditorParts>("editor.parts", wire.parts),
    physics: wrapTopicPayload<EditorPhysics>("editor.physics", wire.physics),
    launch: wrapTopicPayload<EditorLaunch>("editor.launch", wire.launch),
    body: wire.body,
  };
}
