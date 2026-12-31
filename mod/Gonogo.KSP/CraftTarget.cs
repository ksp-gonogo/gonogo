using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// Which target a craft has. The game keeps one in three places: the target
    /// <c>FlightGlobals</c> holds, which is of whatever is flown now and outlives the
    /// scene it was set in; each loaded craft's own <c>targetObject</c>; and the target
    /// saved with each craft, which it puts back when the craft is flown again.
    /// </summary>
    internal static class CraftTarget
    {
        /// <summary>
        /// The target of the craft being flown. When a craft is flown the game clears
        /// the target it holds, waits out its physics hold, then sets the saved one and
        /// drops its copy of it (<c>Vessel.pTI</c>), so the craft has its saved target
        /// for as long as that copy stands. A saved target with no orbit driver is one
        /// the game never sets.
        /// </summary>
        /// <param name="held">The target <c>FlightGlobals</c> holds.</param>
        /// <param name="focused">The vessel the game is flying.</param>
        /// <param name="find">The game's own lookup of a saved target.</param>
        public static ITargetable? OfFlown(ITargetable? held, Vessel? focused, Func<ProtoTargetInfo, ITargetable?> find)
        {
            if (Standing(held) is { } set)
            {
                return set;
            }
            var saved = ReferenceEquals(focused, null) ? null : focused!.pTI;
            if (saved == null)
            {
                return null;
            }
            var restoring = Standing(find(saved));
            return restoring != null && restoring.GetOrbitDriver() != null ? restoring : null;
        }

        /// <summary>
        /// The target of a craft that is not being flown: its own while it is loaded,
        /// and the one it was saved with while it is on rails. The target a loaded
        /// craft was saved with can be one it has since been cleared of.
        /// </summary>
        public static ITargetable? OfAnother(Vessel craft, Func<ProtoTargetInfo, ITargetable?> find)
        {
            if (craft.loaded)
            {
                return Standing(craft.targetObject);
            }
            var saved = craft.protoVessel?.targetInfo;
            return saved == null ? null : Standing(find(saved));
        }

        /// <summary>
        /// Sets the target of the craft being flown, or clears it with null. A saved
        /// target the game has still to put back is changed to match: the game looks it
        /// up in the same record when its wait ends, and would undo this choice.
        /// </summary>
        public static void Choose(ITargetable? target, Vessel? focused, Action<ITargetable?> set)
        {
            set(target);
            var saved = ReferenceEquals(focused, null) ? null : focused!.pTI;
            if (saved == null)
            {
                return;
            }
            var chosen = new ProtoTargetInfo(target);
            saved.targetType = chosen.targetType;
            saved.partUID = chosen.partUID;
            saved.vesselId = chosen.vesselId;
            saved.uniqueName = chosen.uniqueName;
            saved.partModuleIndex = chosen.partModuleIndex;
        }

        /* A target outlives its object in the game's own fields, as a destroyed Unity object that is not a null reference. */
        private static ITargetable? Standing(ITargetable? target)
        {
            if (target == null || (target is UnityEngine.Object built && built == null))
            {
                return null;
            }
            var owner = target.GetVessel();
            return ReferenceEquals(owner, null) || ActiveVesselScope.Living(owner) != null ? target : null;
        }
    }
}
