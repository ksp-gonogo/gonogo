import { screen } from "@ksp-gonogo/sitrep-sdk/testing";

/** The Action Group paddle for a group: the pair of "ON" and "OFF" buttons named "Toggle <name>". */
export function paddleOf(name: string | RegExp): HTMLElement {
  return screen.getByRole("group", {
    name: typeof name === "string" ? `Toggle ${name}` : name,
  });
}

function sidesOf(name: string | RegExp) {
  const [on, off] = Array.from(
    paddleOf(name).querySelectorAll<HTMLButtonElement>("button"),
  );
  return { on, off };
}

/** The side the paddle lights, or null when neither is lit because the state is not known. */
export function litSide(name: string | RegExp): "ON" | "OFF" | null {
  const { on, off } = sidesOf(name);
  if (on.getAttribute("aria-pressed") === "true") return "ON";
  if (off.getAttribute("aria-pressed") === "true") return "OFF";
  return null;
}

/** The word the paddle is showing: "SENT" while a press is unanswered, else the lit side, else null. */
export function paddleWord(name: string | RegExp): string | null {
  const { on, off } = sidesOf(name);
  if (on.textContent?.startsWith("SENT") || off.textContent?.startsWith("SENT"))
    return "SENT";
  return litSide(name);
}

/** Everything written on the lit side, including its held caption, or null when neither side is lit. */
export function litText(name: string | RegExp): string | null {
  const { on, off } = sidesOf(name);
  const side = litSide(name);
  if (side === null) return null;
  return (side === "ON" ? on : off).textContent;
}

/** Whether the paddle's state has a held or modelled mark on its lit side. */
export function paddleMark(name: string | RegExp): Element | null {
  return paddleOf(name).querySelector("[data-held-mark]");
}

/** Clicks the side that is not lit ("ON" when neither is), as the old toggle's press did. */
export function pressOpposite(name: string | RegExp): void {
  const { on, off } = sidesOf(name);
  (litSide(name) === "ON" ? off : on).click();
}

/** Clicks one named side. */
export function pressSide(name: string | RegExp, side: "ON" | "OFF"): void {
  const { on, off } = sidesOf(name);
  (side === "ON" ? on : off).click();
}
