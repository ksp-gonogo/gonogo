/**
 * `uplink-tools publish`: put a released client where its declared `client.url`
 * is served from.
 *
 * The copy is the small part. What it guarantees is that the bundle lives
 * somewhere no working tree owns, so the URL the plugin carries stays true after
 * the repository is moved or deleted, and that a published version is never
 * rewritten: an app already running it fetches that URL.
 *
 * A jsDelivr `/gh/<owner>/<repo>@<ref>/<path>` URL serves a ref of the
 * repository, which is how releases live on a branch and never touch the default
 * one. The file lands at `<path>` inside a checkout of that ref. A URL with no
 * `@<ref>` is served from the default branch, the one tree release bytes must
 * stay out of, so it is refused.
 *
 * A ref named `<id>-client-v<version>` is a tag instead, and publishing it makes
 * that tag: one commit with no parent that holds only this release's folder.
 * jsDelivr counts a whole ref's tree against one size limit, so a branch that
 * keeps every release eventually refuses files it has not cached, and a tag per
 * release never grows.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { findUplinkDir } from "./bake";
import { parseFlags } from "./flags";

export const PUBLISH_USAGE = `uplink-tools publish [options]

  Copy the released client, its bundle and its gonogo-uplink.json, and the
  spec sheet docs/spec.json when the client has one, to where
  uplink.json's client.url is served from, and say the links. Run it after
  release. A published version is never overwritten: a bundle that differs from
  the one already there is a new version, with its own URL.

  For a jsDelivr URL (https://cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>)
  the files go into a checkout of <ref>. By default that is .releases/ in the
  Uplink, a worktree of <ref> that publish creates, from the remote's branch or
  as a new orphan branch when there is none.

  When <ref> is <id>-client-v<version>, it is a tag and not a branch. The files
  go into a fresh folder, --push commits them as a commit with no parent that
  holds only this release, tags it <ref> and pushes the tag. A tag already on
  origin is never moved: publishing the same bytes again succeeds, different
  bytes fail.

  --to <dir>        the root of a checkout of the ref the URL names, or, for
                    any other URL, the folder that is served at its root. For
                    a tag ref, the folder the release is staged in (default:
                    a new temporary folder)
  --from <dir>      the built client (default: client/dist/<id>/ in the Uplink)
  --push            commit what changed and push it to the ref, then check the
                    remote holds the commit. Needs a git remote named origin
  --purge           ask jsDelivr to drop its cached copy of each URL it published
  --tag <tag>       refuse unless the tag is <id>-v<version>, as release does
  --uplink <dir>    the Uplink's directory, the one holding uplink.json
                    (default: found by walking up from the current directory)`;

/**
 * Why a release tag does not name this Uplink at this version, or nothing.
 * A tag is `<id>-v<version>`.
 */
export function tagFault(
  tag: string,
  id: string,
  version: string,
): string | undefined {
  const match = /^(.+)-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag);
  if (!match) {
    return `${tag} is not a release tag. A release tag is <uplink id>-v<semver>, such as ${id}-v${version || "0.0.1"}.`;
  }
  if (match[1] !== id) {
    return `${tag} names the Uplink ${match[1]}, and this one is ${id}.`;
  }
  if (match[2] !== version) {
    return `${tag} is for version ${match[2]}, and client/package.json says ${version}. Tag the commit whose version it is, or move the version first.`;
  }
  return undefined;
}

const str = (value: unknown): string =>
  typeof value === "string" ? value : "";

const field = (from: unknown, key: string): unknown =>
  typeof from === "object" && from !== null
    ? Reflect.get(from, key)
    : undefined;

interface GitResult {
  ok: boolean;
  out: string;
}

const git = (dir: string, ...args: string[]): GitResult => {
  const run = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  return {
    ok: run.status === 0,
    out: `${run.stdout ?? ""}${run.stderr ?? ""}`.trim(),
  };
};

/**
 * Brings an existing releases checkout up to what the remote holds before a
 * release is copied into it, so a version published from another machine or by
 * CI is seen by the overwrite check and the push is a fast-forward. A checkout
 * with commits the remote lacks is left alone, since those are an earlier run's
 * release that could not be sent. One that has diverged from the remote is
 * refused.
 */
