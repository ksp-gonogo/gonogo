namespace Gonogo.KSP
{
    /// <summary>
    /// The instant a vessel's orbit describes, which is the epoch the game stamped on it. For a
    /// physics-tracked vessel the game builds the orbit from the position the scene holds when its
    /// driver runs and stamps it a fixed step before the universal time then
    /// (<c>OrbitDriver.TrackRigidbody(body, -fdtLast)</c>). The universal time has already moved on
    /// by that step when the driver runs and the craft has not yet been moved, so the position is the
    /// craft's place one step before, and the stamp is the instant it was there. Carries no KSP type.
    /// </summary>
    public static class OrbitEpochStamp
    {
        /// <summary>
        /// What the game stamps on the orbit it builds at <paramref name="universalTime"/> for a
        /// physics-tracked vessel, one <paramref name="fixedDeltaTime"/> before it.
        /// </summary>
        public static double GameStamp(double universalTime, double fixedDeltaTime) =>
            universalTime - fixedDeltaTime;

        /// <summary>
        /// The instant the elements describe, given the epoch the game stamped: that epoch, with
        /// nothing put back.
        /// </summary>
        public static double DescribedInstant(double stampedEpoch) => stampedEpoch;
    }
}
