using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// The capability id an <see cref="ILaunchHandler"/> registers under. Shared,
    /// so any number of Uplinks can each offer to perform a launch.
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class LaunchHandlerCapability
    {
        /// <summary>The capability id, <c>"launchHandler"</c>.</summary>
        public const string Id = "launchHandler";
    }

    /// <summary>
    /// Lets an Uplink perform a <c>ksp.launch</c> itself, through its own mod's
    /// launch, instead of Gonogo loading the craft file onto the site. Useful
    /// where a mod owns what a launch is, such as a career mod whose vessels are
    /// built in a launch complex and rolled out before they fly. Register a
    /// provider under <see cref="LaunchHandlerCapability.Id"/>.
    ///
    /// <para>Every handler is asked, in resolution order, after the command's
    /// gates have passed and after Gonogo has confirmed the game is in a scene
    /// that can launch with no vessel left in the world. The first one that
    /// returns a result has performed the launch, and no other handler and no
    /// craft-file launch runs. When every handler returns <c>null</c>, Gonogo
    /// launches the craft file as it does with no handler installed.</para>
    ///
    /// <para>A handler that throws refuses the launch with
    /// <see cref="CommandErrorCode.ModeUnavailable"/>; Gonogo does not fall back
    /// to the craft file, because the handler may already have changed the
    /// game.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface ILaunchHandler : ISitrepProvider
    {
        /// <summary>
        /// Performs <paramref name="request"/>, or returns <c>null</c> to leave it
        /// to the next handler. Called on the main thread. A success means the
        /// launch was started, not that the flight scene has loaded.
        /// </summary>
        /// <param name="request">The launch the operator sent, its arguments already checked.</param>
        /// <returns>The launch's result when this handler performed it, otherwise <c>null</c>.</returns>
        CommandResult? TryLaunch(LaunchRequest request);
    }

    /// <summary>
    /// One <c>ksp.launch</c> as an <see cref="ILaunchHandler"/> receives it, with
    /// its arguments already checked and normalised.
    /// </summary>
    /// <category>Host and Kernel</category>
    public sealed class LaunchRequest
    {
        /// <summary>Builds a request.</summary>
        /// <param name="shipName">The value of <see cref="ShipName"/>.</param>
        /// <param name="facility">The value of <see cref="Facility"/>.</param>
        /// <param name="site">The value of <see cref="Site"/>.</param>
        /// <param name="crew">The value of <see cref="Crew"/>.</param>
        public LaunchRequest(string shipName, string facility, string site, IReadOnlyList<string> crew)
        {
            ShipName = shipName;
            Facility = facility;
            Site = site;
            Crew = crew;
        }

        /// <summary>The vessel to launch, as <see cref="LaunchArgs.ShipName"/> names it. Never empty.</summary>
        public string ShipName { get; }

        /// <summary>The facility the vessel was designed in: <c>"VAB"</c> or <c>"SPH"</c>, always upper case.</summary>
        public string Facility { get; }

        /// <summary>The KSP launch site name the operator chose, <c>"LaunchPad"</c> by default.</summary>
        public string Site { get; }

        /// <summary>Kerbal names to seat, in order. Empty to launch unmanned. Never null.</summary>
        public IReadOnlyList<string> Crew { get; }
    }
}
