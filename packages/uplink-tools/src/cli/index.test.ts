import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeStrayGenerated } from "./codegen";
import {
  declaredVersionFault,
  urlVersionFault,
  versionsInUrlPath,
} from "./release";

/**
 * `bake` is exercised through the bin, not the exported function, because the
 * bin is what an author's release script calls. A test that imports `run` would
 * pass with a broken shim, an absent `bin` entry, or a dist that does not load.
 */
const BIN = join(import.meta.dirname, "../../bin/uplink-tools.mjs");
const scratch: string[] = [];
const workdir = () => {
  const dir = mkdtempSync(join(tmpdir(), "gonogo-cli-"));
  scratch.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const runBin = (args: readonly string[], cwd?: string) => {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
    return { code: 0, out: stdout };
  } catch (err) {
    const field = (key: string) =>
      String(
        (typeof err === "object" && err !== null
          ? Reflect.get(err, key)
          : "") ?? "",
      );
    return {
      code: Number(field("status")) || 1,
      out: `${field("stdout")}${field("stderr")}`,
    };
  }
};

/** An Uplink's directory as far as bake reads it: the declaration, the client's version and a mod folder. */
const uplinkDir = (declared: Record<string, unknown> = {}) => {
  const dir = workdir();
  mkdirSync(join(dir, "mod"));
  mkdirSync(join(dir, "client", "src"), { recursive: true });
  writeFileSync(
    join(dir, "uplink.json"),
    JSON.stringify({
      id: "x",
      name: "X",
      author: 'Jo "the hat" Kerman',
      repo: "https://example.test/x",
      csharpNamespace: "Gonogo.X",
      client: { url: "https://cdn.example.test/x/x.client.js" },
      ...declared,
    }),
  );
  writeFileSync(
    join(dir, "client", "package.json"),
    JSON.stringify({ name: "x", version: "1.4.0" }),
  );
  return dir;
};

const baked = (dir: string, file: string) =>
  readFileSync(join(dir, "mod", file), "utf8");

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args],
    { cwd, stdio: "pipe", encoding: "utf8" },
  );

/** An Uplink in a repository whose `x-v1.4.0` tag names its version, with the checked-out commit one past it. */
const uplinkPastItsTag = () => {
  const dir = uplinkDir();
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "release");
  git(dir, "tag", "x-v1.4.0");
  writeFileSync(join(dir, "client", "notes.txt"), "the client moved on\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "change");
  const bundle = join(dir, "x.client.js");
  writeFileSync(bundle, "export const marker = 2;\n");
  return { dir, bundle };
};

const bakeWith = (
  dir: string,
  bundle: string,
  env: Record<string, string> = {},
  extra: string[] = [],
) =>
  execFileSync(process.execPath, [BIN, "bake", "--bundle", bundle, ...extra], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "", ...env },
  });

describe("uplink-tools bake past a published version", () => {
  it("never pairs the released Url with the hash of a client that Url cannot serve", () => {
    const { dir, bundle } = uplinkPastItsTag();

    const out = bakeWith(dir, bundle);

    expect(baked(dir, "ExpectedClientHash.g.cs")).toMatch(
      /sha256-[0-9a-f]{64}/,
    );
    expect(baked(dir, "ClientSource.g.cs")).toContain(
      'DevPath = "http://localhost:5390/x.client.js";',
    );
    expect(out).toContain("past x-v1.4.0");
    expect(out).toContain("bundle --serve 5390");
  });

  it("bakes the release shape on the commit the tag names", () => {
    const { dir, bundle } = uplinkPastItsTag();
    git(dir, "checkout", "-q", "x-v1.4.0");

    bakeWith(dir, bundle);

    expect(baked(dir, "ClientSource.g.cs")).toContain('DevPath = "";');
  });

  it("bakes the release shape when no tag names the version yet", () => {
    const { dir, bundle } = uplinkPastItsTag();
    git(dir, "tag", "-d", "x-v1.4.0");

    bakeWith(dir, bundle);

    expect(baked(dir, "ClientSource.g.cs")).toContain('DevPath = "";');
  });

  it("bakes the release shape in a release workflow, which builds a tag it names itself", () => {
    const { dir, bundle } = uplinkPastItsTag();

    bakeWith(dir, bundle, { GITHUB_ACTIONS: "true" });

    expect(baked(dir, "ClientSource.g.cs")).toContain('DevPath = "";');
  });

  it("leaves a dev path the author gave alone", () => {
    const { dir, bundle } = uplinkPastItsTag();

    bakeWith(dir, bundle, {}, [
      "--dev-path",
      "http://localhost:5173/x.client.js",
    ]);

    expect(baked(dir, "ClientSource.g.cs")).toContain(
      'DevPath = "http://localhost:5173/x.client.js";',
    );
  });
});

