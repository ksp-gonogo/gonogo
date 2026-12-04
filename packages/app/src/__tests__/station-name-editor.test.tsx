import { useScreenName } from "@ksp-gonogo/sitrep-sdk";
import { fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { ScopedStationIdentity, StationNameEditor } from "../stationIdentity";

function Name() {
  return <span data-testid="screen-name">{useScreenName() ?? "none"}</span>;
}

describe("StationNameEditor on a main screen", () => {
  it("keeps the screen named Mission Control when the chip showing a crewed vessel's centre name is opened and left", () => {
    globalThis.localStorage.clear();
    render(
      <ScopedStationIdentity
        defaultName="Mission Control"
        seat="mission-control"
      >
        <StationNameEditor compact shownAs="Kerbal X" />
        <Name />
      </ScopedStationIdentity>,
    );
    expect(screen.getByTestId("screen-name").textContent).toBe(
      "Mission Control",
    );

    fireEvent.click(screen.getByText("Kerbal X"));
    fireEvent.blur(screen.getByDisplayValue("Kerbal X"));

    expect(screen.getByTestId("screen-name").textContent).toBe(
      "Mission Control",
    );
    expect(globalThis.localStorage.getItem("gonogo.station.name")).toBeNull();
  });

  it("still takes a name the operator types", () => {
    globalThis.localStorage.clear();
    render(
      <ScopedStationIdentity
        defaultName="Mission Control"
        seat="mission-control"
      >
        <StationNameEditor compact shownAs="Kerbal X" />
        <Name />
      </ScopedStationIdentity>,
    );
    fireEvent.click(screen.getByText("Kerbal X"));
    const input = screen.getByDisplayValue("Kerbal X");
    fireEvent.change(input, { target: { value: "Guidance" } });
    fireEvent.blur(input);
    expect(screen.getByTestId("screen-name").textContent).toBe("Guidance");
  });
});
