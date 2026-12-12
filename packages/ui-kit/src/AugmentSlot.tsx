import type { SlotPlan } from "@ksp-gonogo/sitrep-sdk";
import { usePlanForSlot } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  type ComponentType,
  memo,
  type ReactElement,
  useSyncExternalStore,
} from "react";
import {
  type AnyAugment,
  type AugmentSegmentProps,
  getAugmentsForSlot,
  onAugmentsChange,
  type SlotProps,
} from "./augments";
import {
  useDomainAvailabilityStore,
  useDomainAvailable,
} from "./domainAvailability";
import { InactiveNotice } from "./InactiveNotice";
import { LockScope } from "./LockScope";
import { Section } from "./Section";
import { useWidgetMeta } from "./WidgetMetaContext";

/**
 * Every augment bound to a slot, rendered in priority order as siblings in a
 * fragment. Useful for a widget that lets Uplinks add content without naming
 * them. Used by the astronaut complex panels. Augments registered after the
 * slot mounts appear when they register.
 *
 * `props` is required and passed to every augment, typed against the slot's
 * {@link SlotProps} entry: an overlay slot passes its parent's projection, for
 * example. Pass `{}` for a slot with no props.
 *
 * An augment declaring `requires: "<domain>"` renders only while the host
 * reports that Domain present; a held `<domain>.available` counts as present.
 *
 * Two forms, of which a call uses one:
 *  - `name`: the full slot id (`"power-systems.sections"`), props typed
 *    through {@link SlotRegistry}
 *  - `segment`: only the segment (`"overlay"`), completed to
 *    `${componentId}.<segment>` for the widget it renders in, props typed
 *    through {@link AugmentSegmentProps}. Outside a widget it renders nothing
 *
 * @example
 * ```tsx
 * <AugmentSlot name="crew-status.row-badges" props={{ crewName: kerbal.name, crewIndex: kerbal.index }} />
 * ```
 *
 * @category Extensions
 * @categoryDescription Extensions
 * The widget side of extension: placing a slot where Uplinks may draw, reading
 * the contributions handed to a widget, the settings an augment exposes, and
 * whether a Domain is present for an augment that needs one.
 */
export function AugmentSlot<Slot extends string>(
  args:
    | { name: Slot; props: SlotProps<Slot>; segment?: never }
    | { segment: Slot; props: AugmentSegmentProps<Slot>; name?: never },
): ReactElement {
  // Read unconditionally for a stable hook order; only the `segment` form uses it.
  const meta = useWidgetMeta();
  const slotName =
    args.name ?? (meta ? `${meta.componentId}.${args.segment}` : undefined);

  const augments = useAugmentsFor(slotName);

  return (
    <>
      {augments.map((augment) => (
        <AugmentEntry
          key={augment.id}
          augment={augment}
          slotProps={args.props as Record<string, unknown>}
          asSection={slotName?.endsWith(".sections") === true}
        />
      ))}
    </>
  );
}

const EMPTY_AUGMENTS: AnyAugment[] = [];

/** Re-read on every registry change, so a slot mounted before an augment's module loads still picks it up. */
function useAugmentsFor(slotName: string | undefined): AnyAugment[] {
  return useSyncExternalStore(
    onAugmentsChange,
    () => (slotName ? getAugmentsForSlotCached(slotName) : EMPTY_AUGMENTS),
    () => (slotName ? getAugmentsForSlotCached(slotName) : EMPTY_AUGMENTS),
  );
}

/**
 * Whether anything would render in the current widget's
 * `${componentId}.<segment>` slot, for a widget deciding whether to draw
 * chrome around it. Useful for showing the operator a panel section only when
 * an Uplink has something to put in it. Used by {@link Panel}. Counts only
 * augments whose `requires` Domain is present, so an Uplink whose mod is not
 * running changes no layout. False outside a widget.
 *
 * @category Extensions
 */
export function useWidgetSegmentBound(segment: string): boolean {
  const meta = useWidgetMeta();
  const slotName = meta ? `${meta.componentId}.${segment}` : undefined;
  return useAnyAvailable(useAugmentsFor(slotName));
}

/**
 * Whether anything would render in the slot with the full id `name`. Useful for
 * a widget affordance (a tab, a reserved cell) that should exist only when
 * something can fill it. Used by the astronaut complex view to show its augment
 * tab. Counts only augments whose `requires` Domain is present, so an Uplink
 * whose mod is not running changes no layout. Unlike
 * {@link useWidgetSegmentBound} it works outside a widget.
 *
 * @category Extensions
 */
export function useSlotBound(name: string): boolean {
  return useAnyAvailable(useAugmentsFor(name));
}

const NO_SUBSCRIBE = (): (() => void) => () => {};

