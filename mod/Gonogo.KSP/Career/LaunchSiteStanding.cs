using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Gonogo.KSP.Career
{
    /// <summary>
    /// The vehicles <see cref="ILaunchSiteVehicles"/> providers report as standing
    /// ready, joined to the launch sites by name.
    /// </summary>
    internal static class LaunchSiteStanding
    {
        /// <summary>
        /// Every reported vehicle, or null when no provider answered, which is a
        /// different claim from an empty list.
        /// </summary>
        public static IReadOnlyList<LaunchSiteVehicle>? Gather(IEnumerable<object?>? providers)
        {
            if (providers == null) return null;

            List<LaunchSiteVehicle>? all = null;
            foreach (var active in providers)
            {
                if (!(active is ILaunchSiteVehicles provider)) continue;
                try
                {
                    var standing = provider.Standing();
                    if (standing == null) continue;
                    (all ??= new List<LaunchSiteVehicle>()).AddRange(standing);
                }
                catch (Exception)
                {
                    // Another mod's reader breaking must not take the launch sites with it.
                }
            }
            return all;
        }

        /// <summary>
        /// The names of the vehicles on <paramref name="site"/>, an empty string
        /// for one with no name; null when <paramref name="all"/> is.
        /// </summary>
        public static List<object?>? NamesAt(string? site, IReadOnlyList<LaunchSiteVehicle>? all)
        {
            if (all == null) return null;

            var names = new List<object?>();
            foreach (var vehicle in all)
            {
                if (vehicle != null && vehicle.Site == site) names.Add(vehicle.Name ?? "");
            }
            return names;
        }
    }
}
