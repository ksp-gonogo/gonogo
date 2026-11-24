using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping logic for the <c>vessel.parts</c> channel,
    /// the active vessel's full part-tree topology. Kept separate from
    /// <see cref="PartsViewProvider"/> (which owns the <c>parts.power</c>/
    /// <c>parts.robotics</c> raw dicts): this channel's domain is
    /// <c>vessel</c>, so it is subject-provenance-scoped exactly like
    /// <see cref="VesselViewProvider"/> (every payload's <c>Meta.Source</c> is
    /// <c>"vessel:&lt;guid&gt;"</c>; the whole payload is <c>null</c> when
    /// there is no active vessel / no <c>topology</c> group this tick), and it
    /// lives on <c>Gonogo.KSP.VesselUplink</c> beside <c>vessel.structure</c>.
    ///
    /// <para><b>Raw snapshot encoding (<c>Gonogo.KSP.KspHost.BuildTopology</c>
    /// populates exactly this shape at <c>Values["vessel"]["topology"]</c>: a
    /// list like <c>maneuverNodes</c>, entirely omitted when there's no active
    /// vessel):</b></para>
    /// <code>
    /// Values["vessel"]["topology"] = [
    ///   { "id", "parentId", "name", "title",
    ///     "position": [x,y,z], "up": [x,y,z]|null, "forward": [x,y,z]|null,
    ///     "bounds": { "size": [x,y,z], "center": [x,y,z]|null },
    ///     "dryMass", "inverseStage", "maxTemp", "skinMaxTemp"|null,
    ///     "currentTemp"|null, "skinTemp", "category", "categoryOrdinal"|null,
    ///     "modules": [ "ModuleEngines", ... ],
    ///     "isRobotics", "isPowerRelated", "fuelLineTargetId"|null,
    ///     "resources": { "<name>": { "amount", "maxAmount", "flow"|null, "nominalFlow"|null }, ... },
    ///     "moduleStates": [ { "type", "state", "tracking"|null, "flameout"|null }, ... ] }, ...
    /// ]
    /// </code>
    ///
    /// <para><b>Wire adapter.</b> Same reasoning as
    /// <see cref="VesselViewProvider"/>'s <c>*Wire</c> methods: the typed POCOs
    /// (<see cref="VesselParts"/>/<see cref="VesselPart"/>/<see cref="PartBounds"/>)
    /// are never handed to <c>JsonWriter.AppendValue</c> raw, <see cref="ToWire(VesselParts)"/>
    /// flattens them into the <c>Dictionary&lt;string, object?&gt;</c> tree the
    /// writer understands. <see cref="BuildPartsWire"/> is what
    /// <c>VesselUplink.Register</c> hands to <c>AddChannelSource</c>;
    /// <see cref="BuildParts"/> is the typed logic itself, exercised directly by
    /// unit tests.</para>
    /// </summary>
    public static class VesselPartsViewProvider
    {
        public const string PartsTopic = "vessel.parts";


        public static VesselParts? BuildParts(KspSnapshot? snapshot)
        {
            var vessel = GetVesselGroup(snapshot);
            if (vessel == null || !TryGetSubjectId(vessel, out var vesselId))
            {
                return null;
            }

            if (!vessel.TryGetValue("topology", out var rawTopology) || rawTopology is not IEnumerable<object?> rawList)
            {
                // No topology group at all this tick (KspHost.BuildTopology
                // returned null or the group build threw and was omitted),
                // never a fabricated empty-vessel record.
                return null;
            }

            var parts = new List<VesselPart>();
            foreach (var rawEntry in rawList)
            {
                if (rawEntry is IDictionary<string, object?> raw)
                {
                    parts.Add(MapPart(raw));
                }
            }

            return new VesselParts
            {
                Parts = parts,
                Meta = BuildMeta(vesselId),
            };
        }

        /// <summary>
        /// The <c>trackingStation.vessel.&lt;guid&gt;.parts</c> wire payload for one
        /// craft, from the same raw part rows <c>KspHost.BuildTopology</c> writes for
        /// <c>vessel.parts</c> (or <c>ProtoVesselTopology</c> writes for an unloaded
        /// craft). Null when there are no rows to map, so a craft whose read failed
        /// publishes nothing rather than an empty tree.
        /// </summary>
        public static Dictionary<string, object?>? BuildTrackedPartsWire(IEnumerable<object?>? rawTopology) =>
            BuildTrackedParts(rawTopology) is { } parts ? ToWire(parts) : null;

        public static TrackingStationVesselParts? BuildTrackedParts(IEnumerable<object?>? rawTopology)
        {
            if (rawTopology == null)
            {
                return null;
            }

            var parts = new List<VesselPart>();
            foreach (var rawEntry in rawTopology)
            {
                if (rawEntry is IDictionary<string, object?> raw)
                {
                    parts.Add(MapPart(raw));
                }
            }

            return parts.Count == 0 ? null : new TrackingStationVesselParts { Parts = parts };
        }

        /// <summary>
        /// The <c>spaceCenter.craft.&lt;facility&gt;.&lt;file&gt;.parts</c> wire payload
        /// for one saved craft file, from the raw part rows
        /// <c>Gonogo.KSP.CraftFileTopology</c> writes. With no rows to map the payload
        /// carries an empty part list and <paramref name="failure"/>, so a file that
        /// could not be read is told apart from one not yet read.
        /// </summary>
        public static Dictionary<string, object?> BuildCraftFilePartsWire(IEnumerable<object?>? rawTopology, string? failure = null) =>
            BuildTrackedParts(rawTopology) is { } tracked
                ? ToWire(new CraftFileParts { Parts = tracked.Parts })
                : ToWire(new CraftFileParts { Failure = string.IsNullOrEmpty(failure) ? "the file has no parts" : failure });

        internal static VesselPart MapPart(IDictionary<string, object?> raw)
        {
            return new VesselPart
            {
                // Id is the join key; the capture only ever omits it for the
                // uninitialized-0 flightID sentinel, which reads through as "".
                Id = GetString(raw, "id") ?? "",
                ParentId = GetString(raw, "parentId"),
                Name = GetString(raw, "name") ?? "",
                Title = GetString(raw, "title") ?? "",
                // Position is a required field but stays a zero Vec3 rather
                // than dropping the whole part if a single part's orgPos read
                // was non-finite (R1/F-1), one bad part must not blank the
                // tree the rest of the topology needs.
                Position = GetVec3(raw, "position") ?? new Vec3(),
                Up = GetVec3(raw, "up"),
                Forward = GetVec3(raw, "forward"),
                Bounds = MapBounds(raw),
                Shape = GetString(raw, "shape"),
                ShapePoses = MapShapePoses(raw),
                Fairing = MapFairing(raw),
                DryMass = GetDouble(raw, "dryMass"),
                InverseStage = GetInt(raw, "inverseStage"),
                MaxTemp = GetDouble(raw, "maxTemp"),
                SkinMaxTemp = GetDouble(raw, "skinMaxTemp"),
                CurrentTemp = GetDouble(raw, "currentTemp"),
                SkinTemp = GetDouble(raw, "skinTemp"),
                Category = GetString(raw, "category") ?? "",
                CategoryOrdinal = (KspPartCategory?)GetInt(raw, "categoryOrdinal"),
                Modules = MapModules(raw),
                IsRobotics = GetBool(raw, "isRobotics"),
                IsPowerRelated = GetBool(raw, "isPowerRelated") ?? false,
                FuelLineTargetId = GetString(raw, "fuelLineTargetId"),
                Resources = MapResources(raw),
                ModuleStates = MapModuleStates(raw),
                ActionBindings = MapActionBindings(raw),
                Seats = raw.TryGetValue("seats", out var rawSeats) && rawSeats is IDictionary<string, object?> seats
                    ? new PartSeats
                    {
                        Capacity = seats["capacity"] is int capacity ? capacity : 0,
                        TransferAvailable = seats["transferAvailable"] is true,
                        IsExternalSeat = seats["isExternalSeat"] is true,
                    }
                    : null,
            };
        }

        private static List<ActionBinding> MapActionBindings(IDictionary<string, object?> raw)
        {
            var result = new List<ActionBinding>();
            if (raw.TryGetValue("actionBindings", out var rawBindings) && rawBindings is IEnumerable<object?> list)
            {
                foreach (var entry in list)
                {
                    if (entry is IDictionary<string, object?> row)
                    {
                        var groups = new List<string>();
                        if (row.TryGetValue("groups", out var rawGroups) && rawGroups is IEnumerable<object?> g)
                        {
                            foreach (var name in g)
                            {
                                if (name is string s) groups.Add(s);
                            }
                        }

                        result.Add(new ActionBinding
                        {
                            Action = GetString(row, "action") ?? "",
                            Module = GetString(row, "module"),
                            Groups = groups,
                            GroupsMask = GetInt(row, "groupsMask") ?? 0,
                        });
                    }
                }
            }

            return result;
        }

        private static Dictionary<string, PartResourceFlow> MapResources(IDictionary<string, object?> raw)
        {
            var result = new Dictionary<string, PartResourceFlow>();
            if (raw.TryGetValue("resources", out var rawResources) && rawResources is IDictionary<string, object?> resources)
            {
                foreach (var kvp in resources)
                {
                    if (kvp.Value is IDictionary<string, object?> row)
                    {
                        result[kvp.Key] = new PartResourceFlow
                        {
                            Amount = GetDouble(row, "amount"),
                            MaxAmount = GetDouble(row, "maxAmount"),
                            Flow = GetDouble(row, "flow"),
                            NominalFlow = GetDouble(row, "nominalFlow"),
                            UnratedProcess = GetBool(row, "unratedProcess") == true ? true : (bool?)null,
                            Transferable = GetBool(row, "transferable"),
                            FlowMode = row.TryGetValue("flowMode", out var flowMode) && flowMode is int mode ? (KspTankFlowMode)mode : (KspTankFlowMode?)null,
                            Locked = GetBool(row, "locked"),
                        };
                    }
                }
            }

            return result;
        }

        private static List<PartModuleState> MapModuleStates(IDictionary<string, object?> raw)
        {
            var result = new List<PartModuleState>();
            if (raw.TryGetValue("moduleStates", out var rawStates) && rawStates is IEnumerable<object?> list)
            {
                foreach (var entry in list)
                {
                    if (entry is IDictionary<string, object?> row)
                    {
                        result.Add(new PartModuleState
                        {
                            Type = GetString(row, "type") ?? "",
                            State = GetString(row, "state") ?? "",
                            Tracking = GetBool(row, "tracking"),
                            Flameout = GetBool(row, "flameout"),
                        });
                    }
                }
            }

            return result;
        }

        private static PartBounds MapBounds(IDictionary<string, object?> raw)
        {
            if (raw.TryGetValue("bounds", out var rawBounds) && rawBounds is IDictionary<string, object?> bounds)
            {
                return new PartBounds
                {
                    Size = GetVec3(bounds, "size") ?? new Vec3(),
                    Center = GetVec3(bounds, "center"),
                };
            }

            return new PartBounds();
        }

        private static List<PartShapePose>? MapShapePoses(IDictionary<string, object?> raw)
        {
            if (!raw.TryGetValue("shapePoses", out var rawPoses) || rawPoses is not IEnumerable<object?> list)
            {
                return null;
            }

            var poses = new List<PartShapePose>();
            foreach (var entry in list)
            {
                if (entry is IDictionary<string, object?> row && GetString(row, "mesh") is { } mesh)
                {
                    var transform = SnapshotDict.GetDoubleArray(row, "transform");
                    poses.Add(new PartShapePose
                    {
                        Mesh = mesh,
                        Shown = GetBool(row, "shown") ?? true,
                        Transform = transform != null && transform.Length == 12 ? new List<double>(transform) : null,
                    });
                }
            }

            return poses.Count > 0 ? poses : null;
        }

        private static FairingShell? MapFairing(IDictionary<string, object?> raw)
        {
            if (!raw.TryGetValue("fairing", out var rawFairing) || rawFairing is not IDictionary<string, object?> fairing)
            {
                return null;
            }

            var pivot = GetVec3(fairing, "pivot");
            var axis = GetVec3(fairing, "axis");
            if (pivot == null || axis == null)
            {
                return null;
            }

            var rings = SnapshotDict.GetDoubleArray(fairing, "rings") ?? new double[0];
            return new FairingShell
            {
                Pivot = pivot,
                Axis = axis,
                // An odd count would pair a height with the next ring's height, so a torn list reads as no shell rather than a wrong one.
                Rings = rings.Length % 2 == 0 ? new List<double>(rings) : new List<double>(),
            };
        }

        private static List<string> MapModules(IDictionary<string, object?> raw)
        {
            var result = new List<string>();
            if (raw.TryGetValue("modules", out var rawModules) && rawModules is IEnumerable<object?> list)
            {
                foreach (var entry in list)
                {
                    if (entry is string name)
                    {
                        result.Add(name);
                    }
                }
            }

            return result;
        }

        // Wire adapter: see the class doc comment for why this exists.

        public static object? BuildPartsWire(KspSnapshot? snapshot) =>
            BuildParts(snapshot) is { } parts ? ToWire(parts) : null;

        private static Dictionary<string, object?> ToWire(VesselParts parts) => new Dictionary<string, object?>
        {
            ["parts"] = parts.Parts.Select(ToWire).ToList<object?>(),
            ["meta"] = ToWire(parts.Meta),
        };

        private static Dictionary<string, object?> ToWire(TrackingStationVesselParts parts) => new Dictionary<string, object?>
        {
            ["parts"] = parts.Parts.Select(ToWire).ToList<object?>(),
        };

        private static Dictionary<string, object?> ToWire(CraftFileParts parts) => new Dictionary<string, object?>
        {
            ["parts"] = parts.Parts.Select(ToWire).ToList<object?>(),
            ["failure"] = parts.Failure,
        };

        internal static Dictionary<string, object?> ToWire(VesselPart part) => new Dictionary<string, object?>
        {
            ["id"] = part.Id,
            ["parentId"] = part.ParentId,
            ["name"] = part.Name,
            ["title"] = part.Title,
            ["position"] = ToWire(part.Position),
            ["up"] = part.Up != null ? ToWire(part.Up) : null,
            ["forward"] = part.Forward != null ? ToWire(part.Forward) : null,
            ["bounds"] = ToWire(part.Bounds),
            ["shape"] = part.Shape,
            ["shapePoses"] = part.ShapePoses?.Select(p => (object?)ToWire(p)).ToList(),
            ["fairing"] = part.Fairing != null ? ToWire(part.Fairing) : null,
            ["dryMass"] = part.DryMass,
            ["inverseStage"] = part.InverseStage,
            ["maxTemp"] = part.MaxTemp,
            ["skinMaxTemp"] = part.SkinMaxTemp,
            ["currentTemp"] = part.CurrentTemp,
            ["skinTemp"] = part.SkinTemp,
            ["category"] = part.Category,
            ["categoryOrdinal"] = part.CategoryOrdinal.HasValue ? (int)part.CategoryOrdinal.Value : (int?)null,
            ["modules"] = part.Modules.Select(m => (object?)m).ToList(),
            ["isRobotics"] = part.IsRobotics,
            ["isPowerRelated"] = part.IsPowerRelated,
            ["fuelLineTargetId"] = part.FuelLineTargetId,
            ["resources"] = part.Resources.ToDictionary(kvp => kvp.Key, kvp => (object?)ToWire(kvp.Value)),
            ["moduleStates"] = part.ModuleStates.Select(m => (object?)ToWire(m)).ToList(),
            ["seats"] = part.Seats != null ? ToWire(part.Seats) : null,
            ["actionBindings"] = part.ActionBindings.Select(b => (object?)ToWire(b)).ToList(),
        };

        private static Dictionary<string, object?> ToWire(ActionBinding binding) => new Dictionary<string, object?>
        {
            ["action"] = binding.Action,
            ["module"] = binding.Module,
            ["groups"] = binding.Groups.Select(g => (object?)g).ToList(),
            ["groupsMask"] = binding.GroupsMask,
        };

        private static Dictionary<string, object?> ToWire(PartResourceFlow row) => new Dictionary<string, object?>
        {
            ["amount"] = row.Amount,
            ["maxAmount"] = row.MaxAmount,
            ["flow"] = row.Flow,
            ["nominalFlow"] = row.NominalFlow,
            ["unratedProcess"] = row.UnratedProcess,
            ["transferable"] = row.Transferable,
            ["flowMode"] = row.FlowMode is { } mode ? (int)mode : (int?)null,
            ["locked"] = row.Locked,
        };

        private static Dictionary<string, object?> ToWire(PartSeats seats) => new Dictionary<string, object?>
        {
            ["capacity"] = seats.Capacity,
            ["transferAvailable"] = seats.TransferAvailable,
            ["isExternalSeat"] = seats.IsExternalSeat,
        };

        private static Dictionary<string, object?> ToWire(PartModuleState module) => new Dictionary<string, object?>
        {
            ["type"] = module.Type,
            ["state"] = module.State,
            ["tracking"] = module.Tracking,
            ["flameout"] = module.Flameout,
        };

        private static Dictionary<string, object?> ToWire(PartBounds bounds) => new Dictionary<string, object?>
        {
            ["size"] = ToWire(bounds.Size),
            ["center"] = bounds.Center != null ? ToWire(bounds.Center) : null,
        };

        private static Dictionary<string, object?> ToWire(PartShapePose pose) => new Dictionary<string, object?>
        {
            ["mesh"] = pose.Mesh,
            ["shown"] = pose.Shown,
            ["transform"] = pose.Transform,
        };

        private static Dictionary<string, object?> ToWire(FairingShell fairing) => new Dictionary<string, object?>
        {
            ["pivot"] = ToWire(fairing.Pivot),
            ["axis"] = ToWire(fairing.Axis),
            ["rings"] = new List<double>(fairing.Rings),
        };

        internal static Dictionary<string, object?> ToWire(Vec3 v) => new Dictionary<string, object?>
        {
            ["x"] = v.X,
            ["y"] = v.Y,
            ["z"] = v.Z,
        };

        private static Dictionary<string, object?> ToWire(PayloadMeta meta) => new Dictionary<string, object?>
        {
            ["source"] = meta.Source,
        };

        // Shared helpers: copied from VesselViewProvider (the per-provider duplication that class documents; matching that convention).

        private static PayloadMeta BuildMeta(string vesselId) => new PayloadMeta
        {
            Source = "vessel:" + vesselId,
        };

        private static bool TryGetSubjectId(IDictionary<string, object?> vessel, out string vesselId)
        {
            if (vessel.TryGetValue("identity", out var rawIdentity) && rawIdentity is IDictionary<string, object?> identity)
            {
                var id = GetString(identity, "id");
                if (!string.IsNullOrEmpty(id))
                {
                    vesselId = id!;
                    return true;
                }
            }
            vesselId = "";
            return false;
        }

        private static IDictionary<string, object?>? GetVesselGroup(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }
            return snapshot.Values.TryGetValue("vessel", out var raw) && raw is IDictionary<string, object?> vessel
                ? vessel
                : null;
        }

        private static string? GetString(IDictionary<string, object?> raw, string key) => SnapshotDict.GetString(raw, key);
        private static bool? GetBool(IDictionary<string, object?> raw, string key) => SnapshotDict.GetBool(raw, key);
        private static int? GetInt(IDictionary<string, object?> raw, string key) => SnapshotDict.GetInt(raw, key);
        private static double? GetDouble(IDictionary<string, object?> raw, string key) => SnapshotDict.GetDouble(raw, key);
        private static Vec3? GetVec3(IDictionary<string, object?> raw, string key) => SnapshotDict.GetVec3(raw, key);
    }
}
