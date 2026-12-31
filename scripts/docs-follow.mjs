#!/usr/bin/env node
/**
 * Has the Uplink docs rebuilt and waits for the result, so a release is red
 * when its docs are.
 *
 * The docs run resolves npm's dist-tags itself, so it is started once they have
 * moved. A docs repository run on `main` cancels the one before it, so a
 * cancelled run is followed to the run that replaced it: that run builds from
 * the same dist-tags or newer ones. A cancelled run nothing replaced fails.
 *
 * Before it starts anything, the command grades planted runs that must fail
 * with the same code, and exits BLIND unless every one of them does.
 *
 * Usage:
 *   GH_TOKEN=<token> docs-follow.mjs [--wait-minutes <n>]
 *
 * The token needs Actions: read and write on the docs repository.
 */

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://api.github.com/repos/ksp-gonogo/uplink-dev-docs/actions";
const WORKFLOW = `${API}/workflows/pages.yml`;
const REF = "main";

const POLL_MS = 30_000;
/** How long a run may take to appear in the list after what started it. */
const APPEAR_MS = 5 * 60_000;

/** What one run's state means here. Only `success` passes: a skipped or timed out run published nothing. */
export function verdictOf(run) {
  if (run.status !== "completed") return "waiting";
  if (run.conclusion === "success") return "passed";
  return run.conclusion === "cancelled" ? "replaced" : "failed";
}

export const realClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
};

/** The newest run on `main` that `wanted` accepts, or undefined when none appears in time. */
async function awaitRun(request, wanted, { now, sleep }) {
  const deadline = now() + APPEAR_MS;
  for (;;) {
    const list = await request(
      "GET",
      `${WORKFLOW}/runs?branch=${REF}&per_page=20`,
    ).catch(() => undefined);
    const found = (list?.workflow_runs ?? [])
      .filter(wanted)
      .sort((a, b) => b.id - a.id)[0];
    if (found) return found;
    if (now() >= deadline) return undefined;
    await sleep(POLL_MS);
  }
}

/** Starts the docs build and returns the run to follow. */
async function dispatch(request, clock) {
  const before = await request(
    "GET",
    `${WORKFLOW}/runs?branch=${REF}&per_page=1`,
  );
  const newest = before?.workflow_runs?.[0]?.id ?? 0;
  let started;
  try {
    started = await request("POST", `${WORKFLOW}/dispatches`, {
      ref: REF,
      return_run_details: true,
    });
  } catch (err) {
    throw new Error(`the Uplink docs build was refused: ${messageOf(err)}`);
  }
  if (started?.workflow_run_id) return { id: started.workflow_run_id };
  // An answer with no run id: the run is the first new dispatch in the list.
  const run = await awaitRun(
    request,
    (r) => r.id > newest && r.event === "workflow_dispatch",
    clock,
  );
  if (!run) {
    throw new Error(
      "the Uplink docs build was accepted and no run of it appeared",
    );
  }
  return run;
}

const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * Starts the docs build and resolves with its run once it has passed. Throws
 * when the build is refused, fails, is cancelled with nothing in its place, or
 * is unfinished after `minutes`.
 */
export async function followDocs(
  request,
  { minutes = 120, clock = realClock, log = console.log } = {},
) {
  const deadline = clock.now() + minutes * 60_000;
  let { id } = await dispatch(request, clock);
  log(`following Uplink docs run ${id}`);
  let url = `https://github.com/ksp-gonogo/uplink-dev-docs/actions/runs/${id}`;
  for (;;) {
    let run;
    try {
      run = await request("GET", `${API}/runs/${id}`);
    } catch (err) {
      // A read that failed says nothing about the run, so it is asked again until the deadline.
      log(`could not read run ${id}: ${messageOf(err)}`);
    }
    const verdict = run ? verdictOf(run) : "waiting";
    if (verdict === "passed") return { id, url };
    if (verdict === "failed") {
      throw new Error(
        `the Uplink docs build ended ${run.conclusion}, so the site does not show this version: ${url}`,
      );
    }
    if (verdict === "replaced") {
      const next = await awaitRun(request, (r) => r.id > id, clock);
      if (!next) {
        throw new Error(
          `the Uplink docs build was cancelled and no newer run took its place: ${url}`,
        );
      }
      id = next.id;
      url = `https://github.com/ksp-gonogo/uplink-dev-docs/actions/runs/${id}`;
      log(`that run was replaced, following ${id}`);
      continue;
    }
    if (clock.now() >= deadline) {
      throw new Error(
        `the Uplink docs build had not finished after ${minutes} minutes: ${url}`,
      );
    }
    await clock.sleep(POLL_MS);
  }
}

