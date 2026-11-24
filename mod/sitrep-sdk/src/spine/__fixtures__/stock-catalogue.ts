import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BodyEntry } from "../../__generated__/contract";

/** The catalogue a captured `stream-data` frame carries, or undefined when the frame carries another Topic. */
function catalogueOf(line: string): BodyEntry[] | undefined {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const frame: unknown = Reflect.get(parsed, "frame");
  if (typeof frame !== "object" || frame === null) return undefined;
  const payload: unknown = Reflect.get(frame, "payload");
  if (typeof payload !== "object" || payload === null) return undefined;
  const bodies: unknown = Reflect.get(payload, "bodies");
  return Array.isArray(bodies) ? bodies : undefined;
}

/** The stock catalogue as the game sent it, from a rig capture. */
export function stockBodies(): BodyEntry[] {
  const capture = readFileSync(
    join(import.meta.dirname, "switch/linked-craft.jsonl"),
    "utf8",
  );
  for (const line of capture.split("\n")) {
    if (!line.includes('"trackingStation.bodies"')) continue;
    const bodies = catalogueOf(line);
    if (bodies !== undefined) return bodies;
  }
  throw new Error("the capture holds no catalogue");
}
