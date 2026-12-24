using System;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// The host side of craft lanes: every craft's vessel readings kept on that
    /// craft's own node, so a centre is told them after that craft's own signal
    /// delay whichever craft is active, and a screen reading an active-vessel
    /// topic is shown the active craft's lane.
    /// </summary>
    public interface ICraftLaneHost
    {
        /// <summary>
        /// Declares that <paramref name="topic"/> describes whichever craft is
        /// active: each reading is also kept in that craft's lane, and a screen
        /// subscribed to it reads the active craft's lane, re-pointed at a switch.
        /// Call while registering, before the engine starts.
        /// </summary>
        /// <param name="topic">The active-vessel topic.</param>
        /// <param name="withdrawnWhenNotRead">
        /// Whether a craft whose lane holds a reading of <paramref name="topic"/>, and which
        /// then reads nothing, no longer has one from that instant. False leaves the last
        /// reading standing.
        /// </param>
        /// <param name="readFrom">
        /// Whether a snapshot of a craft was read for <paramref name="topic"/>, so that nothing
        /// in it means the craft has none rather than that nobody looked, and is kept as a
        /// reading. With none given, a craft that reads nothing is left without a reading.
        /// </param>
        void FollowActiveCraft(string topic, bool withdrawnWhenNotRead = false, Func<KspSnapshot, bool>? readFrom = null);

        /// <summary>
        /// Declares that <paramref name="topic"/> has no reading in a snapshot
        /// <paramref name="unread"/> accepts, so nothing is sent or kept for it:
        /// neither a value nor word that there is none. A screen holds the last
        /// reading it was sent. Call while registering, before the engine starts.
        /// </summary>
        void SayNothingWhile(string topic, Func<KspSnapshot, bool> unread);

        /// <summary>
        /// Builds every following topic for the craft <paramref name="vesselId"/>
        /// from <paramref name="snapshot"/>, which holds that one craft as its
        /// <c>vessel</c> entry, with each topic's own mapper, and keeps the
        /// readings in that craft's lane at <see cref="KspSnapshot.Ut"/>. A
        /// topic whose mapper reads nothing for this craft is left without a
        /// reading rather than given an empty one, unless it is one that is
        /// withdrawn when not read or the snapshot was read for it and the craft
        /// has none. Meant for a craft that is not the
        /// active one, whose lane is kept from its own readings; a reading of a
        /// craft that has just become active is still its reading at that instant.
        /// </summary>
        void WriteCraftSnapshot(string vesselId, KspSnapshot snapshot);

        /// <summary>
        /// Keeps <paramref name="value"/> in the lane of the craft
        /// <paramref name="vesselId"/> as <c>craft.&lt;guid&gt;.&lt;fact&gt;</c>, at
        /// <paramref name="ut"/>: something the game holds about that craft that no
        /// active-vessel topic carries, such as the tanks in its saved snapshot.
        /// Ignored for a <paramref name="fact"/> that names an active-vessel topic.
        /// </summary>
        void HoldCraftFact(string vesselId, string fact, object? value, double ut);

        /// <summary>
        /// Keeps what <paramref name="topic"/>'s mapper builds from <paramref name="then"/> in the
        /// lane of the craft <paramref name="vesselId"/> at <see cref="KspSnapshot.Ut"/>, an instant
        /// already past, for a caller that has shown the reading was true then. Kept only at an
        /// instant the craft was itself read, in contact and since the last load, and it reaches
        /// each centre by the delay the craft had at that instant. State a topic's readings in
        /// ascending order.
        /// </summary>
        void StateProvedReading(string vesselId, string topic, KspSnapshot then);

        /// <summary>
        /// Calls <paramref name="dropped"/> when a load, a revert or a scene change
        /// puts the game back, with the UT after which every craft's readings were
        /// dropped, negative infinity when all of them were. A topic's mapper that
        /// remembers earlier readings must forget the same ones.
        /// </summary>
        void OnReadingsDropped(Action<double> dropped);
    }
}
