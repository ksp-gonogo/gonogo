import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findUplinkDir } from "../../../cli/bake";
import { page } from "../../../cli/page";
import {
  declaredVersionFault,
  placeholderUrlFault,
  urlVersionFault,
} from "../../../cli/release";
import { parseChannels } from "../../../deps/channels";
import { onMain, prereleasePins } from "../../../deps/pins";
import { compareVersions, plainVersion } from "../../../deps/version";
import { CheckUnableError } from "../../program";
import type { CheckContext, FixableFinding, Rule } from "../../types";

const GROUP = "manifest";
const SDK = "@ksp-gonogo/sitrep-sdk";

export interface CompatVersions {
  apiVersion: string;
  contractMajor: number;
  contractMinor: number;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

/** The directory `pkg` is installed in, walking up from `fromDir`. */
function installedPackageDir(fromDir: string, pkg: string): string | undefined {
  let dir = resolve(fromDir);
  for (;;) {
    const candidate = join(dir, "node_modules", pkg);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The compatibility stamps of the sdk the client compiles against, read from the
 * sdk's emitted `dist/compat-versions.js` exactly as `bundle` reads them: the
 * author's own install first, then the one beside this package.
 *
 * The file is an es module and a rule answers synchronously, so it is imported
 * by a child process that prints the three values.
 */
export function installedCompat(clientDir: string): CompatVersions {
  const dir =
    installedPackageDir(clientDir, SDK) ??
    installedPackageDir(dirname(fileURLToPath(import.meta.url)), SDK);
  const file = dir ? join(dir, "dist", "compat-versions.js") : undefined;
  if (!file || !existsSync(file)) {
    throw new CheckUnableError(
      `${SDK} is not installed where ${clientDir} can reach it, or carries no dist/compat-versions.js. ` +
        `The manifest's compatibility stamps come from the sdk the client compiles against:\n  npm i -D ${SDK}`,
    );
  }
  const read = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(pathToFileURL(file).href)});` +
        "console.log(JSON.stringify([m.EXTENSION_API_VERSION, m.CONTRACT_MAJOR, m.CONTRACT_MINOR]));",
    ],
    { encoding: "utf8" },
  );
  const parsed: unknown = read.status === 0 ? JSON.parse(read.stdout) : [];
  const [apiVersion, contractMajor, contractMinor] = Array.isArray(parsed)
    ? parsed
    : [];
  if (
    typeof apiVersion !== "string" ||
    typeof contractMajor !== "number" ||
    typeof contractMinor !== "number"
  ) {
    throw new CheckUnableError(
      `${file} does not export EXTENSION_API_VERSION, CONTRACT_MAJOR and CONTRACT_MINOR, so this sdk cannot stamp a manifest the app will accept. Install a matching sdk.`,
    );
  }
  return { apiVersion, contractMajor, contractMinor };
}

/** The committed manifest's stamps against the installed sdk's, as one line per number that differs. */
export function compatDifferences(
  manifest: Record<string, unknown>,
  installed: CompatVersions,
): string[] {
  const pairs: [string, unknown, string | number][] = [
    ["apiVersion", manifest.apiVersion, installed.apiVersion],
    ["contractMajor", manifest.contractMajor, installed.contractMajor],
    ["contractMinor", manifest.contractMinor, installed.contractMinor],
  ];
  return pairs
    .filter(([, committed, current]) => committed !== current)
    .map(
      ([name, committed, current]) =>
        `${name} is ${JSON.stringify(committed)} in the manifest and ${JSON.stringify(current)} in the installed sdk`,
    );
}

export interface ManifestRuleOptions {
  /** Where the installed sdk's stamps come from; replaced in tests. */
  compat?: (clientDir: string) => CompatVersions;
  /** What heals a stale stamp. */
  heal?: (clientDir: string) => void;
}

const manifestPathOf = (clientDir: string) =>
  join(clientDir, "gonogo-uplink.json");

export function compatRule(options: ManifestRuleOptions = {}): Rule {
  const compat = options.compat ?? installedCompat;
  const heal =
    options.heal ??
    ((clientDir: string) => {
      page(["--client", clientDir]);
    });
  return {
    id: "manifest/compat-stale",
    group: GROUP,
    check({ clientDir }: CheckContext): FixableFinding[] {
      if (!findUplinkDir(clientDir)) return [];
      const manifest = readJson(manifestPathOf(clientDir));
      if (!manifest) return [];
      const differences = compatDifferences(manifest, compat(clientDir));
      if (differences.length === 0) return [];
      return [
        {
          rule: "manifest/compat-stale",
          severity: "error",
          file: manifestPathOf(clientDir),
          line: 1,
          message: `The manifest was written against a different sdk than the one installed: ${differences.join("; ")}. The app judges a client by these numbers, so it would be refused or trusted wrongly.`,
          fixable: true,
          fix: "Run `uplink-tools page` and commit gonogo-uplink.json.",
          apply: () => heal(clientDir),
        },
      ];
    },
  };
}

/** The client's URL, declared version and committed manifest, which release judges together. */
export const releaseFaultsRule: Rule = {
  id: "manifest/release",
  group: GROUP,
  check({ clientDir }: CheckContext): FixableFinding[] {
    const uplinkDir = findUplinkDir(clientDir);
    if (!uplinkDir) return [];
    const declared = readJson(join(uplinkDir, "uplink.json"));
    const url = text(asRecord(declared?.client).url);
    const version = text(readJson(join(clientDir, "package.json"))?.version);
    const manifest = readJson(manifestPathOf(clientDir));
    const finding = (
      rule: string,
      severity: "error" | "warning",
      file: string,
      message: string,
      fix: string,
    ): FixableFinding => ({
      rule,
      severity,
      file,
      line: 1,
      message,
      fixable: false,
      fix,
    });
    const out: FixableFinding[] = [];
    const uplinkFile = join(uplinkDir, "uplink.json");
    const placeholder = placeholderUrlFault(url);
    if (placeholder) {
      out.push(
        finding(
          "manifest/placeholder-url",
          "warning",
          uplinkFile,
          placeholder,
          'Set "repo" and "client.url" in uplink.json to where the bundle will be published.',
        ),
      );
    }
    const wrongUrl = urlVersionFault(url, version);
    if (wrongUrl) {
      out.push(
        finding(
          "manifest/url-version",
          "error",
          uplinkFile,
          wrongUrl,
          "Move the version folder in client.url to the version in client/package.json.",
        ),
      );
    }
    const twoVersions = manifest
      ? declaredVersionFault(
          text(manifest.version),
          version,
          manifestPathOf(clientDir),
        )
      : undefined;
    if (twoVersions) {
      out.push(
        finding(
          "manifest/version",
          "error",
          manifestPathOf(clientDir),
          twoVersions,
          "Make defineUplinkClient's version and client/package.json's the same, then run `uplink-tools page`.",
        ),
      );
    }
    return out;
  },
};

/** The two tiers a wrapped mod's `uplink.json` block may name. */
export const MOD_TIERS = ["ckan", "manual"] as const;

/**
 * The wrapped mod's block, which claims "built and tested against this version"
 * and is only a claim when it names one. A block with no `builtAgainst` or no
 * `tier` leaves nothing to verify, and an unknown tier is a word no page or
 * tool understands. An Uplink that wraps nothing declares `"mod": null`.
 */
export const modVersionRule: Rule = {
  id: "manifest/mod-version",
  group: GROUP,
  clientless: true,
  check({ clientDir }: CheckContext): FixableFinding[] {
    const uplinkDir = findUplinkDir(clientDir);
    if (!uplinkDir) return [];
    const uplinkFile = join(uplinkDir, "uplink.json");
    const mod = readJson(uplinkFile)?.mod;
    if (mod === undefined || mod === null) return [];
    const block = asRecord(mod);
    const missing = ["builtAgainst", "tier"].filter(
      (field) => text(block[field]) === "",
    );
    const finding = (message: string, fix: string): FixableFinding => ({
      rule: "manifest/mod-version",
      severity: "error",
      file: uplinkFile,
      line: 1,
      message,
      fixable: false,
      fix,
    });
    if (missing.length > 0) {
      return [
        finding(
          `uplink.json's "mod" block has no ${missing.map((m) => `"${m}"`).join(" or ")}. Without the version it was built against there is no claim to verify, and the generated page prints a mod with no version.`,
          `Set ${missing.map((m) => `"mod.${m}"`).join(" and ")}, or declare "mod": null when the Uplink wraps no mod.`,
        ),
      ];
    }
    const tier = text(block.tier);
    if (!(MOD_TIERS as readonly string[]).includes(tier)) {
      return [
        finding(
          `uplink.json's "mod.tier" is "${tier}", and the tiers are ${MOD_TIERS.map((t) => `"${t}"`).join(" and ")}: "ckan" for a mod CKAN lists, "manual" for one a player installs by hand.`,
          `Set "mod.tier" to one of ${MOD_TIERS.map((t) => `"${t}"`).join(", ")}.`,
        ),
      ];
    }
    return [];
  },
};

