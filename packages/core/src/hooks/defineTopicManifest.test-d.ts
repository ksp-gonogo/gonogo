// Type-level tests for the per-widget Topic manifest.
//
// Enforced by `tsc` (the package `typecheck` script runs them via
// `tsconfig.test-d.json`), NOT by the vitest runner: matching the SDK's
// `topics.test-d.ts` decision (vitest 4's `expectTypeOf` surfacing is unreliable
// in this workspace). Runtime delegation is covered in `defineTopicManifest.test.tsx`.
//
// Everything here is a pure TYPE-level probe (instantiation expressions and
// membership checks, never a runtime hook call), appropriate for a `.test-d.ts`,
// and it sidesteps the `useHookAtTopLevel` lint a top-level `use*()` call would
// trip. Any regression is a compile error:
//   - a required Topic that stops resolving non-null fails an `Expect<Equal<...>>`;
//   - an optional Topic that stops being `| undefined` fails an `Expect<Equal<...>>`;
//   - an undeclared Topic that becomes an accepted argument fails a membership
//     `Expect<...>`.

import type { ReckonableReading } from "@ksp-gonogo/sitrep-client";
import type {
  CommsDelay,
  VesselOrbit,
  VesselResources,
} from "@ksp-gonogo/sitrep-sdk";
import type { ComponentDefinition } from "../types";
import { defineTopicManifest } from "./defineTopicManifest";

type Equal<Left, Right> =
  (<Probe>() => Probe extends Left ? 1 : 2) extends <
    Probe,
  >() => Probe extends Right ? 1 : 2
    ? true
    : false;
type Expect<Condition extends true> = Condition;

/*
 * Both arrays authored with `as const`; the narrow tuple types flow through
 * and the required/optional distinction is inferred, no per-Value annotation
 * anywhere.
 */
const asConstManifest = defineTopicManifest({
  channels: ["vessel.resources", "vessel.orbit"],
  optionalChannels: ["comms.delay"],
} as const);

// `typeof hook<"topic">` is an instantiation expression (no call), its ReturnType is exactly what a real `topics.useTelemetry("topic")` read would yield.
type _AcRequired = ReturnType<
  typeof asConstManifest.useTelemetry<"vessel.resources">
>;
type _AcRequired2 = ReturnType<
  typeof asConstManifest.useTelemetry<"vessel.orbit">
>;
type _AcOptional = ReturnType<
  typeof asConstManifest.useTelemetry<"comms.delay">
>;

/*
 * Every declared Topic resolves to a `Reading` of its payload, required and optional
 * alike.
 *
 * These used to assert that a REQUIRED Topic resolved to its payload non-null while
 * an optional one resolved to `payload | undefined`. That distinction is what the
 * `Reading` union now carries in its own arms, and the old shape had become a lie:
 * the bound hook is built with `as unknown as`, so nothing checked it against the
 * `useTelemetry` it wraps. No widget had adopted a manifest yet, which is the only
 * reason it cost nothing.
 *
 * `Required` still constrains WHICH Topics may be read, which is the mechanism's real
 * value and is asserted at the bottom of this file.
 */
export type _AcRequiredIsReading = Expect<
  Equal<_AcRequired, ReckonableReading<VesselResources, "resources">>
>;
/*
 * `vessel.orbit` carries a `[SitrepReckonable]` mark, so it resolves to the
 * projecting form too: a Topic gaining a mark is exactly the kind of change
 * that would otherwise drift the manifest hook away from `useTelemetry`.
 */
export type _AcRequired2IsReading = Expect<
  Equal<
    _AcRequired2,
    ReckonableReading<
      VesselOrbit,
      | "referenceBodyIndex"
      | "sma"
      | "ecc"
      | "inc"
      | "lan"
      | "argPe"
      | "meanAnomalyAtEpoch"
      | "epoch"
      | "timeToAp"
      | "timeToPe"
      | "mu"
    >
  >
