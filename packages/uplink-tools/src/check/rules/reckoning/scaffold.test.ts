// @vitest-environment node
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addToUplink } from "../../../cli/add";
import { newUplink } from "../../../cli/new";
import { createMemoryProgram } from "../../program";
import { reckoningFindings } from "./index";

/*
 * The scaffold is written to a scratch directory, then read into a client that
 * sits inside this package, so its imports of the sdk resolve to the real one.
 */
const CLIENT = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "scaffolded-client",
);

const scratch: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

async function scaffold(topics: "own" | "core"): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "gonogo-reckoning-"));
  scratch.push(dir);
  vi.spyOn(console, "log").mockImplementation(() => {});
  await newUplink(
    [
      "probe",
      "--yes",
      "--topics",
      topics,
      "--author",
      "T",
      "--no-repo",
      "--no-ksp",
      "--no-generate",
      "--no-install",
    ],
    dir,
  );
  for (const kind of [
    "widget",
    "augment",
    "contribution",
    "processor",
    "setting",
    "unit",
  ] as const) {
    addToUplink(
      dir,
      kind,
      `added ${kind}`,
      kind === "augment"
        ? { slot: "partneruplink.panel", declareSlot: true }
        : kind === "contribution"
          ? { slot: "partneruplink.badges", declareSlot: true }
          : {},
    );
  }
  return join(dir, "client");
}

describe("reckoning/prediction-only over the scaffold", () => {
  for (const topics of ["own", "core"] as const) {
    it(`finds nothing in a scaffold with ${topics} Topics and one of every kind added`, async () => {
      const written = await scaffold(topics);
      const files = Object.fromEntries(
        sources(join(written, "src")).map((path) => [
          join(CLIENT, relative(written, path)),
          readFileSync(path, "utf8"),
        ]),
      );
      const program = createMemoryProgram(ts, files);
      const { findings, read } = reckoningFindings(ts, program, CLIENT);
      expect(read).toBeGreaterThan(5);
      expect(findings).toEqual([]);
    }, 120_000);
  }
});
