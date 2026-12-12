import { act, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { useState } from "react";
import { createPortal } from "react-dom";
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

  it("draws in the dialog's layer when its content is portalled into the dialog from outside it", async () => {
    const host = document.createElement("div");
    function MovesIntoDialog() {
      const { open } = useModal();
      const [menuOpen, setMenuOpen] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => open(<Slot />, { title: "Expanded" })}
          >
            expand
          </button>
          <button type="button" onClick={() => setMenuOpen(true)}>
            menu
          </button>
          {createPortal(menuOpen ? <Menu /> : null, host)}
        </>
      );
    }
    function Slot() {
      return (
        <div
          ref={(el) => {
            el?.appendChild(host);
          }}
        />
      );
    }
    /* jsdom does no hit testing, so the element under the anchor is the slot the host sits in. */
    const original = document.elementFromPoint;
    document.elementFromPoint = () => host;
    render(
      <ModalProvider>
        <MovesIntoDialog />
      </ModalProvider>,
    );

    await act(async () =>
      screen.getByRole("button", { name: "expand" }).click(),
    );

    await act(async () => screen.getByRole("button", { name: "menu" }).click());

    const layer = screen.getByRole("dialog", {
      name: "Expanded",
    }).parentElement;
    expect(layer?.contains(screen.getByRole("menu"))).toBe(true);
    document.elementFromPoint = original;
  });
});