function catchUpToRemote(dir: string, ref: string): void {
  const remote = git(dir, "ls-remote", "--exit-code", "--heads", "origin", ref);
  if (!remote.ok) return;
  const tracking = `refs/remotes/origin/${ref}`;
  const fetched = git(
    dir,
    "fetch",
    "--no-tags",
    "origin",
    `+refs/heads/${ref}:${tracking}`,
  );
  if (!fetched.ok) {
    throw new Error(`could not fetch ${ref} from origin: ${fetched.out}`);
  }
  if (git(dir, "merge-base", "--is-ancestor", tracking, "HEAD").ok) return;
  if (git(dir, "merge-base", "--is-ancestor", "HEAD", tracking).ok) {
    const moved = git(dir, "merge", "--ff-only", tracking);
    if (!moved.ok) {
      throw new Error(
        `could not bring ${dir} up to origin/${ref}: ${moved.out}`,
      );
    }
    return;
  }
  throw new Error(
    `${dir} and origin/${ref} have each moved on without the other. Resolve it in ${dir} (git pull --rebase origin ${ref}), then run this again.`,
  );
}

/**
 * `<root>/.releases`, a worktree of `ref`: the remote's branch when it has one,
 * otherwise a new orphan branch, so the first release needs no setup.
 */
function releasesCheckout(uplinkDir: string, ref: string): string {
  const dir = join(uplinkDir, ".releases");
  if (existsSync(dir)) {
    catchUpToRemote(dir, ref);
    return dir;
  }
  const top = git(uplinkDir, "rev-parse", "--show-toplevel");
  if (!top.ok) {
    throw new Error(
      `${uplinkDir} is not in a git repository, so there is no ${ref} branch to publish into. ` +
        "Run git init and add the remote, or name a folder with --to.",
    );
  }
  const remote = git(
    uplinkDir,
    "ls-remote",
    "--exit-code",
    "--heads",
    "origin",
    ref,
  );
  if (remote.ok) {
    const fetched = git(
      uplinkDir,
      "fetch",
      "--no-tags",
      "origin",
      `${ref}:${ref}`,
    );
    if (!fetched.ok && !git(uplinkDir, "rev-parse", "--verify", ref).ok) {
      throw new Error(`could not fetch ${ref} from origin: ${fetched.out}`);
    }
    const added = git(uplinkDir, "worktree", "add", dir, ref);
    if (!added.ok) throw new Error(`could not check out ${ref}: ${added.out}`);
  } else {
    const added = git(uplinkDir, "worktree", "add", "--orphan", "-b", ref, dir);
    if (!added.ok) throw new Error(`could not create ${ref}: ${added.out}`);
  }
  return dir;
}

/** The hash `bake` wrote for the plugin to vouch for, or `undefined` when it has not run. */
function bakedClientHash(uplinkDir: string): string | undefined {
  const file = join(uplinkDir, "mod", "ExpectedClientHash.g.cs");
  if (!existsSync(file)) return undefined;
  return /Value = "([^"]*)"/.exec(readFileSync(file, "utf8"))?.[1];
}

/** The tag a client release is published under, `<id>-client-v<version>`. */
export function clientTagFor(id: string, version: string): string {
  return `${id}-client-v${version}`;
}

const CLIENT_TAG = /^(.+)-client-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** Whether a URL's ref is a per-release client tag rather than a branch. */
export function isClientTagRef(ref: string | undefined): boolean {
  return ref !== undefined && CLIENT_TAG.test(ref);
}

/** Why a client tag ref is not the one for this Uplink at this version, or nothing. */
export function clientTagRefFault(
  ref: string,
  id: string,
  version: string,
): string | undefined {
  const expected = clientTagFor(id, version);
  if (ref === expected) return undefined;
  return `${id}: client.url names the tag ${ref}, and this client is version ${version}, so its tag is ${expected}. A release's URL names its own tag.`;
}

export interface PublishPlan {
  id: string;
  url: string;
  /** Where the file lands under the root of the served tree. */
  treePath: string;
  /** The git ref a jsDelivr URL names. */
  ref?: string;
  owner?: string;
  repo?: string;
}