describe("uplink-tools bake", () => {
  it("writes where the client lives, who wrote it and the bundle's hash, from inside the Uplink", () => {
    const dir = uplinkDir();
    const bundle = join(dir, "x.client.js");
    writeFileSync(bundle, "export const marker = 1;\n");

    // Run from client/src, since an author runs it from wherever they are.
    execFileSync(process.execPath, [BIN, "bake", "--bundle", bundle], {
      cwd: join(dir, "client", "src"),
    });

    const provenance = baked(dir, "Provenance.g.cs");
    expect(provenance).toContain("namespace Gonogo.X");
    expect(provenance).toContain('Name = "X";');
    expect(provenance).toContain('Author = "Jo \\"the hat\\" Kerman";');
    expect(provenance).toContain('Repo = "https://example.test/x";');
    // One version for both halves: the client's package.json is where it is written.
    expect(provenance).toContain('Version = "1.4.0";');

    const source = baked(dir, "ClientSource.g.cs");
    expect(source).toContain('Url = "https://cdn.example.test/x/x.client.js";');
    expect(source).toContain('DevPath = "";');

    // The value the loader compares against, so its SHAPE is the contract: an `sha256-<64 hex>` it can match, never a bare digest.
    expect(baked(dir, "ExpectedClientHash.g.cs")).toMatch(
      /public const string Value = "sha256-[0-9a-f]{64}";/,
    );
  });

  it("bakes an empty hash without a bundle, and says the app will refuse the client", () => {
    const dir = uplinkDir();

    const out = execFileSync(process.execPath, [BIN, "bake"], {
      cwd: dir,
      encoding: "utf8",
    });

    expect(baked(dir, "ExpectedClientHash.g.cs")).toContain('Value = "";');
    expect(out).toMatch(/refuses the client/);
    expect(out).toContain("bake --bundle");
  });

  it("carries a dev path only when one was given, and says it must not ship", () => {
    const dir = uplinkDir();

    const out = execFileSync(
      process.execPath,
      [BIN, "bake", "--dev-path", "http://localhost:5173/x.client.js"],
      { cwd: dir, encoding: "utf8" },
    );

    expect(baked(dir, "ClientSource.g.cs")).toContain(
      'DevPath = "http://localhost:5173/x.client.js";',
    );
    expect(out).toContain("DEV BUILD");
  });

  it("says a dev path on this computer with no bundle loads unvouched, and one elsewhere is refused", () => {
    const said = (devPath: string) =>
      execFileSync(process.execPath, [BIN, "bake", "--dev-path", devPath], {
        cwd: uplinkDir(),
        encoding: "utf8",
      });

    for (const here of [
      "http://localhost:5173/x.client.js",
      "http://127.0.0.1:5173/x.client.js",
      "http://[::1]:5173/x.client.js",
    ]) {
      expect(said(here)).toContain("unvouched development client");
      expect(said(here)).not.toContain("refuses");
    }
    const elsewhere = said("http://192.0.2.20:5173/x.client.js");
    expect(elsewhere).toContain("The app refuses this client");
    expect(elsewhere).not.toContain("unvouched development client");
  });

  it("announces no client for an Uplink that declares none", () => {
    const dir = uplinkDir({ client: undefined });

    const out = execFileSync(process.execPath, [BIN, "bake"], {
      cwd: dir,
      encoding: "utf8",
    });

    expect(existsSync(join(dir, "mod", "Provenance.g.cs"))).toBe(true);
    expect(existsSync(join(dir, "mod", "ClientSource.g.cs"))).toBe(false);
    expect(out).toContain("announces no client");
  });

  it("bakes an Uplink that has no client half, which has no client package to take a version from", () => {
    const dir = workdir();
    mkdirSync(join(dir, "mod"));
    writeFileSync(
      join(dir, "uplink.json"),
      JSON.stringify({
        id: "modonly",
        name: "Mod only",
        csharpNamespace: "Gonogo.ModOnly",
      }),
    );

    const out = execFileSync(process.execPath, [BIN, "bake"], {
      cwd: dir,
      encoding: "utf8",
    });

    expect(baked(dir, "Provenance.g.cs")).toContain('Name = "Mod only";');
    expect(existsSync(join(dir, "mod", "ClientSource.g.cs"))).toBe(false);
    expect(out).toContain("announces no client");
  });

  it("refuses a bundle that does not exist rather than baking a hash of nothing", () => {
    const dir = uplinkDir();
    const { code, out } = runBin(
      ["bake", "--bundle", join(dir, "absent.js")],
      dir,
    );
    expect(code).toBe(1);
    expect(out).toContain("does not exist");
    expect(existsSync(join(dir, "mod", "ExpectedClientHash.g.cs"))).toBe(false);
  });

  it("refuses to run outside an Uplink, naming what it looked for", () => {
    const { code, out } = runBin(["bake"], workdir());
    expect(code).toBe(1);
    expect(out).toContain("no uplink.json");
  });
});

