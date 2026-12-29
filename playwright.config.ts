import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright tests covering the browser-level surface: multi-screen
 * peer handshake, replay-driven telemetry mirror, widget-DOM mirrors,
 * notes round-trip. Boots peerjs-server + a fake Sitrep stream replay
 * server + the Vite dev server automatically via webServer.
 *
 * The Vite dev server is launched with VITE_PEER_HOST/PORT/PATH set so
 * peerOptions.ts redirects the broker target. The KSP-side data sources
 * are auto-registered as normal; specs that need deterministic
 * telemetry seed the test endpoint via context.addInitScript.
 */
const BROKER_PORT = 9999;
// Offset the app port from the production-default 5173 so a running
// `pnpm dev` doesn't satisfy Playwright's `reuseExistingServer`: the
// reused vite would have stale env (no VITE_RELAY_URL override, no
// VITE_PEER_HOST override) and the test would silently target the
// developer's actual host stack instead of the test-launched one.
const APP_PORT = 15173;
// Deliberately NOT the production default 8090: same "don't collide with a developer's own dev stack" rationale as APP_PORT/RELAY_PORT above.
const SITREP_REPLAY_PORT = 18090;
// A SEPARATE fake Sitrep server/port carrying `vessel.parts`/`dv.*`/
// `vessel.structure` on top of the same base snapshot; see
// sitrep-stream-server-topology.mjs's doc comment for why this can't just be
// added to the shared SITREP_REPLAY_PORT server. Used only by
// power-systems.spec.ts/fuel-status.spec.ts via bootstrapPair's `sitrepPort`.
const SITREP_REPLAY_TOPOLOGY_PORT = 18091;
/**
 * A fake game with nothing loaded, answering only for the host record. The app
 * under test points here by default, so a local screen finds a game to host on
 * in a spec that seeds no stream of its own. See bare-mod-server.mjs.
 */
const BARE_MOD_PORT = 18089;
/**
 * One stream per screen for the radio scenes, because a signal delay is a
 * property of a pair: the vantage a screen observes comes off its own session's
 * frames. Three ports, three vantages, one mission control and two craft at
 * different distances, served by one process so Commcast crosses between them.
 * See `commcast-radio-server.mjs`.
 */
const RADIO_STREAM_PORTS = {
  ksc: 18095,
  near: 18096,
  far: 18097,
} as const;
/**
 * The mod played back from a wire recording and stepped by the spec, for the
 * scenes where every screen replays one flight. See `wire-replay-server.mjs`.
 */
const WIRE_REPLAY_PORT = 18098;
// The relay, run without its station endpoint so stations join the main screen directly here; endpoint-relay-fixture.ts starts one with it.
//
// Port deliberately offset from the production default (3002) so the
// test stack coexists with a developer-side `podman compose up` running
// their own relay. Without the offset `reuseExistingServer` would pick
// up the dev relay instead of launching ours. The app's
// `DEFAULT_RELAY_URL` is overridden to match via `VITE_RELAY_URL` on the
// vite dev server below.
const RELAY_PORT = 13002;
// The Uplink loader is a BUILD-time mechanism (external-entry chunks + a baked
// import map exist only in `vite build`, not in the dev server), so its e2e spec
// runs against a production `vite preview` on this dedicated port, separate from
// the dev server on APP_PORT that every other spec uses. See uplink-loader.spec.ts.
const PREVIEW_PORT = 15273;
// A dev server of its own because the Uplinks it serves are named in its
// environment, which every other spec's dev server must not have. The fixture
// Uplink is laid out and built in this directory before it starts.
const LOCAL_UPLINK_PORT = 15373;
const LOCAL_UPLINK_DIR = join(tmpdir(), "gonogo-e2e-local-uplink");

/**
 * What every browser a spec opens starts with: both guided tours seen on the
 * main screen, so no card stands over what a spec presses. A spec about the
 * tours clears it with `test.use({ storageState })`.
 */
const TOURS_SEEN = {
  cookies: [],
  origins: [APP_PORT, PREVIEW_PORT, LOCAL_UPLINK_PORT].map((port) => ({
    origin: `http://localhost:${port}`,
    localStorage: [
      { name: "gonogo.tour.dashboard.seen.main", value: "1" },
      { name: "gonogo.tour.planning.seen.main", value: "1" },
    ],
  })),
};