/** Where a declared client URL is served from, or why it cannot be published. */
export function planPublish(id: string, url: string): PublishPlan {
  if (!url) {
    throw new Error(
      `${id}: uplink.json declares no client.url, so there is no release URL to publish under and nothing would fetch what this copied.`,
    );
  }
  const declaredPath = (
    URL.canParse(url) ? new URL(url).pathname : url
  ).replace(/^\/+/, "");
  const onJsdelivr =
    URL.canParse(url) && new URL(url).host === "cdn.jsdelivr.net";
  if (!onJsdelivr) return { id, url, treePath: declaredPath };
  const match = /^gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/.exec(declaredPath);
  if (!match) {
    throw new Error(
      `${id}: ${url} names no @<ref>. jsDelivr serves a ref-less /gh/ URL from the default branch, ` +
        "where release bytes must never be committed. Name the releases branch: " +
        "/gh/<owner>/<repo>@releases/<path>.",
    );
  }
  return {
    id,
    url,
    owner: match[1],
    repo: match[2],
    ref: match[3],
    treePath: match[4],
  };
}

/** Why `root` is not a checkout of `ref`, or nothing. */
function checkoutFault(root: string, ref: string): string | undefined {
  const top = git(root, "rev-parse", "--show-toplevel");
  const isRoot =
    top.ok && existsSync(root) && realpathSync(top.out) === realpathSync(root);
  const branch = git(root, "symbolic-ref", "--quiet", "--short", "HEAD").out;
  const tags = git(root, "tag", "--points-at", "HEAD").out.split("\n");
  if (isRoot && (branch === ref || tags.includes(ref))) return undefined;
  return (
    `the URL is served from ref ${ref}, but ${root} is ` +
    (isRoot
      ? `a checkout of ${branch || tags.filter(Boolean).join(", ") || "a detached HEAD"}`
      : "not the root of a git checkout") +
    `. Files committed there are never fetched by anyone. Pass the root of a checkout of ${ref}: git worktree add <dir> ${ref}`
  );
}

export interface PublishResult {
  bundleUrl: string;
  sidecarUrl: string;
  target: string;
  /** Where the spec sheet is served, when one was published beside the bundle. */
  specUrl?: string;
  /** Whether anything on disk changed. */
  changed: boolean;
}

/** The spec sheet's file name in a release folder, which a viewer fetches beside the sidecar. */
const RELEASED_SPEC_FILE = "spec.json";

/**
 * Copies the client into the served tree, and the Uplink's spec sheet beside it
 * when `specSheet` names a file that exists. Never overwrites a different
 * published file.
 */
export function copyRelease(
  plan: PublishPlan,
  from: string,
  root: string,
  specSheet?: string,
  bakedHash?: string,
): PublishResult {
  const bundleName = `${plan.id}.client.js`;
  const copies: [string, string][] = [
    [bundleName, basename(plan.treePath)],
    ["gonogo-uplink.json", "gonogo-uplink.json"],
  ];
  const perUplinkManifest = `${plan.id}.gonogo-uplink.json`;
  if (existsSync(join(from, perUplinkManifest))) {
    copies.push([perUplinkManifest, perUplinkManifest]);
  }
  const withSpec = specSheet !== undefined && existsSync(specSheet);
  const sources = new Map<string, string>(
    copies.map(([file, as]) => [as, join(from, file)]),
  );
  if (withSpec) {
    copies.push([RELEASED_SPEC_FILE, RELEASED_SPEC_FILE]);
    sources.set(RELEASED_SPEC_FILE, specSheet);
  }
  for (const [file] of copies) {
    if (file !== RELEASED_SPEC_FILE && !existsSync(join(from, file))) {
      throw new Error(
        `${join(from, file)} does not exist. Build it first: uplink-tools release. The loader derives ` +
          "the sidecar's URL from the bundle's own, so both are published together or the fetch half-succeeds.",
      );
    }
  }
  if (bakedHash !== undefined) {
    const actual = `sha256-${createHash("sha256")
      .update(readFileSync(join(from, bundleName)))
      .digest("hex")}`;
    if (actual !== bakedHash) {
      throw new Error(
        `${join(from, bundleName)} hashes to ${actual}, and the plugin vouches for ${bakedHash || "no hash"}. ` +
          "Published, it would sit at an address that can never be rewritten while the app refused it as " +
          "tampered with. Run uplink-tools release again so the bundle and the plugin are built together.",
      );
    }
  }
  const target = resolve(root, dirname(plan.treePath));
  let changed = false;
  for (const [file, as] of copies) {
    const dest = join(target, as);
    const bytes = readFileSync(sources.get(as) as string);
    if (existsSync(dest)) {
      if (!readFileSync(dest).equals(bytes)) {
        throw new Error(
          `${dest} is already published with different bytes. A published client version is never ` +
            "overwritten: an app running it fetches that URL, and new bytes behind it would change what a " +
            "user runs without anything saying so. Cut a new client version, with its own URL in " +
            "uplink.json, in a directory of its own so its sidecar is its own too.",
        );
      }
    } else changed = true;
  }
  mkdirSync(target, { recursive: true });
  for (const [, as] of copies) {
    copyFileSync(sources.get(as) as string, join(target, as));
  }
  return {
    bundleUrl: plan.url,
    sidecarUrl: plan.url.replace(/[^/]+$/, "gonogo-uplink.json"),
    specUrl: withSpec
      ? plan.url.replace(/[^/]+$/, RELEASED_SPEC_FILE)
      : undefined,
    target,
    changed,
  };
}

