using System.Collections.Generic;
using System.Linq;

namespace Gonogo.KSP
{
    /// <summary>
    /// What a saved science module holds, read from its own node for a craft on rails, whose
    /// live modules are not there to ask.
    /// </summary>
    internal static class SavedScienceReads
    {
        /* CommsData is a result handed to an antenna and not yet sent, which the game puts back in the container. */
        private static readonly string[] ResultNodes = { "ScienceData", "CommsData" };

        /// <summary>The node of each result the module holds, in the order the game loads them.</summary>
        public static IReadOnlyList<ConfigNode> StoredResults(ConfigNode? module) =>
            module == null ? new List<ConfigNode>() : ResultNodes.SelectMany(name => module.GetNodes(name)).ToList();

        /// <summary>A setting as saved, or as the part was built with it where the save does not say.</summary>
        public static bool Flag(ConfigNode? module, string name, bool built) =>
            bool.TryParse(module?.GetValue(name), out var value) ? value : built;
    }
}
