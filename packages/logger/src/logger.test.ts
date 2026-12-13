import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsoleLogger } from "./index.js";
import { LogRingBuffer } from "./ringBuffer.js";
import { tagRegistry } from "./tags.js";
import type { LogEntry, LogTransport } from "./types.js";

/** The `message` of one entry of a parsed `exportLogs()` dump, or a failure naming what was there instead. */
function exportedMessage(entry: unknown): string {
  if (typeof entry !== "object" || entry === null || !("message" in entry)) {
    throw new Error(
      `exported entry carries no message: ${JSON.stringify(entry)}`,
    );
  }
  const { message } = entry;
  if (typeof message !== "string") {
    throw new Error(
      `exported message is not a string: ${JSON.stringify(message)}`,
    );
  }
  return message;
}

describe("ConsoleLogger tag gating", () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    tagRegistry.clearOverride();
  });

  afterEach(() => {
    consoleSpy.mockRestore();
    tagRegistry.clearOverride();
  });

  it("suppresses tagged debug while verbose logging is off", () => {
    const logger = new ConsoleLogger({ enabled: true, level: "debug" });
    tagRegistry.setVerbose(false);
    logger.tag("peer").debug("hello");
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it("emits tagged debug for every tag while verbose logging is on", () => {
    const logger = new ConsoleLogger({ enabled: true, level: "debug" });
    tagRegistry.setVerbose(true);
    logger.tag("anything").debug("hello");
    logger.tag("peer:kos").debug("nested");
    expect(consoleSpy).toHaveBeenCalledTimes(2);
  });

  it("reads '*' from LOG_TAGS and ignores a stored tag list", () => {
    const logger = new ConsoleLogger({ enabled: true, level: "debug" });
    vi.stubEnv("LOG_TAGS", "peer,camera");
    try {
      logger.tag("peer").debug("hello");
      expect(consoleSpy).not.toHaveBeenCalled();
      tagRegistry.clearOverride();
      vi.stubEnv("LOG_TAGS", "*");
      logger.tag("peer").debug("hello");
      expect(consoleSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not read the old DEBUG_PEER / DEBUG_FLIGHT flags", () => {
    vi.stubEnv("DEBUG_PEER", "1");
    vi.stubEnv("DEBUG_FLIGHT", "1");
    try {
      const logger = new ConsoleLogger({ enabled: true, level: "debug" });
      logger.tag("peer").debug("hello");
      logger.tag("flight").debug("hello");
      expect(consoleSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("always emits warn/error regardless of tag gating", () => {
    const logger = new ConsoleLogger({ enabled: true, level: "debug" });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    tagRegistry.setVerbose(false);
    logger.tag("peer").warn("wat");
    logger.tag("peer").error("boom");
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("buffers tag-gated debug even when the console suppresses it", () => {
    // The export is deliberately richer than the console stream, an
    // operator who downloads logs should see every entry the logger ever
    // emitted, not just the ones that passed the current tag/level filter.
    const logger = new ConsoleLogger({ enabled: true, level: "debug" });
    tagRegistry.setVerbose(false);
    logger.tag("peer").debug("hidden");
    expect(consoleSpy).not.toHaveBeenCalled();
    expect(logger.getBuffer().length).toBe(1);
    expect(logger.getBuffer()[0].message).toBe("[peer] hidden");
  });

  it("buffers level-floored entries even when the console suppresses them", () => {
    const logger = new ConsoleLogger({ enabled: true, level: "warn" });
    logger.info("below floor");
    expect(consoleSpy).not.toHaveBeenCalled();
    expect(logger.getBuffer().length).toBe(1);
    expect(logger.getBuffer()[0].message).toBe("below floor");
  });

  it("ring buffer retains emitted entries for export", () => {
    const logger = new ConsoleLogger({
      enabled: true,
      level: "debug",
      bufferCapacity: 3,
    });
    logger.info("one");
    logger.info("two");
    logger.info("three");
    logger.info("four");
    const parsed: unknown = JSON.parse(logger.exportLogs());
    if (!Array.isArray(parsed)) {
      throw new Error("exportLogs did not serialise a JSON array");
    }
    const dump: unknown[] = parsed;
    expect(dump).toHaveLength(3);
    expect(dump.map(exportedMessage)).toEqual(["two", "three", "four"]);
  });
});

describe("ConsoleLogger transports and identity", () => {
  function makeTransport() {
    const sent: LogEntry[][] = [];
    const transport: LogTransport = {
      send: (entries) => {
        sent.push(entries.slice());
      },
    };
    return { sent, transport };
  }

  it("fans every emitted entry out to every registered transport", () => {
    const logger = new ConsoleLogger({
      enabled: true,
      level: "debug",
      sessionId: "session-A",
    });
    const a = makeTransport();
    const b = makeTransport();
    logger.addTransport(a.transport);
    logger.addTransport(b.transport);
    logger.info("alpha");
    logger.warn("bravo");
    expect(a.sent).toHaveLength(2);
    expect(b.sent).toHaveLength(2);
    expect(a.sent[0][0].message).toBe("alpha");
    expect(a.sent[1][0].message).toBe("bravo");
  });

  it("transports receive tag-gated entries the console suppresses", () => {
    // Remote sinks see the firehose: that's the value of having one.
    const logger = new ConsoleLogger({
      enabled: true,
      level: "debug",
      sessionId: "session-A",
    });
    const { sent, transport } = makeTransport();
    logger.addTransport(transport);
    tagRegistry.setVerbose(false);
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    logger.tag("peer").debug("hidden from console");
    expect(consoleSpy).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0][0].message).toBe("[peer] hidden from console");
    consoleSpy.mockRestore();
  });

  it("a throwing transport does not break the logger or the other transports", () => {
    const logger = new ConsoleLogger({
      enabled: true,
      level: "debug",
      sessionId: "s",
    });
    const breaking: LogTransport = {
      send: () => {
        throw new Error("offline");
      },
    };
    const ok = makeTransport();
    logger.addTransport(breaking);
    logger.addTransport(ok.transport);
    expect(() => logger.info("survives")).not.toThrow();
    expect(ok.sent).toHaveLength(1);
  });

  it("attaches the configured sessionId and merged identity to each entry", () => {
    const logger = new ConsoleLogger({
      enabled: true,
      level: "debug",
      sessionId: "session-XYZ",
    });
    const { sent, transport } = makeTransport();
    logger.addTransport(transport);

    logger.setIdentity({ role: "station", id: "station-key-1" });
    logger.info("first");
    logger.setIdentity({ peerId: "station-key-1-abcd1234" });
    logger.info("second");
    logger.setIdentity({ hostPeerId: "XK3F" });
    logger.info("third");

    expect(sent[0][0]).toMatchObject({
      sessionId: "session-XYZ",
      device: { role: "station", id: "station-key-1" },
    });
    // setIdentity must merge, not replace.
    expect(sent[1][0].device).toEqual({
      role: "station",
      id: "station-key-1",
      peerId: "station-key-1-abcd1234",
    });
    expect(sent[2][0].device).toEqual({
      role: "station",
      id: "station-key-1",
      peerId: "station-key-1-abcd1234",
      hostPeerId: "XK3F",
    });
  });

  it("starts with role 'unknown' so pre-identity entries are still tagged", () => {
    const logger = new ConsoleLogger({
      enabled: true,
      level: "debug",
      sessionId: "s",
    });
    const { sent, transport } = makeTransport();
    logger.addTransport(transport);
    logger.info("before identity");
    expect(sent[0][0].device).toEqual({ role: "unknown" });
  });

  it("flushTransports awaits each transport's flush hook", async () => {
    const logger = new ConsoleLogger({
      enabled: true,
      level: "debug",
      sessionId: "s",
    });
    const flushed: string[] = [];
    logger.addTransport({
      send: () => {},
      flush: async () => {
        flushed.push("a");
      },
    });
    logger.addTransport({
      send: () => {},
      flush: async () => {
        flushed.push("b");
      },
    });
    await logger.flushTransports();
    expect(flushed.sort()).toEqual(["a", "b"]);
  });
});

describe("LogRingBuffer persistence", () => {
  function makeStorage(): Storage {
    const map = new Map<string, string>();
    return {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (k) => map.get(k) ?? null,
      key: (i) => Array.from(map.keys())[i] ?? null,
      removeItem: (k) => {
        map.delete(k);
      },
      setItem: (k, v) => {
        map.set(k, v);
      },
    };
  }

  it("flushes the buffer to storage and restores on a fresh instance", () => {
    const storage = makeStorage();
    const first = new LogRingBuffer(10, { key: "test", storage });
    first.push({
      level: "info",
      message: "alpha",
      timestamp: "2026-05-07T00:00:00.000Z",
    });
    first.flush();
    expect(storage.getItem("test.0")).toContain("alpha");

    const restored = new LogRingBuffer(10, { key: "test", storage });
    expect(restored.snapshot()).toHaveLength(1);
    expect(restored.snapshot()[0].message).toBe("alpha");
  });

  it("clear() wipes both memory and storage", () => {
    const storage = makeStorage();
    const buffer = new LogRingBuffer(10, { key: "test", storage });
    buffer.push({
      level: "info",
      message: "alpha",
      timestamp: "2026-05-07T00:00:00.000Z",
    });
    buffer.flush();
    buffer.clear();
    expect(storage.length).toBe(0);
    const restored = new LogRingBuffer(10, { key: "test", storage });
    expect(restored.snapshot()).toHaveLength(0);
  });

  it("drops the older half on quota errors and retries once", () => {
    const storage = makeStorage();
    let throwCount = 0;
    const wrapped: Storage = {
      ...storage,
      setItem: (k, v) => {
        throwCount += 1;
        if (throwCount === 1) throw new Error("QuotaExceeded");
        storage.setItem(k, v);
      },
    };
    const buffer = new LogRingBuffer(4, { key: "test", storage: wrapped });
    for (let i = 0; i < 4; i++) {
      buffer.push({
        level: "info",
        message: `m${i}`,
        timestamp: "2026-05-07T00:00:00.000Z",
      });
    }
    buffer.flush();
    expect(buffer.size()).toBe(2);
    const restored = new LogRingBuffer(4, { key: "test", storage });
    expect(restored.snapshot().map((e) => e.message)).toEqual(["m2", "m3"]);
  });

  function entry(message: string) {
    return {
      level: "info" as const,
      message,
      timestamp: "2026-05-07T00:00:00.000Z",
    };
  }

  function storedCharacters(storage: Storage): number {
    let total = 0;
    for (let i = 0; i < storage.length; i++) {
      total += storage.getItem(storage.key(i) ?? "")?.length ?? 0;
    }
    return total;
  }

  function countWrites(storage: Storage) {
    const written = { characters: 0 };
    const setItem = storage.setItem;
    storage.setItem = (k, v) => {
      written.characters += v.length;
      setItem(k, v);
    };
    return written;
  }

  it("writes a small part of a full buffer when one entry arrives", () => {
    const storage = makeStorage();
    const written = countWrites(storage);
    const buffer = new LogRingBuffer(5000, { key: "test", storage });
    for (let i = 0; i < 5000; i++) buffer.push(entry(`m${i}`));
    buffer.flush();

    written.characters = 0;
    buffer.push(entry("one more"));
    buffer.flush();

    expect(written.characters).toBeGreaterThan(0);
    expect(written.characters).toBeLessThan(storedCharacters(storage) / 20);
  });

  it("restores the newest entries after many flushes past capacity, and keeps storage bounded", () => {
    const storage = makeStorage();
    const buffer = new LogRingBuffer(250, { key: "test", storage });
    for (let i = 0; i < 1000; i++) {
      buffer.push(entry(`m${i}`));
      if (i % 7 === 0) buffer.flush();
    }
    buffer.flush();

    const restored = new LogRingBuffer(250, { key: "test", storage });
    expect(restored.snapshot()).toEqual(buffer.snapshot());
    expect(storage.length).toBeLessThanOrEqual(4);

    restored.push(entry("after reload"));
    restored.flush();
    const again = new LogRingBuffer(250, { key: "test", storage });
    expect(again.snapshot()).toEqual(restored.snapshot());
  });

  it("persists a change to an entry written by an earlier flush", () => {
    const storage = makeStorage();
    const buffer = new LogRingBuffer(500, { key: "test", storage });
    const changed = entry("shipped");
    buffer.push(changed);
    for (let i = 0; i < 300; i++) buffer.push(entry(`m${i}`));
    buffer.flush();

    Object.assign(changed, { delivered: true });
    buffer.entryChanged(changed);

    const restored = new LogRingBuffer(500, { key: "test", storage });
    expect(restored.snapshot()[0]).toEqual(changed);
  });

  it("starts empty, and clears what was stored, when a stored chunk is not the shape it was written in", () => {
    const storage = makeStorage();
    storage.setItem("test.0", JSON.stringify({ entries: [{ message: "a" }] }));
    const buffer = new LogRingBuffer(10, { key: "test", storage });
    expect(buffer.snapshot()).toHaveLength(0);
    expect(storage.getItem("test.0")).toBeNull();
  });

  it("starts empty, and clears what was stored, when the stored trail is corrupt", () => {
    const storage = makeStorage();
    const first = new LogRingBuffer(500, { key: "test", storage });
    for (let i = 0; i < 300; i++) first.push(entry(`m${i}`));
    first.flush();
    storage.setItem(storage.key(0) ?? "", "{");

    const restored = new LogRingBuffer(500, { key: "test", storage });
    expect(restored.snapshot()).toHaveLength(0);
    expect(storage.length).toBe(0);
  });

  it("survives a corrupt cache by dropping it", () => {
    const storage = makeStorage();
    storage.setItem("test.0", "{not json");
    const buffer = new LogRingBuffer(10, { key: "test", storage });
    expect(buffer.snapshot()).toHaveLength(0);
    expect(storage.getItem("test.0")).toBeNull();
  });
});
