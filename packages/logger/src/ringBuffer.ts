import type { LogEntry } from "./types.js";

/**
 * Fixed-size ring buffer for log entries. Captures every emitted entry,
 * including tag-gated entries the console suppresses: so operators can
 * download a rich trail even when they didn't pre-enable the relevant tag.
 *
 * Eviction: oldest-first, soft-capped via shift() rather than a circular
 * index. At the default capacity (5000) and roughly one push per ms under
 * heavy peer traffic, the shift cost stays negligible against the work
 * those logs were already doing.
 *
 * Persistence (opt-in): with a `persist` config the buffer mirrors itself
 * to sessionStorage on a 2 s interval and on `pagehide` so a hard refresh
 * preserves the trail. sessionStorage (not localStorage) is the right
 * scope: survives refresh in the same tab, doesn't bleed between tabs.
 *
 * The trail is stored in chunks of `CHUNK_SIZE` entries under `<key>.<n>`, and
 * a flush writes only the chunks that changed. A write holds the page thread
 * for as long as it takes, so rewriting a full buffer on every flush would
 * stall the page every interval.
 */
export interface PersistConfig {
  /** Storage key. */
  key: string;
  /** Storage to use. Defaults to globalThis.sessionStorage when present. */
  storage?: Storage;
  /** Flush cadence in ms. Defaults to 2000. */
  flushIntervalMs?: number;
}

const DEFAULT_FLUSH_MS = 2000;

/** Entries per stored chunk, and so the most a flush rewrites beyond what is new. */
const CHUNK_SIZE = 100;

/** One stored chunk: a run of entries and the sequence number of its first. */
interface StoredChunk {
  from: number;
  entries: LogEntry[];
}

export class LogRingBuffer {
  private readonly capacity: number;
  private entries: LogEntry[] = [];
  /** Sequence number the next pushed entry takes; the oldest held entry is `entries.length` below it. */
  private nextSeq = 0;
  /** Chunks holding a change that storage has not been given. */
  private readonly dirtyChunks = new Set<number>();
  /** The oldest chunk storage may still hold. */
  private oldestStoredChunk = 0;
  private readonly persist: { storage: Storage; key: string } | null;

  constructor(capacity = 5000, persist?: PersistConfig) {
    this.capacity = capacity;
    const storage = persist?.storage ?? defaultStorage();
    this.persist = persist && storage ? { storage, key: persist.key } : null;
    if (this.persist) {
      this.restore();
      const interval = persist?.flushIntervalMs ?? DEFAULT_FLUSH_MS;
      // Lifetime-of-page interval: the ring buffer is owned by the
      // ConsoleLogger singleton, so there's no dispose path; letting it
      // run for the page is fine.
      setInterval(() => this.flush(), interval);
      // pagehide is the most reliable "tab going away" event in browsers
      // (fires for refresh, navigation away, and tab close, beforeunload
      // doesn't always fire on mobile). Best-effort: skip wiring if we're
      // not in a browser-like global.
      const target = (
        globalThis as { addEventListener?: typeof addEventListener }
      ).addEventListener;
      if (typeof target === "function") {
        globalThis.addEventListener("pagehide", () => this.flush());
      }
    }
  }

  push(entry: LogEntry): void {
    this.entries.push(entry);
    const seq = this.nextSeq++;
    if (this.entries.length > this.capacity) this.entries.shift();
    if (this.persist) this.dirtyChunks.add(chunkOf(seq));
  }

  /** Persists a change made to an entry already in the buffer, which `push` did not see. */
  entryChanged(entry: LogEntry): void {
    if (!this.persist) return;
    const index = this.entries.lastIndexOf(entry);
    if (index < 0) return;
    this.dirtyChunks.add(chunkOf(this.firstSeq() + index));
    this.flush();
  }

  snapshot(): LogEntry[] {
    return this.entries.slice();
  }

  clear(): void {
    this.entries = [];
    if (this.persist) {
      this.removeStored();
      this.dirtyChunks.clear();
      this.oldestStoredChunk = chunkOf(this.nextSeq);
    }
  }