describe("uplink-tools package", () => {
  /** A built mod as far as package reads it: the plugin, its slice, a licence, a notice and a stray file. */
  const builtMod = () => {
    const dir = uplinkDir({
      gamedata: "GonogoXUplink",
      dll: "GonogoXUplink.dll",
    });
    const bin = join(dir, "mod", "bin", "Release");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(dir, "mod-contract"));
    writeFileSync(join(bin, "GonogoXUplink.dll"), "plugin bytes");
    writeFileSync(join(bin, "GonogoXUplink.Contract.dll"), "slice bytes");
    // Gonogo provides this one in the game, so it must never be zipped.
    writeFileSync(join(bin, "Sitrep.Contract.dll"), "not ours to ship");
    writeFileSync(join(dir, "mod", "LICENSE"), "MIT");
    writeFileSync(join(dir, "mod", "NOTICE-X.txt"), "notice");
    writeFileSync(join(dir, "mod", "GonogoXUplink.netkan"), "{}");
    return dir;
  };

  it("zips the plugin, its own slice, the licence and notices, and nothing of Gonogo's", () => {
    const dir = builtMod();

    execFileSync(process.execPath, [BIN, "package"], { cwd: dir });

    const zip = join(dir, "dist", "GonogoXUplink.zip");
    const listed = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    expect(listed).toEqual([
      "GameData/GonogoXUplink/LICENSE",
      "GameData/GonogoXUplink/NOTICE-X.txt",
      "GameData/GonogoXUplink/Plugins/GonogoXUplink.Contract.dll",
      "GameData/GonogoXUplink/Plugins/GonogoXUplink.dll",
    ]);
    // Read back through a real unzip, so the archive is one other tools open and its bytes survive.
    expect(
      execFileSync(
        "unzip",
        ["-p", zip, "GameData/GonogoXUplink/Plugins/GonogoXUplink.dll"],
        {
          encoding: "utf8",
        },
      ),
    ).toBe("plugin bytes");
    expect(existsSync(join(dir, "dist", "GonogoXUplink.netkan"))).toBe(true);
  });

  it("takes a netkan whose install stanza names the folder the zip holds", () => {
    const dir = builtMod();
    writeFileSync(
      join(dir, "mod", "GonogoXUplink.netkan"),
      JSON.stringify({
        install: [{ file: "GameData/GonogoXUplink", install_to: "GameData" }],
      }),
    );
    expect(runBin(["package"], dir).code).toBe(0);

    writeFileSync(
      join(dir, "mod", "GonogoXUplink.netkan"),
      JSON.stringify({
        install: [{ find: "GonogoXUplink", install_to: "GameData" }],
      }),
    );
    expect(runBin(["package"], dir).code).toBe(0);
  });

  it.each([
    ["file", "GonogoXUplink"],
    ["file", "GameData/GonogoYUplink"],
    ["find", "GonogoYUplink"],
  ])("refuses a netkan that installs %s %s, which the zip does not hold", (key, value) => {
    const dir = builtMod();
    writeFileSync(
      join(dir, "mod", "GonogoXUplink.netkan"),
      JSON.stringify({ install: [{ [key]: value, install_to: "GameData" }] }),
    );
    const { code, out } = runBin(["package"], dir);
    expect(code).toBe(1);
    expect(out).toContain(`"${key}": "${value}"`);
    expect(out).toContain("CKAN would install nothing");
    expect(existsSync(join(dir, "dist", "GonogoXUplink.netkan"))).toBe(false);
  });

  it("gives the same archive for the same files", () => {
    const dir = builtMod();
    execFileSync(process.execPath, [BIN, "package", "--out", join(dir, "a")], {
      cwd: dir,
    });
    execFileSync(process.execPath, [BIN, "package", "--out", join(dir, "b")], {
      cwd: dir,
    });
    expect(
      readFileSync(join(dir, "a", "GonogoXUplink.zip")).equals(
        readFileSync(join(dir, "b", "GonogoXUplink.zip")),
      ),
    ).toBe(true);
  });

  it.each([
    "../..",
    "..",
    "a/b",
    ".",
    "/abs",
  ])("refuses a gamedata of %s, which is not a folder name and is emptied before packaging", (gamedata) => {
    const dir = builtMod();
    writeFileSync(
      join(dir, "uplink.json"),
      JSON.stringify({
        id: "x",
        client: { url: "https://cdn.example.test/x/x.client.js" },
        gamedata,
        dll: "GonogoXUplink.dll",
      }),
    );
    const { code, out } = runBin(["package"], dir);
    expect(code).toBe(1);
    expect(out).toContain("not a plain folder name");
    expect(existsSync(join(dir, "uplink.json"))).toBe(true);
    expect(existsSync(join(dir, "mod"))).toBe(true);
  });

  it("refuses to zip a mod that was not built", () => {
    const dir = uplinkDir({
      gamedata: "GonogoXUplink",
      dll: "GonogoXUplink.dll",
    });
    const { code, out } = runBin(["package"], dir);
    expect(code).toBe(1);
    expect(out).toContain("build the mod in Release first");
  });
});

