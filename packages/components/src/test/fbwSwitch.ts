import { screen, within } from "@ksp-gonogo/test-utils";

/** One side of fly-by-wire's switch. */
export async function fbwSide(side: "ARMED" | "OFF"): Promise<HTMLElement> {
  const group = await screen.findByRole("group", { name: "Fly-by-wire" });
  const [armed, off] = within(group).getAllByRole("button");
  return side === "ARMED" ? armed : off;
}

/** The side fly-by-wire's switch lights: null when neither is, undefined when the switch is not drawn. */
export function fbwLit(): "ARMED" | "OFF" | null | undefined {
  const group = screen.queryByRole("group", { name: "Fly-by-wire" });
  if (!group) return undefined;
  const [armed, off] = within(group)
    .getAllByRole("button")
    .map((side) => side.getAttribute("aria-pressed") === "true");
  if (armed) return "ARMED";
  return off ? "OFF" : null;
}
