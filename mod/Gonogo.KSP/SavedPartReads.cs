using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Sitrep.Host;

namespace Gonogo.KSP
{
    /// <summary>
    /// What a saved part says where a loaded one would be asked: the action groups
    /// its actions are in, the part its fuel line feeds and the parts it stores.
    /// Reads only the save's nodes, so it needs no scene.
    /// </summary>
    internal static class SavedPartReads
    {
        /*
         * Every group the enum declares, in value order, so one the game adds reaches
         * the wire. None (0) and REPLACEWITHDEFAULT (-1) are left out: neither is a
         * group, and as masks they match every action.
         */
        private static readonly KSPActionGroup[] NamedActionGroups =
            ((KSPActionGroup[])Enum.GetValues(typeof(KSPActionGroup)))
            .Where(g => (int)g > 0)
            .OrderBy(g => (int)g)
            .ToArray();

        /// <summary>
        /// The groups the action named <paramref name="name"/> loads into from the
        /// <c>ACTIONS</c> node <paramref name="saved"/>: those saved, or its default
        /// when the save names the action and no readable group, or what the prefab
        /// has when the save does not name the action.
        /// </summary>
        public static KSPActionGroup ActionGroups(ConfigNode? saved, string name, KSPActionGroup prefab, KSPActionGroup byDefault)
        {
            var action = saved?.GetNode(name);
            if (action == null)
            {
                return prefab;
            }
            return Enum.TryParse<KSPActionGroup>(action.GetValue("actionGroup"), out var groups) ? groups : byDefault;
        }

        /// <summary>The wire row of an action bound to <paramref name="groups"/>, or null when it is in none.</summary>
        public static Dictionary<string, object?>? BindingRow(string? action, string? module, KSPActionGroup groups)
        {
            var named = new List<object?>();
            foreach (var group in NamedActionGroups)
            {
                if ((groups & group) == group)
                {
                    named.Add(group.ToString());
                }
            }

            if (named.Count == 0)
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["action"] = action ?? "",
                ["module"] = module,
                ["groups"] = named,
                // The whole bitmask, so a client is never limited to the
                // groups this capture happened to name.
                ["groupsMask"] = (int)groups,
            };
        }

        /// <summary>
        /// The flight id of the part a fuel line feeds, from the <c>PARTDATA</c> node
        /// it was saved with, which names that part by its craft id. Null when it is
        /// attached to nothing, or to a part no longer aboard.
        /// </summary>
        public static string? FuelLineTarget(ConfigNode? partData, IEnumerable<KeyValuePair<uint, uint>> flightIdByCraftId)
        {
            if (!uint.TryParse(partData?.GetValue("tgt"), NumberStyles.None, CultureInfo.InvariantCulture, out var target) || target == 0)
            {
                return null;
            }

            foreach (var part in flightIdByCraftId)
            {
                if (part.Key == target && part.Value != 0)
                {
                    return part.Value.ToString(CultureInfo.InvariantCulture);
                }
            }

            return null;
        }

        /// <summary>
        /// The parts a <c>ModuleInventoryPart</c> was saved holding, by part name with
        /// how many are in the slot. Null when the save has no list of them, which is
        /// not the same as an empty hold.
        /// </summary>
        public static List<KeyValuePair<string, int>>? StoredParts(ConfigNode? module)
        {
            var stored = module?.GetNode("STOREDPARTS");
            if (stored == null)
            {
                return null;
            }

            var parts = new List<KeyValuePair<string, int>>();
            foreach (var part in stored.GetNodes("STOREDPART"))
            {
                var name = part.GetValue("partName");
                if (!string.IsNullOrEmpty(name))
                {
                    var counted = int.TryParse(part.GetValue("quantity"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var quantity);
                    parts.Add(new KeyValuePair<string, int>(name, counted ? quantity : 1));
                }
            }

            return parts;
        }

        /// <summary>Which ways the tank saved as <paramref name="saved"/> lets its resource flow, as the game reads it back when the craft loads.</summary>
        public static PartResource.FlowMode TankFlowMode(ConfigNode saved) =>
            Enum.TryParse<PartResource.FlowMode>(saved.GetValue("flowMode"), out var mode) ? mode : PartResource.FlowMode.Both;

        /// <summary>Whether the game shows the tank saved as <paramref name="saved"/>, or <paramref name="resourceVisible"/>, its resource's own answer, when the save does not say.</summary>
        public static bool TankVisible(ConfigNode saved, bool resourceVisible) =>
            bool.TryParse(saved.GetValue("isVisible"), out var visible) ? visible : resourceVisible;

        /// <summary>The engine a part module was saved as, or null for a module that is not one.</summary>
        public static StagingEngine? Engine(uint part, ConfigNode? module)
        {
            if (!bool.TryParse(module?.GetValue("EngineIgnited"), out var ignited)
                || !double.TryParse(module!.GetValue("thrustPercentage"), NumberStyles.Float, CultureInfo.InvariantCulture, out var limit))
            {
                return null;
            }
            var counted = !bool.TryParse(module.GetValue("includeinDVCalcs"), out var included) || included;
            return new StagingEngine(part, ignited, limit, counted);
        }

        /// <summary>
        /// The saved module settings the game's stage figures follow from: which decouplers fire and
        /// which have, which shrouds are gone, which way fuel may cross a part, and an engine's mode
        /// and own throttle.
        /// </summary>
        public static readonly string[] StagingSettings =
        {
            "stagingEnabled", "isDecoupled", "isJettisoned", "runningPrimary", "autoSwitch",
            "crossfeedStatus", "crossfeed", "independentThrottle", "independentThrottlePercentage",
        };

        /// <summary>Adds the <see cref="StagingSettings"/> a part's module was saved with, named by the part, the module's place in it and the setting.</summary>
        public static void AddStagingSettings(Dictionary<string, string> settings, uint part, int place, ConfigNode? module)
        {
            if (module == null)
            {
                return;
            }
            foreach (var name in StagingSettings)
            {
                var value = module.GetValue(name);
                if (value != null)
                {
                    settings[StagingSettingKey(part, place, name)] = StagingSetting(value);
                }
            }
        }

        public static string StagingSettingKey(uint part, int place, string name) =>
            part.ToString(CultureInfo.InvariantCulture) + " " + place.ToString(CultureInfo.InvariantCulture) + " " + name;

        /// <summary>A setting's value in one spelling, whether it came from a save or a running module.</summary>
        public static string StagingSetting(object? value)
        {
            var text = Convert.ToString(value, CultureInfo.InvariantCulture) ?? "";
            if (bool.TryParse(text, out var flag))
            {
                return flag ? "True" : "False";
            }
            return double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number)
                ? number.ToString("G5", CultureInfo.InvariantCulture)
                : text;
        }
    }
}