/**
 * Commits what changed in `root` and pushes it to `ref`, then checks the remote holds the commit.
 * With nothing new to commit it still pushes a commit an earlier run made and could not send,
 * and says "already on" only when the remote holds the local head.
 */
export function pushRelease(root: string, ref: string, message: string): void {
  git(root, "add", "-A");
  if (git(root, "diff", "--cached", "--quiet").ok) {
    const head = git(root, "rev-parse", "--verify", "HEAD");
    const onRemote = git(
      root,
      "ls-remote",
      "origin",
      `refs/heads/${ref}`,
    ).out.split("\t")[0];
    if (!head.ok || head.out === onRemote) {
      console.log(`${message}: already on ${ref}, byte for byte.`);
      return;
    }
    console.log(
      `${message}: committed here but not on origin/${ref}, so pushing the earlier commit.`,
    );
  } else {
    // A runner has no identity of its own; an author's configured one wins.
    const identity = git(root, "config", "user.email").out
      ? []
      : [
          "-c",
          "user.name=uplink-tools",
          "-c",
          "user.email=uplink-tools@users.noreply.github.com",
        ];
    const committed = git(root, ...identity, "commit", "-q", "-m", message);
    if (!committed.ok) {
      throw new Error(`could not commit the release: ${committed.out}`);
    }
  }
  const pushed = git(root, "push", "origin", ref);
  if (!pushed.ok) {
    throw new Error(
      `could not push ${ref}: ${pushed.out}\nThe release is committed in ${root}; run the same command again once the remote is reachable, and it pushes that commit.`,
    );
  }
  const local = git(root, "rev-parse", "HEAD").out;
  const remote = git(
    root,
    "ls-remote",
    "origin",
    `refs/heads/${ref}`,
  ).out.split("\t")[0];
  if (local !== remote) {
    throw new Error(`pushed ${local}, but origin/${ref} is ${remote}`);
  }
  console.log(`pushed ${local.slice(0, 10)} to ${ref}`);
}

/**
 * Makes `root` a git repository holding what is already published under
 * `tag` on `remote`, so the overwrite check sees it. Returns whether the tag
 * exists there. A repository that already exists is used as it is.
 */
function stageClientTag(root: string, remote: string, tag: string): boolean {
  mkdirSync(root, { recursive: true });
  if (!existsSync(join(root, ".git"))) {
    const init = git(root, "init", "-q");
    if (!init.ok) throw new Error(`could not stage ${root}: ${init.out}`);
  }
  const listed = git(root, "ls-remote", "--tags", remote, `refs/tags/${tag}`);
  if (!listed.ok) {
    throw new Error(
      `could not reach ${remote} to look for ${tag}: ${listed.out}`,
    );
  }
  if (!listed.out) return false;
  const fetched = git(
    root,
    "fetch",
    "--no-tags",
    "--force",
    remote,
    `refs/tags/${tag}:refs/tags/${tag}`,
  );
  if (!fetched.ok) throw new Error(`could not fetch ${tag}: ${fetched.out}`);
  const out = git(root, "checkout", "-q", "--force", `refs/tags/${tag}`);
  if (!out.ok) throw new Error(`could not check out ${tag}: ${out.out}`);
  return true;
}

