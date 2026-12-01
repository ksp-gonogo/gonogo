import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const ENTRY = fileURLToPath(new URL("./index.ts", import.meta.url));

/** The source files esbuild pulls in when it bundles an entry with nothing marked external. */
async function inputsOf(entry: string): Promise<string[]> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "browser",
    logLevel: "silent",
  });
  return Object.keys(result.metafile.inputs);
}

describe("the /maths entry", () => {
  it("bundles with no React, which a pilot running in a worker cannot import", async () => {
    const inputs = await inputsOf(ENTRY);
    expect(inputs.length).toBeGreaterThan(5);
    expect(
      inputs.filter((i) => /node_modules\/(react|react-dom)\//.test(i)),
    ).toEqual([]);
  });

  it("sees a planted React import, so a clean result is not blindness", async () => {
    const planted = fileURLToPath(
      new URL("./__planted-react.ts", import.meta.url),
    );
    const { writeFileSync, rmSync } = await import("node:fs");
    writeFileSync(
      planted,
      'import { useState } from "react";\nexport const planted = useState;\n',
    );
    try {
      const inputs = await inputsOf(planted);
      expect(inputs.some((i) => /node_modules\/react\//.test(i))).toBe(true);
    } finally {
      rmSync(planted);
    }
  });
});
