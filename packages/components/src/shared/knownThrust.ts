/**
 * The thrust a craft's lit engines can give, from its `vessel.propulsion`
 * payload. `undefined` where the payload gives no figure or says the one it
 * carries is not known, which is not a craft with no thrust to give.
 */
export function knownAvailableThrust<Thrust>(
  propulsion:
    | {
        readonly availableThrust?: Thrust | null;
        readonly availableThrustKnown?: boolean;
      }
    | null
    | undefined,
): Thrust | undefined {
  if (propulsion?.availableThrustKnown === false) return undefined;
  return propulsion?.availableThrust ?? undefined;
}
