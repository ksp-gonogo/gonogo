/**
 * The one line a delay rail's closed banner gives for the commands that did
 * not go through plainly, from how many are unconfirmed, failed and answered
 * after being unconfirmed. One state reads in full ("2 commands failed", "1
 * command unconfirmed", "1 unconfirmed command answered"). Several read as
 * "1 unconfirmed, 2 failed commands": unconfirmed, then failed, then
 * answered, the noun agreeing with the last count. A tile too small for the
 * full words reads "1 no reply, 2 failed, 1 answered". Empty when no state
 * has a command.
 */
export function commandSummary({
  unconfirmed,
  failed,
  answered,
  tiny,
}: {
  unconfirmed: number;
  failed: number;
  answered: number;
  tiny: boolean;
}): string {
  const states = [
    { count: unconfirmed, word: tiny ? "no reply" : "unconfirmed" },
    { count: failed, word: "failed" },
    { count: answered, word: "answered" },
  ].filter((state) => state.count > 0);
  if (tiny) {
    return states.map((state) => `${state.count} ${state.word}`).join(", ");
  }
  const noun = (count: number) => (count === 1 ? "command" : "commands");
  if (states.length > 1) {
    const last = states[states.length - 1];
    return `${states
      .map((state) => `${state.count} ${state.word}`)
      .join(", ")} ${noun(last.count)}`;
  }
  if (failed > 0) return `${failed} ${noun(failed)} failed`;
  if (unconfirmed > 0) return `${unconfirmed} ${noun(unconfirmed)} unconfirmed`;
  if (answered > 0) {
    return `${answered} unconfirmed ${noun(answered)} answered`;
  }
  return "";
}