/**
 * Commits the staged release as a commit with no parent, tags it `tag` and
 * pushes the tag to `remote`, then checks the remote names the commit. A tag
 * already there is never moved: the same content is reported as published and
 * anything else is refused.
 */
export function pushClientTag(
  root: string,
  remote: string,
  tag: string,
  existed: boolean,
  message: string,
): void {
  git(root, "add", "-A");
  const unchanged = git(root, "diff", "--cached", "--quiet").ok;
  if (existed) {
    if (!unchanged) {
      throw new Error(
        `${tag} is already on origin with different content. A published tag is never moved: an app running that release fetches it. Cut a new client version, which has its own tag.`,
      );
    }
    console.log(`${message}: already on ${tag}, byte for byte.`);
    return;
  }
  if (unchanged)
    throw new Error(`nothing was staged in ${root} to publish as ${tag}.`);
  const identity = git(root, "config", "user.email").out
    ? []
    : [
        "-c",
        "user.name=uplink-tools",
        "-c",
        "user.email=uplink-tools@users.noreply.github.com",
      ];
  if (git(root, "rev-parse", "--verify", "-q", "HEAD").ok) {
    const orphan = git(root, "checkout", "-q", "--orphan", `stage-${tag}`);
    if (!orphan.ok) throw new Error(`could not start ${tag}: ${orphan.out}`);
    git(root, "add", "-A");
  }
  const committed = git(root, ...identity, "commit", "-q", "-m", message);
  if (!committed.ok) {
    throw new Error(`could not commit the release: ${committed.out}`);
  }
  const tagged = git(root, "tag", tag);
  if (!tagged.ok) throw new Error(`could not tag ${tag}: ${tagged.out}`);
  const pushed = git(root, "push", remote, `refs/tags/${tag}`);
  if (!pushed.ok) {
    throw new Error(
      `could not push ${tag}: ${pushed.out}\nThe release is committed and tagged in ${root}; run the same command again once the remote is reachable.`,
    );
  }
  const local = git(root, "rev-parse", "HEAD").out;
  const onRemote = git(root, "ls-remote", remote, `refs/tags/${tag}`).out.split(
    "\t",
  )[0];
  if (local !== onRemote) {
    throw new Error(`pushed ${local}, but ${tag} on the remote is ${onRemote}`);
  }
  console.log(`pushed ${local.slice(0, 10)} as the tag ${tag}`);
}

