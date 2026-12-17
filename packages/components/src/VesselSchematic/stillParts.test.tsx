import { render } from "@ksp-gonogo/test-utils";
import { describe, expect, it, vi } from "vitest";
import { drawnProps } from "../test/drawnProps";
import { ShipDiagram } from "./ShipDiagram";
import { ShipPartGroup } from "./ShipPartGroup";
import type { VesselSchematicPart } from "./shipTopology";

const part = (
  flightId: number,
  axial: number,
  over: Partial<VesselSchematicPart> = {},
): VesselSchematicPart => ({
  flightId,
  parentFlightId: flightId === 1 ? null : flightId - 1,
  name: `part-${flightId}`,
  title: `Part ${flightId}`,
  type: "tank",
  lat: 0,
  axial,
  size: { x: 1, y: 1, z: 1 },
  depth: 0,
  latHalfExtent: 0.5,
  axialHalfExtent: 0.5,
  rotationRad: 0,
  dryMass: 0.1,
  stage: 0,
  maxTemp: 1200,
  ...over,
});

/** The craft as a sample gives it: every part built again, the second one `over`. */
const craft = (over: Partial<VesselSchematicPart> = {}) => [
  part(1, 0),
  part(2, -1, over),
  part(3, -2),
];

describe("the diagram's parts", () => {
  it("are drawn again only where a sample changed them", () => {
    const at = (parts: VesselSchematicPart[]) => (
      <ShipDiagram
        parts={parts}
        width={300}
        height={300}
        onPickTank={vi.fn()}
      />
    );
    const { container, rerender } = render(at(craft()));
    const before = drawnProps(container, ShipPartGroup);

    rerender(at(craft()));
    drawnProps(container, ShipPartGroup).forEach((props, i) => {
      expect(props).toBe(before[i]);
    });

    rerender(at(craft({ type: "engine" })));
    const after = drawnProps(container, ShipPartGroup);
    expect(after.filter((props) => !before.includes(props))).toHaveLength(1);
  });
});
