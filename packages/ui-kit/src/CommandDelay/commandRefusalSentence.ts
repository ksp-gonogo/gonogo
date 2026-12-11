import {
  CommandErrorCode,
  commandRefusalSubject,
  describeErrorCode,
  type LimitBreach,
} from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "../units";
import type { RailTags } from "./railTags";

/**
 * One refused dispatch, as much of it as the sentence needs. The entries in
 * `useCommand`'s `refusals` satisfy it, and so does one built by hand. Taken by
 * {@link commandRefusalSentence} and {@link commandGateSentence}.
 * Useful for writing the sentence that tells the operator a command was
 * refused.
 *
 * @category CommandDelay
 */
export interface CommandRefusalLike {
  /** Why the command was refused, as one of the root codes every Uplink shares, such as
   * `CommandErrorCode.InsufficientFunds`, whose string value (the one on the
   * wire) is `"insufficientFunds"`. */
  errorCode: CommandErrorCode;
  /**
   * The refinement's id, when the refusal was more specific than its root
   * `errorCode`. A refinement is a narrower reason an Uplink declares under a
   * root code, such as a particular kind of `wrongState`; a client that does
   * not know it still reads the root. An Uplink declares one in C# with
   * `Refine` on the root `RefusalCode`, as `owner.name`.
   */
  reason?: string;
  /** The command id that was dispatched, e.g. `career.facility.upgrade`. */
  command?: string;
  /** The args it was dispatched with. */
  args?: unknown;
  /** The dispatch's own operator-facing description, when it carried one. */
  label?: string;
  /** The limit and the actual behind the reason, when the mod sent them. */
  breach?: LimitBreach;
  /**
   * The refusal in the game's own words, when the game gave any: a
   * strategy's own reason, a pre-flight check's warning title. Used in place
   * of the kit's own clause, since it arrives localised and follows the game.
   */
  detail?: string;
}

/**
 * A refusal a surface can render: the text's inputs plus the dispatch's own
 * `requestId`, which keys the box and is what `dismiss` takes. Used by the panel
 * delay rail and {@link CommandList}.
 *
 * @category CommandDelay
 */
export interface CommandRefusalEntry extends CommandRefusalLike {
  /** The dispatch's `requestId`, which keys the box and is what `dismiss` takes. */
  id: string;
}

/**
 * One refused dispatch as the rail renders it: the refusal itself, plus the two
 * things only the registering handle knows, its stable id and the command's
 * rail axes. Taken by {@link CommandList}.
 * Useful for telling the operator, on the panel's delay rail, which commands
 * were refused and why.
 *
 * @category CommandDelay
 */
export interface RailRefusal extends CommandRefusalEntry {
  /**
   * The command's three axes. Only the mark is read: a discrete command gets
   * its in-flight glyph tile, a continuous one its text label.
   */
  tags: RailTags;
}

/** A number as it is written beside its unit (`253,000f`, `16`), through `units.ts` so funds read the same everywhere. */
function quantity(value: number, unit: string): string {
  return writeQuantity({ magnitude: value, unit });
}

/** The clause after the colon, or `null` when this arm needs numbers it did not get; never an invented "0 of 0". */
function comparison(
  errorCode: CommandErrorCode,
  breach: LimitBreach,
): string | null {
  const { limit, actual, unit } = breach;
  // `== null`: the wire writes an explicit JSON null for a breach with no numbers.
  if (limit == null || actual == null) return null;

  switch (errorCode) {
    case CommandErrorCode.LimitReached: {
      // Names the facility, since the operator's next move is at that building.
      const what = readableQuantity(breach.quantity);
      const counts = `${quantity(actual, unit)} of ${quantity(limit, unit)}`;
      return breach.facilityName
        ? `the ${breach.facilityName} holds ${counts} ${what}`
        : `it holds ${counts} ${what}`;
    }
    case CommandErrorCode.AlreadyAtMaximum:
      return `it is already at ${breach.quantity || "level"} ${quantity(actual, unit)} of ${quantity(limit, unit)}`;
    case CommandErrorCode.InsufficientFunds:
      // Actual is the price and Limit is the balance; the game's own readouts drop the fraction of funds.
      return `it costs ${quantity(Math.trunc(actual), unit)} and funds are ${quantity(Math.trunc(limit), unit)}`;
    case CommandErrorCode.InsufficientScience:
      return `it costs ${quantity(actual, unit)} and science is ${quantity(limit, unit)}`;
    default:
      return null;
  }
}

