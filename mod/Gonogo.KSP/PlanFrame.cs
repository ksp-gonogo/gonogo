using CommNet;
using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// How a node's position in the game's world axes becomes one in the contact
    /// plan's axes. Set by the contact plan's own pass, which holds the frame fit,
    /// and read by whatever else needs a node's place in the plan's frame. Main thread.
    /// </summary>
    internal static class PlanFrame
    {
        /// <summary>The node, the position the game gave for it in world axes, or null, and the game time the position is wanted at, to its position in the plan's axes, or null where the frame cannot be fitted. Null until the contact plan has started.</summary>
        internal static Func<CommNode?, Sitrep.Contract.Vector3d?, double, Sitrep.Contract.Vector3d?>? Place;
    }
}
