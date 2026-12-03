/**
 * `uplink-tools release`: both halves of an Uplink, built in the one order that
 * works.
 *
 * The plugin vouches for its client by hash, and the app refuses an outside
 * client whose plugin vouches for none. So the bundle has to exist and be
 * hashed before the plugin is compiled, and the compiled plugin has to be the
 * one that is packaged. Run by hand that is four commands in an order nothing
 * enforces; this is the order.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { prereleasePinFault } from "../deps/pins";
import {
  bakeUplink,
  describeBake,
  devPathPastPublishedVersion,
  findUplinkDir,
  modOnlyVersion,
} from "./bake";
import { dotnet } from "./codegen";
import { parseFlags } from "./flags";
import { packageMod } from "./package";
import { tagFault } from "./publish";

/**
 * Builds the types-only package of an Uplink with no client and packs it into
 * \`outDir\`, or returns \`undefined\` for an Uplink with none. It refuses a
 * package whose version is not the one this release is, since a stale one would
 * publish types that describe another release.
 */
function packTypesPackage(
  uplinkDir: string,
  outDir: string,
  version: string,
): string | undefined {
  const typesDir = join(uplinkDir, "types");
  const manifestFile = join(typesDir, "package.json");
  if (!existsSync(manifestFile)) return undefined;
  const declared = JSON.parse(readFileSync(manifestFile, "utf8")).version;
  if (declared !== version) {
    throw new Error(
      `types/package.json says ${declared} and this release is ${version}. Run uplink-tools version to stamp it, or set GONOGO_UPLINK_VERSION to it, so the types package is published at the version of the release.`,
    );
  }
  if (!existsSync(join(typesDir, "node_modules"))) {
    throw new Error(
      `${typesDir} has no node_modules, and the types package is built with TypeScript from there. Run npm install in ${typesDir}.`,
    );
  }
  const run = (args: string[]) => {
    const ran = spawnSync("npm", args, {
      cwd: typesDir,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (ran.status !== 0) {
      process.stdout.write(ran.stdout ?? "");
      process.stderr.write(ran.stderr ?? "");
      throw new Error(`npm ${args.join(" ")} failed in ${typesDir}`);
    }
    return ran.stdout.trim();
  };
  run(["run", "build"]);
  mkdirSync(outDir, { recursive: true });
  const packed = run(["pack", "--pack-destination", outDir, "--silent"])
    .split("\n")
    .pop();
  return join(outDir, packed ?? "");
}

export const RELEASE_USAGE = `uplink-tools release [options]

  Build both halves for release: bundle the client, bake its hash into the
  plugin's sources, compile the plugin in Release, check the compiled DLL
  carries what was baked, and zip the GameData tree. Needs the .NET SDK.

  An Uplink has one version and it is written in three places: client/package.json,
  defineUplinkClient's version, and the version folder in uplink.json's
  client.url. release refuses when they disagree. A pin on a prerelease of the
  mod is refused unless that version is itself a candidate (-rc.N), which is
  never listed on CKAN.

  The client lands in client/dist/<id>/ and the mod zip in dist/, or both
  under --out: <out>/<id>/ for the client and <out>/ for the zip. An Uplink with
  a types/ package also builds that and packs it with npm pack into the same
  folder as the zip, at the version of the release.

  --dev-path <url>      bake a dev server URL for the bundle. The loader prefers
                        it over the released URL, so the result is a dev build
                        and is not zipped
  --allow-dev-package   zip a dev build anyway, to hand to one machine
  --out <dir>           one folder for both: the client in <dir>/<id>/, the
                        mod zip in <dir>/
  --tag <tag>           refuse unless the tag is <id>-v<version>, the version in
                        client/package.json, before anything is built
  --uplink <dir>        the Uplink's directory, the one holding uplink.json
                        (default: found by walking up from the current directory)`;

/**
 * The GitHub owner `new` writes when it was told no repository. A client URL
 * under it serves nothing. Useful for recognising an Uplink whose address the
 * author has not yet replaced. Used by the `new` command when it writes the
 * Uplink and by the release's placeholder check.
 */
export const PLACEHOLDER_OWNER = "your-github-owner";

const isPlaceholderUrl = (url: string): boolean =>
  url.includes(`/gh/${PLACEHOLDER_OWNER}/`);

/**
 * Why a client URL cannot be released because it still holds the placeholder
 * owner, or `undefined` when it is a real address. Useful for stopping a
 * plugin that would tell every install to fetch its client from a place that
 * serves nothing. Used by the `release` command and by the manifest check.
 */
export function placeholderUrlFault(url: string): string | undefined {
  if (!url || !isPlaceholderUrl(url)) return undefined;
  return (
    `uplink.json's client.url is still the placeholder (${url}). A released plugin tells ` +
    "every install to fetch its client from there, and nothing is served there. Set " +
    '"repo" and "client.url" to where the bundle will really be published, then release.'
  );
}

/**
 * The versions written in a URL's path, such as the `0.0.1` folder a release
 * is published under or the `v0.0.1` of a tag. The host is not read, so an
 * address of four numbers is never taken for a version. Useful for comparing
 * a client URL with the Uplink's version. A version written twice, such as
 * in a release's own tag and in its folder, is listed once. Used by
 * `urlVersionFault`.
 */
export function versionsInUrlPath(url: string): string[] {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // Not a URL the platform parses: read it whole.
  }
  const found =
    path.match(/(?<![\d.])\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?(?![\d.]*\d)/g) ?? [];
  return [...new Set(found)];
}

/**
 * Why a client URL cannot be released at this version, or `undefined`. A URL
 * that names no version is not judged. Useful for stopping a plugin that would
 * send every install to another release's bundle. Used by the `release`
 * command and by the manifest check.
 */
export function urlVersionFault(
  url: string,
  version: string,
): string | undefined {
  const named = versionsInUrlPath(url);
  if (!version || named.length === 0 || named.includes(version)) {
    return undefined;
  }
  return (
    `uplink.json's client.url is for version ${named.join(" and ")} (${url}), and ` +
    `client/package.json says this is ${version}. The plugin would send every install to ` +
    "the other release's bundle, whose hash it does not vouch for, and the app would " +
    "refuse it. Move the version in client.url with the one in package.json."
  );
}

/**
 * Why the version the built client declares cannot be released beside the one
 * in `package.json`, or `undefined` when they match or the client declares
 * none. Useful for stopping a release that would carry two versions. Used by
 * the `release` command and by the manifest check.
 */
export function declaredVersionFault(
  declared: string,
  version: string,
  manifestFile: string,
): string | undefined {
  if (!declared || declared === version) return undefined;
  return (
    `the client declares version ${declared} (defineUplinkClient, written to ` +
    `${manifestFile}) and client/package.json says ${version}. The app shows the first ` +
    "and the plugin is stamped with the second, so one release would carry two " +
    "versions. Make them the same, then release."
  );
}

export async function release(
  argv: readonly string[],
  bundle: (argv: readonly string[]) => Promise<number>,
  cwd: string = process.cwd(),
): Promise<number> {
  const { values, switches } = parseFlags(argv, {
    verb: "release",
    usage: RELEASE_USAGE,
    values: ["--dev-path", "--out", "--tag", "--uplink"],
    switches: ["--allow-dev-package"],
  });
  const named = values.get("--uplink");
  const uplinkDir = named ? resolve(cwd, named) : findUplinkDir(cwd);
  if (!uplinkDir) {
    throw new Error(
      `no uplink.json in ${cwd} or any directory above it. Run release inside an Uplink, or name ` +
        "one with --uplink <dir>.",
    );
  }
  const declared: unknown = JSON.parse(
    readFileSync(join(uplinkDir, "uplink.json"), "utf8"),
  );
  const field = (from: unknown, key: string): unknown =>
    typeof from === "object" && from !== null
      ? Reflect.get(from, key)
      : undefined;
  const str = (value: unknown): string =>
    typeof value === "string" ? value : "";
  const id = str(field(declared, "id"));
  const gamedata = str(field(declared, "gamedata"));
  const dllName = str(field(declared, "dll"));
  const url = str(field(field(declared, "client"), "url"));
  const givenDevPath = values.get("--dev-path") ?? "";
  const outValue = values.get("--out");
  const outDir =
    outValue === undefined ? join(uplinkDir, "dist") : resolve(cwd, outValue);
  const project = join(uplinkDir, "mod", `${gamedata}.csproj`);
  if (!id || !gamedata || !dllName || !existsSync(project)) {
    throw new Error(
      `${join(uplinkDir, "uplink.json")} must declare "id", "gamedata" and "dll", and ` +
        `mod/<gamedata>.csproj must exist (looked for ${project}).`,
    );
  }

  const clientDir = join(uplinkDir, "client");
  const versionFile = join(clientDir, "package.json");
  const version = existsSync(versionFile)
    ? str(field(JSON.parse(readFileSync(versionFile, "utf8")), "version"))
    : existsSync(clientDir)
      ? ""
      : modOnlyVersion();

  const candidatePin = prereleasePinFault(uplinkDir, version);
  if (candidatePin) throw new Error(candidatePin);

  const placeholder = givenDevPath ? undefined : placeholderUrlFault(url);
  if (placeholder) throw new Error(placeholder);

  const wrongUrl =
    url && !givenDevPath ? urlVersionFault(url, version) : undefined;
  if (wrongUrl) throw new Error(wrongUrl);
  const tag = values.get("--tag");
  const wrongTag = tag ? tagFault(tag, id, version) : undefined;
  if (wrongTag) throw new Error(wrongTag);
  const past = givenDevPath
    ? undefined
    : devPathPastPublishedVersion(uplinkDir, tag);
  if (past) console.log(past.notice);
  const devPath = givenDevPath || past?.devPath || "";

  const step = (label: string) => console.log(`\n== ${label}`);
  const tsconfig = join(clientDir, "tsconfig.json");
  if (existsSync(tsconfig)) {
    step("typecheck the client");
    const tsc = join(clientDir, "node_modules", ".bin", "tsc");
    if (!existsSync(tsc)) {
      throw new Error(
        `${tsconfig} exists and ${tsc} does not. Run npm install in ${clientDir}, so the client can be typechecked before it is released.`,
      );
    }
    const typed = spawnSync(tsc, ["--noEmit", "-p", tsconfig], {
      cwd: clientDir,
      encoding: "utf8",
    });
    if (typed.status !== 0) {
      process.stdout.write(typed.stdout ?? "");
      process.stderr.write(typed.stderr ?? "");
      throw new Error(
        "the client does not typecheck, so it is not released. Fix the errors above, or run npm run typecheck to see them again.",
      );
    }
  }
  let bundlePath: string | undefined;
  if (url) {
    step("bundle the client");
    const code = await bundle([
      "--client",
      clientDir,
      ...(outValue === undefined ? [] : ["--out", outDir]),
    ]);
    if (code !== 0) return code;
    const bundleDir = join(
      outValue === undefined ? join(clientDir, "dist") : outDir,
      id,
    );
    bundlePath = join(bundleDir, `${id}.client.js`);
    const manifestFile = join(bundleDir, "gonogo-uplink.json");
    const declaredVersion = existsSync(manifestFile)
      ? str(field(JSON.parse(readFileSync(manifestFile, "utf8")), "version"))
      : "";
    const twoVersions = declaredVersionFault(
      declaredVersion,
      version,
      manifestFile,
    );
    if (twoVersions) throw new Error(twoVersions);
  }

  step("bake what the plugin says about its client");
  const baked = bakeUplink({ uplinkDir, bundle: bundlePath, devPath });
  console.log(describeBake(baked));

  step("compile the plugin");
  dotnet("compile the plugin", [
    "build",
    project,
    "-c",
    "Release",
    "--nologo",
    "-v",
    "quiet",
    "-clp:ErrorsOnly",
  ]);

  // The generated C# being on disk does not mean it reached the assembly: a stale obj/ or a compile set that misses mod/*.g.cs builds green without it.
  const dll = join(uplinkDir, "mod", "bin", "Release", dllName);
  if (!existsSync(dll)) {
    throw new Error(
      `the build succeeded and ${dll} does not exist. uplink.json's "dll" must be the plugin's ` +
        "assembly file name.",
    );
  }
  if (url) {
    const compiled = readFileSync(dll);
    const expected: [string, string][] = [
      ["the client URL", url],
      ["the bundle's hash", baked.hash],
    ];
    if (devPath) expected.push(["the dev path", devPath]);
    const absent = expected.filter(
      ([, value]) => !compiled.includes(Buffer.from(value, "utf16le")),
    );
    if (absent.length > 0) {
      throw new Error(
        `${dllName} does not contain ${absent.map(([what]) => what).join(" or ")}, which bake ` +
          "wrote. Check that mod/*.g.cs is compiled into the plugin and that its manifest reads " +
          "them. Refusing to package a plugin that does not vouch for its own client.",
      );
    }
    console.log(
      `  ${dllName} carries ${expected.map(([what]) => what).join(", ")}`,
    );
  }

  if (devPath && !switches.has("--allow-dev-package")) {
    console.log(
      `\n${id}: dev build ready, not zipped. This DLL sends every client to ${devPath}. Install ` +
        `mod/bin/Release by hand, or pass --allow-dev-package to zip it for one machine.`,
    );
    return 0;
  }

  step("package the mod");
  const packaged = packageMod(uplinkDir, outDir);
  let typesTarball: string | undefined;
  if (existsSync(join(uplinkDir, "types", "package.json"))) {
    step("pack the types package");
    typesTarball = packTypesPackage(uplinkDir, outDir, version);
  }
  console.log(
    `\n${id}: both halves built.\n` +
      (bundlePath
        ? `  client  ${bundlePath} (and gonogo-uplink.json beside it)\n`
        : "") +
      (typesTarball ? `  types   ${typesTarball}\n` : "") +
      `  mod     ${packaged.zip}\n` +
      packaged.files.map((file) => `          ${file}`).join("\n") +
      (baked.hash ? `\n  hash    ${baked.hash}, baked into the plugin` : "") +
      (devPath ? `\n  DEV BUILD, DevPath ${devPath}` : ""),
  );
  return 0;
}
