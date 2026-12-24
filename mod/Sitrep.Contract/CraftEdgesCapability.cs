namespace Sitrep.Contract
{
    /// <summary>
    /// The <c>craftEdges</c> capability: for each craft, the newest instant of
    /// the craft's own telemetry that has reached a command centre. Resolve it
    /// through <see cref="IUplinkHost.Kernel"/> as an <see cref="ICraftEdges"/>.
    /// Useful for an Uplink that shows something recorded aboard a craft beside
    /// the craft's telemetry, such as video from an onboard camera, and must
    /// never show an instant the centre has not yet received. Gonogo registers
    /// the only provider.
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class CraftEdgesCapability
    {
        /// <summary>The capability id, <c>"craftEdges"</c>.</summary>
        public const string Id = "craftEdges";
    }

    /// <summary>
    /// The newest instant of each craft's own telemetry that has reached each
    /// command centre: its edge there, in universal time. It is timed by the
    /// same signal delay and the same rule for whether the centre can hear the
    /// craft as the craft's telemetry is delivered under, so a picture drawn at
    /// the edge is never ahead of the figures a screen at that centre shows.
    ///
    /// <para>While the centre can hear the craft the edge follows the present
    /// by the signal delay between them. When it stops hearing the craft, what
    /// the craft had already sent still arrives, so the edge runs on to the
    /// instant the route was lost and stops there one delay later; nothing the
    /// craft does during the outage moves it. When the route returns, what was
    /// still on its way arrives first and the edge follows the present again one
    /// delay later, so it has stood still for no longer than the outage lasted.
    /// A craft that leaves the game stops the same way. A longer delay never
    /// moves the edge back, and seeing the craft never moves it.</para>
    ///
    /// <para>After a load, a craft of the loaded game that the centre can hear has
    /// its edge at the present less the signal delay from the first tick, which
    /// can be an instant before the load. One the centre cannot hear keeps the
    /// edge it had when the game was saved. A craft that enters the game later, by
    /// launch, undocking or EVA, has an edge one signal delay after it does.</para>
    ///
    /// <para>Safe to call from any thread. An edge is for the game instant of
    /// the mod's last tick: ask on each use.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface ICraftEdges : ISitrepProvider
    {
        /// <summary>
        /// The craft's edge at the centres mission control is viewing from: the
        /// command centre each connected screen has chosen, or the home centre
        /// while no screen has chosen one. Where screens view from several
        /// centres it is the oldest of their edges, so no screen is shown an
        /// instant its own centre has not received. Null when any of those
        /// centres has received nothing from the craft, and when there is no
        /// such centre.
        /// </summary>
        /// <param name="vesselId">The craft's id, in the <c>vessel.id.ToString()</c> form every fleet topic keys on.</param>
        double? EdgeOf(string vesselId);

        /// <summary>
        /// The craft's edge at one command centre, or null when that centre has
        /// received nothing from the craft.
        /// </summary>
        /// <param name="centreId">The command centre's id, its <see cref="ICommandCentre.Id"/>.</param>
        /// <param name="vesselId">The craft's id, in the <c>vessel.id.ToString()</c> form every fleet topic keys on.</param>
        double? EdgeAt(string centreId, string vesselId);
    }
}
