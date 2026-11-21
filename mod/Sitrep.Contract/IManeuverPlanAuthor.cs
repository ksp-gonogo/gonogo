namespace Sitrep.Contract
{
    /// <summary>
    /// A maneuver-plan provider that takes burns authored outside itself. An
    /// elected <see cref="IManeuverPlanSource"/> implements this beside
    /// <see cref="IManeuverPlanSource.Plan"/>, and then <c>vessel.maneuver.add</c>,
    /// <c>vessel.maneuver.update</c> and <c>vessel.maneuver.remove</c> write into
    /// its plan instead of the game's own nodes. When the elected provider does
    /// not, the commands write the game's nodes.
    ///
    /// <para>Every call is given a burn in the stock basis: Δv along prograde,
    /// the orbit normal and radial-out at the burn, in m/s, and the burn's time
    /// as the instant an impulsive burn would happen, in UT seconds. A provider
    /// with another basis or a finite burn model converts, and the burn it then
    /// publishes on <c>vessel.maneuver</c> has that same <see cref="ManeuverNode.Ut"/>.
    /// An id returned by <see cref="AddBurn"/> is the <see cref="ManeuverNode.Id"/>
    /// the burn is published under.</para>
    ///
    /// <para><b>Threading.</b> Called on the main thread, like a command
    /// handler.</para>
    /// <internal>
    /// The separate write seam ManeuverPlanElection's note left for later: a
    /// planner can publish a plan it will not let anything outside itself
    /// author, so reading and writing stay two interfaces.
    /// </internal>
    /// </summary>
    /// <category>Uplink API</category>
    public interface IManeuverPlanAuthor
    {
        /// <summary>Adds a burn to the active craft's plan, answering its id.</summary>
        CommandResult<string> AddBurn(double ut, double prograde, double normal, double radialOut);

        /// <summary>Replaces the time and Δv of the burn with this id.</summary>
        CommandResult UpdateBurn(string burnId, double ut, double prograde, double normal, double radialOut);

        /// <summary>Removes the burn with this id from the plan.</summary>
        CommandResult RemoveBurn(string burnId);
    }
}