/**
 * A GitHub that answers from a script: `runs` are the docs runs by id, the
 * first being the one a dispatch starts. `refuse` turns the dispatch down, and
 * `anonymous` accepts it without naming the run.
 */
export function plantedGithub(
  runs,
  { refuse = false, anonymous = false } = {},
) {
  let started = false;
  const listed = () => (started ? runs : []);
  return async (method, url) => {
    if (method === "POST") {
      if (refuse) throw new Error("403 Resource not accessible");
      started = true;
      return anonymous ? undefined : { workflow_run_id: runs[0].id };
    }
    if (url.includes("/workflows/")) return { workflow_runs: listed() };
    return runs.find((run) => url.endsWith(`/runs/${run.id}`));
  };
}

/** A clock whose sleeps pass at once. */
export function plantedClock() {
  let at = 0;
  return {
    now: () => at,
    sleep: async (ms) => {
      at += ms;
    },
  };
}

const ended = (id, conclusion) => ({
  id,
  event: "workflow_dispatch",
  status: "completed",
  conclusion,
});
const RUNNING = {
  id: 1,
  event: "workflow_dispatch",
  status: "in_progress",
  conclusion: null,
};

/** Docs builds that must fail the release, by what is wrong with each. */
const MUST_FAIL = {
  "a failed build": plantedGithub([ended(1, "failure")]),
  "a timed out build": plantedGithub([ended(1, "timed_out")]),
  "a skipped build": plantedGithub([ended(1, "skipped")]),
  "a build that never ends": plantedGithub([RUNNING]),
  "a refused dispatch": plantedGithub([], { refuse: true }),
  "a cancelled build nothing replaced": plantedGithub([ended(1, "cancelled")]),
  "a cancelled build whose replacement failed": plantedGithub([
    ended(1, "cancelled"),
    ended(2, "failure"),
  ]),
};

/** The planted builds `follow` graded wrongly. Empty means it can tell a red docs build from a green one. */
export async function blindTo(follow = followDocs) {
  const passes = (request) =>
    follow(request, { clock: plantedClock(), log: () => {} }).then(
      () => true,
      () => false,
    );
  const wrong = [];
  for (const [what, github] of Object.entries(MUST_FAIL)) {
    if (await passes(github)) wrong.push(what);
  }
  if (!(await passes(plantedGithub([ended(1, "success")])))) {
    wrong.push("(clean) a build that passed");
  }
  return wrong;
}

/** Asks the GitHub API with `token`, and throws on any answer but a success. */
export function githubRequest(token) {
  return async (method, url, body) => {
    const response = await fetch(url, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
      },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
}

async function main(argv) {
  const blind = await blindTo();
  if (blind.length > 0) {
    throw new Error(
      `BLIND: graded wrongly, so a green docs build would mean nothing: ${blind.join(", ")}`,
    );
  }
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error("GH_TOKEN is not set");
  const at = argv.indexOf("--wait-minutes");
  const minutes = at === -1 ? undefined : Number(argv[at + 1]);
  const { url } = await followDocs(githubRequest(token), { minutes });
  const line = `📚 The Uplink docs are rebuilt and deployed: ${url}`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`::error::${messageOf(err)}`);
    process.exit(1);
  });
}
