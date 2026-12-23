using System;
using System.Collections.Generic;
using Sitrep.Host;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The part tree of an unloaded craft, read from its saved
    /// <c>ProtoPartSnapshot</c>s into the same raw rows
    /// <c>KspHost.BuildTopology</c> writes for a loaded one, so
    /// <c>Sitrep.Host.VesselPartsViewProvider</c> maps both the same way.
    ///
    /// <para>A snapshot's <c>position</c> and <c>rotation</c> are the part's
    /// <c>orgPos</c> and <c>orgRot</c>, saved as-is, so placement and axes are
    /// exact. The box is not: an unloaded part has no model of its own, so it is
    /// measured on the part's prefab, of the saved variant. What kind of part it
    /// is, and an action's name, are the prefab's too. Temperatures, flow rates,
    /// seats and other module states need the live part and are left out.</para>
    /// </summary>
    internal static class ProtoVesselTopology
    {
        internal struct PrefabBox
        {
            public bool HasMesh;
            public Vector3 Center;
            public Vector3 Size;
        }

        /* Main-thread only. A prefab's box never changes in a session, and measuring one walks every renderer under its model. */
        private static readonly Dictionary<string, PrefabBox> PrefabBoxes = new Dictionary<string, PrefabBox>(StringComparer.Ordinal);

        /// <summary>The craft's part rows, or null when it has no part snapshots.</summary>
        public static List<object?>? Build(ProtoVessel? proto)
        {
            var snapshots = proto?.protoPartSnapshots;
            if (snapshots == null || snapshots.Count == 0)
            {
                return null;
            }

            var list = new List<object?>(snapshots.Count);
            for (var index = 0; index < snapshots.Count; index++)
            {
                var pps = snapshots[index];
                if (pps == null)
                {
                    continue;
                }

                try
                {
                    list.Add(BuildPart(pps, snapshots, index));
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("unloaded craft topology read failed on \"" + pps.partName + "\", skipping", ex);
                }
            }

            return list;
        }

        private static Dictionary<string, object?> BuildPart(ProtoPartSnapshot pps, List<ProtoPartSnapshot> snapshots, int index)
        {
            var info = pps.partInfo;
            var prefab = info?.partPrefab;
            var variant = prefab != null ? PartShapePoses.VariantFor(prefab, pps.moduleVariantName) : pps.moduleVariantName;
            var box = WithSavedSize(Measure(info?.name, prefab, variant), SavedModules(pps, SavedProceduralWing.ModuleName), SavedShapeModules(pps));

            string? parentId = null;
            var parentIndex = PartTreeRules.ParentIndex(index, pps.parentIdx, snapshots.Count);
            if (parentIndex >= 0)
            {
                var parent = snapshots[parentIndex];
                if (parent != null && parent.flightID != 0)
                {
                    parentId = parent.flightID.ToString();
                }
            }

            var modules = new List<object?>();
            if (pps.modules != null)
            {
                foreach (var module in pps.modules)
                {
                    // The MODULE node's name is the PartModule's class name, the form a loaded part reports.
                    if (module != null && !string.IsNullOrEmpty(module.moduleName))
                    {
                        modules.Add(module.moduleName);
                    }
                }
            }

            var moduleStates = new List<object?>();
            if (pps.modules != null)
            {
                foreach (var module in pps.modules)
                {
                    if (DeployableState(module) is { } state)
                    {
                        moduleStates.Add(state);
                    }
                }
            }

            var resources = new Dictionary<string, object?>();
            if (pps.resources != null)
            {
                foreach (var res in pps.resources)
                {
                    if (res == null || string.IsNullOrEmpty(res.resourceName))
                    {
                        continue;
                    }
                    resources[res.resourceName] = new Dictionary<string, object?>
                    {
                        ["amount"] = res.amount,
                        ["maxAmount"] = res.maxAmount,
                    };
                }
            }

            return new Dictionary<string, object?>
            {
                ["id"] = pps.flightID != 0 ? pps.flightID.ToString() : null,
                ["parentId"] = parentId,
                ["name"] = info != null ? info.name : pps.partName,
                ["title"] = GameWords.PartTitle(info),
                ["position"] = new double[] { pps.position.x, pps.position.y, pps.position.z },
                ["up"] = Vec3Array(pps.rotation * Vector3.up),
                ["forward"] = Vec3Array(pps.rotation * Vector3.forward),
                ["bounds"] = new Dictionary<string, object?>
                {
                    ["size"] = Vec3Array(box.Size),
                    ["center"] = box.HasMesh ? Vec3Array(box.Center) : null,
                },
                ["shape"] = info != null ? PartShapeWire.Key(info.name, variant) : null,
                ["shapePoses"] = prefab != null ? PartShapePoses.Saved(prefab, variant, SavedModules(pps, nameof(ModuleStructuralNode)), AttachedNodes(pps)) : null,
                ["fairing"] = FairingShellRead.Saved(SavedFairing(pps), prefab),
                ["dryMass"] = (double)pps.mass,
                ["inverseStage"] = pps.inverseStageIndex,
                ["maxTemp"] = prefab != null ? prefab.maxTemp : (double?)null,
                ["skinMaxTemp"] = prefab != null && prefab.skinMaxTemp > 0 ? prefab.skinMaxTemp : (double?)null,
                ["category"] = info != null ? info.category.ToString() : null,
                ["categoryOrdinal"] = info != null ? (int)info.category : (int?)null,
                ["modules"] = modules,
                ["isRobotics"] = prefab != null && prefab.isRobotic(),
                ["isPowerRelated"] = StoresCharge(pps) || (prefab != null && KspHost.MakesPower(prefab)),
                ["fuelLineTargetId"] = prefab != null && IsFuelLine(prefab) ? SavedPartReads.FuelLineTarget(pps.partData, CraftIds(snapshots)) : null,
                ["actionBindings"] = prefab != null ? ActionBindings(pps, prefab) : null,
                ["moduleStates"] = moduleStates,
                ["resources"] = resources,
            };
        }

        private static bool StoresCharge(ProtoPartSnapshot pps)
        {
            if (pps.resources != null)
            {
                foreach (var resource in pps.resources)
                {
                    if (resource?.resourceName == "ElectricCharge" && resource.maxAmount > 0)
                    {
                        return true;
                    }
                }
            }
            return false;
        }

        private static bool IsFuelLine(Part prefab) =>
            prefab.Modules?.GetModules<CompoundParts.CModuleFuelLine>() is { Count: > 0 };

        private static IEnumerable<KeyValuePair<uint, uint>> CraftIds(List<ProtoPartSnapshot> snapshots)
        {
            foreach (var part in snapshots)
            {
                if (part != null)
                {
                    yield return new KeyValuePair<uint, uint>(part.craftID, part.flightID);
                }
            }
        }

        /// <summary>The part's action-group bindings as a loaded part reports them: its own actions, then each saved module's.</summary>
        private static List<object?> ActionBindings(ProtoPartSnapshot pps, Part prefab)
        {
            var rows = new List<object?>();
            AddBindings(rows, prefab.Actions, pps.partActions, null);
            if (pps.modules == null || prefab.Modules == null)
            {
                return rows;
            }

            /* Several modules of one part can share a class, and the save keeps them in the prefab's order. */
            var seen = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var saved in pps.modules)
            {
                if (saved?.moduleName == null)
                {
                    continue;
                }

                seen.TryGetValue(saved.moduleName, out var nth);
                seen[saved.moduleName] = nth + 1;
                foreach (PartModule module in prefab.Modules)
                {
                    if (module != null && module.moduleName == saved.moduleName && nth-- == 0)
                    {
                        AddBindings(rows, module.Actions, saved.moduleValues?.GetNode("ACTIONS"), saved.moduleName);
                        break;
                    }
                }
            }

            return rows;
        }

        private static void AddBindings(List<object?> rows, BaseActionList? actions, ConfigNode? saved, string? module)
        {
            if (actions == null)
            {
                return;
            }

            foreach (var action in actions)
            {
                if (action != null
                    && SavedPartReads.BindingRow(action.guiName, module, SavedPartReads.ActionGroups(saved, action.name, action.actionGroup, action.defaultActionGroup)) is { } row)
                {
                    rows.Add(row);
                }
            }
        }

        /// <summary>
        /// A solar panel's, radiator's or antenna's deploy state from the module's
        /// saved <c>deployState</c>, in the words a loaded part reports. Null for
        /// every other module, whose state is not saved in a form read here.
        /// </summary>
        private static Dictionary<string, object?>? DeployableState(ProtoPartModuleSnapshot module)
        {
            string? type = module?.moduleName switch
            {
                "ModuleDeployableSolarPanel" => "solarPanel",
                "ModuleDeployableRadiator" => "radiator",
                "ModuleDeployableAntenna" => "antenna",
                _ => null,
            };
            var saved = module?.moduleValues?.GetValue("deployState");
            if (type == null || saved == null
                || !Enum.TryParse<ModuleDeployablePart.DeployState>(saved, out var state))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["type"] = type,
                ["state"] = KspHost.MapDeployState(state),
                ["tracking"] = null,
                ["flameout"] = null,
            };
        }

        /// <summary>The saved values of the part's modules named <paramref name="name"/>, in the order they were saved.</summary>
        private static List<ConfigNode?> SavedModules(ProtoPartSnapshot pps, string name)
        {
            var found = new List<ConfigNode?>();
            if (pps.modules != null)
            {
                foreach (var module in pps.modules)
                {
                    if (module?.moduleName == name)
                    {
                        found.Add(module.moduleValues);
                    }
                }
            }
            return found;
        }

        /// <summary>The part's attach nodes that have a part on them.</summary>
        private static HashSet<string> AttachedNodes(ProtoPartSnapshot pps)
        {
            var nodes = new List<KeyValuePair<string, int>>();
            if (pps.attachNodes != null)
            {
                foreach (var node in pps.attachNodes)
                {
                    if (node != null)
                    {
                        nodes.Add(new KeyValuePair<string, int>(node.id, node.partIdx));
                    }
                }
            }
            return SavedPartRules.AttachedFromSnapshots(nodes);
        }

        /// <summary>The saved values of the part's fairing module, or null when it has none saved.</summary>
        private static ConfigNode? SavedFairing(ProtoPartSnapshot pps)
        {
            if (pps.modules == null)
            {
                return null;
            }
            foreach (var module in pps.modules)
            {
                if (module?.moduleName == nameof(ModuleProceduralFairing))
                {
                    return module.moduleValues;
                }
            }
            return null;
        }

        /// <summary>
        /// <paramref name="box"/> replaced by the box of the procedural part the
        /// saved modules describe, since its prefab holds only the default part: a
        /// B9 wing's outline from its <c>WingProcedural</c> module, or a
        /// ProceduralParts tank from its <c>ProceduralShape*</c> module. Unchanged
        /// when the part has neither or the module saved no size.
        /// </summary>
        internal static PrefabBox WithSavedSize(PrefabBox box, List<ConfigNode?> wingModules, List<ConfigNode?> shapeModules)
        {
            var wing = wingModules.Count > 0 ? wingModules[0] : null;
            if (wing != null && SavedProceduralWing.Measure(key => wing.GetValue(key)) is { } outline)
            {
                return Boxed(outline.Size, outline.Center);
            }

            var shape = shapeModules.Count > 0 ? shapeModules[0] : null;
            if (shape != null && SavedProceduralTank.Size(key => shape.GetValue(key)) is { } size)
            {
                return Boxed(size, new double[3]);
            }

            return box;
        }

        private static PrefabBox Boxed(double[] size, double[] center) => new PrefabBox
        {
            HasMesh = true,
            Size = new Vector3((float)size[0], (float)size[1], (float)size[2]),
            Center = new Vector3((float)center[0], (float)center[1], (float)center[2]),
        };

        private static List<ConfigNode?> SavedShapeModules(ProtoPartSnapshot pps)
        {
            var found = new List<ConfigNode?>();
            if (pps.modules != null)
            {
                foreach (var module in pps.modules)
                {
                    if (module?.moduleName != null && module.moduleName.StartsWith(SavedProceduralTank.ModulePrefix, StringComparison.Ordinal))
                    {
                        found.Add(module.moduleValues);
                    }
                }
            }
            return found;
        }

        /// <summary>The box of the part named <paramref name="partName"/>, measured once on its prefab.</summary>
        internal static PrefabBox Measure(string? partName, Part? prefab, string? variantName)
        {
            if (partName == null || prefab == null)
            {
                return default;
            }

            var key = partName + "|" + variantName;
            if (PrefabBoxes.TryGetValue(key, out var cached))
            {
                return cached;
            }

            var box = new PrefabBox();
            box.HasMesh = PartMeshBounds.TryMeasure(prefab, variantName, out box.Center, out box.Size, out var path);
            GonogoLog.Info("parts", "bounds path for prefab \"" + key + "\": " + path);
            PrefabBoxes[key] = box;
            return box;
        }

        private static double[] Vec3Array(Vector3 v) => new double[] { v.x, v.y, v.z };
    }
}
