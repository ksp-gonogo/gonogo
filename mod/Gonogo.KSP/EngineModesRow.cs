using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>The flight model's row for an engine that changes between two modes.</summary>
    internal static class EngineModesRow
    {
        /// <summary>
        /// The two modes <paramref name="modes"/> changes between, as places in
        /// <paramref name="engines"/>, or null for a part with one mode and for one
        /// whose modes the game has not found among its engines.
        /// </summary>
        internal static Dictionary<string, object?>? Of(IReadOnlyList<ModuleEngines> engines, MultiModeEngine? modes)
        {
            if (modes is null)
            {
                return null;
            }

            var primary = PlaceOf(engines, modes.PrimaryEngine);
            var secondary = PlaceOf(engines, modes.SecondaryEngine);
            if (primary < 0 || secondary < 0)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["selected"] = modes.runningPrimary ? primary : secondary,
                ["other"] = modes.runningPrimary ? secondary : primary,
                ["switchesItself"] = modes.autoSwitch,
            };
        }

        private static int PlaceOf(IReadOnlyList<ModuleEngines> engines, ModuleEngines? engine)
        {
            for (var i = 0; i < engines.Count; i++)
            {
                if (ReferenceEquals(engines[i], engine))
                {
                    return i;
                }
            }

            return -1;
        }
    }
}
