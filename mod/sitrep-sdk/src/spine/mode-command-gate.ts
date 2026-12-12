import { CommandErrorCode } from "../__generated__/error-codes";
import { commandRail } from "../commands";
import type { CommandGateStatus } from "./command-gate";
import { isDashboardTopic, type TelemetryOverlay } from "./overlay-context";

/**
 * Names what the screen shows in the sentence a gated control draws, by the
 * mode id of the overlay. A mode this table does not name reads as "another
 * mode".
 */
const SHOWN: Readonly<Record<string, string>> = {
  planning: "a predicted flight",
  replay: "a recording",
};

/**
 * The standing refusal of a command that is sent to a craft while the screen
 * shows a mode that answers for the craft, or `undefined` when the command goes
 * to the game as usual. A predicted flight or a recording has no craft in the
 * game to act on, so the control draws disabled with the reason as its tip and
 * a press sends nothing. Commands about the dashboard (`mode.`, `system.`,
 * `host.`, `settings.`) and commands the mod runs at once for the program
 * itself, or at home rather than at a craft, are not stopped. Used by
 * `useCommand`.
 *
 * @internal
 */
export function modeAnswersGate(
  overlay: Pick<TelemetryOverlay, "wholeCraft" | "mode"> | undefined,
  command: string,
): CommandGateStatus | undefined {
  if (!overlay?.wholeCraft) return undefined;
  if (isDashboardTopic(command)) return undefined;
  const rail = commandRail(command);
  // A command the declarations do not carry is treated as delayed, as the host does.
  if (rail?.meta === true || rail?.delayed === false) return undefined;
  return {
    command,
    blocked: true,
    undetermined: false,
    errorCode: CommandErrorCode.ModeUnavailable,
    reason: "mode-answers-craft",
    detail: `the screen shows ${SHOWN[overlay.mode] ?? "another mode"}, not the game`,
  };
}
