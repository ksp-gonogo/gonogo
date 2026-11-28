import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { BannerStack } from "./BannerStack";
import { FabClusterProvider } from "./FabCluster";
import { FabClusterToggle } from "./FabClusterToggle";

/** Every rule the page's stylesheets hold whose selector or body mentions `needle`. */
function rulesMentioning(needle: string): string[] {
  const out: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules)) {
      if (rule.cssText.includes(needle)) out.push(rule.cssText);
    }
  }
  return out;
}

afterEach(() => {
  document.documentElement.removeAttribute("data-fab-cluster");
});

/** What a stylesheet text holds between the braces of the first rule whose selector holds `needle`. */
function styleText(): string {
  return Array.from(document.querySelectorAll("style"))
    .map((el) => el.textContent ?? "")
    .join("\n")
    .replace(/\s+/g, " ");
}

/** The length tokens.css gives `name`, following one level of indirection to a named length. */
function tokenLength(css: string, name: string): string {
  const direct =
    new RegExp(`${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim() ?? "";
  const via = /^var\((--[\w-]+)\)$/.exec(direct)?.[1];
  if (!via) return direct;
  return new RegExp(`${via}:\\s*([^;]+);`).exec(css)?.[1]?.trim() ?? "";
}

describe("FabClusterToggle with no theme mounted", () => {
  it("is fixed at the bottom right from the two tokens, with no top or left", () => {
    render(
      <FabClusterProvider>
        <FabClusterToggle />
      </FabClusterProvider>,
    );

    const button = screen.getByRole("button", { name: "Menu" });
    const rule = rulesMentioning(
      `.${button.classList[button.classList.length - 1]}`,
    )
      .join(" ")
      .replace(/\s+/g, " ");

    expect(rule).toContain("position: fixed");
    expect(rule).toMatch(/bottom: calc\(var\(--fab-edge\) \+/);
    expect(rule).toMatch(/right: calc\(var\(--fab-edge\) \+/);
    expect(rule).toContain("width: var(--fab-size)");
    expect(rule).toContain("height: var(--fab-size)");
    expect(rule).not.toMatch(/(^|[ ;{])top:/);
    expect(rule).not.toMatch(/(^|[ ;{])left:/);
  });

  it("registers both tokens with the value tokens.css gives them, so a page without the theme's variables still places it", () => {
    render(
      <FabClusterProvider>
        <FabClusterToggle />
      </FabClusterProvider>,
    );

    const css = styleText();
    const tokens = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../theme/src/tokens.css",
      ),
      "utf8",
    );

    for (const name of ["--fab-size", "--fab-edge"]) {
      const registered = new RegExp(
        `@property ${name} \\{ syntax: "<length>"; inherits: true; initial-value: ([^;]+);`,
      ).exec(css)?.[1];
      expect(
        registered,
        `${name} is not registered with an initial value`,
      ).toBeDefined();
      expect(registered).toBe(tokenLength(tokens, name));
    }
  });
});

describe("the open cluster and the banner stack", () => {
  it("marks the page while the cluster is open, and clears it when it closes", async () => {
    render(
      <>
        <FabClusterProvider>
          <FabClusterToggle />
        </FabClusterProvider>
        <BannerStack>
          <span>a banner</span>
        </BannerStack>
      </>,
    );

    expect(document.documentElement.hasAttribute("data-fab-cluster")).toBe(
      false,
    );
    await userEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(document.documentElement.getAttribute("data-fab-cluster")).toBe(
      "open",
    );
    await userEvent.keyboard("{Escape}");
    expect(document.documentElement.hasAttribute("data-fab-cluster")).toBe(
      false,
    );
  });

  it("hides the stack on a phone while the page is marked, in the stack's own rule", () => {
    render(
      <BannerStack>
        <span>a banner</span>
      </BannerStack>,
    );

    const css = rulesMentioning("data-fab-cluster").join(" ");

    expect(css).toContain("max-width: 640px");
    expect(css).toContain('data-fab-cluster="open"');
    expect(css).toContain("visibility: hidden");
  });
});
