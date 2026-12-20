import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BumpError, bumpDependencies, type Runner } from "./bump";
import { RECORDED_ROUTES, recordedHttp } from "./recorded";
import { uplinkOn } from "./uplink-on";

const base = (dir: string) => ({
  uplinkDir: dir,
  names: [] as string[],
  skip: [] as never[],
  logDir: join(dir, "logs"),
  self: ["uplink-tools"],
});

const passing: Runner = () => ({ status: 0, output: "ok" });

const ex1 = {
  id: "ex1",
  mod: {
    name: "Example-1",
    tier: "ckan",
    ckan: "Example-1",
    builtAgainst: "4.7.0.0",
    channels: [{ ckan: "Example-1" }, { github: "example-org/example-mod" }],
  },
};

describe("bumpDependencies", () => {
  it("does nothing, and says green, when nothing is behind", async () => {
    const dir = uplinkOn({
      ...ex1,
      mod: { ...ex1.mod, builtAgainst: "4.8.1.0" },
    });
    const { result, exit } = await bumpDependencies({
      ...base(dir),
      http: recordedHttp(),
      run: passing,
    });
    expect(exit).toBe(0);
    expect(result.bumps).toEqual([]);
  });

  it("moves the pin and writes CKAN's spelling, and calls a reflection-bound mod unverified", async () => {
    const dir = uplinkOn(ex1, {});
    const commands: string[] = [];
    const run: Runner = (command, args) => {
      commands.push([command, ...args].join(" "));
      return { status: 0, output: "ok" };
    };
    const { result, exit } = await bumpDependencies({
      ...base(dir),
      http: recordedHttp(),
      run,
    });
    const uplink = JSON.parse(readFileSync(join(dir, "uplink.json"), "utf8"));
    expect(uplink.mod.builtAgainst).toBe("4.8.1.0");
    expect(uplink.mod.ckanVersion).toBe("v4.8.1.0");
    expect(result.bumps).toEqual([
      expect.objectContaining({
        name: "Example-1",
        from: "4.7.0.0",
        to: "4.8.1.0",
        ckanMinVersion: "v4.8.1.0",
      }),
    ]);
    expect(result.changed).toEqual(["uplink.json"]);
    expect(result.exercised["Example-1"]).toBe("nothing ran against 4.8.1.0");
    expect(result.verdict).toBe("unverified");
    expect(exit).toBe(3);
    expect(commands[0]).toBe("uplink-tools page");
    expect(commands).toContain("uplink-tools check");
  });

  it("keeps the minimum CKAN version the Uplink already declares when it moves the pin", async () => {
    const dir = uplinkOn(
      { ...ex1, mod: { ...ex1.mod, ckanVersion: "v4.7.0.0" } },
      {},
    );
    const { result } = await bumpDependencies({
      ...base(dir),
      http: recordedHttp(),
      run: passing,
    });
    const uplink = JSON.parse(readFileSync(join(dir, "uplink.json"), "utf8"));
    expect(uplink.mod.builtAgainst).toBe("4.8.1.0");
    expect(uplink.mod.ckanVersion).toBe("v4.7.0.0");
    expect(result.bumps[0]).toMatchObject({ ckanMinVersion: "v4.7.0.0" });
  });

  it("is red when a check fails, with the excerpt and a log", async () => {
    const dir = uplinkOn(ex1);
    const run: Runner = (_command, args) =>
      args[0] === "check"
        ? { status: 1, output: "line one\nbroken thing" }
        : { status: 0, output: "ok" };
    const { result, exit } = await bumpDependencies({
      ...base(dir),
      http: recordedHttp(),
      run,
    });
    const failed = result.checks.find((c) => c.name === "check");
    expect(failed).toMatchObject({
      status: "fail",
      excerpt: "line one\nbroken thing",
    });
    expect(existsSync(failed?.log ?? "")).toBe(true);
    expect(result.verdict).toBe("red");
    expect(exit).toBe(1);
  });

  it("writes no page for an Uplink with no client package", async () => {
    const dir = uplinkOn(ex1);
    const commands: string[] = [];
    const run: Runner = (command, args) => {
      commands.push([command, ...args].join(" "));
      return { status: 0, output: "ok" };
    };
    const { result } = await bumpDependencies({
      ...base(dir),
      http: recordedHttp(),
      run,
    });
    expect(result.bumps).toHaveLength(1);
    expect(commands).not.toContain("uplink-tools page");
  });

  it("restores every file when the page cannot be written", async () => {
    const dir = uplinkOn(ex1, {});
    const before = readFileSync(join(dir, "uplink.json"), "utf8");
    const run: Runner = () => ({ status: 1, output: "no" });
    await expect(
      bumpDependencies({ ...base(dir), http: recordedHttp(), run }),
    ).rejects.toThrow("page failed");
    expect(readFileSync(join(dir, "uplink.json"), "utf8")).toBe(before);
  });

  it("moves the packages that travel with the mod and is green when types and tests ran", async () => {
    const dir = uplinkOn(
      {
        id: "kc",
        mod: {
          name: "Kc",
          builtAgainst: "1.0.0",
          channels: [{ github: "example-org/example-mod" }],
          packages: ["@ksp-gonogo/sitrep-sdk"],
        },
      },
      {
        scripts: { typecheck: "tsc", test: "vitest" },
        dependencies: { "@ksp-gonogo/sitrep-sdk": "1.0.0" },
      },
    );
    const { result, exit } = await bumpDependencies({
      ...base(dir),
      http: recordedHttp(),
      run: passing,
    });
    const manifest = JSON.parse(
      readFileSync(join(dir, "client", "package.json"), "utf8"),
    );
    expect(manifest.dependencies["@ksp-gonogo/sitrep-sdk"]).toBe("4.8.1.0");
    expect(result.changed).toEqual(["uplink.json", "client/package.json"]);
    expect(result.exercised.Kc).toBe("types and tests");
    expect(result.verdict).toBe("green");
    expect(exit).toBe(0);
  });

  it("refuses gonogo's own packages and a prerelease target", async () => {
    const dir = uplinkOn(ex1, {
      devDependencies: { "@ksp-gonogo/sitrep-sdk": "0.0.1" },
    });
    await expect(
      bumpDependencies({
        ...base(dir),
        names: ["@ksp-gonogo/sitrep-sdk"],
        http: recordedHttp(),
        run: passing,
      }),
    ).rejects.toThrow(BumpError);
    await expect(
      bumpDependencies({
        ...base(dir),
        names: ["Example-1"],
        to: "4.9.0-rc.1",
        http: recordedHttp(),
        run: passing,
      }),
    ).rejects.toThrow("prerelease");
  });

  it("downloads the release archive for a compile-bound mod and builds against a copy of GameData", async () => {
    const dir = uplinkOn({
      ...ex1,
      mod: { ...ex1.mod, assembly: "Example-1/Plugins/Example-1.dll" },
    });
    mkdirSync(join(dir, "mod"));
    writeFileSync(
      join(dir, "mod", "Ex1.csproj"),
      "<Project><HintPath>$(KspGameData)/Example-1/Plugins/Example-1.dll</HintPath></Project>",
    );
    const gamedata = join(dir, "GameData");
    mkdirSync(gamedata);
    writeFileSync(join(gamedata, "keep.txt"), "x");
    const http = recordedHttp(undefined, {
      "https://github.com/example-org/example-mod/releases/download/v4.8.1.0/Example-1-v4.8.1.0.zip":
        new Uint8Array([1]),
    });
    const commands: string[] = [];
    const run: Runner = (command, args) => {
      commands.push([command, ...args].join(" "));
      return { status: 0, output: "ok" };
    };
    const { result } = await bumpDependencies({
      ...base(dir),
      gamedata,
      http,
      run,
    });
    expect(result.reference["Example-1"]).toContain(
      "downloaded https://github.com/example-org/example-mod",
    );
    expect(commands.some((c) => c.startsWith("unzip"))).toBe(true);
    expect(commands.find((c) => c.startsWith("dotnet build"))).toContain(
      "-p:KspGameData=",
    );
    expect(result.exercised["Example-1"]).toBe("compiled");
    expect(existsSync(join(gamedata, "keep.txt"))).toBe(true);
  });

  it("hands the downloaded release of a reflection-bound mod to --reference-out", async () => {
    const dir = uplinkOn(ex1);
    const out = join(dir, "reference");
    const http = recordedHttp(undefined, {
      "https://github.com/example-org/example-mod/releases/download/v4.8.1.0/Example-1-v4.8.1.0.zip":
        new Uint8Array([1]),
    });
    const run: Runner = (command, args) => {
      if (command === "unzip") {
        const into = args[args.indexOf("-d") + 1];
        mkdirSync(join(into, "GameData", "Example-1", "Plugins"), {
          recursive: true,
        });
        writeFileSync(
          join(into, "GameData", "Example-1", "Plugins", "Example-1.dll"),
          "dll",
        );
      }
      return { status: 0, output: "ok" };
    };
    const { result } = await bumpDependencies({
      ...base(dir),
      referenceOut: out,
      http,
      run,
    });
    expect(
      readFileSync(join(out, "Example-1", "Plugins", "Example-1.dll"), "utf8"),
    ).toBe("dll");
    expect(result.reference["Example-1"]).toContain("downloaded");
  });

  describe("putting the release in front of the tests", () => {
    const zip =
      "https://github.com/example-org/example-mod/releases/download/v4.8.1.0/Example-1-v4.8.1.0.zip";

    /** An Uplink reached by reflection whose tests carry the given source. */
    const reflectionUplink = (testSource?: string) => {
      const dir = uplinkOn(ex1);
      mkdirSync(join(dir, "mod-tests"));
      writeFileSync(
        join(dir, "mod-tests", "Ex1.Tests.csproj"),
        "<Project></Project>",
      );
      if (testSource) {
        writeFileSync(join(dir, "mod-tests", "Compat.cs"), testSource);
      }
      return dir;
    };

    /** Unzips the release as a GameData folder holding the mod's assembly, and records what each command ran with. */
    const recording = (
      status: (command: string, args: readonly string[]) => number = () => 0,
    ) => {
      const ran: {
        command: string;
        args: readonly string[];
        env?: NodeJS.ProcessEnv;
      }[] = [];
      const run: Runner = (command, args, { env }) => {
        ran.push({ command, args, env });
        if (command === "unzip") {
          const into = args[args.indexOf("-d") + 1];
          mkdirSync(join(into, "GameData", "Example-1", "Plugins"), {
            recursive: true,
          });
          writeFileSync(
            join(into, "GameData", "Example-1", "Plugins", "Example-1.dll"),
            "4.8.1.0",
          );
        }
        return { status: status(command, args), output: "ok" };
      };
      return { ran, run };
    };

    it("lays a reflection-bound mod's release over GameData and tells mod-tests it must be there", async () => {
      const dir = reflectionUplink(
        'var required = Environment.GetEnvironmentVariable("GONOGO_COMPAT_REQUIRED");',
      );
      const gamedata = join(dir, "GameData");
      mkdirSync(gamedata);
      writeFileSync(join(gamedata, "keep.txt"), "x");
      const { ran, run } = recording();
      let seen: string | undefined;
      const watching: Runner = (command, args, options) => {
        const answer = run(command, args, options);
        if (command === "dotnet" && args[0] === "test") {
          const at = options.env?.KspGameData ?? "";
          seen = readFileSync(
            join(at, "Example-1", "Plugins", "Example-1.dll"),
            "utf8",
          );
          expect(existsSync(join(at, "keep.txt"))).toBe(true);
        }
        return answer;
      };
      const { result, exit } = await bumpDependencies({
        ...base(dir),
        gamedata,
        http: recordedHttp(undefined, { [zip]: new Uint8Array([1]) }),
        run: watching,
      });
      const tests = ran.find(
        (r) => r.command === "dotnet" && r.args[0] === "test",
      );
      expect(seen).toBe("4.8.1.0");
      expect(tests?.env).toMatchObject({
        GONOGO_COMPAT_REQUIRED: "1",
        GONOGO_RELEASE_UNDER_TEST: "4.8.1.0",
      });
      expect(tests?.args).toContain(
        `-p:KspGameData=${tests?.env?.KspGameData}`,
      );
      expect(result.exercised["Example-1"]).toBe("compatibility tests");
      expect(result.verdict).toBe("green");
      expect(exit).toBe(0);
      expect(existsSync(join(gamedata, "Example-1"))).toBe(false);
    });

    it("lays the release over an empty GameData when none is given", async () => {
      const dir = reflectionUplink("GONOGO_COMPAT_REQUIRED");
      const { ran, run } = recording();
      const { result } = await bumpDependencies({
        ...base(dir),
        http: recordedHttp(undefined, { [zip]: new Uint8Array([1]) }),
        run,
      });
      const tests = ran.find(
        (r) => r.command === "dotnet" && r.args[0] === "test",
      );
      expect(tests?.env?.GONOGO_COMPAT_REQUIRED).toBe("1");
      expect(result.verdict).toBe("green");
    });

    it("is red, not unverified, when a compatibility test's release cannot be downloaded", async () => {
      const dir = reflectionUplink("GONOGO_COMPAT_REQUIRED");
      const { ran, run } = recording();
      const { result, exit } = await bumpDependencies({
        ...base(dir),
        http: recordedHttp(),
        run,
      });
      const tests = ran.find(
        (r) => r.command === "dotnet" && r.args[0] === "test",
      );
      expect(tests?.env?.GONOGO_COMPAT_REQUIRED).toBeUndefined();
      expect(result.checks.find((c) => c.name === "reference")).toMatchObject({
        status: "fail",
        excerpt: expect.stringContaining(
          "Example-1 4.8.1.0 could not be put in front of this Uplink's compatibility tests",
        ),
      });
      expect(result.verdict).toBe("red");
      expect(exit).toBe(1);
    });

    it("is red when the compatibility test fails against the release", async () => {
      const dir = reflectionUplink("GONOGO_COMPAT_REQUIRED");
      const { run } = recording((command, args) =>
        command === "dotnet" && args[0] === "test" ? 1 : 0,
      );
      const { result } = await bumpDependencies({
        ...base(dir),
        http: recordedHttp(undefined, { [zip]: new Uint8Array([1]) }),
        run,
      });
      expect(result.checks.find((c) => c.name === "mod-tests")?.status).toBe(
        "fail",
      );
      expect(result.verdict).toBe("red");
    });

    it("stays unverified for a reflection-bound mod whose tests open no release", async () => {
      const dir = reflectionUplink();
      const { run } = recording();
      const { result } = await bumpDependencies({
        ...base(dir),
        http: recordedHttp(undefined, { [zip]: new Uint8Array([1]) }),
        run,
      });
      expect(result.exercised["Example-1"]).toBe("nothing ran against 4.8.1.0");
      expect(result.verdict).toBe("unverified");
    });

    it("counts a version guard checked by name as having run against the release", async () => {
      const dir = reflectionUplink(
        'Environment.GetEnvironmentVariable("GONOGO_RELEASE_UNDER_TEST")',
      );
      const { run } = recording();
      const { result } = await bumpDependencies({
        ...base(dir),
        http: recordedHttp(),
        run,
      });
      expect(result.checks.some((c) => c.name === "reference")).toBe(false);
      expect(result.exercised["Example-1"]).toBe("version guard");
      expect(result.verdict).toBe("green");
    });
  });

  it("moves to CKAN's testing release with --ckan-testing, a prerelease included", async () => {
    const CKAN_RAW =
      "https://raw.githubusercontent.com/KSP-CKAN/CKAN-meta/master";
    const routes = {
      ...RECORDED_ROUTES,
      "https://api.github.com/repos/KSP-CKAN/CKAN-meta/contents/Example-1": [
        { name: "Example-1-v4.8.1.0.ckan" },
        { name: "Example-1-v5.0.0.0-beta1.ckan" },
      ],
      [`${CKAN_RAW}/Example-1/Example-1-v5.0.0.0-beta1.ckan`]: {
        identifier: "Example-1",
        version: "v5.0.0.0-beta1",
        release_status: "testing",
      },
    };
    const dir = uplinkOn(ex1);
    const { result } = await bumpDependencies({
      ...base(dir),
      ckanTesting: true,
      http: recordedHttp(routes),
      run: passing,
    });
    expect(result.bumps).toEqual([
      expect.objectContaining({ from: "4.7.0.0", to: "5.0.0.0-beta1" }),
    ]);
  });
});
