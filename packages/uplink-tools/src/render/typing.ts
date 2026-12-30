/** How much longer than one ordinary key a character takes to arrive. */
function weightOf(text: string, at: number): number {
  // A spread that is the same for the same place in a text, so a film is the same film twice.
  const uneven = ((at * 7919 + text.charCodeAt(at)) % 13) / 13;
  const newWord = text[at - 1] === " " ? 0.6 : 0;
  const newLine = text[at] === "\n" ? 2 : 0;
  return 0.6 + uneven * 0.8 + newWord + newLine;
}

/**
 * How many characters of `text` a person has typed once `share` of the time it
 * takes them has passed, from 0 to 1: uneven between keys, and slower at a new
 * word and a new line. Useful for making typing in a motion scene look typed.
 * Used by the render driver for an act with `type`.
 */
export function typedBy(text: string, share: number): number {
  if (share >= 1) return text.length;
  const weights = Array.from({ length: text.length }, (_, at) =>
    weightOf(text, at),
  );
  const due = share * weights.reduce((sum, w) => sum + w, 0);
  let spent = 0;
  for (let at = 0; at < text.length; at++) {
    spent += weights[at];
    if (spent > due) return at;
  }
  return text.length;
}
