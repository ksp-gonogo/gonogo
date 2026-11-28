import { clearRegistry, registerDataSource } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { ws } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sitrepStreamSource } from "../dataSources/sitrep";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import {
  getSitrepTransportStatus,
  resetSitrepRuntimeForTests,
} from "../telemetry/sitrepRuntime";

/**
 * A dropped stream logs why it went: the close code and reason the browser
 * reported, and how long the socket had been quiet in each direction. The
 * real provider, transport and logger run; only the socket's far end is MSW.
 */

const link = ws.link("ws://localhost:8090");
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  logger.setEnabled(false);
  server.resetHandlers();
  clearRegistry();
  resetSitrepRuntimeForTests();
});
afterAll(() => server.close());

describe("a dropped Sitrep stream", () => {
  it("logs the close code, reason and frame ages with the drop", async () => {
    registerDataSource(sitrepStreamSource);
    logger.setEnabled(true);
    const connections: Array<{
      close: (code: number, reason: string) => void;
    }> = [];
    server.use(
      link.addEventListener("connection", ({ client }) => {
        connections.push(client);
      }),
    );
    render(
      <SitrepTelemetryProvider enabled host="localhost" port={8090}>
        {null}
      </SitrepTelemetryProvider>,
    );
    await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
    const before = logger.getBuffer().length;

    await act(async () => {
      connections[0].close(4001, "server shutting down");
    });
    await waitFor(() =>
      expect(getSitrepTransportStatus()).toBe("reconnecting"),
    );

    const lost = logger
      .getBuffer()
      .slice(before)
      .find((entry) => entry.message === "[sitrep] stream lost, reconnecting");
    expect(lost?.context).toMatchObject({
      status: "reconnecting",
      cause: "close",
      code: 4001,
      reason: "server shutting down",
      wasClean: true,
    });
    expect(lost?.context?.secondsSinceFrameSent).toEqual(expect.any(Number));
    await act(async () => {});
  });
});
