import { ScreenProvider } from "@ksp-gonogo/core";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { RADIO_REQUIRED_GLOBALS } from "@ksp-gonogo/sitrep-sdk/media";
import { DelayRailProvider } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { CommcastLog } from "../../src/commcast/CommcastLog";
import { CommcastLogProvider } from "../../src/commcast/CommcastLogContext";
import { RadioBackendProvider } from "../../src/commcast/radio/backend";
import {
  clipBytes,
  clipRadio,
  makeClip,
  SHORT_CLIP,
} from "../../src/commcast/radio/clips";
import type { CommsMessage } from "../../src/commcast/types";
import {
  StationIdentityProvider,
  StationIdentityService,
} from "../../src/stationIdentity";

/**
 * One message a Commcast scene's log holds, in the fixture's own words.
 * Instants are seconds relative to the scene's `ut`, negative in the past.
 */
interface HeldMessage {
  id: string;
  from: string;
  to: string[];
  authorName: string;
  authorSeat: "pilot" | "mission-control";
  body: string;
  sentAt: number;
  /** One-way seconds to the other end, frozen at send. */
  separationSeconds: number;
  /** Set on a message the other end has acknowledged, relative to `ut`. */
  ackedAt?: number;
  unread?: boolean;
}

/** The `_appScene` block of a Commcast fixture. */
interface CommcastSceneBlock {
  kind: "commcast";
  /** UT the scene is anchored at. Matches the fixture's pinned UT. */
  ut: number;
  /** The vantage the screen reads from. */
  vantage: string;
  /** What this station posts as. */
  stationName: string;
  seat: "main" | "pilot";
  outbox?: HeldMessage[];
  inbox?: HeldMessage[];
  /** Correspondent row to open once the scene has settled. */
  openThread?: string;
  /** Press New message, then pick these names and Open them. */
  compose?: { pick: string[]; open?: boolean };
  /** A transmission heard from this centre, still in progress. */
  radioFrom?: { id: string; name: string; seat: "pilot" | "mission-control" };
}

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      m.set(k, String(v));
    },
    removeItem: (k: string) => {
      m.delete(k);
    },
  } as Storage;
}

const frames = (): Promise<void> =>
  new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(() => r())),
  );

const tick = async (): Promise<void> => {
  await frames();
  await new Promise((r) => setTimeout(r, 16));
};

/** Clicks the enabled button whose label carries `text`, waiting for it to appear. */
async function click(
  root: HTMLElement,
  text: string,
  selector = "button",
): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const found = [...root.querySelectorAll<HTMLButtonElement>(selector)].find(
      (b) => !b.disabled && (b.textContent ?? "").includes(text),
    );
    if (found) {
      found.click();
      await tick();
      return;
    }
    await tick();
  }
  throw new Error(`Commcast scene: no enabled "${text}" control appeared`);
}

/** Every list row is a toggle, which is what tells a correspondent's row from a control carrying the same words. */
const ROW = "button[aria-pressed]";

function ut(block: CommcastSceneBlock, offset: number): Value<"ut"> {
  return value("ut", block.ut + offset);
}

function toMessage(block: CommcastSceneBlock, held: HeldMessage): CommsMessage {
  const ends = [...new Set([held.from, ...held.to])].sort();
  return {
    id: held.id,
    groupId: JSON.stringify(ends),
    to: ends,
    from: held.from,
    authorStationKey: `author-${held.from}`,
    authorName: held.authorName,
    authorSeat: held.authorSeat,
    sentUt: ut(block, held.sentAt),
    lastSentUt: ut(block, held.sentAt),
    attempts: 1,
    separationSeconds: value("s", held.separationSeconds),
    kind: "text",
    body: held.body,
  };
}

/** Walks the widget to the view the scene is about, by pressing the same controls an operator does. */
async function openView(
  root: HTMLElement,
  block: CommcastSceneBlock,
): Promise<void> {
  if (block.compose) {
    await click(root, "New message");
    for (const name of block.compose.pick) await click(root, name, ROW);
    if (block.compose.open === true) await click(root, "Open");
    return;
  }
  if (block.openThread !== undefined) {
    await click(root, block.openThread, ROW);
  }
}

/**
 * Builds the providers and the log a Commcast scene reads, from real state:
 * a real station identity, a real log seeded through its own snapshot, and the
 * radio running on a recorded clip. The widget, its hooks and the transmit and
 * receive paths are the shipped ones.
 */