>;
/*
 * `comms.delay` is the optional Topic here AND a Topic whose contract marks a
 * value reckonable, so a read of it resolves to the projecting form rather than
 * the plain one. That is the manifest hook agreeing with `useTelemetry`, which
 * is the whole reason this file exists: the two must not drift, and a Topic
 * gaining a `[SitrepReckonable]` mark is exactly the kind of change that would
 * have drifted them silently.
 */
export type _AcOptionalIsReading = Expect<
  Equal<_AcOptional, ReckonableReading<CommsDelay, "oneWaySeconds">>
>;

// ── The same, WITHOUT `as const`: `const` type params make the annotation optional ─
const plainManifest = defineTopicManifest({
  channels: ["vessel.resources"],
  optionalChannels: ["comms.delay"],
});

type _PlainRequired = ReturnType<
  typeof plainManifest.useTelemetry<"vessel.resources">
>;
type _PlainOptional = ReturnType<
  typeof plainManifest.useTelemetry<"comms.delay">
>;

export type _PlainRequiredIsReading = Expect<
  Equal<_PlainRequired, ReckonableReading<VesselResources, "resources">>
>;
export type _PlainOptionalIsReading = Expect<
  Equal<_PlainOptional, ReckonableReading<CommsDelay, "oneWaySeconds">>
>;

// Proof the read is genuinely NOT the bare payload: the inner `Equal` is FALSE, so
// this only compiles because a manifest read hands back a `Reading`. Were the old
// shape still in force the inner `Equal` would be `true` and the assert would fail.
export type _RequiredIsNotBarePayload = Expect<
  Equal<Equal<_PlainRequired, VesselResources>, false>
>;

// ── Optionality with no optionalChannels at all (defaults to `readonly []`) ─────────
const requiredOnly = defineTopicManifest({ channels: ["vessel.resources"] });
type _RoRequired = ReturnType<
  typeof requiredOnly.useTelemetry<"vessel.resources">
>;
export type _RoRequiredIsReading = Expect<
  Equal<_RoRequired, ReckonableReading<VesselResources, "resources">>
>;

// ── Reading an UNDECLARED Topic is a compile error ──────────────────────────────────
// The hook only accepts the union of the two declared arrays. `vessel.orbit` is a
// valid TopicId but is NOT declared in `plainManifest`, so it is not an accepted
// argument: proven by the membership check being `false`. A declared Topic IS
// accepted; a non-TopicId string is not.
type _PlainArg = Parameters<typeof plainManifest.useTelemetry>[0];
export type _OrbitNotAcceptedArg = Expect<
  Equal<"vessel.orbit" extends _PlainArg ? true : false, false>
>;
export type _ResourcesAcceptedArg = Expect<
  Equal<"vessel.resources" extends _PlainArg ? true : false, true>
>;
export type _JunkNotAcceptedArg = Expect<
  Equal<"totally.made.up" extends _PlainArg ? true : false, false>
>;

// ── The arrays are assignable to the ComponentDefinition surface ────────────────────
// Proves `channels` / `optionalChannels` spread straight into `registerComponent`.
export const _channelsAssignable: ComponentDefinition["channels"] =
  asConstManifest.channels;
export const _optionalAssignable: ComponentDefinition["optionalChannels"] =
  asConstManifest.optionalChannels;

// ── A DERIVED channel is declarable, a legacy flat key is not ───────────────────────
// The declaration union is `TopicId | PublishedTopicId`, closed on both arms. The
// first assignment is the whole point of widening it: a published processor is
// something a widget mounts on, and no widget could name one while `channels`
// was `TopicId[]`. The `@ts-expect-error` lines are the negative controls, and they
// FAIL THE BUILD IF THEY START COMPILING: a legacy flat key that typechecks again is
// how the retired vocabulary comes back, so the assertion that it does not is the
// thing keeping it retired.
const derivedManifest = defineTopicManifest({
  channels: ["system.state", "vessel.orbit"],
  optionalChannels: ["spaceCenter.state"],
} as const);

