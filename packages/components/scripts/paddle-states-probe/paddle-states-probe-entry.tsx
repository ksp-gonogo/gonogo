/**
 * Standalone probe that draws one commanded control in one state: the Action
 * Group's toggle button or its paddle. The driver is `render-paddle-states`.
 */
import {
  bindCommand,
  bindValue,
  railTagsForCommand,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type CommandButtonHandle,
  CommandedPaddle,
  type CommandReplyLike,
  DelayRailProvider,
  ToggleButton,
  useCommandControl,
} from "@ksp-gonogo/ui-kit";
import { createRoot, type Root } from "react-dom/client";

import type { Control, PaddleState } from "./states";

export interface CellPayload {
  control: Control;
  state: PaddleState;
}

let activeRoot: Root | null = null;

const ROW = {
  id: "r1",
  label: "Toggle RCS",
  command: "vessel.control.setRcs",
  predictedPhase: "awaiting-reply",
  dispatchedAt: 0,
  oneWaySeconds: 8,
  args: { enabled: true },
} as never;

function handleFor(state: PaddleState): CommandButtonHandle {
  const never = () => new Promise<CommandReplyLike>(() => {});
  const refuse = () =>
    Promise.reject(
      Object.assign(new Error("refused"), {
        code: "E_REFUSED",
        errorCode: "wrongState",
        detail: "the vessel is not controllable",
      }),
    );
  const lose = () =>
    Promise.reject(Object.assign(new Error("lost"), { code: "E_LOST" }));
  const handle: CommandButtonHandle = {
    dangerouslySendWithoutInput:
      state === "refused" ? refuse : state === "lost" ? lose : never,
    inFlight:
      state === "modelled"
        ? [ROW]
        : state === "held-command"
          ? [
              {
                ...(ROW as object),
                held: true,
                predictedPhase: "held",
              } as never,
            ]
          : [],
    tags: railTagsForCommand("vessel.control.setRcs"),
    effectiveDelaySeconds: 10,
    streamDown: state === "stream-down",
    status:
      state === "sent"
        ? { phase: "in-flight", requestId: "r1", etaConfirm: 0 }
        : undefined,
    gate:
      state === "blocked"
        ? {
            blocked: true,
            errorCode: "wrongState",
            detail: "the vessel is not controllable",
          }
        : undefined,
    gateStopsPress: state === "blocked" ? true : undefined,
    with(args, options) {
      return bindCommand(this, args, options);
    },
    toArgs(toArgs, options) {
      return bindValue(this, toArgs, options);
    },
  };
  return handle;
}

/** The state the vessel last reported for each scenario. */
function readingFor(state: PaddleState): boolean | null {
  if (state === "unknown") return null;
  if (state === "off" || state === "sent" || state === "refused") return false;
  if (state === "lost" || state === "modelled") return false;
  if (state === "held-command") return false;
  return true;
}

const word = (shown: unknown) =>
  shown === true ? "ON" : shown === false ? "OFF" : "-";

function Cell({ control, state }: CellPayload) {
  const handle = handleFor(state);
  const reading = readingFor(state);
  const unavailable =
    state === "unavailable"
      ? "The action group can't fire right now"
      : state === "stream-down"
        ? "Not connected to the mod. Nothing can be sent"
        : null;
  const marking =
    state === "held-reading"
      ? { kind: "held" as const, caption: "Last known 12 s ago" }
      : null;
  const advise = state === "at-risk" ? "No signal" : null;
  const toggle = {
    state: reading,
    name: "RCS",
    word,
    words: ["ON", "OFF"],
    args: (base: unknown) =>
      typeof base === "boolean" ? { enabled: !base } : undefined,
    unavailable,
    marking,
  };
  const ctrl = useCommandControl({
    command: handle.with(undefined, { label: "Toggle RCS" }),
    toggle,
    advise,
  });
  if (control === "button") {
    return (
      <ToggleButton
        size="sm"
        command={ctrl}
        aria-label="Toggle RCS"
        data-act=""
      />
    );
  }
  return (
    <CommandedPaddle
      control={ctrl}
      on={handle.with({ enabled: true }, { label: "Toggle RCS" })}
      off={handle.with({ enabled: false }, { label: "Toggle RCS" })}
      aria-label="Toggle RCS"
    />
  );
}

async function renderCell(payload: CellPayload): Promise<void> {
  const root = document.getElementById("root");
  if (!root) throw new Error("Paddle states probe: #root missing");
  activeRoot?.unmount();
  root.innerHTML = "";
  activeRoot = createRoot(root);
  activeRoot.render(
    <DelayRailProvider>
      <Cell {...payload} />
    </DelayRailProvider>,
  );
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  await new Promise<void>((r) => setTimeout(r, 200));
}

declare global {
  interface Window {
    __renderCell: typeof renderCell;
  }
}

window.__renderCell = renderCell;
