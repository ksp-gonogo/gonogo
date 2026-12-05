using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// Puts the weight of the assigned crew onto an editor craft's wire rows and
    /// totals, so a part's dry mass in the editor includes its kerbals as a
    /// flying part's does.
    /// </summary>
    internal static class EditorCrewMass
    {
        public static void Add(IDictionary<string, object?> craft, IEnumerable<object?> partRows, IReadOnlyDictionary<string, double> crewByPartId)
        {
            var total = 0.0;
            foreach (var item in partRows)
            {
                if (item is IDictionary<string, object?> row
                    && row.TryGetValue("id", out var id) && id is string key
                    && crewByPartId.TryGetValue(key, out var aboard))
                {
                    row["dryMass"] = (double)row["dryMass"]! + aboard;
                }
            }

            foreach (var aboard in crewByPartId.Values)
            {
                total += aboard;
            }

            craft["mass"] = (double)craft["mass"]! + total;
            craft["dryMass"] = (double)craft["dryMass"]! + total;
        }
    }
}