export const _derivedChannelsAssignable: ComponentDefinition["channels"] =
  derivedManifest.channels;
export const _derivedOptionalAssignable: ComponentDefinition["optionalChannels"] =
  derivedManifest.optionalChannels;

// A published processor is DECLARED but not read through the manifest hook: it is read
// with `useStream`, which answers the value rather than a `Reading`. The wire arm of
// the same manifest still is.
type _DerivedArg = Parameters<typeof derivedManifest.useTelemetry>[0];
export type _DerivedNotAcceptedArg = Expect<
  Equal<"system.state" extends _DerivedArg ? true : false, false>
>;
export type _WireStillAcceptedArg = Expect<
  Equal<"vessel.orbit" extends _DerivedArg ? true : false, true>
>;
export type _DerivedWireReadIsReading = Expect<
  Equal<
    ReturnType<typeof derivedManifest.useTelemetry<"vessel.orbit">>,
    ReckonableReading<
      VesselOrbit,
      | "referenceBodyIndex"
      | "sma"
      | "ecc"
      | "inc"
      | "lan"
      | "argPe"
      | "meanAnomalyAtEpoch"
      | "epoch"
      | "timeToAp"
      | "timeToPe"
      | "mu"
    >
  >
>;

defineTopicManifest({
  // @ts-expect-error a legacy flat key is not a WidgetChannelId
  channels: ["career.funds"],
});

defineTopicManifest({
  // @ts-expect-error a FIELD PATH is not a WidgetChannelId; it collapses to its root
  channels: ["system.state.bodyCount"],
});

defineTopicManifest({
  channels: ["vessel.orbit"],
  // @ts-expect-error the optional arm is the same closed union
  optionalChannels: ["r.resource[ElectricCharge]"],
});

// ── `fields` narrows what a widget DRAWS, and is closed on the same anchor ──────────
// A field path hangs off a real channel id, so a retired flat key has nothing to hang
// from and cannot be named here either. The `@ts-expect-error` lines FAIL THE BUILD IF
// THEY START COMPILING, which is what stops the old vocabulary re-entering through the
// one array that most resembles it: `fields` IS the old `dataRequirements`, re-typed.
const narrowedManifest = defineTopicManifest({
  channels: ["vessel.orbit", "system.state"],
  fields: ["vessel.orbit.sma", "system.state.bodyCount", "vessel.orbit"],
} as const);

export const _fieldsAssignable: ComponentDefinition["fields"] =
  narrowedManifest.fields;

// A manifest with no `fields` still satisfies the surface: absent means "I draw everything I mount on", so the empty array must be assignable too.
export const _emptyFieldsAssignable: ComponentDefinition["fields"] =
  plainManifest.fields;

defineTopicManifest({
  channels: ["career.status"],
  // @ts-expect-error a legacy flat key has no channel to hang off
  fields: ["career.funds"],
});

defineTopicManifest({
  channels: ["vessel.resources"],
  // @ts-expect-error the vendor-shaped key is not a field path either
  fields: ["r.resource[ElectricCharge]"],
});

defineTopicManifest({
  channels: ["vessel.orbit"],
  // @ts-expect-error a field path off a channel that does not exist
  fields: ["notachannel.field"],
});

const familyManifest = defineTopicManifest({
  channels: ["vessel.orbit"],
  channelFamilies: ["trackingStation.vessel.<vessel>.link"],
  optionalChannelFamilies: ["vessel.partActions.<flightId>"],
});

export const _familiesAssignable: ComponentDefinition["channelFamilies"] =
  familyManifest.channelFamilies;
export const _optionalFamiliesAssignable: ComponentDefinition["optionalChannelFamilies"] =
  familyManifest.optionalChannelFamilies;

defineTopicManifest({
  channels: ["vessel.orbit"],
  // @ts-expect-error a family needs a placeholder
  channelFamilies: ["trackingStation.vessel.abc.link"],
});
