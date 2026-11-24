using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping for the <c>editor.craft</c> and <c>editor.parts</c>
    /// channels, the craft open in the vehicle editor. Gonogo.KSP.EditorFloor
    /// reads the editor into the raw dictionaries described below and this class
    /// turns them into the wire dictionaries <c>JsonWriter</c> walks, with the
    /// same null-on-absence rules every other provider follows.
    ///
    /// <para>Raw craft: <c>revision</c>, <c>facility</c> (the
    /// <see cref="KspEditorFacility"/> ordinal), <c>name</c>, <c>mass</c>,
    /// <c>dryMass</c>, <c>centreOfMass</c> (<c>[x,y,z]</c> or null),
    /// <c>dvReady</c>, <c>dvBody</c>, <c>dvAltitude</c> and a <c>deltaV</c> group
    /// shaped as <c>KspHost</c>'s, with <c>stages</c> and <c>summary</c>. Raw
    /// parts: <c>revision</c> and <c>parts</c>, a list of the rows
    /// <c>vessel.parts</c> maps.</para>
    /// </summary>
    public static class EditorViewProvider
    {
        public const string CraftTopic = "editor.craft";
        public const string PartsTopic = "editor.parts";

        /// <summary>
        /// The <c>editor.craft</c> payload, or null when there is no craft. The
        /// action groups are derived from the part rows, so both raw dictionaries
        /// are needed; a craft sent without its parts carries no groups.
        /// </summary>
        public static EditorCraft? BuildCraft(IDictionary<string, object?>? craft, IDictionary<string, object?>? parts)
        {
            if (craft == null)
            {
                return null;
            }

            var dvReady = SnapshotDict.GetBool(craft, "dvReady") ?? false;
            var deltaV = craft.TryGetValue("deltaV", out var rawDeltaV) ? rawDeltaV as IDictionary<string, object?> : null;
            var stages = new List<StageDeltaVEntry>();
            if (dvReady && deltaV != null && deltaV.TryGetValue("stages", out var rawStages) && rawStages is IEnumerable<object?> list)
            {
                foreach (var entry in list)
                {
                    if (entry is IDictionary<string, object?> row)
                    {
                        stages.Add(StageDeltaVViewProvider.ReadStage(row));
                    }
                }
            }

            StageDeltaVSummary? summary = null;
            if (dvReady && deltaV != null && deltaV.TryGetValue("summary", out var rawSummary) && rawSummary is IDictionary<string, object?> summaryRow)
            {
                summary = StageDeltaVViewProvider.ReadSummary(summaryRow);
            }

            return new EditorCraft
            {
                Revision = SnapshotDict.GetInt(craft, "revision") ?? 0,
                Facility = (KspEditorFacility)(SnapshotDict.GetInt(craft, "facility") ?? (int)KspEditorFacility.None),
                Name = SnapshotDict.GetString(craft, "name") ?? "",
                Mass = SnapshotDict.GetDouble(craft, "mass") ?? 0.0,
                DryMass = SnapshotDict.GetDouble(craft, "dryMass") ?? 0.0,
                CentreOfMass = SnapshotDict.GetVec3(craft, "centreOfMass"),
                DvReady = dvReady,
                DvBody = SnapshotDict.GetString(craft, "dvBody"),
                DvAltitude = SnapshotDict.GetDouble(craft, "dvAltitude"),
                Stages = stages,
                DeltaV = summary,
                ActionGroups = ActionGroups(MapParts(parts)),
                CustomGroups = CustomGroups(craft),
            };
        }

        /// <summary>The groups the backend listed in the editor, or null when it listed none to read.</summary>
        private static List<ActionGroupState>? CustomGroups(IDictionary<string, object?> craft)
        {
            if (!craft.TryGetValue("customGroups", out var raw) || raw is not IEnumerable<object?> rows)
            {
                return null;
            }

            var groups = new List<ActionGroupState>();
            foreach (var row in rows)
            {
                if (row is IDictionary<string, object?> group && SnapshotDict.GetInt(group, "index") is int index)
                {
                    groups.Add(new ActionGroupState { Index = index, Name = SnapshotDict.GetString(group, "name") ?? "AG" + index, State = null });
                }
            }

            return groups;
        }

        /// <summary>The <c>editor.parts</c> payload, or null when there is no craft.</summary>
        public static EditorParts? BuildParts(IDictionary<string, object?>? parts)
        {
            if (parts == null)
            {
                return null;
            }

            return new EditorParts
            {
                Revision = SnapshotDict.GetInt(parts, "revision") ?? 0,
                Parts = MapParts(parts),
            };
        }

        /// <summary>The <c>editor.craft</c> wire payload, or null when there is no craft.</summary>
        public static Dictionary<string, object?>? BuildCraftWire(IDictionary<string, object?>? craft, IDictionary<string, object?>? parts) =>
            BuildCraft(craft, parts) is { } built ? ToWire(built) : null;

        /// <summary>The <c>editor.parts</c> wire payload, or null when there is no craft.</summary>
        public static Dictionary<string, object?>? BuildPartsWire(IDictionary<string, object?>? parts) =>
            BuildParts(parts) is { } built ? ToWire(built) : null;

        /// <summary>
        /// Each action group with at least one bound action, with those actions,
        /// ordered by the group's mask and then its name. A group name this build
        /// does not know has mask 0 and sorts first.
        /// </summary>
        public static List<EditorActionGroup> ActionGroups(IEnumerable<VesselPart> parts)
        {
            var groups = new Dictionary<string, EditorActionGroup>(StringComparer.Ordinal);
            foreach (var part in parts)
            {
                foreach (var binding in part.ActionBindings)
                {
                    foreach (var name in binding.Groups)
                    {
                        if (!groups.TryGetValue(name, out var group))
                        {
                            group = new EditorActionGroup
                            {
                                Group = name,
                                Mask = Enum.TryParse<KspActionGroup>(name, out var known) ? (int)known : 0,
                            };
                            groups[name] = group;
                        }

                        group.Actions.Add(new EditorGroupAction { PartId = part.Id, Action = binding.Action });
                    }
                }
            }

            return groups.Values.OrderBy(g => g.Mask).ThenBy(g => g.Group, StringComparer.Ordinal).ToList();
        }

        private static List<VesselPart> MapParts(IDictionary<string, object?>? parts)
        {
            var result = new List<VesselPart>();
            if (parts != null && parts.TryGetValue("parts", out var raw) && raw is IEnumerable<object?> rows)
            {
                foreach (var row in rows)
                {
                    if (row is IDictionary<string, object?> part)
                    {
                        result.Add(VesselPartsViewProvider.MapPart(part));
                    }
                }
            }

            return result;
        }

        private static Dictionary<string, object?> ToWire(EditorCraft craft) => new Dictionary<string, object?>
        {
            ["revision"] = craft.Revision,
            ["facility"] = (int)craft.Facility,
            ["name"] = craft.Name,
            ["mass"] = craft.Mass,
            ["dryMass"] = craft.DryMass,
            ["centreOfMass"] = craft.CentreOfMass != null ? VesselPartsViewProvider.ToWire(craft.CentreOfMass) : null,
            ["dvReady"] = craft.DvReady,
            ["dvBody"] = craft.DvBody,
            ["dvAltitude"] = craft.DvAltitude,
            ["stages"] = craft.Stages.Select(s => (object?)StageDeltaVViewProvider.ToWire(s)).ToList(),
            ["deltaV"] = craft.DeltaV != null ? StageDeltaVViewProvider.ToWire(craft.DeltaV) : null,
            ["actionGroups"] = craft.ActionGroups.Select(g => (object?)ToWire(g)).ToList(),
            ["customGroups"] = craft.CustomGroups?.Select(g => (object?)new Dictionary<string, object?> { ["index"] = g.Index, ["name"] = g.Name, ["state"] = g.State }).ToList(),
        };

        private static Dictionary<string, object?> ToWire(EditorParts parts) => new Dictionary<string, object?>
        {
            ["revision"] = parts.Revision,
            ["parts"] = parts.Parts.Select(p => (object?)VesselPartsViewProvider.ToWire(p)).ToList(),
        };

        private static Dictionary<string, object?> ToWire(EditorActionGroup group) => new Dictionary<string, object?>
        {
            ["group"] = group.Group,
            ["mask"] = group.Mask,
            ["actions"] = group.Actions.Select(a => (object?)ToWire(a)).ToList(),
        };

        private static Dictionary<string, object?> ToWire(EditorGroupAction action) => new Dictionary<string, object?>
        {
            ["partId"] = action.PartId,
            ["action"] = action.Action,
        };
    }
}