  size(): number {
    return this.entries.length;
  }

  /**
   * Write what changed to the persistent store immediately. Called
   * automatically every flush interval and on `pagehide`; exposed for tests
   * and any caller that wants a synchronous drain.
   */
  flush(): void {
    if (!this.persist || this.dirtyChunks.size === 0) return;
    try {
      this.writeChanges();
    } catch {
      // Quota exceeded is the only realistic failure here. Drop the older
      // half and try once more: losing some history beats the buffer
      // never persisting again for the rest of the session.
      this.entries = this.entries.slice(Math.floor(this.entries.length / 2));
      // The chunk the cut falls in still stores entries that were just dropped
      this.dirtyChunks.add(chunkOf(this.firstSeq()));
      try {
        this.writeChanges();
      } catch {
        // Give up; the chunks stay dirty so the next flush tries again.
      }
    }
  }

  private firstSeq(): number {
    return this.nextSeq - this.entries.length;
  }

  private writeChanges(): void {
    if (!this.persist) return;
    const { storage, key } = this.persist;
    const first = this.firstSeq();
    // Evicted chunks go first, which frees the room the writes may need
    while (this.oldestStoredChunk < chunkOf(first)) {
      storage.removeItem(`${key}.${this.oldestStoredChunk++}`);
    }
    for (const chunk of this.dirtyChunks) {
      const from = Math.max(chunk * CHUNK_SIZE, first);
      const to = Math.min((chunk + 1) * CHUNK_SIZE, this.nextSeq);
      if (from < to) {
        const stored: StoredChunk = {
          from,
          entries: this.entries.slice(from - first, to - first),
        };
        storage.setItem(`${key}.${chunk}`, JSON.stringify(stored));
      }
      this.dirtyChunks.delete(chunk);
    }
  }

  private storedChunks(): number[] {
    if (!this.persist) return [];
    const { storage, key } = this.persist;
    const prefix = `${key}.`;
    const chunks: number[] = [];
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (!name?.startsWith(prefix)) continue;
      const suffix = name.slice(prefix.length);
      if (/^\d+$/.test(suffix)) chunks.push(Number(suffix));
    }
    return chunks.sort((a, b) => a - b);
  }

  private removeStored(): void {
    if (!this.persist) return;
    const { storage, key } = this.persist;
    try {
      for (const chunk of this.storedChunks()) {
        storage.removeItem(`${key}.${chunk}`);
      }
    } catch {
      // ignore
    }
  }

  private restore(): void {
    if (!this.persist) return;
    const { storage, key } = this.persist;
    try {
      // Nothing reads the bare key, so a value there would only count against the quota
      storage.removeItem(key);
      const chunks = this.storedChunks();
      let restored: LogEntry[] = [];
      let end = 0;
      for (const chunk of chunks) {
        const raw = storage.getItem(`${key}.${chunk}`);
        if (!raw) continue;
        const stored: unknown = JSON.parse(raw);
        if (!isStoredChunk(stored)) {
          this.removeStored();
          return;
        }
        restored = restored.concat(stored.entries);
        end = stored.from + stored.entries.length;
      }
      this.entries = restored.slice(-this.capacity);
      this.nextSeq = end;
      this.oldestStoredChunk = chunks[0] ?? chunkOf(end);
    } catch {
      // Corrupt cache: drop it.
      this.removeStored();
    }
  }
}

// The entries themselves are taken as stored, since a malformed one still serialises back out and restore reads none of its fields
function isStoredChunk(value: unknown): value is StoredChunk {
  return (
    typeof value === "object" &&
    value !== null &&
    "from" in value &&
    typeof value.from === "number" &&
    "entries" in value &&
    Array.isArray(value.entries)
  );
}

function chunkOf(seq: number): number {
  return Math.floor(seq / CHUNK_SIZE);
}

function defaultStorage(): Storage | undefined {
  try {
    return (globalThis as { sessionStorage?: Storage }).sessionStorage;
  } catch {
    return undefined;
  }
}
