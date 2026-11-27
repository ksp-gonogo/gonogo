using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// Compares two editor link payloads by what they say, so an unchanged reach
    /// can keep the instance already published and the emitter's change-gate,
    /// which compares by reference, sends nothing.
    /// </summary>
    public static class EditorLinkLists
    {
        /// <summary>Whether both state the same signal speed and name the same stations and the same other craft with the same reach, in the same order.</summary>
        public static bool Same(CommsEditorLinks a, CommsEditorLinks b)
        {
            if (a.SignalSpeed != b.SignalSpeed || a.Nodes.Count != b.Nodes.Count
                || !SameCurve(a.RelayCurve, b.RelayCurve) || !SameCurve(a.TransmitCurve, b.TransmitCurve))
            {
                return false;
            }

            return SameNodes(a.Nodes, b.Nodes) && SameNodes(a.Craft, b.Craft);
        }

        private static bool SameNodes(IReadOnlyList<CommsEditorLinkNode> a, IReadOnlyList<CommsEditorLinkNode> b)
        {
            if (a.Count != b.Count)
            {
                return false;
            }

            for (var i = 0; i < a.Count; i++)
            {
                var x = a[i];
                var y = b[i];
                if (x.Id != y.Id || x.Name != y.Name || x.ReachMeters != y.ReachMeters || x.RelayRelayRange != y.RelayRelayRange
                    || x.CraftRelayStationTransmitRange != y.CraftRelayStationTransmitRange || x.StationRelayCraftTransmitRange != y.StationRelayCraftTransmitRange)
                {
                    return false;
                }
            }

            return true;
        }

        private static bool SameCurve(IReadOnlyList<CommsStockCurveKey>? a, IReadOnlyList<CommsStockCurveKey>? b)
        {
            if (a == null || b == null)
            {
                return a == null && b == null;
            }

            if (a.Count != b.Count)
            {
                return false;
            }

            for (var i = 0; i < a.Count; i++)
            {
                if (a[i].Time != b[i].Time || a[i].Value != b[i].Value || a[i].InTangent != b[i].InTangent || a[i].OutTangent != b[i].OutTangent)
                {
                    return false;
                }
            }

            return true;
        }
    }
}
