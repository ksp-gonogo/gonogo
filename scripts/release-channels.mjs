#!/usr/bin/env node
/**
 * Starts a release's publishing runs, waits for them, and reads the images
 * back, so a release whose images are not there is red.
 *
 * A tag's name does not say which commit a run built: a tag can be deleted and
 * cut again, and the runs of the old commit stay listed under it. So a run
 * counts only when it built this release's own commit, and only when it passed
 * or is still going.
 *
 * What a failed run of this commit means depends on what it may have done:
 *
 *   again   start another. Image builds push by digest and tag both images in
 *           their last job, and that job leaves `latest` alone on an old release,
 *           so building again is safe.
 *   leave   start nothing, and name the failed run for a person to re-run. A
 *           mod zip run may have reached SpaceDock before it failed, and a
 *           version there cannot be taken back or uploaded twice.
 *
 * Usage:
 *   release-channels.mjs dispatch <workflow> <tag> <sha> --after-failure again|leave [--dry-run]
 *   release-channels.mjs follow <run id> [--wait-minutes <n>]
 *   release-channels.mjs images <version> [--wait-minutes <n>]
 *
 * `dispatch` writes the run to follow to the step output `run`. With
 * `--dry-run` it says what it would do and starts nothing. `images` asks
 * ghcr.io with an anonymous token, which is what a player's docker has.
 */

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { githubRequest, realClock } from "./docs-follow.mjs";
import { isReleaseTag } from "./mod-release-tag.mjs";
import { compareVersions } from "./release-packages.mjs";

const REPO = process.env.GITHUB_REPOSITORY ?? "ksp-gonogo/gonogo";
const API = `https://api.github.com/repos/${REPO}`;
const OWNER = REPO.split("/")[0].toLowerCase();

export const IMAGES = ["gonogo", "gonogo-relay"];
export const PLATFORMS = ["linux/amd64", "linux/arm64"];

const POLL_MS = 30_000;
/** How long a dispatched run may take to appear in the list. */
const APPEAR_MS = 5 * 60_000;

const messageOf = (err) => (err instanceof Error ? err.message : String(err));

const passed = (run) =>
  run.status === "completed" && run.conclusion === "success";

/**
 * Whether a release has to start a publishing run, from the runs listed: the
 * run that already covers this commit, or `undefined` when one must be started.
 * `failed` is this commit's newest failed run when nothing better exists.
 */
export function coveredBy(runs, { tag, sha, afterFailure }) {
  const own = runs
    .filter(
      (run) =>
        run.head_sha === sha &&
        run.head_branch === tag &&
        run.event === "workflow_dispatch",
    )
    .sort((a, b) => b.id - a.id);
  const good =
    own.find(passed) ?? own.find((run) => run.status !== "completed");
  if (good) return { run: good };
  const failed = own[0];
  return { run: afterFailure === "leave" ? failed : undefined, failed };
}

/** Starts `workflow` on `tag` unless a run already covers `sha`, and returns the id of the run to follow. */
export async function dispatchOnce(
  request,
  { workflow, tag, sha, afterFailure, dryRun = false },
  { clock = realClock, log = console.log } = {},
) {
  const base = `${API}/actions/workflows/${workflow}`;
  const list = async () =>
    (
      await request(
        "GET",
        `${base}/runs?event=workflow_dispatch&head_sha=${sha}&per_page=100`,
      )
    ).workflow_runs;

  const before = await list();
  const { run, failed } = coveredBy(before, { tag, sha, afterFailure });
  if (run) {
    log(
      failed
        ? `::warning::${workflow} ended ${run.conclusion} for ${tag} and is not started again, since part of it may have been published. Re-run it from its own page: ${run.html_url}`
        : `::notice::${workflow} already covers ${tag} at ${sha}: ${run.html_url}`,
    );
    return run.id;
  }
  if (failed) {
    log(`${workflow} ended ${failed.conclusion} for ${tag}, starting another`);
  }
  if (dryRun) {
    log(`would start ${workflow} on ${tag} (dry run)`);
    return undefined;
  }

  const started = await request("POST", `${base}/dispatches`, {
    ref: tag,
    inputs: { channel: "release" },
    return_run_details: true,
  });
  if (started?.workflow_run_id) return started.workflow_run_id;
  /* An answer with no run id: the run is the one the list did not hold before. */
  const known = new Set(before.map((each) => each.id));
  const deadline = clock.now() + APPEAR_MS;
  for (;;) {
    const fresh = (await list().catch(() => [])).find(
      (each) => !known.has(each.id) && each.head_branch === tag,
    );
    if (fresh) return fresh.id;
    if (clock.now() >= deadline) {
      throw new Error(`${workflow} was accepted and no run of it appeared`);
    }
    await clock.sleep(POLL_MS);
  }
}

/** Waits for a run to pass. Throws when it ends any other way, or has not ended after `minutes`. */
export async function followRun(
  request,
  id,
  { minutes = 90, clock = realClock, log = console.log } = {},
) {
  const deadline = clock.now() + minutes * 60_000;
  let url = `https://github.com/${REPO}/actions/runs/${id}`;
  for (;;) {
    let run;
    try {
      run = await request("GET", `${API}/actions/runs/${id}`);
      url = run.html_url ?? url;
    } catch (err) {
      /* A read that failed says nothing about the run, so it is asked again until the deadline. */
      log(`could not read run ${id}: ${messageOf(err)}`);
    }
    if (run?.status === "completed") {
      if (passed(run)) return url;
      throw new Error(
        `the publishing run ended ${run.conclusion}: ${url}. Re-run it from its own page, then re-run this job.`,
      );
    }
    if (clock.now() >= deadline) {
      throw new Error(
        `the publishing run had not finished after ${minutes} minutes: ${url}`,
      );
    }
    await clock.sleep(POLL_MS);
  }
}

