namespace Sitrep.Host.Comms
{
    /// <summary>
    /// A craft that left the game while the home centre was out of contact with
    /// it, and the instant home stops waiting for word of it. News held for the
    /// craft settles by <see cref="View"/> from that instant, unless home has
    /// declared the craft lost or heard of its end.
    /// </summary>
    public sealed class CraftDeparture
    {
        public CraftDeparture(string vesselId, CraftEnd end, double ut, double? settlesUt)
        {
            VesselId = vesselId;
            End = end;
            Ut = ut;
            SettlesUt = settlesUt;
        }

        /// <summary>The craft's bare guid.</summary>
        public string VesselId { get; }

        public CraftEnd End { get; }

        /// <summary>When the craft left the game.</summary>
        public double Ut { get; }

        /// <summary>
        /// The instant home's wait for the craft runs out, or null when home has
        /// no forecast to wait on, which leaves nothing to wait for.
        /// </summary>
        public double? SettlesUt { get; }

        public CraftDeparture Settling(double? settlesUt) => new CraftDeparture(VesselId, End, Ut, settlesUt);

        /// <summary>Whether home has stopped waiting for word of the craft at <paramref name="ut"/>.</summary>
        public bool SettledBy(double ut) => SettlesUt == null || ut >= SettlesUt;

        /// <summary>
        /// Home's view of the craft once settled: gone. A recovered or docked
        /// craft brought what it held with it, so home has its word up to the
        /// moment it left; nothing more comes from one that ended any other way.
        /// </summary>
        public HomeCraftView View => new HomeCraftView(
            CentreContactState.Gone,
            End == CraftEnd.Recovered || End == CraftEnd.Absorbed ? Ut : (double?)null,
            HomeVerdictState.Gone,
            0);
    }
}
