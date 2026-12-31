// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type GithubRequest,
  plantedClock,
} from "../../../scripts/docs-follow.mjs";
import {
  anonymousGhcr,
  coveredBy,
  dispatchOnce,
  followRun,
  IMAGES,
  imageProblems,
  isNewest,
  main,
  type PublishedImage,
  type PublishRun,
  provedImages,
} from "../../../scripts/release-channels.mjs";

/**
 * A release is green only when anyone can pull its images. A run left behind by
 * an earlier tag of the same name is not this release's own, and starting a run
 * says nothing about how it ends.
 */

const TAG = "v1.0.0";
const SHA = "ac1d7a6f";
const EARLIER_SHA = "ffcc86c5";

const run = (id: number, over: Partial<PublishRun> = {}): PublishRun => ({
  id,
  event: "workflow_dispatch",
  head_branch: TAG,
  head_sha: SHA,
  status: "completed",
  conclusion: "success",
  html_url: `https://example.test/runs/${id}`,
  ...over,
});
const failed = (id: number) => run(id, { conclusion: "failure" });
const going = (id: number) =>
  run(id, { status: "in_progress", conclusion: null });

const quiet = { clock: plantedClock(), log: () => {} };

describe("whether a release starts a publishing run", () => {
  const covered = (runs: PublishRun[], afterFailure: "again" | "leave") =>
    coveredBy(runs, { tag: TAG, sha: SHA, afterFailure }).run?.id;

  it("does not count a run of another commit under the same tag, passed or failed", () => {
    const old = [
      run(1, { head_sha: EARLIER_SHA }),
      run(2, { head_sha: EARLIER_SHA, conclusion: "failure" }),
    ];
    expect(covered(old, "again")).toBeUndefined();
    expect(covered(old, "leave")).toBeUndefined();
  });

  it("counts a run of this commit that passed or is still going", () => {
    expect(covered([run(3)], "again")).toBe(3);
    expect(covered([going(4)], "again")).toBe(4);
    expect(covered([going(4)], "leave")).toBe(4);
    expect(covered([failed(5), run(3)], "leave")).toBe(3);
  });

  it("starts failed or cancelled images again, and leaves a failed mod run for a person", () => {
    const cancelled = run(6, { conclusion: "cancelled" });
    expect(covered([failed(5)], "again")).toBeUndefined();
    expect(covered([cancelled], "again")).toBeUndefined();
    expect(covered([failed(5)], "leave")).toBe(5);
    expect(covered([cancelled], "leave")).toBe(6);
  });
});

/** A GitHub holding `runs`, which adds `next` when a run is started. */
function fakeGithub(runs: PublishRun[], next?: PublishRun, named = true) {
  const started: unknown[] = [];
  const request: GithubRequest = async (method, url, body) => {
    if (method === "POST") {
      started.push(body);
      if (next) runs.push(next);
      return named ? { workflow_run_id: next?.id } : undefined;
    }
    if (url.includes("/workflows/")) return { workflow_runs: [...runs] };
    if (url.includes("/matching-refs/")) return [{ ref: `refs/tags/${TAG}` }];
    return runs.find((each) => url.endsWith(`/runs/${each.id}`));
  };
  return { request, started };
}

const images = {
  workflow: "publish-images.yml",
  tag: TAG,
  sha: SHA,
  afterFailure: "again",
} as const;

describe("starting a publishing run", () => {
  it("starts one on the tag in the release channel and names it", async () => {
    const { request, started } = fakeGithub([], run(7));
    expect(await dispatchOnce(request, images, quiet)).toBe(7);
    expect(started).toEqual([
      expect.objectContaining({ ref: TAG, inputs: { channel: "release" } }),
    ]);
  });

  it("finds the new run in the list when the answer does not name it", async () => {
    const { request } = fakeGithub([failed(5)], going(7), false);
    expect(await dispatchOnce(request, images, quiet)).toBe(7);
  });

  it("fails when the run never appears", async () => {
    const { request } = fakeGithub([], undefined, false);
    await expect(dispatchOnce(request, images, quiet)).rejects.toThrow(
      /no run of it appeared/,
    );
  });

  it("starts nothing when this commit is covered, or in a dry run", async () => {
    const covered = fakeGithub([going(4)]);
    expect(await dispatchOnce(covered.request, images, quiet)).toBe(4);
    expect(covered.started).toEqual([]);

    const dry = fakeGithub([]);
    expect(
      await dispatchOnce(dry.request, { ...images, dryRun: true }, quiet),
    ).toBeUndefined();
    expect(dry.started).toEqual([]);
  });
});

describe("waiting for a publishing run", () => {
  const follow = (only: PublishRun) =>
    followRun(fakeGithub([only]).request, only.id, quiet);

  it("passes on success alone", async () => {
    await expect(follow(run(1))).resolves.toContain("/runs/1");
    for (const conclusion of ["failure", "cancelled", "skipped", "timed_out"]) {
      await expect(follow(run(1, { conclusion }))).rejects.toThrow(conclusion);
    }
  });

  it("fails on a run that does not end in time", async () => {
    await expect(follow(going(1))).rejects.toThrow(/not finished after 90/);
  });
});