export function commcastScene(
  raw: Record<string, unknown>,
  stream:
    | { store: { clock: { suspendFrames(): void; emitFrame(): void } } }
    | undefined,
) {
  const block = raw as unknown as CommcastSceneBlock;

  /*
   * The capability verdict is read once per mounted radio, off globals a
   * headless engine may lack. Forcing the globals the real detect reads keeps
   * the real detect in the path.
   */
  Object.defineProperty(globalThis, "isSecureContext", {
    configurable: true,
    value: true,
  });
  for (const name of RADIO_REQUIRED_GLOBALS) {
    if (!(name in globalThis)) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: class {},
      });
    }
  }
  // The local participant's station key comes off localStorage, so two runs agree on ids that change nothing visible.
  localStorage.clear();
  localStorage.setItem("gonogo.station.key", "render-probe-local");

  const identity = new StationIdentityService(
    memoryStorage(),
    block.stationName,
  );
  const log = new CommcastLog({
    screenKey: "render-probe",
    storage: memoryStorage(),
  });
  log.setVantage(block.vantage);

  const separationTo = (id: string, held: HeldMessage) =>
    id === held.from ? 0 : held.separationSeconds;
  log.replaceForTesting({
    outbox: (block.outbox ?? []).map((held) => {
      const msg = toMessage(block, held);
      return {
        msg,
        acks:
          held.ackedAt === undefined
            ? []
            : held.to
                .filter((id) => id !== held.from)
                .map((id) => ({
                  messageId: msg.id,
                  from: id,
                  stationKey: `author-${id}`,
                  seat: id.startsWith("vessel:")
                    ? ("pilot" as const)
                    : ("mission-control" as const),
                  atUt: ut(block, held.ackedAt ?? 0),
                  arrivedUt: ut(
                    block,
                    (held.ackedAt ?? 0) + separationTo(id, held),
                  ),
                })),
        deliveries: held.to
          .filter((id) => id !== held.from)
          .map((id) => ({
            to: id,
            separationSeconds: value("s", separationTo(id, held)),
            lastSentUt: msg.lastSentUt,
            attempts: 1,
            neverLeft: false,
          })),
      };
    }),
    inbox: (block.inbox ?? []).map((held, i) => ({
      ...toMessage(block, held),
      arrivedUt: ut(block, held.sentAt + held.separationSeconds),
      ...(held.unread === true ? { receivedSeq: i + 1 } : {}),
    })),
  });

  const radio = clipRadio(SHORT_CLIP);
  /*
   * The clock's own frame loop would pump the radio whenever the machine felt
   * like it. Suspended before anything subscribes, so the one `emitFrame` in
   * `afterEmits` is the only release and the render is the same on every run.
   */
  if (block.radioFrom) stream?.store.clock.suspendFrames();

  return {
    wrap(tree: ReactNode): ReactNode {
      return (
        <DelayRailProvider>
          <ScreenProvider value={block.seat}>
            <StationIdentityProvider service={identity}>
              <CommcastLogProvider log={log}>
                <RadioBackendProvider value={radio.backend}>
                  {tree}
                </RadioBackendProvider>
              </CommcastLogProvider>
            </StationIdentityProvider>
          </ScreenProvider>
        </DelayRailProvider>
      );
    },
    async afterEmits(root: HTMLElement): Promise<void> {
      await openView(root, block);
      if (block.radioFrom) {
        const from = block.radioFrom;
        const clip = makeClip("go for the burn", 25);
        const spoken = block.ut - 1000;
        for (let seq = 0; seq < 3; seq++) {
          log.receiveRadio({
            kind: "chunk",
            transmissionId: from.id,
            authorStationKey: `station-${from.id}`,
            to: [block.vantage, from.id],
            transmission: {
              id: from.id,
              groupId: `g-${from.id}`,
              from: from.id,
              authorStationKey: `station-${from.id}`,
              authorName: from.name,
              authorSeat: from.seat,
              startedUt: spoken,
              separationSeconds: null,
            },
            seq,
            ut: spoken,
            bytes: clipBytes(clip, seq),
            arrivedUt: spoken + 240,
          });
        }
        stream?.store.clock.emitFrame();
        await tick();
      }
    },
  };
}