describe("uplink-tools release", () => {
  it("refuses a client URL that is still the scaffold's placeholder, before building anything", () => {
    const dir = uplinkDir({
      gamedata: "GonogoXUplink",
      dll: "GonogoXUplink.dll",
      client: {
        url: "https://cdn.jsdelivr.net/gh/your-github-owner/x@releases/releases/x/0.0.1/x.client.js",
      },
    });
    writeFileSync(join(dir, "mod", "GonogoXUplink.csproj"), "<Project />");

    const { code, out } = runBin(["release"], dir);

    expect(code).toBe(1);
    expect(out).toContain("still the placeholder");
    expect(existsSync(join(dir, "mod", "Provenance.g.cs"))).toBe(false);
  });

  const typecheckedUplink = () => {
    const dir = uplinkDir({
      gamedata: "GonogoXUplink",
      dll: "GonogoXUplink.dll",
      client: {
        url: "https://cdn.jsdelivr.net/gh/o/r@releases/releases/x/1.4.0/x.client.js",
      },
    });
    writeFileSync(join(dir, "mod", "GonogoXUplink.csproj"), "<Project />");
    writeFileSync(
      join(dir, "client", "tsconfig.json"),
      JSON.stringify({ include: ["src"], compilerOptions: { strict: true } }),
    );
    return dir;
  };

  it("refuses a client that does not typecheck, before building anything", () => {
    const dir = typecheckedUplink();
    mkdirSync(join(dir, "client", "node_modules", ".bin"), { recursive: true });
    symlinkSync(
      join(process.cwd(), "node_modules", ".bin", "tsc"),
      join(dir, "client", "node_modules", ".bin", "tsc"),
    );
    writeFileSync(
      join(dir, "client", "src", "index.ts"),
      "export const n: number = 'not a number';\n",
    );

    const { code, out } = runBin(["release"], dir);

    expect(code).toBe(1);
    expect(out).toContain("does not typecheck");
    expect(existsSync(join(dir, "mod", "Provenance.g.cs"))).toBe(false);
  });

  it("refuses when the client has a tsconfig and no compiler installed", () => {
    const { code, out } = runBin(["release"], typecheckedUplink());

    expect(code).toBe(1);
    expect(out).toContain("Run npm install");
  });
});

describe("the version in a client URL", () => {
  it.each([
    [
      "https://cdn.jsdelivr.net/gh/o/r@releases/releases/x/0.0.1/x.client.js",
      ["0.0.1"],
    ],
    [
      "https://cdn.jsdelivr.net/gh/o/r@x-v1.2.3-rc.4/uplinks/x/release/x.client.js",
      ["1.2.3-rc.4"],
    ],
    [
      "https://cdn.jsdelivr.net/gh/o/r@x-client-v1.2.3/uplinks/releases/x/1.2.3/x.client.js",
      ["1.2.3"],
    ],
    ["https://cdn.example.test/x/x.client.js", []],
    ["http://127.0.0.1:5173/x.client.js", []],
    ["http://192.0.2.12/builds/2.0.0/x.client.js", ["2.0.0"]],
  ])("%s holds %j", (url, versions) => {
    expect(versionsInUrlPath(url)).toEqual(versions);
  });

  it("is a fault only when it names a version and none is the client's own", () => {
    const url = "https://cdn.example.test/x/1.3.0/x.client.js";
    expect(urlVersionFault(url, "1.3.0")).toBeUndefined();
    expect(urlVersionFault("https://cdn.example.test/x.js", "1.3.0")).toBe(
      undefined,
    );
    expect(urlVersionFault(url, "1.4.0")).toContain("is for version 1.3.0");
  });

  it("is checked against the version the built client declares", () => {
    expect(declaredVersionFault("1.4.0", "1.4.0", "m.json")).toBeUndefined();
    expect(declaredVersionFault("", "1.4.0", "m.json")).toBeUndefined();
    expect(declaredVersionFault("0.0.1", "1.4.0", "m.json")).toContain(
      "declares version 0.0.1",
    );
  });

  it("is refused by release when it is not the client's own version, before building anything", () => {
    const dir = uplinkDir({
      gamedata: "GonogoXUplink",
      dll: "GonogoXUplink.dll",
      client: {
        url: "https://cdn.jsdelivr.net/gh/o/x@releases/releases/x/1.3.0/x.client.js",
      },
    });
    writeFileSync(join(dir, "mod", "GonogoXUplink.csproj"), "<Project />");

    const { code, out } = runBin(["release"], dir);

    expect(code).toBe(1);
    expect(out).toContain("is for version 1.3.0");
    expect(out).toContain("says this is 1.4.0");
    expect(existsSync(join(dir, "mod", "Provenance.g.cs"))).toBe(false);
  });
});

