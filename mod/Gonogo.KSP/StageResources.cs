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
        public static Dictionary<string, object?> Build(DeltaVStageInfo stage)
        {
            var totals = new Dictionary<string, (double current, double max)>();
            var parts = stage.parts;
            if (parts != null)
            {
                foreach (var partInfo in parts)
                {
                    /*
                     * stageFuelMass says which parts belong to the stage, and nothing more:
                     * the resource list inside it is copied when the entry is first made and
                     * the simulation never refreshes it, so amounts come from the part
                     */
                    if (partInfo?.stageFuelMass == null || !partInfo.stageFuelMass.ContainsKey(stage.stage))
                    {
                        continue;
                    }

                    var resources = partInfo.part?.Resources;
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
