import type {
  CommandGate,
  CommandGateReport,
  GateVerdict,
  LimitBreach,
} from "../__generated__/contract";
import { GateOutcome } from "../__generated__/contract";
import { CommandErrorCode } from "../__generated__/error-codes";

/**
 * What the mod says about a command before anyone sends it, shaped for the
 * control that has to draw itself. {@link UseCommandResult.gate} carries it.
 *
 * It carries the same `errorCode`, `breach` and `detail` a refusal does, so a
 * control can say "the game will refuse this" in the same words it uses for
 * "the game refused this". Useful for showing the operator that a command will
 * be refused before they press it. Returned by `selectCommandGate`.
 *
 * @category Commands
 */
export interface CommandGateStatus {
  /**
   * The game checked this command's requirements and they fail. The control
   * should say so rather than wait to be pressed. It is `false` when the
   * answer depends on the arguments the command is given, since there is
   * nothing to say in advance then.
   */
  blocked: boolean;
  /**
   * The mod could not check this command's requirements at all, for instance
   * while a save is still loading or between scenes. This is not a refusal and
   * must not be drawn as one: it is no judgement about the command, so render
   * the control as you would an ungated one, live and pressable. The dispatch
   * still decides, and a refusal then names itself. `detail` says why, for a
   * diagnostic surface.
   */
  undetermined: boolean;
  /**
   * A requirement the game does not enforce is not met, such as a mod's own
   * rule about who may fly a craft. Not a refusal: the control stays live at
   * any delay and the command is sent when pressed. `detail` says what is not
   * met, for the control to show beside it. Never set with `blocked`.
   */
  advisory?: boolean;
  /** The command this is about, so the reason can be shown beside the control it concerns. */
  command: string;
  /** Which authority said no. `CommandErrorCode.ModeUnavailable` when the evaluator named none. */
  errorCode: CommandErrorCode;
  /** The refinement's id, when the evaluator named one more specific than `errorCode`. */
  reason?: string;
  /** The comparison behind a numeric refusal, when there is one. */
  breach?: LimitBreach;
  /** The game's own words, when it had any: quoted, never parsed. */
  detail?: string;
}

/**
 * The gate reports of the live and the two delayed gate topics as one, so a
 * command is looked up in whichever carries it. `undefined` while none has
 * arrived. Used by {@link useCommand}.
 *
 * @internal
 */
export function mergeGateReports(
  ...reports: readonly (CommandGateReport | null | undefined)[]
): CommandGateReport | undefined {
  // The wire withdraws a report with a null payload, as it does for the vessel that has just become active.
  const present = reports.filter(
    (report): report is CommandGateReport => report != null,
  );
  if (present.length <= 1) return present[0];
  return {
    gates: present.flatMap((report) => report.gates),
    channels: present.flatMap((report) => report.channels),
  };
}

/**
 * This command's entry in the published gate set, or `undefined` when there is
 * none.
 *
 * `undefined` covers three different situations and deliberately does not
 * distinguish them, because a control does the same thing in all three: the
 * command declares no requirements, the stream is not carrying
 * `system.uplink.gates`, or nothing is connected. In every case the client
 * knows nothing about this command in advance, so the fallback is to behave as
 * though there were no gate channel at all rather than to guess.
 *
 * Useful for disabling a control and saying why before the operator presses it.
 * Used by {@link useCommand}.
 *
 * Never treat a Pass as permission. The snapshot is up to one sampling
 * interval old and the dispatch re-evaluates the same gates against live state;
 * this exists to say no in advance, never to say yes.
 */
export function selectCommandGate(
  report: CommandGateReport | undefined,
  command: string,
  args?: unknown,
): CommandGateStatus | undefined {
  const entry = report?.gates.find((gate) => gate.command === command);
  if (!entry) return undefined;
  const item = itemVerdict(entry, args);
  return toGateStatus(item ?? entry.verdict, command);
}

/**
 * Whether the report holds a verdict for the very item a call names, rather
 * than only the command's own. Used by {@link useCommand} to tell a published
 * answer about these arguments from the general one.
 *
 * @internal
 */
export function hasItemVerdict(
  report: CommandGateReport | undefined,
  command: string,
  args: unknown,
): boolean {
  const entry = report?.gates.find((gate) => gate.command === command);
  return entry !== undefined && itemVerdict(entry, args) !== undefined;
}

/**
 * The value naming the item a call refers to under one item set. A set keyed on
 * one argument names its items by that argument's value. One keyed on several
 * (a part and an experiment) has their names joined with `+`, and names an item
 * by the values joined with the unit separator, in the same order.
 */
function itemKey(
  argument: string,
  named: Record<string, unknown>,
): string | undefined {
  const values: string[] = [];
  for (const name of argument.split("+")) {
    const value = named[name];
    if (typeof value !== "string" && typeof value !== "number")
      return undefined;
    values.push(String(value));
  }
  return values.join("\u001f");
}

/**
 * The verdict for the items a call names, when the gate depends on which item
 * that is and the mod published one. Each item set is keyed on its own
 * argument (a launch has a site and a vehicle), and the first set holding a
 * verdict for the value the call names under its argument decides. A call that
 * names no published item gets nothing here and falls back to the command's
 * own verdict, which is then an Abstain: a live control.
 */
function itemVerdict(
  entry: CommandGate,
  args: unknown,
): GateVerdict | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const named = args as Record<string, unknown>;
  for (const set of entry.itemSets ?? []) {
    const key = itemKey(set.argument, named);
    if (key === undefined) continue;
    const found = set.items.find((item) => item.value === key);
    if (found) return found.verdict;
  }
  return undefined;
}

/**
 * Returns one gate verdict as a {@link CommandGateStatus}, the form a control
 * reads. Useful for a widget that holds a verdict directly, such as one of a
 * gate's items, and wants to tell the operator the game will refuse it.
 */
export function toGateStatus(
  verdict: GateVerdict,
  command: string,
): CommandGateStatus {
  return {
    command,
    blocked: verdict.outcome === GateOutcome.Fail,
    undetermined: verdict.outcome === GateOutcome.Unknown,
    ...(verdict.outcome === GateOutcome.Advise ? { advisory: true } : {}),
    errorCode: verdict.errorCode ?? CommandErrorCode.ModeUnavailable,
    reason: verdict.reason,
    breach: verdict.breach ?? undefined,
    detail: verdict.detail || undefined,
  };
}