/**
 * What is wrong with the images a release published, one line each. `read`
 * answers an image's digest and platforms at a tag, or `undefined` when it has
 * no such tag. `latest` is held to the version only when `newest` is set.
 */
export async function imageProblems(read, { version, newest }) {
  const problems = [];
  for (const image of IMAGES) {
    const at = {};
    for (const tag of newest ? [version, "latest"] : [version]) {
      const name = `ghcr.io/${OWNER}/${image}:${tag}`;
      try {
        at[tag] = await read(image, tag);
      } catch (err) {
        problems.push(`${name} could not be read: ${messageOf(err)}`);
        continue;
      }
      if (!at[tag]) {
        problems.push(`${name} does not exist`);
        continue;
      }
      const missing = PLATFORMS.filter((p) => !at[tag].platforms.includes(p));
      if (missing.length > 0) {
        problems.push(`${name} has no ${missing.join(" or ")}`);
      }
    }
    if (at[version] && at.latest && at[version].digest !== at.latest.digest) {
      problems.push(
        `ghcr.io/${OWNER}/${image}:latest is ${at.latest.digest}, not ${version}'s ${at[version].digest}`,
      );
    }
  }
  return problems;
}

/** Reads the images until nothing is wrong with them. Throws with what still is after `minutes`. */
export async function provedImages(
  read,
  { version, newest },
  { minutes = 10, clock = realClock, log = console.log } = {},
) {
  const deadline = clock.now() + minutes * 60_000;
  for (;;) {
    const problems = await imageProblems(read, { version, newest });
    if (problems.length === 0) return;
    if (clock.now() >= deadline) {
      throw new Error(
        `the images of ${version} are not what a player needs: ${problems.join("; ")}`,
      );
    }
    log(`waiting for ghcr.io: ${problems.join("; ")}`);
    await clock.sleep(POLL_MS);
  }
}

/** Reads an image off ghcr.io as somebody who is not signed in. */
export function anonymousGhcr(fetcher = fetch) {
  return async (image, tag) => {
    const path = `${OWNER}/${image}`;
    const auth = await fetcher(
      `https://ghcr.io/token?service=ghcr.io&scope=repository:${path}:pull`,
    );
    if (!auth.ok) {
      throw new Error(`ghcr.io gave no anonymous token (${auth.status})`);
    }
    const { token } = await auth.json();
    const res = await fetcher(`https://ghcr.io/v2/${path}/manifests/${tag}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept:
          "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json",
      },
    });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`ghcr.io answered ${res.status}`);
    const digest = res.headers.get("docker-content-digest");
    if (!digest) throw new Error("ghcr.io named no digest");
    const { manifests = [] } = await res.json();
    return {
      digest,
      platforms: manifests.map(
        ({ platform }) => `${platform?.os}/${platform?.architecture}`,
      ),
    };
  };
}

/** Whether `version` is the newest release tag, which is the one `latest` follows. */
export function isNewest(refs, version) {
  return refs
    .map(({ ref }) => ref.replace("refs/tags/", ""))
    .filter(isReleaseTag)
    .every((tag) => compareVersions(tag.slice(1), version) <= 0);
}

/** Splits the command line into the positional words and the named flags. */
function readArgs(argv) {
  const rest = [];
  const flags = {};
  const words = argv[Symbol.iterator]();
  const takers = {
    "--dry-run": () => {
      flags.dryRun = true;
    },
    "--after-failure": () => {
      flags.afterFailure = words.next().value;
    },
    "--wait-minutes": () => {
      flags.minutes = Number(words.next().value);
    },
  };
  for (const word of words) {
    if (Object.hasOwn(takers, word)) takers[word]();
    else rest.push(word);
  }
  return { rest, flags };
}

export async function main(
  argv,
  {
    request = githubRequest(process.env.GH_TOKEN),
    read = anonymousGhcr(),
    clock = realClock,
  } = {},
) {
  const { rest, flags } = readArgs(argv);
  const [command, ...args] = rest;
  const { minutes, afterFailure, dryRun } = flags;

  if (
    command === "dispatch" &&
    args.length === 3 &&
    ["again", "leave"].includes(afterFailure)
  ) {
    const [workflow, tag, sha] = args;
    const run = await dispatchOnce(
      request,
      { workflow, tag, sha, afterFailure, dryRun },
      { clock },
    );
    if (run === undefined) return;
    console.log(`${workflow}: run ${run}`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
    }
    return;
  }
  if (command === "follow" && args.length === 1 && /^\d+$/.test(args[0])) {
    const url = await followRun(request, args[0], { minutes, clock });
    console.log(`passed: ${url}`);
    return;
  }
  if (command === "images" && args.length === 1) {
    const [version] = args;
    const newest = isNewest(
      await request("GET", `${API}/git/matching-refs/tags/v?per_page=100`),
      version,
    );
    if (!newest) {
      console.log(
        `::warning::${version} is not the newest release, so latest is not held to it`,
      );
    }
    await provedImages(read, { version, newest }, { minutes, clock });
    console.log(
      `${IMAGES.join(" and ")} are on ghcr.io at ${version}${newest ? " and latest" : ""}, for ${PLATFORMS.join(" and ")}.`,
    );
    return;
  }
  throw new Error(
    "usage: release-channels.mjs dispatch <workflow> <tag> <sha> --after-failure again|leave [--dry-run] | follow <run id> [--wait-minutes <n>] | images <version> [--wait-minutes <n>]",
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`::error::${messageOf(err)}`);
    process.exit(1);
  });
}