describe("uplink-tools codegen", () => {
  it("has nothing to do for an Uplink with no contract slice of its own, and says so", () => {
    const dir = uplinkDir();
    const { code, out } = runBin(["codegen"], dir);
    expect(code).toBe(0);
    expect(out).toContain("nothing to generate");
  });

  it("refuses a --contract directory that does not hold the twin and its props", () => {
    const dir = uplinkDir({
      codegen: {
        assembly: "Gonogo.X.Contract",
        configurationMethod: "Gonogo.X.RtConfig.Configure",
        emits: {},
      },
    });
    mkdirSync(join(dir, "mod-contract-codegen"));
    writeFileSync(
      join(dir, "mod-contract-codegen", "Gonogo.X.Contract.Codegen.csproj"),
      "<Project />",
    );
    const { code, out } = runBin(["codegen", "--contract", workdir()], dir);
    expect(code).toBe(1);
    expect(out).toContain("CodegenTwin.props");
  });
});

describe("uplink-tools new, run with no terminal", () => {
  it("asks nothing, exits 2 and names every missing flag, through the real bin", () => {
    const dir = workdir();
    // stdin is a pipe here, which is how an agent or a script runs it.
    const { code, out } = runBin(["new", "fresh", "--name", "Fresh"], dir);

    expect(code).toBe(2);
    expect(out).toContain("stdin is not a terminal");
    for (const flag of ["--author <name>", "--topics own | core", "--yes"]) {
      expect(out).toContain(flag);
    }
    expect(existsSync(join(dir, "uplink.json"))).toBe(false);
  });

  it("lists every question as a flag in its help", () => {
    const { out } = runBin(["new", "--help"]);
    for (const flag of [
      "--name <name>",
      "--author <name>",
      "--repo <owner>/<name> | --no-repo",
      "--client | --no-client",
      "--topics own | core",
      "--workflows | --no-workflows",
      "--ksp <path> | --no-ksp",
      "--yes",
    ]) {
      expect(out).toContain(flag);
    }
  });
});

describe("the top-level help", () => {
  it("names every command and how to run one without an install", () => {
    const { code, out } = runBin(["--help"]);
    expect(code).toBe(0);
    for (const verb of [
      "new",
      "codegen",
      "bundle",
      "bake",
      "package",
      "release",
      "page",
      "render",
      "docs",
    ]) {
      expect(out).toMatch(new RegExp(`^  ${verb} `, "m"));
    }
    expect(out).toContain("npx @ksp-gonogo/uplink-tools <command>");
  });

  it("refuses a command it does not have", () => {
    const { code, out } = runBin(["deploy"]);
    expect(code).toBe(1);
    expect(out).toContain('unknown command "deploy"');
  });
});

/**
 * The top-level help says "Run a command with --help for its options", so every
 * command must print its own options rather than run, and must not reach its
 * flag parser with `--help` as an unknown flag.
 */
describe("every command answers --help", () => {
  for (const verb of [
    "new",
    "codegen",
    "bundle",
    "bake",
    "package",
    "release",
    "page",
    "render",
    "docs",
  ]) {
    it(`${verb} prints its own options rather than running`, () => {
      const { code, out } = runBin([verb, "--help"]);
      expect(code).toBe(0);
      expect(out).toContain(`uplink-tools ${verb}`);
      expect(out).toContain("--");
    });
  }
});

/**
 * A flag that belongs to another command is the likeliest typo there is, and a
 * command that ignored it would run and quietly do something else.
 */
describe("every command refuses a flag it does not read", () => {
  const cases: ReadonlyArray<[string, string[]]> = [
    ["new", ["new", "fresh", "--scene", "x"]],
    ["bundle", ["bundle", "--check"]],
    ["bake", ["bake", "--watch"]],
    ["codegen", ["codegen", "--watch"]],
    ["package", ["package", "--check"]],
    ["release", ["release", "--watch"]],
    ["page", ["page", "--watch"]],
    ["render", ["render", "--check"]],
    ["docs", ["docs", "--scene", "x"]],
  ];
  for (const [verb, args] of cases) {
    it(verb, () => {
      const dir = workdir();
      const { code, out } = runBin(args, dir);
      expect(code).toBe(1);
      expect(out).toMatch(/is not an option of|only applies to/);
      expect(out).toContain(`uplink-tools ${verb}`);
    });
  }
});

