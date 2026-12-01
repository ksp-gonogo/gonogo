import { clearRegistry, useTelemetry } from "@ksp-gonogo/core";
import {
  useTelemetryClientOptional,
  useViewClockOptional,
} from "@ksp-gonogo/sitrep-client";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ws } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import type { LinkClient } from "../test/peerFakes";
import { REVERT_TO_EDITOR } from "./fixtures/revertToEditor";

const link = ws.link("ws://localhost:8090");
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  clearRegistry();
});
afterAll(() => server.close());

/** The value a reader mounted now is handed, as Planning is when it is opened after the revert. */
function LateReader() {
  const client = useTelemetryClientOptional();
  const held = client?.getValue("ksp.activeVessel");
  return <span>handed:{JSON.stringify(held ?? null)}</span>;
}

function Probe({ late }: { late: boolean }) {
  const clock = useViewClockOptional();
  const vessel = useTelemetry("ksp.activeVessel");
  const craft = useTelemetry("editor.craft");
  const vesselName =
    vessel.state === "observed" || vessel.state === "held"
      ? vessel.value.name
      : vessel.state;
  const craftName =
    craft.state === "observed" || craft.state === "held"
      ? craft.value.name
      : craft.state;
  return (
    <div>
      <span>ut:{clock ? clock.viewUt().toFixed(1) : "none"}</span>
      <span>vessel:{vesselName}</span>
      <span>craft:{craftName}</span>
      {late && <LateReader />}
    </div>
  );
}

it("ends a recorded revert to the VAB on the craft open there and the clock the game went back to", async () => {
  const clients: LinkClient[] = [];
  server.use(
    link.addEventListener("connection", ({ client }) => {
      clients.push(client);
    }),
  );
  const app = (late: boolean) => (
    <SitrepTelemetryProvider enabled host="localhost" port={8090}>
      <Probe late={late} />
    </SitrepTelemetryProvider>
  );
  const { rerender } = render(app(false));
  await waitFor(() => expect(clients).toHaveLength(1));
  const loadStarts = REVERT_TO_EDITOR.findIndex((m) => m.type === "game-state");
  const send = (frames: typeof REVERT_TO_EDITOR) => {
    for (const frame of frames) clients[0].send(JSON.stringify(frame));
  };

  send(REVERT_TO_EDITOR.slice(0, loadStarts));
  await waitFor(() => expect(screen.getByText("ut:365.6")).toBeTruthy());
  expect(screen.getByText("vessel:Pad Trial")).toBeTruthy();

  send(REVERT_TO_EDITOR.slice(loadStarts));
  await waitFor(() =>
    expect(screen.getByText("craft:Pad Trial Two")).toBeTruthy(),
  );
  rerender(app(true));
  await waitFor(() => expect(screen.getByText("handed:null")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("ut:313.5")).toBeTruthy());
  expect(screen.queryByText("vessel:Pad Trial")).toBeNull();
  await act(async () => {});
});