/**
 * The channels a wrapped mod publishes on. A malformed list and a
 * `ckanVersion` that is not the pinned release in CKAN's spelling are errors.
 * An Uplink on the `ckan` tier that does not list CKAN (the channel that
 * decides whether a release is reachable to a player) is a warning.
 */
export const modChannelsRule: Rule = {
  id: "manifest/mod-channels",
  group: GROUP,
  clientless: true,
  check({ clientDir }: CheckContext): FixableFinding[] {
    const uplinkDir = findUplinkDir(clientDir);
    if (!uplinkDir) return [];
    const uplinkFile = join(uplinkDir, "uplink.json");
    const declared = readJson(uplinkFile);
    const mod = declared?.mod;
    if (mod === undefined || mod === null) return [];
    const block = asRecord(mod);
    const finding = (
      message: string,
      fix: string,
      severity: "error" | "warning" = "error",
    ): FixableFinding => ({
      rule: "manifest/mod-channels",
      severity,
      file: uplinkFile,
      line: 1,
      message,
      fixable: false,
      fix,
    });
    const out: FixableFinding[] = [];
    const parsed = parseChannels(block.channels, "uplink.json mod.channels");
    for (const problem of parsed.problems) {
      out.push(
        finding(
          problem,
          'Declare each channel as one of { "ckan": "<identifier>" }, { "github": "owner/repo" }, { "githubTags": "owner/repo", "pattern": "..." }, { "spacedock": <id> } or { "npm": "<package>" }.',
        ),
      );
    }
    const depends = Array.isArray(declared?.ckanDepends)
      ? declared.ckanDepends
      : [];
    depends.forEach((entry: unknown, index: number) => {
      for (const problem of parseChannels(
        asRecord(entry).channels,
        `uplink.json ckanDepends[${index}].channels`,
      ).problems) {
        out.push(
          finding(
            problem,
            "Declare each channel as an object naming one kind.",
          ),
        );
      }
    });
    if (
      text(block.tier) === "ckan" &&
      parsed.problems.length === 0 &&
      !parsed.channels.some((channel) => "ckan" in channel)
    ) {
      out.push(
        finding(
          'uplink.json\'s "mod.tier" is "ckan" and "mod.channels" does not list the CKAN channel. CKAN is the channel players install from, so it decides whether a release is reachable.',
          'Add { "ckan": "<identifier>" } to "mod.channels", first in the list.',
          "warning",
        ),
      );
    }
    const ckanVersion = text(block.ckanVersion);
    const pin = text(block.builtAgainst);
    if (
      ckanVersion === "" &&
      pin !== "" &&
      text(block.tier) === "ckan" &&
      text(block.ckan) !== ""
    ) {
      out.push(
        finding(
          `uplink.json's "mod.ckanVersion" is missing. CKAN relationships carry the pinned release in CKAN's own spelling, with its epoch and leading "v", and "mod.builtAgainst" alone (${pin}) is satisfied by every release.`,
          "Run `uplink-tools deps pin-ckan` to write the spelling CKAN lists the pinned release under.",
        ),
      );
    }
    if (
      ckanVersion !== "" &&
      pin !== "" &&
      compareVersions(plainVersion(ckanVersion), pin) > 0
    ) {
      out.push(
        finding(
          `uplink.json's "mod.ckanVersion" (${ckanVersion}) is newer than the release "mod.builtAgainst" (${pin}) names, so it would refuse a player on the release the Uplink is built against.`,
          "Set it to the oldest release the Uplink works with, in the spelling CKAN lists it under; `uplink-tools deps pin-ckan` writes the one for builtAgainst.",
        ),
      );
    }
    return out;
  },
};