/** `activeCrew` -> `active crew`: a camelCase id inside a sentence reads as a leaked variable. */
function readableQuantity(quantityId: string): string {
  return quantityId.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}

/** The sentence a code was declared with, or `null` when nothing this client knows declares it. */
function declaredSentence(id: string | undefined): string | null {
  return (id && describeErrorCode(id)?.sentence) || null;
}

/**
 * The game's own words as a mid-sentence clause: trimmed, trailing full stop
 * dropped. Case is never folded, which would damage KSP's proper nouns.
 */
function said(detail: string | undefined): string | null {
  const trimmed = detail?.trim().replace(/\.$/, "");
  return trimmed ? trimmed : null;
}

/**
 * The sentence shown to the operator when the game refuses a command:
 *
 *     Hire Valentina Kerman refused: the Astronaut Complex holds 16 of 16 active crew.
 *     Upgrade Launch Pad refused: it is already at tier 3 of 3.
 *     Upgrade Launch Pad refused: it costs 253,000f and funds are 189,412f.
 *
 * The command and its args name the subject, the refusal code picks the
 * clause (a refinement's own sentence ahead of its root's), and the
 * `LimitBreach` supplies the numbers, written as {@link Unit} writes them.
 * Useful for telling the operator why the game refused a command. Used by
 * {@link Button} and {@link CommandList}, which show it when a command
 * of theirs is refused.
 *
 * Names are user-supplied and unbounded, so render the sentence where it can
 * wrap: truncating it cuts the numbers off the end.
 *
 * @category CommandDelay
 */
export function commandRefusalSentence(refusal: CommandRefusalLike): string {
  return sentence(refusal, "refused");
}

/**
 * What the operator reads when the game will refuse a command that has not been
 * pressed yet:
 *
 *     Hire Valentina Kerman unavailable: the Astronaut Complex holds 16 of 16 active crew.
 *     Recover unavailable: the craft is throttled up.
 *
 * The same clause as {@link commandRefusalSentence}, so a control never says
 * one thing before the press and another after. "Unavailable" because nothing
 * has been asked yet: a gate is a condition that holds. Useful for telling the
 * operator, before they press, why a command is unavailable. Used by
 * {@link Button}.
 *
 * @category CommandDelay
 */
export function commandGateSentence(gate: CommandRefusalLike): string {
  return sentence(gate, "unavailable");
}

/**
 * The sentence for a command the mod expects the game to refuse, which the
 * operator may still send: "Upgrade Launch Pad likely to be refused: vessels are
 * on this facility: Kerbal X." Used by a command control for its tip.
 */
export function commandAdviceSentence(gate: CommandRefusalLike): string {
  return sentence(gate, "likely to be refused");
}

/**
 * The sentence for a command whose advisory requirement is not met, which the
 * game does not enforce: "Launch Kerbal X: Jebediah Kerman has no proficiency
 * training for the Mk1 Pod." Used by a command control for its tip.
 */
export function commandAdvisorySentence(gate: CommandRefusalLike): string {
  return sentence(gate, null);
}

function sentence(refusal: CommandRefusalLike, verb: string | null): string {
  const subject = commandRefusalSubject(refusal);
  const clause =
    (refusal.breach ? comparison(refusal.errorCode, refusal.breach) : null) ??
    // What the game itself said, ahead of anything declared.
    said(refusal.detail) ??
    declaredSentence(refusal.reason) ??
    declaredSentence(refusal.errorCode) ??
    // An id nothing declares is not prose, but it beats a bare "refused." with nothing after it.
    refusal.reason ??
    refusal.errorCode;
  if (verb === null) {
    return subject
      ? `${subject}: ${clause}.`
      : `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;
  }
  return subject
    ? `${subject} ${verb}: ${clause}.`
    : `${verb.charAt(0).toUpperCase()}${verb.slice(1)}: ${clause}.`;
}