/**
 * `bundle --watch` keeps one esbuild context alive and reports each outcome in
 * `watch-status.json` beside the bundle, which is what the app's dev server
 * reads to say "waiting", "built" or "failed" without parsing a log.
 */
describe("uplink-tools bundle", () => {
  it("writes a sidecar that states the extension API and the contract, and no package's version to be compared", () => {
    const dir = workdir();
    writeFileSync(
      join(dir, "uplink.json"),
      JSON.stringify({
        id: "fixture",
        name: "Fixture",
        minAppVersion: "0.0.0",
      }),
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "fixture-client", version: "1.2.3" }),
    );
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "index.ts"), "export const marker = 1;\n");
    // A ui-kit installed above the client, at a version the sidecar must not repeat: a release moves it with no change to what the client uses.
    const kit = join(dir, "node_modules", "@ksp-gonogo", "ui-kit");
    mkdirSync(kit, { recursive: true });
    writeFileSync(
      join(kit, "package.json"),
      JSON.stringify({ name: "@ksp-gonogo/ui-kit", version: "7.0.0-rc.3" }),
    );

    execFileSync(process.execPath, [BIN, "bundle"], {
      cwd: dir,
      stdio: "pipe",
    });

    const sidecar: unknown = JSON.parse(
      readFileSync(join(dir, "dist", "fixture", "gonogo-uplink.json"), "utf8"),
    );
    expect(sidecar).toMatchObject({
      apiVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      contractMajor: expect.any(Number),
      contractMinor: expect.any(Number),
    });
    expect(sidecar).not.toHaveProperty("uiKitVersion");
  });

  it("writes the sidecar under the Uplink's own name as well, so several Uplinks can share one host", () => {
    const dir = workdir();
    writeFileSync(
      join(dir, "uplink.json"),
      JSON.stringify({
        id: "fixture",
        name: "Fixture",
        minAppVersion: "0.0.0",
      }),
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "fixture-client", version: "1.2.3" }),
    );
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "index.ts"), "export const marker = 1;\n");

    execFileSync(process.execPath, [BIN, "bundle"], {
      cwd: dir,
      stdio: "pipe",
    });

    const out = join(dir, "dist", "fixture");
    expect(readFileSync(join(out, "fixture.gonogo-uplink.json"), "utf8")).toBe(
      readFileSync(join(out, "gonogo-uplink.json"), "utf8"),
    );
  });
});

/** A client with a bundleable entry, for the bundle command. */
const bundleClient = (entry: string, extra: Record<string, string> = {}) => {
  const dir = workdir();
  writeFileSync(
    join(dir, "uplink.json"),
    JSON.stringify({ id: "fixture", name: "Fixture", minAppVersion: "0.0.0" }),
  );
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture-client", version: "1.2.3" }),
  );
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "index.ts"), entry);
  for (const [file, text] of Object.entries(extra)) {
    writeFileSync(join(dir, "src", file), text);
  }
  return dir;
};

describe("uplink-tools bundle, where it is run from", () => {
  it("gives identical bytes whichever folder the command runs in", () => {
    const dir = bundleClient(
      'import { a } from "./a";\nexport const b = a + 1;\n',
      {
        "a.ts": "export const a = 1;\n",
      },
    );
    const outFrom = (cwd: string, out: string) => {
      execFileSync(
        process.execPath,
        [BIN, "bundle", "--client", dir, "--out", out],
        {
          cwd,
          stdio: "pipe",
        },
      );
      return readFileSync(join(out, "fixture", "fixture.client.js"));
    };
    const fromClient = outFrom(dir, join(dir, "out-a"));
    const fromElsewhere = outFrom(workdir(), join(dir, "out-b"));
    expect(fromElsewhere.equals(fromClient)).toBe(true);
    expect(fromClient.toString("utf8")).toContain("// src/a.ts");
  });
});

describe("uplink-tools bundle, an import the app's import map does not carry", () => {
  it.each([
    ["a side-effect import", 'import "@ksp-gonogo/ui-kit/not-a-subpath";\n'],
    [
      "a dynamic import",
      'export const load = () => import("@ksp-gonogo/ui-kit/not-a-subpath");\n',
    ],
    [
      "a named import",
      'import { x } from "@ksp-gonogo/ui-kit/not-a-subpath";\nexport { x };\n',
    ],
  ])("refuses %s", (_name, entry) => {
    const dir = bundleClient(entry);
    const { code, out } = runBin(["bundle", "--client", dir], dir);
    expect(code).toBe(1);
    expect(out).toContain("@ksp-gonogo/ui-kit/not-a-subpath");
    expect(existsSync(join(dir, "dist", "fixture", "fixture.client.js"))).toBe(
      false,
    );
  });
});

