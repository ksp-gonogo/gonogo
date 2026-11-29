import { fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { Disclosure } from "./Disclosure";

describe("Disclosure", () => {
  it("is collapsed by default and toggles the panel on click", () => {
    render(
      <Disclosure label="Delay">
        <span>4.5 s one-way</span>
      </Disclosure>,
    );
    const trigger = screen.getByRole("button", { name: "Delay" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("4.5 s one-way")).toBeNull();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("4.5 s one-way")).toBeInTheDocument();
  });

  it("starts expanded under defaultOpen, and still closes", () => {
    render(
      <Disclosure label="Crew" defaultOpen>
        <span>7 aboard</span>
      </Disclosure>,
    );
    const trigger = screen.getByRole("button", { name: "Crew" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("7 aboard")).toBeInTheDocument();

    // Open at mount is a starting position, not a lock.
    fireEvent.click(trigger);
    expect(screen.queryByText("7 aboard")).toBeNull();
  });

  it("follows `open` where the caller holds it, asking for each change", () => {
    const asked: boolean[] = [];
    const panel = (open: boolean) => (
      <Disclosure
        label="Coverage"
        open={open}
        onOpenChange={(next) => asked.push(next)}
      >
        <span>40 %</span>
      </Disclosure>
    );
    const { rerender } = render(panel(true));
    const trigger = screen.getByRole("button", { name: "Coverage" });
    expect(screen.getByText("40 %")).toBeInTheDocument();

    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(asked).toEqual([false, false]);
    expect(screen.getByText("40 %")).toBeInTheDocument();

    rerender(panel(false));
    expect(screen.queryByText("40 %")).toBeNull();
    fireEvent.click(trigger);
    expect(asked).toEqual([false, false, true]);
  });

  it("closes on Escape and returns focus to the trigger", () => {
    render(
      <Disclosure label="Delay">
        <span>detail</span>
      </Disclosure>,
    );
    const trigger = screen.getByRole("button", { name: "Delay" });
    fireEvent.click(trigger);
    expect(screen.getByText("detail")).toBeInTheDocument();
    // Escape closes it and returns focus to the trigger.
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByText("detail")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("labels the trigger with aria-label when the label is a non-text node", () => {
    render(
      <Disclosure
        aria-label="Explorer signal"
        label={<svg aria-hidden="true" />}
      >
        <span>detail</span>
      </Disclosure>,
    );
    expect(
      screen.getByRole("button", { name: "Explorer signal" }),
    ).toBeInTheDocument();
  });

  it("has no accessible violations, open or closed", async () => {
    const { container } = render(
      <Disclosure label="Delay">
        <span>detail</span>
      </Disclosure>,
    );
    await expectNoA11yViolations(container);
    fireEvent.click(screen.getByRole("button", { name: "Delay" }));
    await expectNoA11yViolations(container);
  });

  it("asButton renders the trigger as a real button, toggling the same way", () => {
    render(
      <Disclosure
        variant="inline"
        chevron={false}
        asButton
        label={(open) => (open ? "Hide detail" : "Show detail")}
        aria-label="Show rate breakdown for Water"
      >
        <span>ledger</span>
      </Disclosure>,
    );
    const trigger = screen.getByRole("button", {
      name: "Show rate breakdown for Water",
    });
    // The kit's ghost Button, so the trigger shares the bordered button chrome.
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveTextContent("Show detail");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveTextContent("Hide detail");
    expect(screen.getByText("ledger")).toBeInTheDocument();
  });

  it("buttonSize sm renders a compact, normal-case trigger (not the tracked-out md chrome)", () => {
    render(
      <Disclosure
        variant="inline"
        chevron={false}
        asButton
        buttonSize="sm"
        label={(open) => (open ? "Hide detail" : "Show detail")}
        aria-label="Show rate breakdown for Water"
      >
        <span>ledger</span>
      </Disclosure>,
    );
    const trigger = screen.getByRole("button", {
      name: "Show rate breakdown for Water",
    });
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveTextContent("Show detail");
    const styles = getComputedStyle(trigger);
    expect(styles.textTransform).toBe("none");
  });

  it("asButton has no accessible violations, open or closed", async () => {
    const { container } = render(
      <Disclosure
        variant="inline"
        chevron={false}
        asButton
        label={(open) => (open ? "Hide detail" : "Show detail")}
        aria-label="Show rate breakdown for Water"
      >
        <span>ledger</span>
      </Disclosure>,
    );
    await expectNoA11yViolations(container);
    fireEvent.click(
      screen.getByRole("button", { name: "Show rate breakdown for Water" }),
    );
    await expectNoA11yViolations(container);
  });
});
