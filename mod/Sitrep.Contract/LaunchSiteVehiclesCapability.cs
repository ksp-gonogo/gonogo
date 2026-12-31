using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// The capability id an <see cref="ILaunchSiteVehicles"/> registers under.
    /// Shared, so any number of Uplinks can each report vehicles.
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class LaunchSiteVehiclesCapability
    {
        /// <summary>The capability id, <c>"launchSiteVehicles"</c>.</summary>
        public const string Id = "launchSiteVehicles";
    }

    /// <summary>
    /// Reports vehicles standing ready on a launch site that are not yet vessels
    /// of the game, so <c>spaceCenter.launchSites</c> can name them in
    /// <c>standingVehicles</c>. Useful where a mod keeps a vehicle of its own on
    /// the pad before the launch, such as a career mod that rolls a built vehicle
    /// out to a pad. Register a provider under
    /// <see cref="LaunchSiteVehiclesCapability.Id"/>.
    ///
    /// <para>A vessel of the game is not reported here: Gonogo reads those from
    /// the save itself, into <c>padOccupied</c>. Reporting a vehicle does not
    /// block a launch from its site.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface ILaunchSiteVehicles : ISitrepProvider
    {
        /// <summary>
        /// Every vehicle standing ready now, across all sites, or <c>null</c> when
        /// this provider has no answer for the loaded save. Called on the main
        /// thread at every capture of the launch sites, so it reads only, and
        /// quickly. A throw is read as no answer.
        /// </summary>
        IReadOnlyList<LaunchSiteVehicle>? Standing();
    }

    /// <summary>One vehicle an <see cref="ILaunchSiteVehicles"/> reports as standing ready on a launch site.</summary>
    /// <category>Host and Kernel</category>
    public sealed class LaunchSiteVehicle
    {
        /// <summary>A vehicle named <paramref name="name"/> standing on <paramref name="site"/>.</summary>
        /// <param name="site">The launch site's internal name (<c>LaunchSite.name</c>, such as <c>"LaunchPad"</c>).</param>
        /// <param name="name">The vehicle's name as the game shows it, or null when it cannot be read.</param>
        public LaunchSiteVehicle(string site, string? name)
        {
            Site = site;
            Name = name;
        }

        /// <summary>The launch site's internal name, matching <c>spaceCenter.launchSites</c>' <c>name</c>.</summary>
        public string Site { get; }

        /// <summary>The vehicle's name, or null when it cannot be read.</summary>
        public string? Name { get; }
    }
}
