using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// The capability id an <see cref="ILaunchSiteLimit"/> registers under.
    /// Shared, so any number of Uplinks can each limit a site.
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class LaunchSiteLimitCapability
    {
        /// <summary>The capability id, <c>"launchSiteLimit"</c>.</summary>
        public const string Id = "launchSiteLimit";
    }

    /// <summary>
    /// Says which vehicles can be launched from a launch site, so
    /// <c>spaceCenter.launchSites</c> can name them in
    /// <c>launchableVehicles</c> and the operator is offered those alone. Useful
    /// where a mod launches only vehicles it has built, such as a career mod
    /// that needs one rolled out to the pad first. Register a provider under
    /// <see cref="LaunchSiteLimitCapability.Id"/>.
    ///
    /// <para>This lists, and refuses nothing: a launch the mod would refuse is
    /// still refused by its command gate. Where two providers limit one site,
    /// only a vehicle both name is listed.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface ILaunchSiteLimit : ISitrepProvider
    {
        /// <summary>
        /// The names <c>ksp.launch</c> takes for the vehicles that can be
        /// launched from <paramref name="site"/> now, empty when none can, or
        /// <c>null</c> when this provider puts no limit on the site. Called on
        /// the main thread for every site at every capture, so it reads only, and
        /// quickly. A throw is read as no limit.
        /// </summary>
        /// <param name="site">The launch site's internal name (<c>LaunchSite.name</c>).</param>
        /// <param name="editorFacility">The site's editor, <c>"VAB"</c> for a pad and <c>"SPH"</c> for a runway.</param>
        IReadOnlyList<string>? LaunchableFrom(string site, string editorFacility);
    }
}
