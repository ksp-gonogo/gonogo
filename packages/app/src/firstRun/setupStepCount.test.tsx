import type { ConfigField, DataSource } from "@ksp-gonogo/core";
import {
  clearRegistry,
  registerDataSource,
  ScreenProvider,
} from "@ksp-gonogo/core";
import { SettingKind, SettingsPersistenceState } from "@ksp-gonogo/sitrep-sdk";
import { setupStreamFixture } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { SettingsProvider } from "../settings/SettingsContext";
import { SettingsService } from "../settings/SettingsService";
import { say } from "./copy";
import { FirstRunSetup, setupOrder } from "./FirstRunSetup";

const TOPIC = "settings.gonogo";

const connected: DataSource = {
  id: "sitrep",
  name: "Sitrep Stream",
  status: "connected",
  connect: async () => {},
  disconnect: () => {},
  schema: () => [],
  subscribe: () => () => {},
  configSchema: (): ConfigField[] => [],
  getConfig: () => ({}),
  configure: () => {},
  onStatusChange: () => () => {},
};

function settingsModel(tagged: boolean) {
  return {
    rows: [
      {
        path: "Uplinks/widget-a/followHost",
        owner: "widget-a",
        kind: SettingKind.Bool,
        label: "Follow the host",
        description: "",
        value: "False",
        default: "False",
        tags: tagged ? ["setup"] : [],
      },
    ],
    persistence: {
      state: SettingsPersistenceState.Saved,
      path: "gonogo.cfg",
      savedAtUt: 1,
      reason: null,
    },
    undeclared: [],
  };
}

const server = setupServer(
  http.get("http://localhost:3002/health", () =>
    HttpResponse.json({ status: "ok", turn: null }),
  ),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());
beforeEach(() => clearRegistry());
afterEach(() => server.resetHandlers());

/** The "Step N of M" the open step prints, read from its heading. */
function place(): { index: number; total: number } {
  const [heading] = screen.getAllByText(/^Step \d+ of \d+/);
  const text = heading?.textContent ?? "";
  const match = /^Step (\d+) of (\d+)/.exec(text);
  if (!match) throw new Error(`no step count in "${text}"`);
  return { index: Number(match[1]), total: Number(match[2]) };
}

async function mount() {
  registerDataSource(connected);
  const fixture = setupStreamFixture();
  render(
    <ScreenProvider value="main">
      <SettingsProvider service={new SettingsService()}>
        <fixture.Provider>
          <FirstRunSetup />
        </fixture.Provider>
      </SettingsProvider>
    </ScreenProvider>,
  );
  await waitFor(() => expect(fixture.transport.isSubscribed(TOPIC)).toBe(true));
  return fixture;
}

async function advance(withRecommended: boolean, step: number) {
  const keys = [
    "welcome.advance",
    "container.advance",
    "friends.advance",
    "connect.advance",
    "delay.advance",
    withRecommended ? "uplinks.advanceToRecommended" : "uplinks.advance",
    "recommended.advance",
    "health.advance",
  ] as const;
  const key = withRecommended
    ? keys[step - 1]
    : [...keys.slice(0, 6), keys[7]][step - 1];
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: say(key) }));
}

async function walk(withRecommended: boolean, expectedTotal: number) {
  for (let step = 1; step <= expectedTotal; step++) {
    await waitFor(() =>
      expect(place()).toEqual({ index: step, total: expectedTotal }),
    );
    if (step < expectedTotal) await advance(withRecommended, step);
  }
}

describe("FirstRunSetup: the step count", () => {
  it("lists nine steps with the recommended one and eight without", () => {
    expect(setupOrder(true)).toHaveLength(9);
    expect(setupOrder(false)).toHaveLength(8);
    expect(setupOrder(false)).not.toContain("recommended");
  });

  it("reads of 8 on every step when no setting is tagged for the setup", async () => {
    const fixture = await mount();
    act(() => fixture.emit(TOPIC, settingsModel(false)));
    await walk(false, 8);
  });

  it("reads of 9 on every step when a setting is tagged from the start", async () => {
    const fixture = await mount();
    act(() => fixture.emit(TOPIC, settingsModel(true)));
    await walk(true, 9);
  });

  it("keeps of 9 once the step was offered, even if the settings report lapses", async () => {
    const fixture = await mount();
    act(() => fixture.emit(TOPIC, settingsModel(true)));
    await waitFor(() => expect(place().total).toBe(9));
    act(() => fixture.emit(TOPIC, settingsModel(false)));
    await advance(true, 1);
    await waitFor(() => expect(place()).toEqual({ index: 2, total: 9 }));
  });
});
