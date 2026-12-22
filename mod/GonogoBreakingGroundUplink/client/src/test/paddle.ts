import { screen } from "@ksp-gonogo/sitrep-sdk/testing";

/** A flag's paddle: the pair of "ON" and "OFF" buttons named "Toggle <name>". */
export function findPaddle(name: string): Promise<HTMLElement> {
  return screen.findByRole("group", { name: `Toggle ${name}` });
}

/** One side of a paddle. */
export function sideOf(
  paddle: HTMLElement,
  side: "ON" | "OFF",
): HTMLButtonElement {
  const [on, off] = Array.from(
    paddle.querySelectorAll<HTMLButtonElement>("button"),
  );
  return side === "ON" ? on : off;
}

/** The side a paddle lights, or null when neither is lit because the state is not known. */
export function litSide(paddle: HTMLElement): "ON" | "OFF" | null {
  if (sideOf(paddle, "ON").getAttribute("aria-pressed") === "true") return "ON";
  if (sideOf(paddle, "OFF").getAttribute("aria-pressed") === "true")
    return "OFF";
  return null;
}

/** The word written on the side a paddle lights, or null when neither is lit. */
export function litText(paddle: HTMLElement): string | null {
  const side = litSide(paddle);
  return side === null ? null : sideOf(paddle, side).textContent;
}
