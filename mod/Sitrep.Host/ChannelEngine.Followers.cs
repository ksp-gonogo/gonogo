using System;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// Connections that follow the active craft while there is none, because the craft
    /// they were aboard is gone or was left for the Space Center. Such a connection falls
    /// back to home, which is still being shown that craft in flight and is not told
    /// otherwise until the craft's delay has passed. It is told at once that there is no
    /// craft and is sent nothing more of that craft until home has heard, and from then on
    /// it reads what home reads. The craft flown next, crewed or not, has a seat of its
    /// own: the connection stands there from that moment and reads it with no delay.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /// <summary>The craft whose seat the followers lost. Courier-thread-only.</summary>
        private sealed class CraftLeft
        {
            public CraftLeft(string vesselId)
            {
                VesselId = vesselId;
            }

            public string VesselId { get; }

            /// <summary>The word of its leaving, once the game has said there is no active craft. Null before that, as while a scene loads, and when home knew at once.</summary>
            public DepartedCraft? Loss { get; set; }
        }

        /// <summary>Set while followers without a seat are held back from home. Courier-thread-only.</summary>
        private CraftLeft? _craftFollowersLeft;

        /// <summary>The seat followers stood at when it last moved. Courier-thread-only.</summary>
        private string? _followersSeat;

        /// <summary>The instant the followers' last seat went. Courier-thread-only.</summary>
        private double _followersSeatWentUt = double.NaN;

        private bool _noActiveVesselThisTick;

        /*
         * Set when followers move from one craft's seat to another's: the earlier craft,
         * with the newest instant and the timeline of the readings that were its own.
         * Courier-thread-only
         */
        private (string VesselId, double Ut, int Epoch)? _followersCraftFloor;

        private bool FollowsWithoutASeat(ClientSession session) =>
            session.ChosenVantage == null
            && session.FollowsActiveCraft
            && _activeCraftVantage == null;

        /// <summary>Whether <paramref name="topic"/> describes whichever craft is active, the reports of its link included.</summary>
        private bool IsOfTheCraftFollowed(string topic) =>
            _channelDeclarations.TryGetValue(topic, out var declaration)
            && (FollowsActiveCraft(topic) || ActiveLinkReports.Contains(topic) || IsActiveCraftTopic(topic, declaration));

        /// <summary>Courier thread, before the followers are bound again: holds them back when their seat went, and lets them go when there is a new one.</summary>
        private void NoteFollowersSeatMoved()
        {
            var left = _followersSeat;
            var earlier = left ?? (_craftFollowersLeft == null ? null : VesselCentrePrefix + _craftFollowersLeft.VesselId);
            _followersSeat = _activeCraftVantage;
            if (_followersSeat != null
                && earlier != null
                && earlier.StartsWith(VesselCentrePrefix, StringComparison.Ordinal)
                && !SameCraft(earlier, _followersSeat))
            {
                // This runs ahead of the tick that records anything of the new craft, so all that is recorded by now is the earlier one's.
                _followersCraftFloor = (earlier.Substring(VesselCentrePrefix.Length), _clock.Now(), _courier.CurrentEpoch);
            }
            if (_followersSeat != null)
            {
                _craftFollowersLeft = null;
                return;
            }
            if (left != null && left.StartsWith(VesselCentrePrefix, StringComparison.Ordinal))
            {
                _followersSeatWentUt = _clock.Now();
                _craftFollowersLeft = new CraftLeft(left.Substring(VesselCentrePrefix.Length));
            }
        }

        /// <summary>
        /// Courier thread, once a tick has settled whether a craft is active and before any of
        /// its readings are recorded.
        /// </summary>
        private void NoteCraftFollowersLeft(bool noActiveVessel)
        {
            _noActiveVesselThisTick = noActiveVessel;
            var left = _craftFollowersLeft;
            if (left != null && _departedCraft != null && SameCraft(_departedCraft.VesselId, left.VesselId))
            {
                left.Loss = _departedCraft;
            }
        }

        /// <summary>
        /// Courier thread, after the clock has moved: binds the followers to home once the
        /// word has arrived there. A loss home never hears of leaves it showing the craft,
        /// so they are held back until another is flown and they stand at its seat.
        /// </summary>
        private void MoveFollowersHomeOnceItHasHeard()
        {
            var left = _craftFollowersLeft;
            if (left == null)
            {
                return;
            }
            var heard = left.Loss == null
                ? _noActiveVesselThisTick
                : _clock.Now() >= LossDueAt(left.Loss, _freshConnectionVantage);
            if (heard)
            {
                MoveFollowersHome();
            }
        }

        private void MoveFollowersHome()
        {
            var node = FleetNodePrefix + _craftFollowersLeft!.VesselId;
            _craftFollowersLeft = null;
            foreach (var session in _sessions.Values.Where(FollowsWithoutASeat).ToList())
            {
                foreach (var topic in session.Unsubscribers.Keys.ToArray())
                {
                    if (IsOfTheCraftFollowed(topic) || SameCraft(NodeFor(topic), node))
                    {
                        Resubscribe(session, topic);
                    }
                }
            }
        }

        /// <summary>Courier thread, when home turns out to know already, or the flight was undone: the followers go home at the next tick with no craft.</summary>
        private void ForgetTheLossFollowersWereTold()
        {
            if (_craftFollowersLeft != null)
            {
                _craftFollowersLeft.Loss = null;
            }
        }

        /// <summary>
        /// Whether <paramref name="reading"/> is one of a craft the follower has since left
        /// for another craft's seat, still held where the new seat would be handed it as
        /// the craft it is now aboard: on the active vessel's node, which stands for
        /// whichever craft is active, or on the left craft's own lane while word of its
        /// loss is on the way.
        /// </summary>
        private bool IsOfTheCraftLeftForAnother(ClientSession session, string topic, string boundNode, StreamData<object?> reading) =>
            _followersCraftFloor is { } floor
            && reading.Payload != null
            && reading.Meta.TimelineEpoch == floor.Epoch
            && reading.Meta.ValidAt <= floor.Ut
            && session.ChosenVantage == null
            && session.FollowsActiveCraft
            && (string.Equals(boundNode, NodeId, StringComparison.Ordinal) || SameCraft(boundNode, FleetNodePrefix + floor.VesselId))
            && IsOfTheCraftFollowed(topic)
            && _channelDeclarations[topic].Delivery != Delivery.ReliableOrdered;

        /// <summary>
        /// Whether a reading that has arrived is kept from a follower held back from home.
        /// It is still sent the word that the craft it was aboard is gone, which is an empty
        /// reading, and the events the flight ended in: binding a stream again replays only
        /// the newest, so any other would be lost.
        /// </summary>
        private bool WithheldFromFollower(ClientSession session, string topic, string boundNode, StreamData<object?> reading)
        {
            if (IsOfTheCraftLeftForAnother(session, topic, boundNode, reading))
            {
                return true;
            }
            if (!FollowsWithoutASeat(session))
            {
                return false;
            }
            if (IsLinkReportFromAboard(topic, reading))
            {
                return true;
            }
            var left = _craftFollowersLeft;
            if (left == null)
            {
                return false;
            }
            if (IsOfTheCraftFollowed(topic))
            {
                return _channelDeclarations[topic].Delivery != Delivery.ReliableOrdered
                    && (reading.Payload != null || left.Loss == null);
            }
            return SameCraft(boundNode, FleetNodePrefix + left.VesselId);
        }

        /*
         * A link report is withdrawn only at its craft's end, so the last one made aboard is
         * still the newest home holds when a follower goes there, and would read as a craft
         * in contact. A
         * clock set back to before the seat went is on another flight, whose reports stand.
         */
        private bool IsLinkReportFromAboard(string topic, StreamData<object?> reading) =>
            ActiveLinkReports.Contains(topic)
            && _clock.Now() >= _followersSeatWentUt
            && reading.Meta.ValidAt <= _followersSeatWentUt;

        private static bool SameCraft(string one, string other) => string.Equals(one, other, StringComparison.OrdinalIgnoreCase);
    }
}
