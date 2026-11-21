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
        /// <summary>Whether both state the same signal speed and name the same nodes with the same reach, in the same order.</summary>
        public static bool Same(CommsEditorLinks a, CommsEditorLinks b)
        {
            if (a.SignalSpeed != b.SignalSpeed || a.Nodes.Count != b.Nodes.Count)
            {
                return false;
            }

            for (var i = 0; i < a.Nodes.Count; i++)
            {
                var x = a.Nodes[i];
                var y = b.Nodes[i];
                if (x.Id != y.Id || x.Name != y.Name || x.ReachMeters != y.ReachMeters)
                {
                    return false;
                }
            }

            return true;
        }
    }
}
