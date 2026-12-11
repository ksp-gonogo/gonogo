import { render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { UplinkLoadFailureScreen } from "./UplinkLoadFailureScreen";

const failures = [
  {
    id: "widget-a",
    name: "Widget A",
    kind: "client" as const,
    why: "Its client could not be loaded: HTTP 404",
    fix: "Update the Uplink, or remove it from GameData.",
  },
  {
    id: "widget-b",
    name: "widget-b",
    kind: "assembly" as const,
    why: "The game could not start it: missing Foo",
    fix: null,
  },
];

describe("UplinkLoadFailureScreen", () => {
  it("names each failing Uplink with why, and the fix, with no way past", async () => {
    const { container } = render(
      <UplinkLoadFailureScreen audience="main" failures={failures} />,
    );
    expect(
      screen.getByRole("heading", {
        name: "Gonogo can't start",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Widget A")).toBeInTheDocument();
    expect(screen.getByText(/HTTP 404/)).toBeInTheDocument();
    expect(screen.getByText(/missing Foo/)).toBeInTheDocument();
    expect(
      screen.getByText(/Update the Uplink, or remove it from GameData/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it("shows a tagged Uplink's own words alone, with no fix line of Gonogo's", () => {
    render(
      <UplinkLoadFailureScreen
        audience="main"
        failures={[
          {
            id: "widget-c",
            name: "Widget C",
            kind: "reported",
            why: "Install the partner mod, then restart KSP",
            fix: null,
          },
        ]}
      />,
    );
    expect(
      screen.getByText("Install the partner mod, then restart KSP"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Update the/)).not.toBeInTheDocument();
  });

  describe("an Uplink that stopped while the game was running", () => {
    const why =
      "It stopped while the game was running: Collection was modified; enumeration operation may not execute.";
    const details =
      "Uplink: comms-contacts\nVersion: 1.4.0\nReason: Collection was modified";

    it("sends a part of Gonogo's report to Gonogo, with its details to copy", async () => {
      const user = userEvent.setup();
      const { container } = render(
        <UplinkLoadFailureScreen
          audience="main"
          failures={[
            {
              id: "comms-contacts",
              name: "comms-contacts",
              kind: "stopped",
              why,
              fix: "Restart KSP to start it again.",
              report: {
                to: "gonogo",
                url: "https://github.com/ksp-gonogo/gonogo/issues",
                details,
              },
            },
          ]}
        />,
      );
      expect(screen.getByText(why)).toBeInTheDocument();
      expect(
        screen.getByText("Restart KSP to start it again."),
      ).toBeInTheDocument();
      expect(screen.getByText(/Report it to Gonogo:/)).toBeInTheDocument();
      expect(
        screen.getByRole("link", {
          name: "github.com/ksp-gonogo/gonogo/issues",
        }),
      ).toHaveAttribute("href", "https://github.com/ksp-gonogo/gonogo/issues");
      expect(screen.queryByText(/GameData/)).not.toBeInTheDocument();
      await expectNoA11yViolations(container);

      await user.click(screen.getByRole("button", { name: "Copy details" }));
      expect(await navigator.clipboard.readText()).toBe(details);
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Copied" }),
        ).toBeInTheDocument(),
      );
    });

    it("sends another author's report to the repository it names", async () => {
      const { container } = render(
        <UplinkLoadFailureScreen
          audience="main"
          failures={[
            {
              id: "orbitLab",
              name: "Orbit Lab",
              kind: "stopped",
              why,
              fix: "Restart KSP to start it again. If it stops again, update the Uplink or remove it from GameData.",
              report: {
                to: "author",
                url: "https://github.com/a-mod-author/orbitLab",
                details,
              },
            },
          ]}
        />,
      );
      expect(screen.getByText(/Report it to its author:/)).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "github.com/a-mod-author/orbitLab" }),
      ).toHaveAttribute("href", "https://github.com/a-mod-author/orbitLab");
      expect(
        screen.getByRole("button", { name: "Copy details" }),
      ).toBeInTheDocument();
      await expectNoA11yViolations(container);
    });

    it("gives another author's report no link when it names no repository", async () => {
      const { container } = render(
        <UplinkLoadFailureScreen
          audience="main"
          failures={[
            {
              id: "orbitLab",
              name: "Orbit Lab",
              kind: "stopped",
              why,
              fix: "Restart KSP to start it again. If it stops again, update the Uplink or remove it from GameData.",
              report: { to: "author", url: null, details },
            },
          ]}
        />,
      );
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(screen.queryByText(/Report it to/)).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Copy details" }),
      ).toBeInTheDocument();
      await expectNoA11yViolations(container);
    });
  });

  it("tells a station the main screen cannot start, naming the Uplinks", async () => {
    const { container } = render(
      <UplinkLoadFailureScreen
        audience="station"
        failures={[{ id: "widget-a", name: "Widget A" }]}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "The host can't start" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Widget A")).toBeInTheDocument();
    expect(screen.queryByText(/GameData/)).not.toBeInTheDocument();
    await expectNoA11yViolations(container);
  });
});