describe("uplink-tools codegen, files the contract no longer generates", () => {
  it("removes them and keeps what is still generated", () => {
    const dir = workdir();
    writeFileSync(join(dir, "contract.ts"), "kept");
    writeFileSync(join(dir, "old-map.ts"), "gone");
    expect(removeStrayGenerated(dir, ["contract.ts"])).toEqual(["old-map.ts"]);
    expect(existsSync(join(dir, "old-map.ts"))).toBe(false);
    expect(readFileSync(join(dir, "contract.ts"), "utf8")).toBe("kept");
  });
});

describe("uplink-tools bake, an Uplink that stops declaring a client", () => {
  it("removes the client files it wrote earlier and nothing it did not", () => {
    const dir = uplinkDir();
    runBin(["bake"], dir);
    expect(existsSync(join(dir, "mod", "ClientSource.g.cs"))).toBe(true);

    const declared = JSON.parse(readFileSync(join(dir, "uplink.json"), "utf8"));
    declared.client = undefined;
    writeFileSync(join(dir, "uplink.json"), JSON.stringify(declared));
    writeFileSync(join(dir, "mod", "Mine.cs"), "// the author's");
    runBin(["bake"], dir);

    expect(existsSync(join(dir, "mod", "ClientSource.g.cs"))).toBe(false);
    expect(existsSync(join(dir, "mod", "ExpectedClientHash.g.cs"))).toBe(false);
    expect(existsSync(join(dir, "mod", "Provenance.g.cs"))).toBe(true);
    expect(existsSync(join(dir, "mod", "Mine.cs"))).toBe(true);
  });
});

describe("uplink-tools bundle --watch", () => {
  const children: Array<ReturnType<typeof spawn>> = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
  });

  const client = (source: string) => {
    const dir = workdir();
    writeFileSync(
      join(dir, "uplink.json"),
      JSON.stringify({
        id: "fixture",
        name: "Fixture",
        author: "someone",
        repo: "https://example.invalid/fixture",
        minAppVersion: "0.0.0",
      }),
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "fixture-client", version: "1.2.3" }),
    );
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "index.ts"), source);
    return dir;
  };

  /** Swaps the source in with a rename: written in place it is empty for a moment, and the watcher can build that. */
  const edit = (dir: string, source: string) => {
    const next = join(dir, "index.ts.next");
    writeFileSync(next, source);
    renameSync(next, join(dir, "src", "index.ts"));
  };

  const statusPath = (dir: string) =>
    join(dir, "dist", "fixture", "watch-status.json");
  const bundlePath = (dir: string) =>
    join(dir, "dist", "fixture", "fixture.client.js");
  const stringField = (record: object, key: string): string | null => {
    const value: unknown = Reflect.get(record, key);
    return typeof value === "string" ? value : null;
  };
  const readStatus = (dir: string) => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(statusPath(dir), "utf8"));
      if (typeof parsed !== "object" || parsed === null) return undefined;
      return {
        state: stringField(parsed, "state") ?? "",
        builtAt: stringField(parsed, "builtAt"),
        integrity: stringField(parsed, "integrity"),
        error: stringField(parsed, "error"),
      };
    } catch {
      return undefined;
    }
  };
  const until = async <Reading>(
    read: () => Reading | undefined,
  ): Promise<Reading> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const value = read();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error("timed out waiting");
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  const watch = (dir: string) => {
    const child = spawn(
      process.execPath,
      [BIN, "bundle", "--watch", "--client", dir],
      {
        stdio: "pipe",
      },
    );
    children.push(child);
    return child;
  };

  it("rebuilds on an edit, and says failed with the old bundle intact when the source breaks", async () => {
    const dir = client("export const marker = 'one';\n");
    const child = watch(dir);

    const first = await until(() => {
      const status = readStatus(dir);
      return status?.state === "built" ? status : undefined;
    });
    expect(first.integrity).toMatch(/^sha256-[0-9a-f]{64}$/);
    const firstBytes = readFileSync(bundlePath(dir), "utf8");
    expect(firstBytes).toContain("one");

    edit(dir, "export const marker = 'two';\n");
    const second = await until(() => {
      const status = readStatus(dir);
      return status?.state === "built" && status.integrity !== first.integrity
        ? status
        : undefined;
    });
    const secondBytes = readFileSync(bundlePath(dir), "utf8");
    expect(secondBytes).toContain("two");
    expect(readFileSync(`${bundlePath(dir)}.sha256`, "utf8").trim()).toBe(
      second.integrity,
    );
    expect(
      JSON.parse(
        readFileSync(
          join(dir, "dist", "fixture", "gonogo-uplink.json"),
          "utf8",
        ),
      ).integrity,
    ).toBe(second.integrity);

    edit(dir, "export const marker = ;\n");
    const failed = await until(() => {
      const status = readStatus(dir);
      return status?.state === "failed" ? status : undefined;
    });
    expect(failed.error).toBeTruthy();
    expect(failed.error).not.toContain("\n");
    expect(readFileSync(bundlePath(dir), "utf8")).toBe(secondBytes);

    const exited = new Promise<number | null>((resolveExit) =>
      child.once("exit", (code) => resolveExit(code)),
    );
    child.kill("SIGINT");
    expect(await exited).toBe(0);
  }, 30_000);

  it("reads waiting before the first build has finished", async () => {
    const dir = client("export const marker = 'one';\n");
    mkdirSync(join(dir, "dist", "fixture"), { recursive: true });
    watch(dir);
    const status = await until(() => readStatus(dir));
    expect(["waiting", "built"]).toContain(status.state);
    expect(existsSync(statusPath(dir))).toBe(true);
  }, 30_000);
});

