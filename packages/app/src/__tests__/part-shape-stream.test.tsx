import { partShapeTopic, usePartShape } from "@ksp-gonogo/data";
import { render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ws } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import type { LinkClient } from "../test/peerFakes";

/**
 * The shape of a kind of part as the mod serves it, through the real provider,
 * transport and store. Only the socket is mocked.
 */

const link = ws.link("ws://localhost:8090");
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** Little-endian 16-bit values as the base64 the mod writes. */
function packed(values: number[]): string {
  let text = "";
  for (const v of values) text += String.fromCharCode(v & 0xff, v >> 8);
  return btoa(text);
}

/** A `parts.shape.<key>` frame carrying one triangle. */
function shapeFrame(key: string): string {
  return JSON.stringify({
    type: "stream-data",
    topic: partShapeTopic(key),
    payload: {
      name: key,
      variant: null,
      meshes: [
        {
          key: "body",
          shown: true,
          min: { x: 0, y: 0, z: 0 },
          max: { x: 1, y: 1, z: 1 },
          positions: packed([0, 0, 0, 65535, 0, 0, 0, 65535, 0]),
          indices: packed([0, 1, 2]),
          sourceTriangles: 1,
        },
      ],
    },
    meta: {
      source: "system",
      validAt: 0,
      seq: 1,
      deliveredAt: 0,
      vantage: "test",
      active: true,
      staleness: 0,
      timelineEpoch: 0,
    },
  });
}

function ShapeProbe({ shapeKey }: { shapeKey: string }) {
  const shape = usePartShape(shapeKey);
  return <div>{`${shapeKey}:${shape ? shape.meshes.length : "waiting"}`}</div>;
}

/** Each connection the app opens, with every topic it has subscribed on it so far. */
function connections(): { client: LinkClient; subscribed: string[] }[] {
  const opened: { client: LinkClient; subscribed: string[] }[] = [];
  server.use(
    link.addEventListener("connection", ({ client }) => {
      const connection = { client, subscribed: [] as string[] };
      opened.push(connection);
      client.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        const message: unknown = JSON.parse(event.data);
        if (
          typeof message === "object" &&
          message !== null &&
          "type" in message &&
          message.type === "subscribe" &&
          "topic" in message &&
          typeof message.topic === "string"
        ) {
          connection.subscribed.push(message.topic);
        }
      });
    }),
  );
  return opened;
}

describe("a part's shape over the Sitrep stream", () => {
  it("keeps a shape it has for the session: a new connection asks only for the shape still missing, and the one held stays drawn", async () => {
    const opened = connections();
    render(
      <SitrepTelemetryProvider enabled host="localhost" port={8090}>
        <ShapeProbe shapeKey="fuelTank" />
        <ShapeProbe shapeKey="liquidEngine2" />
      </SitrepTelemetryProvider>,
    );
    await waitFor(() =>
      expect(opened[0]?.subscribed).toContain(partShapeTopic("liquidEngine2")),
    );
    opened[0].client.send(shapeFrame("fuelTank"));
    expect(await screen.findByText("fuelTank:1")).toBeTruthy();

    opened[0].client.close();

    await waitFor(
      () =>
        expect(opened[1]?.subscribed).toContain(
          partShapeTopic("liquidEngine2"),
        ),
      { timeout: 10_000 },
    );
    expect(opened[1].subscribed).not.toContain(partShapeTopic("fuelTank"));
    opened[1].client.send(shapeFrame("liquidEngine2"));
    expect(await screen.findByText("liquidEngine2:1")).toBeTruthy();
    expect(screen.getByText("fuelTank:1")).toBeTruthy();
  }, 15_000);
});
