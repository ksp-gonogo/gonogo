namespace Gonogo.KSP
{
    /// <summary>
    /// The instant a physics-tracked vessel's orbit describes. The game builds that orbit from the
    /// vessel's position now and its velocity a step ago, and stamps it a fixed step before now
    /// (<c>OrbitDriver.TrackRigidbody(body, -fdtLast)</c> adds the negated step to the universal time
    /// for a rigid body that is not kinematic). The elements therefore describe the craft at the
    /// instant the position was read, one step after their stamp. Carries no KSP type.
    /// </summary>
    public static class OrbitEpochStamp
    {
        /// <summary>
        /// What the game stamps on the orbit it builds at <paramref name="universalTime"/> from a
        /// non-kinematic rigid body, one <paramref name="fixedDeltaTime"/> before it.
        /// </summary>
        public static double GameStamp(double universalTime, double fixedDeltaTime) =>
            universalTime - fixedDeltaTime;

        /// <summary>
        /// The instant the elements describe, given the epoch the game stamped and the step it took
        /// off: the stamp with that step put back.
        /// </summary>
        public static double DescribedInstant(double stampedEpoch, double fixedDeltaTime) =>
            stampedEpoch + fixedDeltaTime;

        /// <summary>
        /// As <see cref="DescribedInstant"/>, for a step that may not have been read: null, never a
        /// guess, when the step is absent or not a finite number at or above zero (the game sets it to zero in some modes, which takes no step off).
        /// </summary>
        public static double? DescribedInstantOrNull(double stampedEpoch, double? step) =>
            step is double s && !double.IsNaN(s) && !double.IsInfinity(s) && s >= 0
                ? DescribedInstant(stampedEpoch, s)
                : (double?)null;
    }
}