describe("uplink-tools bundle, a pilot declared under gonogo.pilots", () => {
  /* A stand-in for the sdk's /maths subpath, which the pilot imports as an author would. */
  const withMaths = (dir: string) => {
    const pkg = join(dir, "node_modules", "@ksp-gonogo", "sitrep-sdk");
    mkdirSync(join(pkg, "maths"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "@ksp-gonogo/sitrep-sdk",
        type: "module",
        exports: { "./maths": "./maths/index.js" },
      }),
    );
    mkdirSync(join(pkg, "dist"));
    writeFileSync(
      join(pkg, "dist", "compat-versions.js"),
      'export const EXTENSION_API_VERSION = "1.0.0";\nexport const CONTRACT_MAJOR = 1;\nexport const CONTRACT_MINOR = 0;\n',
    );
    writeFileSync(
      join(pkg, "maths", "index.js"),
      "export const vecAdd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];\n",
    );
  };
  const declare = (dir: string, pilots: Record<string, string>) =>
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "fixture-client",
        version: "1.2.3",
        gonogo: { pilots },
      }),
    );

  it("loads in a worker that has no import map, with the sdk maths inlined", async () => {
    const dir = bundleClient("export const marker = 1;\n", {
      "pilot.ts":
        'import { vecAdd } from "@ksp-gonogo/sitrep-sdk/maths";\nexport const fly = () => vecAdd([1, 2, 3], [1, 1, 1]);\n',
    });
    withMaths(dir);
    declare(dir, { "fixture.pilot": "src/pilot.ts" });

    execFileSync(process.execPath, [BIN, "bundle"], {
      cwd: dir,
      stdio: "pipe",
    });

    const bundle = readFileSync(
      join(dir, "dist", "fixture", "fixture.client.js"),
      "utf8",
    );
    const sandbox: { __GONOGO_PILOT_SOURCES__?: Record<string, string> } = {};
    new Function("globalThis", bundle.split("\n", 1)[0])(sandbox);
    const source = sandbox.__GONOGO_PILOT_SOURCES__?.["fixture.pilot"] ?? "";
    expect(source).not.toMatch(/from\s*"@ksp-gonogo/);

    const { Worker } = await import("node:worker_threads");
    const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
    const worker = new Worker(
      `Promise.all([import(${JSON.stringify(url)}), import("node:worker_threads")]).then(([m, w]) => w.parentPort.postMessage(m.fly()));`,
      { eval: true },
    );
    const answer = await new Promise((done, fail) => {
      worker.once("message", done);
      worker.once("error", fail);
    });
    await worker.terminate();
    expect(answer).toEqual([2, 3, 4]);
  });

  it("inlines the sdk maths into the page bundle too, where esbuild would keep it external", () => {
    const dir = bundleClient(
      'import { vecAdd } from "@ksp-gonogo/sitrep-sdk/maths";\nexport const sum = vecAdd([1, 1, 1], [1, 1, 1]);\n',
    );
    withMaths(dir);
    execFileSync(process.execPath, [BIN, "bundle"], {
      cwd: dir,
      stdio: "pipe",
    });
    expect(
      readFileSync(join(dir, "dist", "fixture", "fixture.client.js"), "utf8"),
    ).not.toMatch(/from\s*"@ksp-gonogo/);
  });

  it("names a declared pilot whose file does not exist", () => {
    const dir = bundleClient("export const marker = 1;\n");
    declare(dir, { "fixture.pilot": "src/missing.ts" });
    const { code, out } = runBin(["bundle", "--client", dir], dir);
    expect(code).toBe(1);
    expect(out).toContain("fixture.pilot");
  });

  it("leaves no pilot table in a bundle that declares none", () => {
    const dir = bundleClient("export const marker = 1;\n");
    execFileSync(process.execPath, [BIN, "bundle"], {
      cwd: dir,
      stdio: "pipe",
    });
    expect(
      readFileSync(join(dir, "dist", "fixture", "fixture.client.js"), "utf8"),
    ).not.toContain("__GONOGO_PILOT_SOURCES__");
  });
});
