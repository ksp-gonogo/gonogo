using System;
using System.Collections.Generic;
using System.Globalization;
using Sitrep.Host;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The part tree of a saved craft file, read from its <c>PART</c> nodes into
    /// the same raw rows <c>KspHost.BuildTopology</c> writes for a loaded craft, so
    /// <c>Sitrep.Host.VesselPartsViewProvider</c> maps every source the same way.
    ///
    /// <para>Nothing is instantiated and no craft is loaded: a part's <c>pos</c>
    /// and <c>rot</c> are its saved position and orientation in the craft's frame,
    /// the same pair a <c>ProtoPartSnapshot</c> keeps, and its box is measured on
    /// the part's prefab with the saved variant's meshes
    /// (<see cref="ProtoVesselTopology.Measure"/>). A part this install does not
    /// have is left out, and what hung from it hangs from what is left.</para>
    /// </summary>
    internal static class CraftFileTopology
    {
        /// <summary>
        /// The craft's part rows, or null when the file has no parts this install
        /// knows, with <paramref name="failure"/> saying which and naming the parts
        /// this install lacks.
        /// </summary>
        public static List<object?>? Build(ConfigNode? craft, out string? failure)
        {
            failure = null;
            var nodes = craft?.GetNodes("PART");
            if (nodes == null || nodes.Length == 0)
            {
                failure = "the file has no PART nodes";
                return null;
            }

            var keys = new List<string>(nodes.Length);
            var links = new List<IReadOnlyList<string>>(nodes.Length);
            foreach (var node in nodes)
            {
                keys.Add(node.GetValue("part") ?? "");
                links.Add(node.GetValues("link"));
            }
            var parents = CraftFileTree.ParentIndices(keys, links);

            var rootPosition = CraftFileTree.ParseVector(nodes[0].GetValue("pos"), 3) ?? new double[3];
            var rootRotation = CraftFileTree.ParseVector(nodes[0].GetValue("rot"), 4) ?? new double[] { 0, 0, 0, 1 };

            var rows = new Dictionary<string, object?>?[nodes.Length];
            var kept = new bool[nodes.Length];
            for (var i = 0; i < nodes.Length; i++)
            {
                try
                {
                    rows[i] = BuildPart(nodes[i], i, rootPosition, rootRotation);
                    kept[i] = rows[i] != null;
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("craft file topology read failed on \"" + keys[i] + "\", skipping", ex);
                }
            }

            /* A part this install lacks is left out, so its children hang from what is left, never from an id nothing carries. */
            var reattached = CraftFileTree.Reattach(parents, kept);
            var list = new List<object?>(nodes.Length);
            for (var i = 0; i < nodes.Length; i++)
            {
                if (rows[i] is { } row)
                {
                    row["parentId"] = reattached[i] >= 0 ? (reattached[i] + 1).ToString(CultureInfo.InvariantCulture) : null;
                    list.Add(row);
                }
            }

            if (list.Count == 0)
            {
                failure = "this install has none of its parts, such as " + string.Join(", ", MissingNames(keys, kept, 3));
                return null;
            }

            return list;
        }

        private static List<string> MissingNames(List<string> keys, bool[] kept, int max)
        {
            var names = new List<string>();
            for (var i = 0; i < keys.Count && names.Count < max; i++)
            {
                var name = CraftFileTree.PartName(keys[i]);
                if (!kept[i] && !names.Contains(name))
                {
                    names.Add(name);
                }
            }

            return names;
        }

        private static Dictionary<string, object?>? BuildPart(ConfigNode node, int index, double[] rootPosition, double[] rootRotation)
        {
            var name = CraftFileTree.PartName(node.GetValue("part"));
            var info = string.IsNullOrEmpty(name) ? null : PartLoader.getPartInfoByName(name);
            var prefab = info?.partPrefab;
            if (info == null || prefab == null)
            {
                return null;
            }

            var position = CraftFileTree.ParseVector(node.GetValue("pos"), 3);
            var rotation = CraftFileTree.ParseVector(node.GetValue("rot"), 4);
            if (position == null || rotation == null)
            {
                return null;
            }

            /* A launched vessel reports its parts in the root part's frame, with the root at the origin, so this does too. */
            var framed = CraftFileTree.InRootFrame(
                rootRotation, position[0] - rootPosition[0], position[1] - rootPosition[1], position[2] - rootPosition[2]);
            var variant = PartShapePoses.VariantFor(prefab, VariantOf(node));
            var box = ProtoVesselTopology.WithSavedSize(
                ProtoVesselTopology.Measure(info.name, prefab, variant),
                SavedModules(node, SavedProceduralWing.ModuleName),
                SavedShapeModules(node));
            var orientation = new Quaternion((float)rotation[0], (float)rotation[1], (float)rotation[2], (float)rotation[3]);

            var modules = new List<object?>();
            foreach (var module in node.GetNodes("MODULE"))
            {
                var moduleName = module.GetValue("name");
                if (!string.IsNullOrEmpty(moduleName))
                {
                    modules.Add(moduleName);
                }
            }

            var resources = new Dictionary<string, object?>();
            foreach (var resource in node.GetNodes("RESOURCE"))
            {
                var resourceName = resource.GetValue("name");
                if (string.IsNullOrEmpty(resourceName))
                {
                    continue;
                }
                resources[resourceName] = new Dictionary<string, object?>
                {
                    ["amount"] = Amount(resource.GetValue("amount")),
                    ["maxAmount"] = Amount(resource.GetValue("maxAmount")),
                };
            }

            return new Dictionary<string, object?>
            {
                ["id"] = (index + 1).ToString(CultureInfo.InvariantCulture),
                ["parentId"] = null,
                ["name"] = info.name,
                ["title"] = GameWords.PartTitle(info),
                ["position"] = framed,
                ["up"] = InRootFrameArray(rootRotation, orientation * Vector3.up),
                ["forward"] = InRootFrameArray(rootRotation, orientation * Vector3.forward),
                ["bounds"] = new Dictionary<string, object?>
                {
                    ["size"] = Vec3Array(box.Size),
                    ["center"] = box.HasMesh ? Vec3Array(box.Center) : null,
                },
                ["shape"] = PartShapeWire.Key(info.name, variant),
                ["shapePoses"] = PartShapePoses.Saved(prefab, variant, SavedModules(node, nameof(ModuleStructuralNode)), SavedPartRules.AttachedFromCraftFile(node.GetValues("attN"))),
                ["fairing"] = FairingShellRead.Saved(FairingShellRead.SavedModule(node.GetNodes("MODULE")), prefab),
                ["dryMass"] = (double)prefab.mass + Number(node.GetValue("modMass")),
                ["inverseStage"] = (int)Number(node.GetValue("istg"), -1),
                ["maxTemp"] = (double)prefab.maxTemp,
                ["skinMaxTemp"] = prefab.skinMaxTemp > 0 ? prefab.skinMaxTemp : (double?)null,
                ["category"] = info.category.ToString(),
                ["categoryOrdinal"] = (int)info.category,
                ["modules"] = modules,
                ["resources"] = resources,
            };
        }

        /// <summary>The part's saved modules named <paramref name="name"/>, in the order they were saved.</summary>
        private static List<ConfigNode?> SavedModules(ConfigNode part, string name)
        {
            var found = new List<ConfigNode?>();
            foreach (var module in part.GetNodes("MODULE"))
            {
                if (module.GetValue("name") == name)
                {
                    found.Add(module);
                }
            }
            return found;
        }

        /// <summary>The part's saved ProceduralParts shape modules, in the order they were saved.</summary>
        private static List<ConfigNode?> SavedShapeModules(ConfigNode part)
        {
            var found = new List<ConfigNode?>();
            foreach (var module in part.GetNodes("MODULE"))
            {
                if (module.GetValue("name") is { } name && name.StartsWith(SavedProceduralTank.ModulePrefix, StringComparison.Ordinal))
                {
                    found.Add(module);
                }
            }
            return found;
        }

        /// <summary>The variant the part was saved with, from its part-variants module, or null when it has none.</summary>
        private static string? VariantOf(ConfigNode part)
        {
            foreach (var module in part.GetNodes("MODULE"))
            {
                if (module.GetValue("name") == "ModulePartVariants")
                {
                    return module.GetValue("selectedVariant");
                }
            }
            return null;
        }

        /// <summary>A saved resource figure, or null when the file holds none, so an absent amount is not read as an empty tank.</summary>
        private static double? Amount(string? text) =>
            double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : (double?)null;

        private static double Number(string? text, double fallback = 0.0) =>
            double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : fallback;

        private static double[] InRootFrameArray(double[] rootRotation, Vector3 v) =>
            CraftFileTree.InRootFrame(rootRotation, v.x, v.y, v.z);

        private static double[] Vec3Array(Vector3 v) => new double[] { v.x, v.y, v.z };
    }
}
