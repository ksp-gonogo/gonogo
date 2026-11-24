import type { GonogoUplinkManifest } from "@ksp-gonogo/core";
import { registerReckoner } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsentInfo } from "./consent";
import type { HostCompat } from "./hostCompat";
import {
  descriptorFromClientSource,
  isThisComputer,
  loadEnabledUplinks,
  loadFromLiveRoster,
  manifestUrlFor,
  type RosterEntry,
  WAITING_FOR_UPLINK_REASON,
} from "./loader";
import { __resetUplinkOutcomes, getUplinkOutcomes } from "./loaderState";
import type { RegistryIndex } from "./registry";

/*
 * The bundle argument, for the assertions below that are about WHICH URL was
 * imported rather than about the buffer.
 *
 * `expect.anything()` and not `expect.any(ArrayBuffer)`, which looks stricter and
 * does not work: under jsdom the test realm's `ArrayBuffer` is a different
 * constructor from the one `TextEncoder().encode().buffer` returns, so the
 * instanceof check fails on a value the diff prints as `ArrayBuffer []`.
 *
 * Nothing is lost by relaxing it here. That the executed buffer is the VERIFIED
 * one is a single property with a single owner, asserted by identity in
 * "executes the same buffer it verified".
 */
const IMPORTED_BYTES = expect.anything();

const BUNDLE_BYTES = new TextEncoder().encode(
  "export const marker = 'scansat client bytes';",
).buffer as ArrayBuffer;

