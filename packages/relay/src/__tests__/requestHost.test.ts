import { request } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAnalyticsConfigRoutes } from "../analyticsConfig.js";
import { registerAppOrigins } from "../appOrigins.js";
import { registerBootstrapConfigRoutes } from "../bootstrapConfig.js";
import { registerHealthRoutes } from "../healthRoutes.js";
import { isRelayHost } from "../requestHost.js";

const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

async function relay(
  extraOrigins: string[] = [],
  onHostRefused?: (message: string) => void,
): Promise<number> {
  const app = Fastify();
  apps.push(app);
  await registerAppOrigins(app, new Set(extraOrigins), onHostRefused);
  registerAnalyticsConfigRoutes(app);
  registerBootstrapConfigRoutes(app, { kspHost: "flight-pc" });
  registerHealthRoutes(app, {
    getEndpoint: () => null,
    endpointExpected: false,
  });
  app.get("/version", async () => ({ version: "0.0.0" }));
  await app.listen({ port: 0, host: "127.0.0.1" });
  return (app.server.address() as AddressInfo).port;
}

/** One request over a real socket, with exactly the `Host` and `Origin` given. */
function ask(
  port: number,
  headers: Record<string, string>,
  path = "/bootstrap-config",
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, headers, agent: false },
      (res) => {
        let body = "";
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("the address a request was sent to", () => {
  it.each([
    "localhost:3002",
    "LOCALHOST:3002",
    "127.0.0.1:3002",
    "[::1]:3002",
    "198.51.100.20:3002",
    "[2001:db8::1]:3002",
    "flight-pc:3002",
    "flight-pc.local:3002",
    "flight-pc.local",
    "flight-pc.home.arpa:3002",
    "flight-pc.internal:3002",
    "flight-pc.localhost:3002",
    "flight-pc.lan:3002",
    "flight-pc.home:3002",
    "flight-pc.localdomain:3002",
  ])("answers one sent to %s", async (host) => {
    const port = await relay();
    expect((await ask(port, { host })).status).toBe(200);
  });

  it.each([
    "/bootstrap-config",
    "/analytics-config",
    "/analytics-config/stream",
    "/health",
    "/version",
    "/no-such-route",
  ])("refuses %s to a page whose own name was pointed here", async (path) => {
    const port = await relay();
    const res = await ask(port, { host: "rebound.evil.example:3002" }, path);
    expect(res.status).toBe(403);
    expect(res.body).not.toContain("flight-pc");
  });

  it.each([
    "localhost.evil.example:3002",
    "127.0.0.1.evil.example:3002",
    "evillocal.example",
    "ksp-gonogo.github.io",
    "evil.lan.example",
    "evil.internal.example",
    "evilhome.arpa",
    "localhost:3002:3002",
    "localhost@evil.example",
    "localhost.",
  ])("refuses one sent to %j", async (host) => {
    const port = await relay();
    expect((await ask(port, { host })).status).toBe(403);
  });

  it("refuses a blank address, and answers a program that sends none", () => {
    expect(isRelayHost("")).toBe(false);
    expect(isRelayHost(undefined)).toBe(true);
  });

  it("answers a name the operator added, on any port, and no other", async () => {
    const port = await relay(["https://gonogo.example.com"]);
    expect((await ask(port, { host: "gonogo.example.com" })).status).toBe(200);
    expect((await ask(port, { host: "GoNoGo.example.com:3002" })).status).toBe(
      200,
    );
    expect((await ask(port, { host: "sub.gonogo.example.com" })).status).toBe(
      403,
    );
  });

  it.each([
    "http://localhost:8080",
    "https://gonogo.example.com",
  ])("answers the app's own page at %s through a proxy with a name of its own", async (origin) => {
    const port = await relay(["https://gonogo.example.com"]);
    const res = await ask(port, { host: "relay.example.com", origin });
    expect(res.status).toBe(200);
  });

  it.each([
    ["http://flight-pc:8080", "flight-pc:3002", 200],
    ["http://flight-pc.lan:8080", "flight-pc.lan:3002", 200],
    ["http://flight-pc.lan:8080", "other-pc.lan:3002", 403],
    ["http://evil.example:3002", "evil.example:3002", 403],
  ])("answers a page at %s asking %s with %i", async (origin, host, status) => {
    const port = await relay();
    expect((await ask(port, { host, origin })).status).toBe(status);
  });

  it("says once which address it refused and how to allow it", async () => {
    const said = vi.fn<(message: string) => void>();
    const port = await relay([], said);
    for (let i = 0; i < 5; i++) await ask(port, { host: "gonogo.example.com" });
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0]?.[0]).toContain("gonogo.example.com");
    expect(said.mock.calls[0]?.[0]).toContain("RELAY_APP_ORIGINS");
  });

  it("stops naming addresses when a page keeps trying new ones", async () => {
    const said = vi.fn<(message: string) => void>();
    const port = await relay([], said);
    for (let i = 0; i < 30; i++) await ask(port, { host: `a${i}.example.com` });
    expect(said).toHaveBeenCalledTimes(8);
  });
});