describe("the images a release published", () => {
  const whole: PublishedImage = {
    digest: "sha256:new",
    platforms: ["linux/amd64", "linux/arm64", "unknown/unknown"],
  };
  const registry =
    (over: Record<string, PublishedImage | undefined> = {}) =>
    async (image: string, tag: string) => {
      const key = `${image}:${tag}`;
      return key in over ? over[key] : whole;
    };
  const problems = (
    over: Record<string, PublishedImage | undefined>,
    newest = true,
  ) => imageProblems(registry(over), { version: "1.0.0", newest });

  it("are fine when both tags of both images name one digest for both platforms", async () => {
    expect(await problems({})).toEqual([]);
  });

  it.each(
    IMAGES,
  )("are not fine when %s is missing, short or behind", async (image) => {
    const missing = await problems({ [`${image}:1.0.0`]: undefined });
    expect(missing).toEqual([expect.stringMatching(/:1\.0\.0 does not exist/)]);

    const short = { ...whole, platforms: ["linux/amd64"] };
    expect(await problems({ [`${image}:1.0.0`]: short })).toEqual([
      expect.stringMatching(/:1\.0\.0 has no linux\/arm64/),
    ]);

    const behind = { ...whole, digest: "sha256:old" };
    expect(await problems({ [`${image}:latest`]: behind })).toEqual([
      expect.stringMatching(/:latest is sha256:old, not 1\.0\.0's sha256:new/),
    ]);
  });

  it("do not hold latest to a release that is not the newest", async () => {
    const behind = { ...whole, digest: "sha256:newer" };
    expect(await problems({ "gonogo:latest": behind }, false)).toEqual([]);
    const refs = ["v1.0.0", "v1.10.0", "v2.0.0-rc.1"].map((tag) => ({
      ref: `refs/tags/${tag}`,
    }));
    expect(isNewest(refs, "1.10.0")).toBe(true);
    expect(isNewest(refs, "1.0.0")).toBe(false);
  });

  it("fail the release when they cannot be read by the end of the wait", async () => {
    const refused = async () => {
      throw new Error("ghcr.io gave no anonymous token (403)");
    };
    await expect(
      provedImages(refused, { version: "1.0.0", newest: true }, quiet),
    ).rejects.toThrow(/no anonymous token \(403\)/);
    await expect(
      main(["images", "1.0.0"], {
        request: fakeGithub([]).request,
        read: registry({ "gonogo:1.0.0": undefined }),
        clock: plantedClock(),
      }),
    ).rejects.toThrow(/gonogo:1\.0\.0 does not exist/);
  });

  it("are read with an anonymous token", async () => {
    const asked: string[] = [];
    const read = anonymousGhcr(async (url, init) => {
      asked.push(`${url} ${new Headers(init?.headers).get("authorization")}`);
      if (url.includes("/token")) return Response.json({ token: "anon" });
      if (url.endsWith("/0.0.0")) return new Response(null, { status: 404 });
      return Response.json(
        {
          manifests: [{ platform: { os: "linux", architecture: "amd64" } }],
        },
        { headers: { "docker-content-digest": "sha256:x" } },
      );
    });
    expect(await read("gonogo", "1.0.0")).toEqual({
      digest: "sha256:x",
      platforms: ["linux/amd64"],
    });
    expect(asked[0]).toMatch(/ null$/);
    expect(asked[1]).toMatch(/ Bearer anon$/);
    expect(await read("gonogo", "0.0.0")).toBeUndefined();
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
  const job = (name: string) => {
    const start = workflow.indexOf(`\n  ${name}:\n`);
    expect(start, `the ${name} job`).toBeGreaterThan(-1);
    const next = workflow.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
    return workflow.slice(start, next === -1 ? undefined : start + 1 + next);
  };

  it("starts the images and mods of its own commit, and only mods are left after a failure", () => {
    const release = job("release");
    expect(release).toContain(
      'dispatch publish-images.yml "$TAG" "$(git rev-parse HEAD)" --after-failure again',
    );
    expect(release).toContain(
      'dispatch publish-mods.yml "$TAG" "$(git rev-parse HEAD)" --after-failure leave',
    );
    expect(workflow).not.toMatch(/gh workflow run publish-(images|mods)/);
    expect(workflow).not.toContain("gh run list");
  });

  it("waits for the image run, then reads the images, then the mod run whatever the images said", () => {
    const published = job("channels-published");
    expect(published).toMatch(/needs: \[release\]/);
    const order = [
      /follow '\$\{\{ needs\.release\.outputs\.images-run \}\}'/,
      /images '\$\{\{ needs\.release\.outputs\.version \}\}'/,
      /if: \$\{\{ !cancelled\(\) \}\}\n +run: \S+ \S+ follow '\$\{\{ needs\.release\.outputs\.mods-run \}\}'/,
    ].map((call) => published.search(call));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("starts and proves nothing in a dry run, a candidate or a package-only run", () => {
    expect(job("release")).toContain(
      "(inputs.packages_only || inputs.rc || inputs.dry_run)",
    );
    expect(job("channels-published")).toContain(
      "needs.release.result == 'success'",
    );
  });
});
