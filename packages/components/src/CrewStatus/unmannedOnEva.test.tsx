import { act, render, screen } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { CrewStatusComponent } from "./index";

const unmounts: Array<() => void> = [];

afterEach(() => {
  for (const unmount of unmounts) unmount();
  unmounts.length = 0;
});

function mount(kerbals: Array<Record<string, unknown>>) {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const { unmount } = render(
    <fixture.Provider>
      <CrewStatusComponent config={{}} id="crew" />
    </fixture.Provider>,
  );
  unmounts.push(unmount);
  act(() => {
    fixture.emit("vessel.crew", { count: 0, capacity: 3, crew: [] });
    fixture.emit("vessel.identity", { vesselId: "pod", vesselType: 0 });
    fixture.emit("eva.crew", { count: kerbals.length, kerbals });
  });
}

describe("Crew Status with the crew out on EVA", () => {
  it("does not call the vessel unmanned while a kerbal from it is outside", () => {
    mount([
      {
        kerbalVesselId: "bob-eva",
        parentVesselId: "pod",
        name: "Bob Kerman",
        loaded: true,
      },
    ]);
    expect(screen.getByText("1 on EVA")).toBeInTheDocument();
    expect(screen.queryByText(/unmanned/i)).not.toBeInTheDocument();
    expect(screen.getByText("No kerbals aboard")).toBeInTheDocument();
  });

  it("still says unmanned when nobody is outside", () => {
    mount([]);
    expect(screen.getByText("Unmanned, no kerbals aboard")).toBeInTheDocument();
  });
});
