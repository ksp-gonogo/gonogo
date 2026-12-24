// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function milliseconds(path: string, name: string): number {
  const source = readFileSync(
    fileURLToPath(new URL(path, import.meta.url)),
    "utf8",
  );
  const match = source.match(new RegExp(`const ${name} = (\\d+);`));
  if (!match) throw new Error(`${name} is not declared in ${path}`);
  return Number(match[1]);
}

describe("the probe's wait for provider asks", () => {
  it("outlasts the gap before a new orbit is asked for", () => {
    const wait = milliseconds("./probe-entry.tsx", "HELD_ASK_MS");
    const gap = milliseconds(
      "../../../../mod/sitrep-sdk/src/spine/orbit-states.ts",
      "LEAST_MS_BETWEEN_ASKS",
    );
    expect(wait).toBeGreaterThan(gap);
  });
});
