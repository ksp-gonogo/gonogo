import { describe, expect, it } from "vitest";
import { RECORDED_ROUTES, recordedHttp } from "./recorded";
import { buildReport, reportExit, reportJson, reportTable } from "./report";
import { uplinkOn } from "./uplink-on";

const ex1 = (
  builtAgainst: string,
  channels: unknown = [
    { ckan: "Example-1" },
    { github: "example-org/example-mod" },
  ],
) => ({
  id: "ex1",
  mod: {
    name: "Example-1",
    tier: "ckan",
    ckan: "Example-1",
    builtAgainst,
    channels,
  },
});

const CKAN_RAW = "https://raw.githubusercontent.com/KSP-CKAN/CKAN-meta/master";

/** Example-1 with a testing release, 22.1, above its newest stable one. */
const withTesting = {
  ...RECORDED_ROUTES,
  "https://api.github.com/repos/KSP-CKAN/CKAN-meta/contents/Example-1": [
    { name: "Example-1-v4.8.1.0.ckan" },
    { name: "Example-1-v22.1.ckan" },
  ],
  [`${CKAN_RAW}/Example-1/Example-1-v22.1.ckan`]: {
    identifier: "Example-1",
    version: "v22.1",
    release_status: "testing",
  },
};

describe("buildReport", () => {
  it("reads CKAN's stable and testing releases separately", async () => {
    const uplinkDir = uplinkOn(ex1("4.8.1.0"));
    const stable = await buildReport({
      uplinkDir,
      http: recordedHttp(withTesting),
    });
    expect(stable.dependencies[0]).toMatchObject({
      newest: "4.8.1.0",
      state: "current",
    });

    const testing = await buildReport({
      uplinkDir,
      http: recordedHttp(withTesting),
      ckanTesting: true,
    });
    expect(testing.dependencies[0]).toMatchObject({
      newest: "22.1",
      channel: "ckan Example-1",
      state: "behind",
    });
    expect(testing.dependencies[0].channels.map((c) => c.channel)).toEqual([
      "ckan Example-1",
    ]);
    expect(reportExit(testing)).toBe(10);
  });

  it("is current on the testing channel when CKAN lists no testing release", async () => {
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.8.1.0")),
      http: recordedHttp({
        ...withTesting,
        "https://api.github.com/repos/KSP-CKAN/CKAN-meta/contents/Example-1": [
          { name: "Example-1-v4.8.1.0.ckan" },
        ],
      }),
      ckanTesting: true,
    });
    expect(report.dependencies[0]).toMatchObject({ state: "current" });
    expect(report.dependencies[0].channels[0].skipped).toBe(
      "none of its newest entries is a testing release",
    );
    expect(reportExit(report)).toBe(0);
  });

  describe("a mod whose newest CKAN entries are testing releases", () => {
    const API =
      "https://api.github.com/repos/KSP-CKAN/CKAN-meta/contents/Far-1";
    const ckanOnly = [{ ckan: "Far-1" }];
    const names = (versions: string[]) =>
      versions.map((v) => ({ name: `Far-1-${v}.ckan` }));
    const entry = (version: string, status?: string) => ({
      identifier: "Far-1",
      version,
      ...(status ? { release_status: status } : {}),
    });
    const testingBuilds = Array.from(
      { length: 10 },
      (_, i) => `0.17.0.${i + 1}`,
    );
    const routesFor = (stable: string[]) => ({
      [API]: names([...stable, ...testingBuilds]),
      ...Object.fromEntries(
        testingBuilds.map((v) => [
          `${CKAN_RAW}/Far-1/Far-1-${v}.ckan`,
          entry(v, "testing"),
        ]),
      ),
      ...Object.fromEntries(
        stable.map((v) => [`${CKAN_RAW}/Far-1/Far-1-${v}.ckan`, entry(v)]),
      ),
    });
    const far = (builtAgainst: string) => ({
      id: "far",
      mod: {
        name: "Far-1",
        tier: "ckan",
        ckan: "Far-1",
        builtAgainst,
        channels: ckanOnly,
      },
    });

    it("finds the stable release below more testing builds than it reads for testing", async () => {
      const report = await buildReport({
        uplinkDir: uplinkOn(far("0.17.0.0")),
        http: recordedHttp(routesFor(["0.17.0.0"])),
      });
      expect(report.dependencies[0]).toMatchObject({
        newest: "0.17.0.0",
        state: "current",
      });
      expect(reportExit(report)).toBe(0);
    });

    it("reports a stable release newer than the pin even with testing builds above it", async () => {
      const report = await buildReport({
        uplinkDir: uplinkOn(far("0.16.0.0")),
        http: recordedHttp(routesFor(["0.17.0.0"])),
      });
      expect(report.dependencies[0]).toMatchObject({
        newest: "0.17.0.0",
        state: "behind",
      });
      expect(reportExit(report)).toBe(10);
    });

    it("never offers a testing release as the newest stable one", async () => {
      const report = await buildReport({
        uplinkDir: uplinkOn(far("0.17.0.0")),
        http: recordedHttp(routesFor(["0.17.0.0"])),
      });
      expect(reportJson(report)).not.toContain("0.17.0.10");
    });

    it("skips the channel, and does not fail, when every entry is testing", async () => {
      const report = await buildReport({
        uplinkDir: uplinkOn(far("0.17.0.0")),
        http: recordedHttp(routesFor([])),
      });
      expect(report.dependencies[0].channels[0].skipped).toBe(
        "none of its entries is a stable release",
      );
      expect(reportExit(report)).toBe(0);
    });

    it("still fails when an entry cannot be read", async () => {
      const routes = routesFor(["0.17.0.0"]);
      delete (routes as Record<string, unknown>)[
        `${CKAN_RAW}/Far-1/Far-1-0.17.0.5.ckan`
      ];
      const report = await buildReport({
        uplinkDir: uplinkOn(far("0.17.0.0")),
        http: recordedHttp(routes),
      });
      expect(report.dependencies[0].channels[0].error).toMatch(/answered 404/);
      expect(reportExit(report)).toBe(2);
    });

    it("still fails when CKAN lists nothing for the mod", async () => {
      const report = await buildReport({
        uplinkDir: uplinkOn(far("0.17.0.0")),
        http: recordedHttp({ [API]: [] }),
      });
      expect(report.dependencies[0].channels[0].error).toMatch(
        /holds no entry/,
      );
      expect(reportExit(report)).toBe(2);
    });
  });

  it("reads a pin behind two channels that agree", async () => {
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.7.0.0")),
      http: recordedHttp(),
    });
    expect(report.dependencies).toHaveLength(1);
    expect(report.dependencies[0]).toMatchObject({
      name: "Example-1",
      pinned: "4.7.0.0",
      newest: "4.8.1.0",
      channel: "ckan Example-1",
      binds: "reflection",
      state: "behind",
    });
    expect(report.dependencies[0].channels.map((c) => c.channel)).toEqual([
      "ckan Example-1",
      "github example-org/example-mod",
    ]);
    expect(reportExit(report)).toBe(10);
  });

  it("is current when the pin is the newest, whatever the trailing zeros", async () => {
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.8.1")),
      http: recordedHttp(),
    });
    expect(report.dependencies[0].state).toBe("current");
    expect(reportExit(report)).toBe(0);
  });

  it("is ahead when the pin is newer than every channel", async () => {
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.9.0.0")),
      http: recordedHttp(),
    });
    expect(report.dependencies[0].state).toBe("ahead");
  });

  it("reads a pinned prerelease as behind its own release", async () => {
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.8.1.0-rc.2")),
      http: recordedHttp(),
    });
    expect(report.dependencies[0].state).toBe("behind");
  });

  it("orders a tag channel by its number", async () => {
    const dir = uplinkOn({
      id: "tagmod",
      mod: {
        name: "TagMod",
        tier: "manual",
        builtAgainst: "2026081218-Levi-Civita",
        channels: [
          {
            githubTags: "tag-org/TagMod",
            pattern: "^(?<order>\\d{10})-",
          },
        ],
      },
    });
    const report = await buildReport({ uplinkDir: dir, http: recordedHttp() });
    expect(report.dependencies[0]).toMatchObject({
      state: "behind",
      newest: "2026101016-Lichnerowicz",
    });
  });

  it("says unwatched, never current, for a mod with no channels", async () => {
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.7.0.0", [])),
      http: recordedHttp({}),
    });
    expect(report.dependencies[0].state).toBe("unwatched");
    expect(reportExit(report)).toBe(0);
  });

  it("exits 2 when a channel cannot be read, even if another channel answered", async () => {
    const half = recordedHttp({
      "https://api.github.com/repos/example-org/example-mod/releases/latest": {
        tag_name: "v4.8.1.0",
        prerelease: false,
      },
    });
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.7.0.0")),
      http: half,
    });
    expect(report.dependencies[0].state).toBe("behind");
    expect(reportExit(report)).toBe(2);
    expect(reportTable(report)).toContain("ckan Example-1");
  });

  it("reports the packages that move with the mod through the mod's own row", async () => {
    const dir = uplinkOn(
      {
        id: "camera",
        mod: {
          name: "Camera",
          builtAgainst: "1.11.0-rc.10",
          channels: [{ github: "example-org/example-mod" }],
          packages: ["@ksp-gonogo/sitrep-sdk"],
        },
      },
      { dependencies: { "@ksp-gonogo/sitrep-sdk": "1.11.0-rc.10" } },
    );
    const report = await buildReport({ uplinkDir: dir, http: recordedHttp() });
    const mod = report.dependencies.find((d) => d.kind === "mod");
    expect(mod?.packages).toEqual(["@ksp-gonogo/sitrep-sdk"]);
    expect(mod?.channels.map((c) => c.channel)).toContain(
      "npm @ksp-gonogo/sitrep-sdk latest",
    );
  });

  it("reports gonogo's own packages and never counts them as behind", async () => {
    const dir = uplinkOn(ex1("4.8.1.0"), {
      dependencies: { "@ksp-gonogo/ui-kit": "file:../../vendor/ui-kit.tgz" },
      devDependencies: { "@ksp-gonogo/sitrep-sdk": "0.0.1" },
    });
    const report = await buildReport({
      uplinkDir: dir,
      http: recordedHttp(),
      gonogo: "rc",
    });
    const sdk = report.dependencies.find(
      (d) => d.name === "@ksp-gonogo/sitrep-sdk",
    );
    expect(sdk).toMatchObject({
      state: "behind",
      reportOnly: true,
      newest: "1.0.0-rc.45",
    });
    const kit = report.dependencies.find(
      (d) => d.name === "@ksp-gonogo/ui-kit",
    );
    expect(kit?.state).toBe("vendored");
  });

  it("refuses a malformed channel list with the sentence for it", async () => {
    await expect(
      buildReport({
        uplinkDir: uplinkOn(ex1("4.7.0.0", [{ nope: 1 }])),
        http: recordedHttp(),
      }),
    ).rejects.toThrow("mod.channels[0]");
  });
});

describe("reportJson", () => {
  it("names the schema and omits the internal answer", async () => {
    const report = await buildReport({
      uplinkDir: uplinkOn(ex1("4.7.0.0")),
      http: recordedHttp(),
    });
    const parsed = JSON.parse(reportJson(report));
    expect(parsed.schema).toBe("uplink-deps/1");
    expect(parsed.uplink).toBe("ex1");
    expect(parsed.dependencies[0].answer).toBeUndefined();
    expect(parsed.dependencies[0].url).toContain("CKAN-meta");
  });
});