/** Whether any of `augments` passes the same presence gate {@link AugmentEntry} applies, re-read as Domains announce. */
function useAnyAvailable(augments: AnyAugment[]): boolean {
  const store = useDomainAvailabilityStore();
  const snapshot = (): boolean =>
    augments.some(
      (augment) =>
        !augment.requires || store?.isAvailable(augment.requires) === true,
    );
  return useSyncExternalStore(
    store ? store.subscribe : NO_SUBSCRIBE,
    snapshot,
    snapshot,
  );
}

/**
 * The `label` of the first available augment bound to the slot `name`, in
 * render order. Useful for a widget that needs a caption before it draws the
 * slot, such as a tab's label. Used by the astronaut complex view for its
 * augment tab. `undefined` while nothing is bound, nothing bound has its
 * `requires` Domain present, or the first available augment declares no label.
 * With several augments bound, only the first one's label is used, while
 * {@link AugmentSlot} renders them all together.
 *
 * @category Extensions
 */
export function useSlotLabel(name: string): string | undefined {
  const augments = useAugmentsFor(name);
  const store = useDomainAvailabilityStore();
  const snapshot = (): string | undefined =>
    augments.find(
      (augment) =>
        !augment.requires || store?.isAvailable(augment.requires) === true,
    )?.label;
  return useSyncExternalStore(
    store ? store.subscribe : NO_SUBSCRIBE,
    snapshot,
    snapshot,
  );
}

// useSyncExternalStore loops without a referentially stable snapshot, so each slot's list is memoised until the registry notifies.
const slotCache = new Map<string, AnyAugment[]>();
let cacheValid = false;
onAugmentsChange(() => {
  cacheValid = false;
  slotCache.clear();
});
function getAugmentsForSlotCached(name: string): AnyAugment[] {
  if (!cacheValid) {
    slotCache.clear();
    cacheValid = true;
  }
  let cached = slotCache.get(name);
  if (cached === undefined) {
    cached = getAugmentsForSlot(name);
    slotCache.set(name, cached);
  }
  return cached;
}

/**
 * Whether `augment` declares no `requires`, or the host reports its Domain
 * present: the same check {@link AugmentSlot} makes before rendering it. Useful
 * for asking that question without rendering the augment, since an Uplink
 * client registers its augments whether or not its mod is running. Used by the
 * ground track widget's vanilla suppression check.
 *
 * @category Extensions
 */
export function useAugmentAvailable(augment: AnyAugment): boolean {
  // Called unconditionally for a stable hook order.
  const available = useDomainAvailable(augment.requires);
  return !augment.requires || available;
}

/* Held to the slot's props by value: a parent that draws again builds the same props in a new object. */
function sameEntry(
  a: {
    augment: AnyAugment;
    slotProps: Record<string, unknown>;
    asSection: boolean;
  },
  b: {
    augment: AnyAugment;
    slotProps: Record<string, unknown>;
    asSection: boolean;
  },
): boolean {
  if (a.augment !== b.augment || a.asSection !== b.asSection) return false;
  const keys = Object.keys(a.slotProps);
  return (
    keys.length === Object.keys(b.slotProps).length &&
    keys.every((k) => Object.is(a.slotProps[k], b.slotProps[k]))
  );
}

/**
 * One augment behind its gate, isolated so the gate hook's position is stable
 * as the registered set changes.
 *
 * Each augment is its own lock scope. An Uplink's section reads and commands
 * through hooks in its own body, which would otherwise claim against the host
 * widget's scope and take the whole host down for a capability only the
 * augment uses. A locked augment in a sections slot draws the missing unlock
 * under its label; anywhere else (an overlay, a badge) it draws nothing.
 */
const AugmentEntry = memo(function AugmentEntry({
  augment,
  slotProps,
  asSection,
}: {
  augment: AnyAugment;
  slotProps: Record<string, unknown>;
  asSection: boolean;
}): ReactElement | null {
  const available = useAugmentAvailable(augment);
  // Called before the gate returns, so the hooks are the same on every render.
  const plan = usePlanForSlot();
  if (!available) {
    return null;
  }

  /* In planning mode an augment that declares a `planning` component is drawn by it, given the plan, in place of its own. */
  /* The registry holds the augment with its slot props erased, so its planning component is read with them erased too. */
  const Planning = plan
    ? (augment.planning as
        | ComponentType<Record<string, unknown> & { plan: SlotPlan }>
        | undefined)
    : undefined;
  const Component = augment.component;
  return (
    <LockScope
      fallback={
        asSection
          ? (lock) => (
              <Section title={augment.label}>
                <InactiveNotice reason={lock} />
              </Section>
            )
          : null
      }
    >
      {Planning ? (
        <Planning {...slotProps} plan={plan as NonNullable<typeof plan>} />
      ) : (
        <Component {...slotProps} />
      )}
    </LockScope>
  );
}, sameEntry);
