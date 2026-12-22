// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  blindTo,
  followDocs,
  plantedClock,
  plantedGithub,
} from "../../../scripts/docs-follow.mjs";

/**
 * A release waits for the Uplink docs it starts and is red when they are. The
 * docs were red for three weeks while everything that started them went green,
 * because starting a workflow succeeds whatever the run goes on to do.
 */

const run = (id: number, status: string, conclusion: string | null) => ({
  id,
  event: "workflow_dispatch",
  status,
  conclusion,
});

const follow = (github: ReturnType<typeof plantedGithub>) =>
  followDocs(github, { clock: plantedClock(), log: () => {} });

describe("following the docs build", () => {
  it("fails every planted red build, and says so when it cannot", async () => {
    expect(await blindTo()).toEqual([]);
    const walksAway = async () => ({ id: 1, url: "" });
    expect(await blindTo(walksAway)).toContain("a failed build");
  });

  it("names the failed run", async () => {
    await expect(
      follow(plantedGithub([run(7, "completed", "failure")])),
    ).rejects.toThrow(/ended failure.*actions\/runs\/7/);
  });

  it("follows a cancelled run to the one that replaced it", async () => {
    const github = plantedGithub([
      run(7, "completed", "cancelled"),
      run(8, "completed", "success"),
    ]);
    expect((await follow(github)).id).toBe(8);
  });

  it("finds the run when the dispatch answers without naming it", async () => {
    const github = plantedGithub([run(7, "completed", "success")], {
      anonymous: true,
    });
    expect((await follow(github)).id).toBe(7);
  });
});

describe("release.yml", () => {
  const workflow = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../.github/workflows/release.yml",
    ),
    "utf8",
  );
  const start = workflow.indexOf("\n  docs-follow:\n");
  const next = workflow.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
  const job = workflow.slice(start, start + 1 + next);

  it("waits for the docs after the tags move, with nothing to soften a failure", () => {
    expect(start, "the docs-follow job").toBeGreaterThan(-1);
    expect(job).toMatch(/needs: \[move-tags\]/);
    expect(job).toMatch(/^ {8}run: node scripts\/docs-follow\.mjs/m);
    expect(job).not.toMatch(/continue-on-error|\|\||::warning::/);
  });

  it("starts the docs from nowhere else", () => {
    expect(workflow).not.toMatch(
      /gh workflow run[^\n]*\n?[^\n]*uplink-dev-docs/,
    );
  });
});
