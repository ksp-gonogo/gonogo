using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The per-resource current and max amounts held by the parts of one stage of the
    /// stock ΔV simulation, scoped to that stage rather than the whole vessel. A stage
    /// holding no resources is an empty map.
    /// </summary>
    internal static class StageResources
    {
        /// <summary>The flight ids of the parts whose resources <see cref="Build"/> counts, by stage.</summary>
        public static Dictionary<int, IReadOnlyList<uint>> PartsByStage(List<DeltaVStageInfo>? stages)
        {
            var byStage = new Dictionary<int, IReadOnlyList<uint>>();
            if (stages == null)
            {
                return byStage;
            }
            foreach (var stage in stages)
            {
                if (stage == null)
                {
                    continue;
                }
                var parts = new List<uint>();
                foreach (var info in stage.parts ?? new List<DeltaVPartInfo>())
                {
                    if (InStage(info, stage) && info?.part != null)
                    {
                        parts.Add(info.part.flightID);
                    }
                }
                byStage[stage.stage] = parts;
            }
            return byStage;
        }

        /*
         * The game lists in stage.parts every part still attached when the stage
         * burns. In KSP 1.12 stageFuelMass holds an entry for each stage the
         * simulation has run with the part, and that entry decides. KSP Retooled keeps
         * the field and never fills it, so an empty one leaves the list to decide. The
         * resource list inside an entry is copied when the entry is first made and the
         * simulation never refreshes it, so amounts come from the part.
         */
        private static bool InStage(DeltaVPartInfo? info, DeltaVStageInfo stage)
        {
            if (info == null)
            {
                return false;
            }
            var simulated = info.stageFuelMass;
            return simulated == null || simulated.Count == 0 || simulated.ContainsKey(stage.stage);
        }

        public static Dictionary<string, object?> Build(DeltaVStageInfo stage)
        {
            var totals = new Dictionary<string, (double current, double max)>();
            var parts = stage.parts;
            if (parts != null)
            {
                foreach (var partInfo in parts)
                {
                    if (!InStage(partInfo, stage))
                    {
                        continue;
                    }

                    var resources = partInfo?.part?.Resources;
                    if (resources == null)
                    {
                        continue;
                    }

                    foreach (var res in resources)
                    {
                        if (res == null || string.IsNullOrEmpty(res.resourceName))
                        {
                            continue;
                        }

                        totals.TryGetValue(res.resourceName, out var running);
                        totals[res.resourceName] = (running.current + res.amount, running.max + res.maxAmount);
                    }
                }
            }

            var result = new Dictionary<string, object?>();
            foreach (var kvp in totals)
            {
                result[kvp.Key] = new Dictionary<string, object?>
                {
                    ["current"] = kvp.Value.current,
                    ["max"] = kvp.Value.max,
                };
            }
            return result;
        }
    }
}