export default defineConfig({
  testDir: "./tests/playwright",
  testMatch: /.*\.spec\.ts$/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  /*
   * A runner where one engine cannot open a peer link fails every spec that
   * joins a station, each at its full wait and twice over. Stopping at the
   * third failure reports that in minutes and names the first spec; the global
   * limit ends a run that stalls without failing anything.
   */
  maxFailures: process.env.CI ? 3 : 0,
  globalTimeout: process.env.CI ? 30 * 60_000 : 0,
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    storageState: TOURS_SEEN,
    trace: "retain-on-failure",
    video: "retain-on-failure",
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
      /*
       * Web Serial / real-camera specs can't run where the API is absent, and
       * the three-context radio scene loses its peer link on the other engines
       * often enough that its timing measurement is not worth making there
       * (`commcast-radio.spec.ts` records what was measured).
       */
      grepInvert: /@chromium-only/,
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
      grepInvert: /@chromium-only/,
    },
  ],
  webServer: [
    {
      command: "node ./tests/playwright/broker.mjs",
      port: BROKER_PORT,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    },
    {
      command: "node ./tests/playwright/bare-mod-server.mjs",
      url: `http://localhost:${BARE_MOD_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
      env: { BARE_MOD_PORT: String(BARE_MOD_PORT) },
    },
    {
      command: "node ./tests/playwright/sitrep-stream-server.mjs",
      url: `http://localhost:${SITREP_REPLAY_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
      env: {
        SITREP_REPLAY_PORT: String(SITREP_REPLAY_PORT),
      },
    },
    {
      command: "node ./tests/playwright/sitrep-stream-server-topology.mjs",
      url: `http://localhost:${SITREP_REPLAY_TOPOLOGY_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
      env: {
        SITREP_REPLAY_TOPOLOGY_PORT: String(SITREP_REPLAY_TOPOLOGY_PORT),
      },
    },
    {
      // One process for all three, so Commcast said at one port reaches the others.
      command: "node ./tests/playwright/commcast-radio-server.mjs",
      url: `http://localhost:${RADIO_STREAM_PORTS.far}/health`,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe" as const,
      stderr: "pipe" as const,
      timeout: 15_000,
      env: {
        RADIO_STREAM_SERVERS: [
          `${RADIO_STREAM_PORTS.ksc}=ksc`,
          `${RADIO_STREAM_PORTS.near}=vessel:near`,
          `${RADIO_STREAM_PORTS.far}=vessel:far`,
        ].join(","),
      },
    },
    {
      command:
        "pnpm --filter @ksp-gonogo/app exec tsx ../../tests/playwright/wire-replay-server.mjs",
      url: `http://localhost:${WIRE_REPLAY_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
      env: { WIRE_REPLAY_PORT: String(WIRE_REPLAY_PORT) },
    },
    {
      command: "pnpm --filter @ksp-gonogo/relay exec tsx src/index.ts",
      url: `http://localhost:${RELAY_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
      env: {
        PORT: String(RELAY_PORT),
        SKIP_ENDPOINT: "1",
        // Same broker as the app: without this the relay would
        // register on peerjs.com and the host running on
        // localhost:9999 couldn't find it.
        PEER_HOST: "localhost",
        PEER_PORT: String(BROKER_PORT),
        PEER_PATH: "/myapp",
        PEER_SECURE: "0",
      },
    },
    {
      // --strictPort forces vite to bind exactly APP_PORT or fail,
      // without it vite happily falls back to the next free port when
      // a dev server is already on 5173, and Playwright then waits on
      // APP_PORT until timeout. --port pins the binding.
      // `pnpm exec vite` (instead of `pnpm dev -- ...`) skips pnpm's
      // arg-forwarding rules: the latter delivered `--` to vite as a
      // literal positional, which made vite treat --port as a no-op.
      command: `pnpm --filter @ksp-gonogo/app exec vite --port ${APP_PORT} --strictPort`,
      port: APP_PORT,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
      env: {
        VITE_PEER_HOST: "localhost",
        VITE_PEER_PORT: String(BROKER_PORT),
        VITE_PEER_PATH: "/myapp",
        VITE_PEER_SECURE: "false",
        VITE_E2E_SOCKET_TRACE: "true",
        // Point the app's relay client (relayAddress.ts) at the test relay rather than the dev default (localhost:3002).
        VITE_RELAY_URL: `http://localhost:${RELAY_PORT}`,
        VITE_SITREP_PORT: String(BARE_MOD_PORT),
      },
    },
    {
      // A PRODUCTION build served by `vite preview`, the only way to exercise
      // the Uplink loader (the external-entry chunks + baked import map exist
      // only in a real build). Builds once, then serves dist/ on PREVIEW_PORT;
      // uplink-loader.spec.ts targets this URL explicitly (not baseURL). Peer
      // env is baked so the previewed main screen uses the test broker, not the
      // public one, if it initialises PeerJS.
      command: `pnpm --filter @ksp-gonogo/app exec vite build && pnpm --filter @ksp-gonogo/app exec vite preview --port ${PREVIEW_PORT} --strictPort`,
      port: PREVIEW_PORT,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 180_000,
      env: {
        VITE_PEER_HOST: "localhost",
        VITE_PEER_PORT: String(BROKER_PORT),
        VITE_PEER_PATH: "/myapp",
        VITE_PEER_SECURE: "false",
        VITE_E2E_SOCKET_TRACE: "true",
        VITE_RELAY_URL: `http://localhost:${RELAY_PORT}`,
        VITE_SITREP_PORT: String(BARE_MOD_PORT),
      },
    },
    {
      command: `node ./tests/fixtures/local-uplink/prepare.mjs ${LOCAL_UPLINK_DIR} && pnpm --filter @ksp-gonogo/app exec vite --port ${LOCAL_UPLINK_PORT} --strictPort`,
      port: LOCAL_UPLINK_PORT,
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
      env: {
        GONOGO_LOCAL_UPLINKS: LOCAL_UPLINK_DIR,
        VITE_PEER_HOST: "localhost",
        VITE_PEER_PORT: String(BROKER_PORT),
        VITE_PEER_PATH: "/myapp",
        VITE_PEER_SECURE: "false",
        VITE_E2E_SOCKET_TRACE: "true",
        VITE_RELAY_URL: `http://localhost:${RELAY_PORT}`,
        VITE_SITREP_PORT: String(BARE_MOD_PORT),
      },
    },
  ],
});

/** The dev server that has the fixture Uplink named on it. */
export const LOCAL_UPLINK_URL = `http://localhost:${LOCAL_UPLINK_PORT}`;

/** Exported so specs can reference them without re-defining ports. */
export const PORTS = {
  app: APP_PORT,
  broker: BROKER_PORT,
  sitrepReplay: SITREP_REPLAY_PORT,
  sitrepReplayTopology: SITREP_REPLAY_TOPOLOGY_PORT,
  relay: RELAY_PORT,
  preview: PREVIEW_PORT,
  radioStream: RADIO_STREAM_PORTS,
  wireReplay: WIRE_REPLAY_PORT,
} as const;
