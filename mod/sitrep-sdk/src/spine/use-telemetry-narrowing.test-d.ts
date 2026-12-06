import type { TopicReading, UnmodelledReading } from "../reading";
import type { TopicId, TopicPayload } from "../topics";
import type { useTelemetry } from "./use-telemetry";

/**
 * What `useTelemetry` returns for the Topics whose never-reckonable listing
 * changed: a Topic listed whole stays an `UnmodelledReading`, a Topic the
 * prediction field table answers reads as a `TopicReading`, and an unmodelled
 * reading is still assignable to the wide one.
 *
 * Runs only under `pnpm typecheck`, the sole pass that compiles `*.test-d.ts`.
 */

type Read<Topic extends TopicId> = ReturnType<typeof useTelemetry<Topic>>;

type Equal<Actual, Expected> =
  (<Probe>() => Probe extends Actual ? 1 : 2) extends <
    Probe,
  >() => Probe extends Expected ? 1 : 2
    ? true
    : false;
const assertType = <_Check extends true>() => undefined;

assertType<
  Equal<Read<"vessel.crew">, UnmodelledReading<TopicPayload<"vessel.crew">>>
>();
assertType<
  Equal<Read<"time.warp">, UnmodelledReading<TopicPayload<"time.warp">>>
>();

assertType<
  Equal<Read<"vessel.attitude">, TopicReading<TopicPayload<"vessel.attitude">>>
>();
assertType<
  Equal<
    Read<"vessel.structure">,
    TopicReading<TopicPayload<"vessel.structure">>
  >
>();
assertType<
  Equal<Read<"vessel.control">, TopicReading<TopicPayload<"vessel.control">>>
>();

assertType<
  Equal<Read<"vessel.parts">, TopicReading<TopicPayload<"vessel.parts">>>
>();
assertType<
  Equal<Read<"vessel.identity">, TopicReading<TopicPayload<"vessel.identity">>>
>();

assertType<
  Equal<
    Equal<
      Read<"vessel.control">,
      UnmodelledReading<TopicPayload<"vessel.control">>
    >,
    false
  >
>();

declare const unmodelledCrew: Read<"vessel.crew">;
export const narrowAssignsToTheWide: TopicReading<TopicPayload<"vessel.crew">> =
  unmodelledCrew;

declare const crew: Read<"vessel.crew">;
// @ts-expect-error a Topic listed whole has no reckoning member to read a value from.
export const noModelOnCrew = crew.reckoning.value;