/** Asks jsDelivr to drop its cached copy of each URL. A failure is reported, not fatal: it expires by itself. */
export async function purgeJsdelivr(
  urls: readonly string[],
  fetcher: typeof fetch = fetch,
): Promise<void> {
  for (const url of urls) {
    const path = url.replace(/^https:\/\/cdn\.jsdelivr\.net\//, "");
    try {
      const response = await fetcher(`https://purge.jsdelivr.net/${path}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      console.log(`purged ${url}`);
    } catch (err) {
      console.warn(
        `warning: purging ${url} failed (${err instanceof Error ? err.message : err}); jsDelivr serves it once its branch cache lapses, up to twelve hours`,
      );
    }
  }
}

export async function publish(
  argv: readonly string[],
  cwd: string = process.cwd(),
): Promise<number> {
  const { values, switches } = parseFlags(argv, {
    verb: "publish",
    usage: PUBLISH_USAGE,
    values: ["--to", "--from", "--tag", "--uplink"],
    switches: ["--push", "--purge"],
  });
  const named = values.get("--uplink");
  const uplinkDir = named ? resolve(cwd, named) : findUplinkDir(cwd);
  if (!uplinkDir) {
    throw new Error(
      `no uplink.json in ${cwd} or any directory above it. Run publish inside an Uplink, or name one with --uplink <dir>.`,
    );
  }
  const declared: unknown = JSON.parse(
    readFileSync(join(uplinkDir, "uplink.json"), "utf8"),
  );
  const id = str(field(declared, "id"));
  const clientDir = join(uplinkDir, "client");
  const version = str(
    field(
      JSON.parse(readFileSync(join(clientDir, "package.json"), "utf8")),
      "version",
    ),
  );
  const tag = values.get("--tag");
  const wrongTag = tag ? tagFault(tag, id, version) : undefined;
  if (wrongTag) throw new Error(wrongTag);
  const plan = planPublish(id, str(field(field(declared, "client"), "url")));
  const from = values.get("--from")
    ? resolve(cwd, values.get("--from") as string)
    : join(clientDir, "dist", id);

  const to = values.get("--to");
  if (!to && !plan.ref) {
    throw new Error(
      `${id}: ${plan.url} is not a jsDelivr URL, so there is no branch to publish into. Name the folder it is served from with --to <dir>.`,
    );
  }
  const asTag = isClientTagRef(plan.ref);
  if (asTag) {
    const wrongRef = clientTagRefFault(plan.ref as string, id, version);
    if (wrongRef) throw new Error(wrongRef);
  }
  let tagRemote = "";
  let tagExisted = false;
  let root: string;
  if (asTag) {
    const origin = git(uplinkDir, "remote", "get-url", "origin");
    if (!origin.ok && switches.has("--push")) {
      throw new Error(
        `${id}: --push needs a git remote named origin to push the tag ${plan.ref} to.`,
      );
    }
    tagRemote = origin.ok ? origin.out : "";
    root = to
      ? resolve(cwd, to)
      : mkdtempSync(join(tmpdir(), `uplink-${id}-client-`));
    if (tagRemote) {
      tagExisted = stageClientTag(root, tagRemote, plan.ref as string);
    }
  } else {
    root = to
      ? resolve(cwd, to)
      : releasesCheckout(uplinkDir, plan.ref as string);
  }
  /* A tag release is staged in a folder of its own that nothing else needs once the tag is pushed. It stays when the run only stages, and when the push failed, since the error says to run again from what is committed there. */
  const temporary = asTag && !to ? root : undefined;
  let keep = !switches.has("--push");
  try {
    const fault =
      !asTag && to && plan.ref ? checkoutFault(root, plan.ref) : undefined;
    if (fault) throw new Error(`${id}: ${fault}`);

    const baked = bakedClientHash(uplinkDir);
    if (baked === undefined) {
      throw new Error(
        `${id}: mod/ExpectedClientHash.g.cs does not exist, so there is no hash to check the bundle against. Run uplink-tools release first.`,
      );
    }
    const result = copyRelease(
      plan,
      from,
      root,
      join(clientDir, "docs", "spec.json"),
      baked,
    );
    console.log(`${id}: published to ${result.target}`);
    console.log(`  bundle   ${result.bundleUrl}`);
    console.log(`  sidecar  ${result.sidecarUrl}`);
    if (result.specUrl) console.log(`  spec     ${result.specUrl}`);
    if (plan.owner && !asTag) {
      console.log(
        `  every published version  https://cdn.jsdelivr.net/gh/${plan.owner}/${plan.repo}@${plan.ref}/${dirname(dirname(plan.treePath))}/`,
      );
    }
    if (switches.has("--push")) {
      if (!plan.ref) {
        throw new Error(
          "--push needs a jsDelivr URL, which names the branch to push.",
        );
      }
      const message = `release: ${tag ?? `${id}-v${version}`}`;
      if (asTag) {
        keep = true;
        pushClientTag(root, tagRemote, plan.ref, tagExisted, message);
        keep = false;
      } else {
        pushRelease(root, plan.ref, message);
      }
    }
    if (!switches.has("--push") && plan.ref) {
      if (asTag) {
        console.log(
          `\nStaged in ${root}. publish --push commits it with no parent, tags it ${plan.ref} and pushes the tag, then purge both URLs (--purge).`,
        );
      } else
        console.log(
          `\nCommit and push ${root} to ${plan.ref} (publish --push does both), then purge both URLs (--purge).`,
        );
    }
    if (switches.has("--purge")) {
      await purgeJsdelivr(
        [result.bundleUrl, result.sidecarUrl, result.specUrl].filter(
          (url): url is string => url !== undefined,
        ),
      );
    }
  } finally {
    if (temporary && !keep) rmSync(temporary, { recursive: true, force: true });
  }
  return 0;
}