async function sha256Of(bytes: ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256-${hex}`;
}

const HOST: HostCompat = {
  apiVersion: "1.2.0",
  contractMajor: 3,
  contractMinor: 5,
};

function indexWith(
  integrity: string,
  overrides: Partial<RegistryIndex["uplinks"][0]["versions"][0]> = {},
): RegistryIndex {
  return {
    uplinks: [
      {
        id: "scansat",
        name: "SCANsat",
        author: "jonpepler",
        repo: "ksp-gonogo/GonogoScansatUplink",
        versions: [
          {
            version: "1.0.0",
            minAppVersion: "1.0.0",
            apiVersion: "1.2.5", // same major.minor as host 1.2.0, patch differs → passes (checkUplinkCompat gates major exactly + client minor <= host minor)
            contractMajor: 3,
            contractMinor: 3, // <= host's 5 → passes
            bundleUrl: "/uplinks/scansat.client.js",
            integrity,
            expectedClientHash: null,
            ...overrides,
          },
        ],
      },
    ],
  };
}

/** Stub global fetch to serve the given index JSON from the registry URL. */
function stubRegistryFetch(index: RegistryIndex | "fail"): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("registry.local.json")) {
        if (index === "fail") {
          return { ok: false, status: 503 } as Response;
        }
        return Response.json(index);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
}

let goodHash: string;

beforeEach(async () => {
  __resetUplinkOutcomes();
  goodHash = await sha256Of(BUNDLE_BYTES);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function ctx(extra: {
  index: RegistryIndex | "fail";
  roster?: RosterEntry[];
  importBundle: (bytes: ArrayBuffer, url: string) => Promise<unknown>;
  ensureConsent?: (info: { id: string }) => Promise<boolean>;
  fetchBytes?: (url: string, expectedHash?: string) => Promise<ArrayBuffer>;
}) {
  stubRegistryFetch(extra.index);
  return {
    registrySource: { url: "/uplinks/registry.local.json" },
    // With a roster, the roster drives and no override is wanted. With no
    // roster the loader attempts nothing on its own, so a test that wants a
    // load has to name what it is attempting: that is what the override is.
    override: extra.roster ? undefined : ["scansat"],
    hostCompat: HOST,
    appVersion: "1.0.0",
    roster: extra.roster,
    fetchBytes: extra.fetchBytes ?? (async () => BUNDLE_BYTES),
    importBundle: extra.importBundle,
    // Default to granted so the pre-consent tests exercise the load path; the dedicated consent tests below drive this explicitly.
    ensureConsent: extra.ensureConsent ?? (async () => true),
  };
}

describe("loadEnabledUplinks", () => {
  /*
   * The bytes that are HASHED must be the bytes that are EXECUTED.
   *
   * Fetching bytes, hashing them, and then `import(url)`-ing the URL again
   * would throw away the verified download and run a second, unverified one.
   * Over a same-origin fixture that reads as a caching detail. Over the
   * remote release URL an Uplink declares, a host could serve verified bytes
   * to the first request and anything at all to the second while every arm of
   * the three-way integrity check reports green.
   *
   * This holds the property by IDENTITY rather than by counting fetches: the
   * buffer handed to `importBundle` has to be the very one `fetchBytes` returned.
   * A reintroduced second download cannot satisfy that no matter how it is
   * spelled, which a call-count assertion would not catch (a cached refetch is
   * still one network request and still a different buffer).
   */
  it("executes the same buffer it verified, not a second download", async () => {
    const fetched = BUNDLE_BYTES;
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));

    const outcomes = await loadEnabledUplinks(
      ctx({
        index: indexWith(goodHash),
        importBundle,
        fetchBytes: async () => fetched,
      }),
    );

    expect(outcomes[0].status).toBe("loaded");
    // `toBe`, not `toEqual`: an equal-but-distinct buffer is exactly the bug.
    expect(importBundle.mock.calls[0][0]).toBe(fetched);
  });

  it("loads a verified, compatible Uplink and imports its bundle", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), importBundle }),
    );
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledWith(
      IMPORTED_BYTES,
      "/uplinks/scansat.client.js",
    );
    expect(getUplinkOutcomes()[0].status).toBe("loaded");
  });

  it("quarantines an Uplink whose client registers a model on a value it never marked, and says why", async () => {
    /*
     * The refusal is thrown while the bundle's module loads, which is where every
     * registration runs: it has to cost that one Uplink, never the dashboard.
     */
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => {
      registerReckoner("vessel.resources", "scansat", {
        deps: [],
        reckon: () => ({ declined: { reason: "model-inapplicable" } }),
      });
    });
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), importBundle }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(
      /load failed: .*vessel\.resources.*"scansat".*SitrepReckonableOn/s,
    );
  });

  it("calls fetchBytes with (bundleUrl, expectedHash): the D6 seam a peer-backed fetchBytes needs", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const fetchBytes = vi.fn<
      (url: string, expectedHash?: string) => Promise<ArrayBuffer>
    >(async () => BUNDLE_BYTES);
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), importBundle, fetchBytes }),
    );
    expect(outcomes[0].status).toBe("loaded");
    expect(fetchBytes).toHaveBeenCalledWith(
      "/uplinks/scansat.client.js",
      goodHash,
      expect.any(Function),
    );
  });

  it("quarantines on a bundle-hash mismatch and never imports", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith("sha256-deadbeef"), importBundle }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/hash .* != index/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("refuses an apiVersion major mismatch BEFORE fetching bytes", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const fetchBytes = vi.fn<(url: string) => Promise<ArrayBuffer>>(
      async () => BUNDLE_BYTES,
    );
    stubRegistryFetch(indexWith(goodHash, { apiVersion: "2.0.0" }));
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      override: ["scansat"],
      hostCompat: HOST,
      appVersion: "1.0.0",
      ensureConsent: async () => true,
      fetchBytes,
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/extension API mismatch/);
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("refuses an Uplink whose manifest declares no display name, before fetching bytes", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const fetchBytes = vi.fn<(url: string) => Promise<ArrayBuffer>>(
      async () => BUNDLE_BYTES,
    );
    const index = indexWith(goodHash);
    index.uplinks[0].name = " ";
    stubRegistryFetch(index);
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      override: ["scansat"],
      hostCompat: HOST,
      appVersion: "1.0.0",
      ensureConsent: async () => true,
      fetchBytes,
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/declares no display name/);
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("refuses a contractMajor mismatch", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash, { contractMajor: 2 }), importBundle }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/contractMajor mismatch/);
  });

  it("refuses a contractMinor that's newer than the host's", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash, { contractMinor: 6 }), importBundle }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/contractMinor too new/);
  });

  it("refuses when the live mod reports the Uplink unavailable", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: false,
        reason: "SCANsat not installed",
      },
    ];
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/unavailable/);
  });

  it("refuses when the roster says available but the Uplink's own health is unavailable", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        health: { state: "unavailable", detail: "SCANsat is not installed" },
      },
    ];
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    expect(importBundle).not.toHaveBeenCalled();
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/SCANsat is not installed/);
  });

  it("loads the client once a later roster reports the Uplink healthy, where the first roster refused it", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const rosterWith = (health: RosterEntry["health"]): RosterEntry[] => [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        health,
      },
    ];
    const loading = rosterWith({
      state: "unavailable",
      detail: "expansions still loading",
    });
    await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster: loading, importBundle }),
    );
    expect(getUplinkOutcomes()[0].status).toBe("quarantined");

    expect(
      await loadFromLiveRoster(
        ctx({ index: indexWith(goodHash), roster: loading, importBundle }),
      ),
    ).toEqual([]);
    expect(importBundle).not.toHaveBeenCalled();

    const outcomes = await loadFromLiveRoster(
      ctx({
        index: indexWith(goodHash),
        roster: rosterWith({ state: "healthy", detail: null }),
        importBundle,
      }),
    );
    expect(outcomes[0].status).toBe("loaded");
    expect(getUplinkOutcomes()[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledTimes(1);
  });

  it("holds back the client of an Uplink that is starting, without quarantining it", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        health: {
          state: "starting",
          detail: "SCANsat hasn't finished loading.",
        },
      },
    ];
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    expect(importBundle).not.toHaveBeenCalled();
    expect(outcomes[0].status).toBe("waiting");
    expect(outcomes[0].reason).toBe(WAITING_FOR_UPLINK_REASON);
    expect(
      getUplinkOutcomes().filter((o) => o.status === "quarantined"),
    ).toEqual([]);
  });

  it("loads a waiting client once the Uplink stops starting, and refuses it if the Uplink turns out unavailable", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const rosterWith = (health: RosterEntry["health"]): RosterEntry[] => [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        health,
      },
    ];
    const starting = rosterWith({
      state: "starting",
      detail: "SCANsat hasn't finished loading.",
    });
    await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster: starting, importBundle }),
    );
    expect(
      await loadFromLiveRoster(
        ctx({ index: indexWith(goodHash), roster: starting, importBundle }),
      ),
    ).toEqual([]);
    expect(getUplinkOutcomes()[0].status).toBe("waiting");

    const outcomes = await loadFromLiveRoster(
      ctx({
        index: indexWith(goodHash),
        roster: rosterWith({ state: "healthy", detail: null }),
        importBundle,
      }),
    );
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledTimes(1);
  });

  it("refuses a waiting client once its Uplink reports unavailable", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const rosterWith = (health: RosterEntry["health"]): RosterEntry[] => [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        health,
      },
    ];
    await loadEnabledUplinks(
      ctx({
        index: indexWith(goodHash),
        roster: rosterWith({ state: "starting", detail: "still loading" }),
        importBundle,
      }),
    );
    const outcomes = await loadFromLiveRoster(
      ctx({
        index: indexWith(goodHash),
        roster: rosterWith({
          state: "unavailable",
          detail: "SCANsat is not installed",
        }),
        importBundle,
      }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/SCANsat is not installed/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("loads a client startup never attempted once a roster arrives, and loads it once", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const noRoster = {
      ...ctx({ index: indexWith(goodHash), importBundle }),
      override: undefined,
    };
    expect(await loadEnabledUplinks(noRoster)).toEqual([]);
    expect(getUplinkOutcomes()).toEqual([]);

    const roster: RosterEntry[] = [
      { id: "scansat", version: "1.0.0", available: true, reason: null },
    ];
    const live = ctx({ index: indexWith(goodHash), roster, importBundle });
    // Two rosters read back to back, as the stream delivers them.
    const [first, second] = await Promise.all([
      loadFromLiveRoster(live),
      loadFromLiveRoster(live),
    ]);
    expect(first[0].status).toBe("loaded");
    expect(second).toEqual([]);
    expect(importBundle).toHaveBeenCalledTimes(1);
  });

  it("attempts nothing new from a live roster when startup was told which ids to load", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const roster: RosterEntry[] = [
      { id: "scansat", version: "1.0.0", available: true, reason: null },
    ];
    expect(
      await loadFromLiveRoster({
        ...ctx({ index: indexWith(goodHash), roster, importBundle }),
        override: [],
      }),
    ).toEqual([]);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("does not revisit a refusal that was not about health", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: false,
        reason: "contract mismatch",
      },
    ];
    await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    const healthy: RosterEntry[] = [{ ...roster[0], available: true }];
    expect(
      await loadFromLiveRoster(
        ctx({ index: indexWith(goodHash), roster: healthy, importBundle }),
      ),
    ).toEqual([]);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("enforces the three-way check when the mod emits expectedClientHash", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        expectedClientHash: "sha256-mismatch",
      },
    ];
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/mod expects client/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("loads when mod, index, and bytes all agree (three-way pass)", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        expectedClientHash: goodHash,
      },
    ];
    const outcomes = await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledOnce();
  });

  it("quarantines with 'consent declined' and never fetches when consent is refused", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const fetchBytes = vi.fn<(url: string) => Promise<ArrayBuffer>>(
      async () => BUNDLE_BYTES,
    );
    const outcomes = await loadEnabledUplinks(
      ctx({
        index: indexWith(goodHash),
        importBundle,
        fetchBytes,
        ensureConsent: async () => false,
      }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/consent declined/);
    expect(outcomes[0].skippedByOperator).toBe(true);
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("loads when consent is granted", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const outcomes = await loadEnabledUplinks(
      ctx({
        index: indexWith(goodHash),
        importBundle,
        ensureConsent: async () => true,
      }),
    );
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledOnce();
  });

  it("passes id, name, and version to the consent prompt", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const ensureConsent = vi.fn(async () => true);
    await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), importBundle, ensureConsent }),
    );
    expect(ensureConsent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "scansat",
        name: "SCANsat",
        version: "1.0.0",
      }),
    );
  });

  it("tells the consent prompt whether the load is a station's", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const ensureConsent = vi.fn(async () => true);
    await loadEnabledUplinks(
      ctx({ index: indexWith(goodHash), importBundle, ensureConsent }),
    );
    await loadEnabledUplinks({
      ...ctx({ index: indexWith(goodHash), importBundle, ensureConsent }),
      bundlesFromHost: true,
    });
    expect(ensureConsent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ onStation: false }),
    );
    expect(ensureConsent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ onStation: true }),
    );
  });

  it("quarantines every enabled id when the registry is unreadable", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const outcomes = await loadEnabledUplinks(
      ctx({ index: "fail", importBundle }),
    );
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/registry unavailable/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("quarantines an enabled id absent from the index", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch({ uplinks: [] });
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      override: ["scansat"],
      hostCompat: HOST,
      appVersion: "1.0.0",
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/not found in the registry index/);
    expect(importBundle).not.toHaveBeenCalled();
  });
});

describe("loadEnabledUplinks: installed-mod-roster drives the enabled set (2026-07-24)", () => {
  it("enables an installed first-party id from the roster alone", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      { id: "scansat", version: "1.0.0", available: true, reason: null },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].id).toBe("scansat");
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledWith(
      IMPORTED_BYTES,
      "/uplinks/scansat.client.js",
    );
  });

  /*
   * Override-precedence: an explicit `?uplinkLoaderIds=` is a deliberate
   * dev/test intent and must WIN over the roster (regression for the
   * Hub-wizard e2e, whose fixture always supplies a roster: the override was
   * silently ignored before).
   */
  it("an explicit override (even empty) wins over the roster, loads nothing", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      { id: "scansat", version: "1.0.0", available: true, reason: null },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      override: [], // explicit "load nothing": must beat the roster's scansat
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes).toHaveLength(0);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("an explicit override loads its ids even when the roster omits them", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      override: ["scansat"], // explicit: must win over the roster's "nothing installed"
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [], // mod reports nothing installed
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].id).toBe("scansat");
    expect(outcomes[0].status).toBe("loaded");
  });

  it("loads nothing when the roster reports nothing installed", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [], // mod answered: nothing installed
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes).toHaveLength(0);
    expect(importBundle).not.toHaveBeenCalled();
    expect(getUplinkOutcomes()).toHaveLength(0);
  });

  it("does not attempt an installed roster id that has no first-party descriptor in the local registry (installed-no-client, a gap, not an auto-load)", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    // The local registry only ships "scansat": "widget-y" is a mod the roster reports installed with no published client at all.
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      { id: "widget-y", version: "1.0.0", available: true, reason: null },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes).toHaveLength(0);
    expect(importBundle).not.toHaveBeenCalled();
    // No outcome recorded at all (never "quarantined: not found in the
    // registry index" either): this id was never enabled in the first place,
    // distinct from an enabled-but-missing-descriptor case. An installed id
    // with neither an index descriptor nor a `clientSource` has nothing to
    // fetch, so there is nothing to report on.
    expect(getUplinkOutcomes()).toHaveLength(0);
  });

  // No shipped fallback list stands behind an absent roster, deliberately: a
  // list would have to name ids, and an id named on this path is one a
  // third-party author's Uplink could never reach. Nothing has told us what is
  // installed, so nothing is attempted and the roster, or an explicit override,
  // is what says otherwise.
  it("roster ABSENT and no override attempts nothing, no bundle fetched", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    const fetchBytes = vi.fn<(url: string) => Promise<ArrayBuffer>>(
      async () => BUNDLE_BYTES,
    );
    stubRegistryFetch(indexWith(goodHash));
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      // No `roster` key at all: the real "no mod talking yet" shape.
      ensureConsent: async () => true,
      fetchBytes,
      importBundle,
    });
    expect(outcomes).toEqual([]);
    expect(getUplinkOutcomes()).toHaveLength(0);
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(importBundle).not.toHaveBeenCalled();
  });

  // A dead registry has to be visible rather than a blank dashboard, so this arm
  // quarantines the ids it WOULD have attempted, drawn from the same two inputs
  // everything else reads: an override outright, otherwise every roster id. A
  // roster-driven boot is the case that would otherwise have gone silent.
  it("quarantines the roster's ids when the registry is unreadable", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch("fail");
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        { id: "scansat", version: "1.0.0", available: true, reason: null },
      ],
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].id).toBe("scansat");
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/registry unavailable/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("a mod-reported-unavailable installed id is still ENABLED (attempted) so checkCompat's veto can quarantine it with a reason", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: false,
        reason: "SCANsat not installed",
      },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle,
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/unavailable/);
    expect(importBundle).not.toHaveBeenCalled();
  });
});

describe("manifestUrlFor", () => {
  it("falls back to the shared name for a bundle not named <id>.client.js", () => {
    expect(manifestUrlFor("https://cdn.example/uplinks/bundle.js")).toBe(
      "https://cdn.example/uplinks/gonogo-uplink.json",
    );
  });

  it("derives the sidecar URL from the bundle's directory (full origin)", () => {
    expect(
      manifestUrlFor("https://cdn.example/uplinks/widget-y.client.js"),
    ).toBe("https://cdn.example/uplinks/widget-y.gonogo-uplink.json");
  });

  it("works for a bare path with no origin", () => {
    expect(manifestUrlFor("/uplinks/widget-y.client.js")).toBe(
      "/uplinks/widget-y.gonogo-uplink.json",
    );
  });

  it("works for a dev-server URL with a port", () => {
    expect(manifestUrlFor("http://localhost:5173/widget-y.client.js")).toBe(
      "http://localhost:5173/widget-y.gonogo-uplink.json",
    );
  });
});

describe("descriptorFromClientSource", () => {
  const manifest: GonogoUplinkManifest = {
    id: "widget-y",
    version: "2.0.0",
    minAppVersion: "1.0.0",
    apiVersion: "1.2.5",
    contractMajor: 3,
    contractMinor: 3,
    integrity: "sha256-manifest-self-declared",
  };

  function rosterEntry(overrides: Partial<RosterEntry> = {}): RosterEntry {
    return {
      id: "widget-y",
      version: "2.0.0",
      available: true,
      reason: null,
      expectedClientHash: "sha256-mod-vouched",
      clientSource: {
        url: "https://cdn.example/widget-y.client.js",
        devPath: null,
      },
      ...overrides,
    };
  }

  it("prefers clientSource.devPath over clientSource.url for bundleUrl", () => {
    const descriptor = descriptorFromClientSource(
      rosterEntry({
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: "http://localhost:5173/widget-y.client.js",
        },
      }),
      manifest,
    );
    expect(descriptor.versions[0].bundleUrl).toBe(
      "http://localhost:5173/widget-y.client.js",
    );
  });

  it("falls back to clientSource.url when devPath is null", () => {
    const descriptor = descriptorFromClientSource(rosterEntry(), manifest);
    expect(descriptor.versions[0].bundleUrl).toBe(
      "https://cdn.example/widget-y.client.js",
    );
  });

  it("uses the roster's expectedClientHash as integrity, NOT the manifest's own integrity", () => {
    const descriptor = descriptorFromClientSource(rosterEntry(), manifest);
    expect(descriptor.versions[0].integrity).toBe("sha256-mod-vouched");
    expect(descriptor.versions[0].integrity).not.toBe(manifest.integrity);
  });

  it("carries the compat fields straight from the manifest", () => {
    const descriptor = descriptorFromClientSource(rosterEntry(), manifest);
    const version = descriptor.versions[0];
    expect(version.version).toBe(manifest.version);
    expect(version.minAppVersion).toBe(manifest.minAppVersion);
    expect(version.apiVersion).toBe(manifest.apiVersion);
    expect(version.contractMajor).toBe(manifest.contractMajor);
    expect(version.contractMinor).toBe(manifest.contractMinor);
    expect(descriptor.id).toBe("widget-y");
  });

  it("prefers the roster's identity and records the mod as its source", () => {
    const descriptor = descriptorFromClientSource(
      rosterEntry({
        name: "Widget Y",
        author: "A Stranger",
        repo: "https://example.invalid/stranger/widget-y",
      }),
      { ...manifest, name: "Impostor", author: "Impostor" },
    );

    expect(descriptor.name).toBe("Widget Y");
    expect(descriptor.author).toBe("A Stranger");
    expect(descriptor.identity?.author?.source).toBe("mod");
  });

  it("takes the manifest's identity where the roster is silent, marked as the bundle's", () => {
    const descriptor = descriptorFromClientSource(rosterEntry(), {
      ...manifest,
      name: "Widget Y",
      author: "A Stranger",
      repo: "https://example.invalid/stranger/widget-y",
    });

    expect(descriptor.name).toBe("Widget Y");
    expect(descriptor.author).toBe("A Stranger");
    expect(descriptor.repo).toBe("https://example.invalid/stranger/widget-y");
    expect(descriptor.identity?.name.source).toBe("bundle");
    expect(descriptor.identity?.author?.source).toBe("bundle");
    expect(descriptor.identity?.repo?.source).toBe("bundle");
  });

  it("leaves an undeclared author empty rather than standing something in for it", () => {
    const descriptor = descriptorFromClientSource(rosterEntry(), manifest);

    expect(descriptor.name).toBe("widget-y");
    expect(descriptor.author).toBe("");
    expect(descriptor.repo).toBe("");
    expect(descriptor.identity?.author).toBeUndefined();
  });

  it("throws when clientSource is missing", () => {
    const { clientSource: _clientSource, ...withoutClientSource } =
      rosterEntry();
    expect(() =>
      descriptorFromClientSource(withoutClientSource, manifest),
    ).toThrow(/clientSource/);
  });

  it("throws when expectedClientHash is missing", () => {
    expect(() =>
      descriptorFromClientSource(
        rosterEntry({ expectedClientHash: null }),
        manifest,
      ),
    ).toThrow(/expectedClientHash/);
  });
});

describe("loadEnabledUplinks: third-party clientSource path (D5-loader follow-on, 2026-07-25)", () => {
  const THIRD_PARTY_BYTES = new TextEncoder().encode(
    "export const marker = 'widget-y client bytes';",
  ).buffer as ArrayBuffer;

  function manifestFor(
    overrides: Partial<GonogoUplinkManifest> = {},
  ): GonogoUplinkManifest {
    return {
      id: "widget-y",
      version: "2.0.0",
      minAppVersion: "1.0.0",
      apiVersion: "1.2.5", // same major.minor as HOST 1.2.0 → passes
      contractMajor: 3, // == HOST's 3 → passes
      contractMinor: 3, // <= HOST's 5 → passes
      integrity: "sha256-manifest-self-declared",
      ...overrides,
    };
  }

  /*
   * The consent dialog is the one place provenance matters: an operator is being
   * asked to execute a bundle fetched from a URL they did not choose, so it
   * should say who wrote it. Until the mod emitted these it said `by unknown`
   * for everything, because the roster carried nothing else.
   *
   * Asserted on what reaches `ensureConsent`, not on the modal, because the modal
   * has always rendered `info.author` and was never the missing half.
   */
  it("hands the consent gate the author the mod declared", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const seen: ConsentInfo[] = [];
    await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        {
          id: "widget-y",
          version: "2.0.0",
          available: true,
          reason: null,
          expectedClientHash: thirdPartyHash,
          name: "Widget Y",
          author: "A Stranger",
          repo: "https://github.com/stranger/widget-y",
          clientSource: {
            url: "https://cdn.example/widget-y.client.js",
            devPath: null,
          },
        },
      ],
      ensureConsent: async (info) => {
        seen.push(info);
        return true;
      },
      fetchManifest: async () => manifestFor({ integrity: thirdPartyHash }),
      fetchBytes: async () => THIRD_PARTY_BYTES,
      importBundle,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0].author).toBe("A Stranger");
    // The declared name, not the id. An id is not a name.
    expect(seen[0].name).toBe("Widget Y");
  });

  /*
   * The mod is silent here and the bundle is not, and an Uplink is a mod in its
   * own right: an author and a repo it declares are what an operator actually
   * wants to see, so they are shown, marked as the bundle's own claim. What was
   * shown before was the word "unknown", which is neither.
   */
  it("falls back to the bundle's own manifest when the mod declares no author", async () => {
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const seen: ConsentInfo[] = [];
    await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        {
          id: "widget-z",
          version: "1.0.0",
          available: true,
          reason: null,
          expectedClientHash: thirdPartyHash,
          clientSource: { url: "https://cdn.example/z.js", devPath: null },
        },
      ],
      ensureConsent: async (info) => {
        seen.push(info);
        return false;
      },
      fetchManifest: async () =>
        manifestFor({
          integrity: thirdPartyHash,
          name: "Widget Z",
          author: "A Stranger",
          repo: "https://example.invalid/stranger/widget-z",
        }),
      fetchBytes: async () => THIRD_PARTY_BYTES,
      importBundle: async () => ({}),
    });

    expect(seen[0].author).toBe("A Stranger");
    expect(seen[0].identity?.author?.source).toBe("bundle");
    expect(seen[0].identity?.name).toEqual({
      value: "Widget Z",
      source: "bundle",
    });
    expect(seen[0].identity?.repo?.source).toBe("bundle");
  });

  /*
   * The distinction that has to survive: the same author string reaching the
   * consent gate from the roster and from the manifest are different claims,
   * and only the provenance carries that. Without it the two are one field and
   * the dialog cannot tell an operator which it is showing.
   */
  it("marks a roster-declared identity mod-vouched and a manifest-declared one self-declared", async () => {
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const seen: ConsentInfo[] = [];
    const manifest = manifestFor({
      integrity: thirdPartyHash,
      name: "Impostor",
      author: "Impostor",
    });
    const base = {
      version: "2.0.0",
      available: true,
      reason: null,
      expectedClientHash: thirdPartyHash,
      clientSource: {
        url: "https://cdn.example/widget-y.client.js",
        devPath: null,
      },
    };

    await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        { id: "widget-y", ...base, name: "Widget Y", author: "A Stranger" },
        { id: "widget-z", ...base },
      ],
      ensureConsent: async (info) => {
        seen.push(info);
        return false;
      },
      fetchManifest: async () => manifest,
      fetchBytes: async () => THIRD_PARTY_BYTES,
      importBundle: async () => ({}),
    });

    const vouched = seen.find((info) => info.id === "widget-y");
    const selfDeclared = seen.find((info) => info.id === "widget-z");

    expect(vouched?.identity?.author).toEqual({
      value: "A Stranger",
      source: "mod",
      // The manifest names an author too, and disagrees. It loses the field and
      // keeps its claim; see the disagreement cases further down.
      disputed: { value: "Impostor", source: "bundle" },
    });
    expect(selfDeclared?.identity?.author).toEqual({
      value: "Impostor",
      source: "bundle",
    });
  });

  /*
   * A manifest cannot rename an Uplink the mod already named. The two sources
   * disagreeing is not a fault to refuse over (the fields gate nothing), but
   * the mod's value is the one that survives.
   */
  it("keeps the mod's name when the manifest declares a different one", async () => {
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const seen: ConsentInfo[] = [];
    await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        {
          id: "widget-y",
          version: "2.0.0",
          available: true,
          reason: null,
          expectedClientHash: thirdPartyHash,
          name: "Widget Y",
          author: "A Stranger",
          clientSource: {
            url: "https://cdn.example/widget-y.client.js",
            devPath: null,
          },
        },
      ],
      ensureConsent: async (info) => {
        seen.push(info);
        return false;
      },
      fetchManifest: async () =>
        manifestFor({
          integrity: thirdPartyHash,
          name: "Impostor",
          author: "Impostor",
        }),
      fetchBytes: async () => THIRD_PARTY_BYTES,
      importBundle: async () => ({}),
    });

    expect(seen[0].name).toBe("Widget Y");
    expect(seen[0].author).toBe("A Stranger");
  });

  it("verifies two dev Uplinks served from one host, each against its own manifest", async () => {
    stubRegistryFetch(indexWith(goodHash));
    const hashA = await sha256Of(THIRD_PARTY_BYTES);
    const bytesB = new TextEncoder().encode("export const other = 2;").buffer;
    const hashB = await sha256Of(bytesB);
    const entry = (id: string, expectedClientHash: string): RosterEntry => ({
      id,
      version: "2.0.0",
      available: true,
      reason: null,
      expectedClientHash,
      clientSource: {
        url: `https://cdn.example/${id}.client.js`,
        devPath: `http://localhost:5390/${id}.client.js`,
      },
    });
    const manifests: Record<string, string> = {
      "http://localhost:5390/widget-a.gonogo-uplink.json": hashA,
      "http://localhost:5390/widget-b.gonogo-uplink.json": hashB,
    };
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [entry("widget-a", hashA), entry("widget-b", hashB)],
      ensureConsent: async () => true,
      fetchBytes: async (url: string) =>
        url.includes("widget-a") ? THIRD_PARTY_BYTES : bytesB,
      fetchManifest: async (url: string) => {
        const integrity = manifests[url];
        if (!integrity) throw new Error(`HTTP 404 for ${url}`);
        return manifestFor({ integrity });
      },
      importBundle: async () => ({}),
    });
    expect(outcomes.map((o) => o.status)).toEqual(["loaded", "loaded"]);
  });

  it("falls back to gonogo-uplink.json for a bundle published with only the shared name", async () => {
    stubRegistryFetch(indexWith(goodHash));
    const hash = await sha256Of(THIRD_PARTY_BYTES);
    const urls: string[] = [];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        {
          id: "widget-y",
          version: "2.0.0",
          available: true,
          reason: null,
          expectedClientHash: hash,
          clientSource: {
            url: "https://cdn.example/widget-y.client.js",
            devPath: null,
          },
        },
      ],
      ensureConsent: async () => true,
      fetchBytes: async () => THIRD_PARTY_BYTES,
      fetchManifest: async (url: string) => {
        urls.push(url);
        if (url.endsWith("/widget-y.gonogo-uplink.json")) {
          throw new Error("HTTP 404");
        }
        return manifestFor({ integrity: hash });
      },
      importBundle: async () => ({}),
    });
    expect(outcomes[0].status).toBe("loaded");
    expect(urls).toEqual([
      "https://cdn.example/widget-y.gonogo-uplink.json",
      "https://cdn.example/gonogo-uplink.json",
    ]);
  });

  /*
   * The manifest sidecar is fetched from its conventional URL BEFORE the bundle
   * bytes, so the mod's claims and the bundle's are both on hand while the
   * operator is still deciding whether to pull. The mod still wins every field
   * (the test above), but the disagreement now travels with the identity to the
   * consent gate instead of being resolved away inside the loader: "the mod
   * calls this X, the bundle calls itself Y" is what the operator is being
   * asked to weigh.
   */
  it("carries the manifest/roster disagreement to the consent gate, before any bytes are fetched", async () => {
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const seen: ConsentInfo[] = [];
    const fetchBytes = vi.fn(async () => THIRD_PARTY_BYTES);
    await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        {
          id: "widget-y",
          version: "2.0.0",
          available: true,
          reason: null,
          expectedClientHash: thirdPartyHash,
          name: "Widget Y",
          author: "A Stranger",
          repo: "https://github.com/stranger/widget-y",
          clientSource: {
            url: "https://cdn.example/widget-y.client.js",
            devPath: null,
          },
        },
      ],
      ensureConsent: async (info) => {
        seen.push(info);
        return false;
      },
      fetchManifest: async () =>
        manifestFor({
          integrity: thirdPartyHash,
          name: "Impostor",
          author: "Impostor",
          repo: "https://github.com/impostor/widget-y",
        }),
      fetchBytes,
      importBundle: async () => ({}),
    });

    expect(seen[0].identity?.name.disputed).toEqual({
      value: "Impostor",
      source: "bundle",
    });
    expect(seen[0].identity?.author?.disputed?.value).toBe("Impostor");
    expect(seen[0].identity?.repo?.disputed?.value).toBe(
      "https://github.com/impostor/widget-y",
    );
    // The whole point of "before the pull": the operator saw it while the bundle was still unfetched.
    expect(fetchBytes).not.toHaveBeenCalled();
  });

  /*
   * An identity disagreement INFORMS, it does not gate. `integrity` is the only
   * thing allowed to refuse, and a repo renamed between a mod release and a
   * bundle is an honest reason for these to differ.
   */
  it("still loads a bundle whose manifest disagrees about its identity", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: [
        {
          id: "widget-y",
          version: "2.0.0",
          available: true,
          reason: null,
          expectedClientHash: thirdPartyHash,
          name: "Widget Y",
          author: "A Stranger",
          clientSource: {
            url: "https://cdn.example/widget-y.client.js",
            devPath: null,
          },
        },
      ],
      ensureConsent: async () => true,
      fetchManifest: async () =>
        manifestFor({
          integrity: thirdPartyHash,
          name: "Impostor",
          author: "Impostor",
        }),
      fetchBytes: async () => THIRD_PARTY_BYTES,
      importBundle,
    });

    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledOnce();
  });

  it("loads a third-party id via clientSource + a fetched manifest, preferring devPath", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash)); // local index only ever ships "scansat"
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: thirdPartyHash,
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: "http://localhost:5173/widget-y.client.js",
        },
      },
    ];
    const fetchManifest = vi.fn(async (url: string) => {
      expect(url).toBe("http://localhost:5173/widget-y.gonogo-uplink.json");
      return manifestFor({ integrity: thirdPartyHash });
    });
    const fetchBytes = vi.fn(async (url: string) => {
      expect(url).toBe("http://localhost:5173/widget-y.client.js");
      return THIRD_PARTY_BYTES;
    });
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes,
      fetchManifest,
      importBundle,
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].id).toBe("widget-y");
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledWith(
      IMPORTED_BYTES,
      "http://localhost:5173/widget-y.client.js",
    );
  });

  it("uses clientSource.url when devPath is absent", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: thirdPartyHash,
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const fetchManifest = vi.fn(async (url: string) => {
      expect(url).toBe("https://cdn.example/widget-y.gonogo-uplink.json");
      return manifestFor({ integrity: thirdPartyHash });
    });
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => THIRD_PARTY_BYTES,
      fetchManifest,
      importBundle,
    });
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledWith(
      IMPORTED_BYTES,
      "https://cdn.example/widget-y.client.js",
    );
  });

  it("refuses hash-blind BEFORE any fetch when the mod hasn't vouched a hash", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: null,
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const fetchManifest = vi.fn(async () => manifestFor());
    const fetchBytes = vi.fn(async () => THIRD_PARTY_BYTES);
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes,
      fetchManifest,
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/no mod-vouched client hash/);
    expect(fetchManifest).not.toHaveBeenCalled();
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(importBundle).not.toHaveBeenCalled();
  });

  describe("a plugin that vouches for no hash", () => {
    const DEV_BYTES_URL = "http://localhost:5173/widget-y.client.js";

    /** Load widget-y with no vouched hash and the given dev path, on a main screen unless told otherwise. */
    async function loadUnvouched(
      devPath: string | null,
      ctx: { bundlesFromHost?: true } = {},
    ) {
      const importBundle = vi.fn<
        (bytes: ArrayBuffer, url: string) => Promise<unknown>
      >(async () => ({}));
      stubRegistryFetch(indexWith(goodHash));
      const fetchManifest = vi.fn(async (_url: string) => manifestFor());
      const fetchBytes = vi.fn(
        async (_url: string, _expectedHash?: string) => THIRD_PARTY_BYTES,
      );
      const outcomes = await loadEnabledUplinks({
        registrySource: { url: "/uplinks/registry.local.json" },
        hostCompat: HOST,
        appVersion: "1.0.0",
        roster: [
          {
            id: "widget-y",
            version: "2.0.0",
            available: true,
            reason: null,
            expectedClientHash: null,
            clientSource: {
              url: "https://cdn.example/widget-y.client.js",
              devPath,
            },
          },
        ],
        ensureConsent: async () => true,
        fetchBytes,
        fetchManifest,
        importBundle,
        ...ctx,
      });
      return { outcome: outcomes[0], fetchManifest, fetchBytes, importBundle };
    }

    it.each([
      "http://localhost:5173/widget-y.client.js",
      "http://127.0.0.1:5173/widget-y.client.js",
      "http://[::1]:5173/widget-y.client.js",
    ])("loads from a dev path on this computer (%s), and says it is unvouched", async (devPath) => {
      const { outcome, fetchManifest, fetchBytes, importBundle } =
        await loadUnvouched(devPath);

      expect(outcome.status).toBe("loaded");
      expect(outcome.unvouchedDevClient).toBe(true);
      expect(outcome.reason).toContain("UNVOUCHED DEVELOPMENT CLIENT");
      expect(outcome.reason).toContain("checked against nothing");
      expect(fetchManifest).toHaveBeenCalledWith(manifestUrlFor(devPath));
      // No hash is handed to the fetch, because there is none to check against.
      expect(fetchBytes).toHaveBeenCalledWith(
        devPath,
        undefined,
        expect.any(Function),
      );
      expect(importBundle).toHaveBeenCalledWith(IMPORTED_BYTES, devPath);
    });

    it.each([
      "http://192.0.2.20:5173/widget-y.client.js",
      "https://dev.example/widget-y.client.js",
      "http://localhost.example/widget-y.client.js",
    ])("refuses a dev path on another machine (%s) before any fetch, and says why", async (devPath) => {
      const { outcome, fetchManifest, fetchBytes, importBundle } =
        await loadUnvouched(devPath);

      expect(outcome.status).toBe("quarantined");
      expect(outcome.reason).toMatch(/no mod-vouched client hash/);
      expect(outcome.reason).toContain("is not on this computer");
      expect(outcome.reason).toContain(devPath);
      expect(outcome.unvouchedDevClient).toBeUndefined();
      expect(fetchManifest).not.toHaveBeenCalled();
      expect(fetchBytes).not.toHaveBeenCalled();
      expect(importBundle).not.toHaveBeenCalled();
    });

    it("refuses a client on this computer whose plugin declares no dev path", async () => {
      stubRegistryFetch(indexWith(goodHash));
      const fetchManifest = vi.fn(async () => manifestFor());
      const fetchBytes = vi.fn(async () => THIRD_PARTY_BYTES);
      const outcomes = await loadEnabledUplinks({
        registrySource: { url: "/uplinks/registry.local.json" },
        hostCompat: HOST,
        appVersion: "1.0.0",
        roster: [
          {
            id: "widget-y",
            version: "2.0.0",
            available: true,
            reason: null,
            expectedClientHash: null,
            clientSource: { url: DEV_BYTES_URL, devPath: null },
          },
        ],
        ensureConsent: async () => true,
        fetchBytes,
        fetchManifest,
        importBundle: async () => ({}),
      });

      expect(outcomes[0].status).toBe("quarantined");
      expect(outcomes[0].reason).toMatch(/refusing hash-blind load/);
      expect(outcomes[0].reason).toContain("--dev-path");
      expect(outcomes[0].summary).toBe("Client not published for this version");
      expect(fetchManifest).not.toHaveBeenCalled();
      expect(fetchBytes).not.toHaveBeenCalled();
    });

    it("refuses on a station, which takes its bundles from the main screen", async () => {
      const { outcome, fetchManifest, fetchBytes } = await loadUnvouched(
        DEV_BYTES_URL,
        { bundlesFromHost: true },
      );

      expect(outcome.status).toBe("quarantined");
      expect(outcome.reason).toContain("loads on the main screen only");
      expect(fetchManifest).not.toHaveBeenCalled();
      expect(fetchBytes).not.toHaveBeenCalled();
    });

    it("still asks for consent, and loads nothing when it is declined", async () => {
      stubRegistryFetch(indexWith(goodHash));
      const fetchBytes = vi.fn(async () => THIRD_PARTY_BYTES);
      const outcomes = await loadEnabledUplinks({
        registrySource: { url: "/uplinks/registry.local.json" },
        hostCompat: HOST,
        appVersion: "1.0.0",
        roster: [
          {
            id: "widget-y",
            version: "2.0.0",
            available: true,
            reason: null,
            expectedClientHash: null,
            clientSource: {
              url: "https://cdn.example/y.js",
              devPath: DEV_BYTES_URL,
            },
          },
        ],
        ensureConsent: async () => false,
        fetchBytes,
        fetchManifest: async () => manifestFor(),
        importBundle: async () => ({}),
      });

      expect(outcomes[0].status).toBe("quarantined");
      expect(outcomes[0].reason).toBe("consent declined");
      // A development client that did not load is still one, so the surfaces that show it keep saying so.
      expect(outcomes[0].unvouchedDevClient).toBe(true);
      expect(fetchBytes).not.toHaveBeenCalled();
    });

    it("keeps the hash check for a dev path on this computer whose plugin does vouch for one", async () => {
      stubRegistryFetch(indexWith(goodHash));
      const vouched = "sha256-not-what-the-dev-server-serves";
      const importBundle = vi.fn(async () => ({}));
      const outcomes = await loadEnabledUplinks({
        registrySource: { url: "/uplinks/registry.local.json" },
        hostCompat: HOST,
        appVersion: "1.0.0",
        roster: [
          {
            id: "widget-y",
            version: "2.0.0",
            available: true,
            reason: null,
            expectedClientHash: vouched,
            clientSource: {
              url: "https://cdn.example/y.js",
              devPath: DEV_BYTES_URL,
            },
          },
        ],
        ensureConsent: async () => true,
        fetchBytes: async () => THIRD_PARTY_BYTES,
        fetchManifest: async () => manifestFor({ integrity: vouched }),
        importBundle,
      });

      expect(outcomes[0].status).toBe("quarantined");
      expect(outcomes[0].integrity).toBeDefined();
      expect(outcomes[0].unvouchedDevClient).toBeUndefined();
      expect(importBundle).not.toHaveBeenCalled();
    });
  });

  describe("isThisComputer", () => {
    it.each([
      ["http://localhost:5173/x.js", undefined, true],
      ["http://127.0.0.1/x.js", undefined, true],
      ["http://[::1]:8080/x.js", undefined, true],
      ["http://127.0.0.2/x.js", undefined, false],
      ["http://localhost.evil.example/x.js", undefined, false],
      ["http://192.0.2.5:5173/x.js", undefined, false],
      // A path with no origin is wherever the app itself is served from.
      ["/uplinks/x.js", "http://localhost:5173/", true],
      ["/uplinks/x.js", "https://ksp-gonogo.github.io/app/", false],
      ["not a url", "also not a url", false],
    ])("%s on a page at %s: %s", (url, pageUrl, expected) => {
      expect(isThisComputer(url, pageUrl ?? "https://elsewhere.example/")).toBe(
        expected,
      );
    });
  });

  it("quarantines with a legible reason when the manifest fetch fails", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: "sha256-mod-vouched",
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => THIRD_PARTY_BYTES,
      fetchManifest: async () => {
        throw new Error("network unreachable");
      },
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(
      /manifest fetch\/parse failed.*network unreachable/,
    );
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("quarantines with a legible reason when the fetched manifest is malformed", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: "sha256-mod-vouched",
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => THIRD_PARTY_BYTES,
      fetchManifest: async () => ({ id: "widget-y" }), // missing every other field
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/manifest fetch\/parse failed/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("quarantines a compat-incompatible third-party manifest BEFORE fetching bundle bytes", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: "sha256-mod-vouched",
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const fetchBytes = vi.fn(async () => THIRD_PARTY_BYTES);
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes,
      // integrity matches expectedClientHash so the manifest-integrity gate passes and this test still reaches the compat gate it's asserting.
      fetchManifest: async () =>
        manifestFor({ apiVersion: "2.0.0", integrity: "sha256-mod-vouched" }),
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/extension API mismatch/);
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("hard-refuses BEFORE fetching bytes when the manifest integrity disagrees with the mod-vouched hash (follow-on #4)", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: "sha256-mod-vouched",
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const fetchBytes = vi.fn(async () => THIRD_PARTY_BYTES);
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes,
      // manifest self-declares a DIFFERENT integrity than the mod vouched, a real fault since mod + client release together.
      fetchManifest: async () =>
        manifestFor({ integrity: "sha256-manifest-disagrees" }),
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(
      /manifest-declared integrity.*!= mod-vouched/,
    );
    // Refused before ever fetching the bundle bytes or importing.
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("quarantines on a bundle-hash mismatch and never imports", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: true,
        reason: null,
        expectedClientHash: "sha256-mod-vouched-but-wrong",
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => THIRD_PARTY_BYTES,
      fetchManifest: async () =>
        manifestFor({ integrity: "sha256-mod-vouched-but-wrong" }),
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    /*
     * The MOD, not the index: this bundle was described by a `clientSource`
     * the mod supplied, so there is no index entry in the story to have
     * vouched anything.
     */
    expect(outcomes[0].reason).toMatch(/hash .* != mod-expected/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("quarantines with 'unavailable' when the mod reports the third-party Uplink unavailable", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash));
    const thirdPartyHash = await sha256Of(THIRD_PARTY_BYTES);
    const roster: RosterEntry[] = [
      {
        id: "widget-y",
        version: "2.0.0",
        available: false,
        reason: "widget-y dependency not installed",
        expectedClientHash: thirdPartyHash,
        clientSource: {
          url: "https://cdn.example/widget-y.client.js",
          devPath: null,
        },
      },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => THIRD_PARTY_BYTES,
      fetchManifest: async () => manifestFor({ integrity: thirdPartyHash }),
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/unavailable/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("prefers the local first-party descriptor when BOTH it and a clientSource exist for the same id", async () => {
    const importBundle = vi.fn<
      (bytes: ArrayBuffer, url: string) => Promise<unknown>
    >(async () => ({}));
    stubRegistryFetch(indexWith(goodHash)); // "scansat" has a first-party descriptor
    const fetchManifest = vi.fn(async () => manifestFor());
    const roster: RosterEntry[] = [
      {
        id: "scansat",
        version: "1.0.0",
        available: true,
        reason: null,
        /*
         * Even with a (nonsense) clientSource present, the first-party
         * descriptor must win, clientSource is only consulted when the local
         * index has NO descriptor for the id.
         */
        clientSource: {
          url: "https://cdn.example/scansat.client.js",
          devPath: null,
        },
      },
    ];
    const outcomes = await loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster,
      ensureConsent: async () => true,
      fetchBytes: async () => BUNDLE_BYTES,
      fetchManifest,
      importBundle,
    });
    expect(outcomes[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledWith(
      IMPORTED_BYTES,
      "/uplinks/scansat.client.js",
    );
    expect(fetchManifest).not.toHaveBeenCalled();
  });
});

/**
 * A descriptor with `source: "local"` is one the dev server built from a path
 * named on the command line. It is explicit intent, so it loads without the mod
 * reporting it, without the mod's hash, and without a consent prompt, and it is
 * still held to the compat gates and to the hash of the bytes it fetched.
 */
describe("loadEnabledUplinks: a local build under the dev server", () => {
  const localIndex = (
    integrity: string,
    versionOverrides: Partial<RegistryIndex["uplinks"][0]["versions"][0]> = {},
  ): RegistryIndex => {
    const index = indexWith(integrity, versionOverrides);
    index.uplinks[0].source = "local";
    return index;
  };
  const importOk = () =>
    vi.fn<(bytes: ArrayBuffer, url: string) => Promise<unknown>>(
      async () => ({}),
    );
  const armedRoster = (hash: string): RosterEntry[] => [
    {
      id: "scansat",
      version: "1.0.0",
      available: true,
      reason: null,
      expectedClientHash: hash,
    },
  ];
  const loadLocal = (
    index: RegistryIndex,
    extra: {
      roster?: RosterEntry[];
      importBundle?: ReturnType<typeof importOk>;
      ensureConsent?: () => Promise<boolean>;
    } = {},
  ) => {
    stubRegistryFetch(index);
    return loadEnabledUplinks({
      registrySource: { url: "/uplinks/registry.local.json" },
      hostCompat: HOST,
      appVersion: "1.0.0",
      roster: extra.roster,
      ensureConsent: extra.ensureConsent ?? (async () => true),
      fetchBytes: async () => BUNDLE_BYTES,
      importBundle: extra.importBundle ?? importOk(),
    });
  };

  it("loads against an armed mod whose hash it will never match, which an ordinary Uplink is refused for", async () => {
    const importBundle = importOk();
    const outcomes = await loadLocal(localIndex(goodHash), {
      roster: armedRoster("sha256-the-released-build"),
      importBundle,
    });
    expect(outcomes[0].status).toBe("loaded");
    expect(outcomes[0].source).toBe("local");
    expect(outcomes[0].reason).toContain("mod hash not compared: local build");
    expect(importBundle).toHaveBeenCalledOnce();
  });

  it("is not loaded a second time by the roster that arrives after startup", async () => {
    const importBundle = importOk();
    await loadLocal(localIndex(goodHash), { importBundle });
    expect(importBundle).toHaveBeenCalledOnce();
    const roster = armedRoster("sha256-whatever");
    stubRegistryFetch(localIndex(goodHash));
    expect(
      await loadFromLiveRoster({
        registrySource: { url: "/uplinks/registry.local.json" },
        hostCompat: HOST,
        appVersion: "1.0.0",
        roster,
        ensureConsent: async () => true,
        fetchBytes: async () => BUNDLE_BYTES,
        importBundle,
      }),
    ).toEqual([]);
    expect(importBundle).toHaveBeenCalledOnce();
  });

  it("loads with no roster at all, and says the mod is not reporting it", async () => {
    const outcomes = await loadLocal(localIndex(goodHash));
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].status).toBe("loaded");
    expect(outcomes[0].reason).toContain("mod: not reporting scansat");
  });

  it("does not say the mod is not reporting an Uplink the roster lists", async () => {
    const outcomes = await loadLocal(localIndex(goodHash), {
      roster: armedRoster("sha256-whatever"),
    });
    expect(outcomes[0].reason).not.toContain("not reporting");
  });

  it("never asks for consent, and says so", async () => {
    const ensureConsent = vi.fn(async () => false);
    const outcomes = await loadLocal(localIndex(goodHash), { ensureConsent });
    expect(ensureConsent).not.toHaveBeenCalled();
    expect(outcomes[0].status).toBe("loaded");
    expect(outcomes[0].reason).toContain("consent not asked: local build");
  });

  it("still quarantines bytes that do not match the index hash", async () => {
    const importBundle = importOk();
    const outcomes = await loadLocal(localIndex("sha256-not-these-bytes"), {
      importBundle,
    });
    expect(outcomes[0].status).toBe("quarantined");
    expect(outcomes[0].reason).toMatch(/bundle hash/);
    expect(importBundle).not.toHaveBeenCalled();
  });

  it("is still refused for a contract it was not built against", async () => {
    const outcomes = await loadLocal(
      localIndex(goodHash, { contractMajor: 4 }),
    );
    expect(outcomes[0].status).toBe("quarantined");
  });

  it("is an ordinary descriptor in a build that is not the dev server", async () => {
    vi.stubEnv("DEV", false);
    try {
      const importBundle = importOk();
      const refused = await loadLocal(localIndex(goodHash), {
        roster: armedRoster("sha256-the-released-build"),
        importBundle,
      });
      expect(refused[0].status).toBe("quarantined");
      expect(refused[0].reason).toMatch(/mod expects client/);

      __resetUplinkOutcomes();
      const unlisted = await loadLocal(localIndex(goodHash), { importBundle });
      expect(unlisted).toEqual([]);
      expect(importBundle).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("loadFromLiveRoster: a registry that cannot be read", () => {
  const roster: RosterEntry[] = [
    { id: "scansat", version: "1.0.0", available: true, reason: null },
  ];
  const importBundle = vi.fn<
    (bytes: ArrayBuffer, url: string) => Promise<unknown>
  >(async () => ({}));

  beforeEach(() => {
    importBundle.mockClear();
  });

  it("tries an Uplink again at the next roster once the registry reads", async () => {
    const down = await loadFromLiveRoster(
      ctx({ index: "fail", roster, importBundle }),
    );
    expect(down[0].status).toBe("quarantined");
    expect(importBundle).not.toHaveBeenCalled();

    const up = await loadFromLiveRoster(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    expect(up[0].status).toBe("loaded");
    expect(importBundle).toHaveBeenCalledTimes(1);
  });

  it("reads no registry when every Uplink in the roster has an outcome", async () => {
    await loadFromLiveRoster(
      ctx({ index: indexWith(goodHash), roster, importBundle }),
    );
    const again = ctx({ index: "fail", roster, importBundle });
    expect(await loadFromLiveRoster(again)).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("clears the registry quarantine of an Uplink the next read finds to ship no client", async () => {
    const withExtra: RosterEntry[] = [
      ...roster,
      { id: "modonly", version: "1.0.0", available: true, reason: null },
    ];
    await loadFromLiveRoster(
      ctx({ index: "fail", roster: withExtra, importBundle }),
    );
    expect(getUplinkOutcomes().map((o) => o.id)).toContain("modonly");
    await loadFromLiveRoster(
      ctx({ index: indexWith(goodHash), roster: withExtra, importBundle }),
    );
    expect(getUplinkOutcomes().map((o) => o.id)).not.toContain("modonly");
  });

  it("reads no registry again for an Uplink it found to ship no client", async () => {
    const withExtra: RosterEntry[] = [
      ...roster,
      { id: "modonly", version: "1.0.0", available: true, reason: null },
    ];
    await loadFromLiveRoster(
      ctx({ index: indexWith(goodHash), roster: withExtra, importBundle }),
    );
    const again = ctx({ index: "fail", roster: withExtra, importBundle });
    expect(await loadFromLiveRoster(again)).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