/**
 * A pin that names a prerelease: the mod version, the version CKAN lists it
 * under, a `ckanDepends` minimum or a package that moves with the mod. It is an
 * error on `main`, where every pin is a release, and a warning elsewhere, so
 * a candidate can be tried on `staging`.
 */
export const prereleasePinRule: Rule = {
  id: "manifest/prerelease-pin",
  group: GROUP,
  clientless: true,
  check({ clientDir }: CheckContext): FixableFinding[] {
    const uplinkDir = findUplinkDir(clientDir);
    if (!uplinkDir) return [];
    const strict = onMain(uplinkDir);
    return prereleasePins(uplinkDir).map((pin) => ({
      rule: "manifest/prerelease-pin",
      severity: strict ? ("error" as const) : ("warning" as const),
      file: join(uplinkDir, "uplink.json"),
      line: 1,
      message: `${pin}, a prerelease. ${strict ? "A prerelease is never a pin on main" : "It may be tried here and released as a candidate, and cannot be in a full release or merged to main"}: CKAN orders it above the release it is for, so a relationship on it refuses that release.`,
      fixable: false,
      fix: "Pin the release, or run `uplink-tools deps bump` once the mod publishes it.",
    }));
  },
};

export const manifestRules: readonly Rule[] = [
  compatRule(),
  releaseFaultsRule,
  modVersionRule,
  modChannelsRule,
  prereleasePinRule,
];
