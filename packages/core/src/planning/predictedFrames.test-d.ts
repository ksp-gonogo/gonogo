import type { FramePayload } from "./predictedFrames";

declare function frame<Payload>(
  payload: FramePayload<"vessel.flight", Payload>,
): void;
declare function orbitFrame<Payload>(
  payload: FramePayload<"vessel.orbit", Payload>,
): void;

frame({ altitudeAsl: 1_000, surfaceSpeed: 50 });

// @ts-expect-error: the contract has no such field.
frame({ altitudeAboveSea: 1_000 });

// @ts-expect-error: a field the contract holds as a number.
frame({ altitudeAsl: "high" });

const fromAVariable = { altitudeAsl: 1_000, renamedSinceTheContract: 2 };
// @ts-expect-error: an unknown field is refused on a value that is not a literal too.
frame(fromAVariable);

// @ts-expect-error: the contract has no null for the reference body.
orbitFrame({ referenceBodyIndex: null as number | null });
