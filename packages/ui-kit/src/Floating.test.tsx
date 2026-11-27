import { act, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { Floating } from "./Floating";
import { ModalProvider, useModal } from "./Modal";
import { expectNoA11yViolations } from "./testing";

function Menu() {
  return (
    <Floating anchor={{ x: 10, y: 10 }}>
      <div role="menu" aria-label="Layout actions" />
    </Floating>
  );
}

function OpensMenuInModal() {
  const { open } = useModal();
  return (
    <button type="button" onClick={() => open(<Menu />, { title: "Layouts" })}>
      open
    </button>
  );
}

describe("Floating", () => {
  it("draws over the page from the document body outside a dialog", async () => {
    const { container } = render(<Menu />);

    expect(screen.getByRole("menu").parentElement?.parentElement).toBe(
      document.body,
    );
    await expectNoA11yViolations(container);
  });

  it("draws in the dialog's own layer when opened from inside a dialog, so the dialog cannot cover it", async () => {
    render(
      <ModalProvider>
        <OpensMenuInModal />
      </ModalProvider>,
    );

    await act(async () => screen.getByRole("button", { name: "open" }).click());

    const layer = screen.getByRole("dialog", { name: "Layouts" }).parentElement;
    expect(layer).not.toBe(document.body);
    expect(layer?.contains(screen.getByRole("menu"))).toBe(true);
  });
});
