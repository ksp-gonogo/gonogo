using System;
using System.Collections.Generic;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// Where craft states are recorded and heard: each on its craft's own
    /// node, so the delay machinery carries it to each command centre as it
    /// carries that craft's telemetry. Courier thread only.
    /// </summary>
    public interface ICraftStateHost
    {
        /// <summary>
        /// Records <paramref name="state"/> as read aboard the craft at
        /// <paramref name="ut"/>. While the craft is out of contact it is held
        /// with the rest of the craft's recording, and dumped on reacquisition.
        /// </summary>
        /// <param name="vesselId">The craft's bare guid, as the fleet node carries it.</param>
        void RecordCraftState(string vesselId, CraftState state, double ut);

        /// <summary>
        /// Notes that the craft still exists and is still measured at
        /// <paramref name="ut"/>, so that its signal delays are on file for the day
        /// it is not. A centre that has gained a route to the craft since the
        /// last note is sent the craft's last state again, from now.
        /// </summary>
        void NoteCraftPresent(string vesselId, double ut);

        /// <summary>
        /// Records that the craft is gone as of <paramref name="ut"/>. It
        /// reaches each centre at the signal delay the craft was last measured at
        /// while in contact, which is when its silence would. A craft that was
        /// out of contact when it went sends nothing: no centre can tell its
        /// loss from the blackout it was already in.
        /// </summary>
        /// <param name="end">How it left the game.</param>
        /// <param name="crew">What became of its crew, for a craft the player ended from the Tracking Station, or null when none was read.</param>
        void RecordCraftGone(string vesselId, double ut, CraftEnd end, CrewAtEnd? crew = null);

        /// <summary>
        /// Records the state of a craft that carries no radio, as the ground
        /// saw it at <paramref name="ut"/>. It says nothing itself, so no light
        /// of its own carries this: every centre has it at once.
        /// </summary>
        /// <summary>
        /// Records where an object was seen to be, on its own node. It reaches
        /// each centre named in <paramref name="lightSeconds"/> after that many
        /// seconds, the straight-line signal delay from the object, whatever its
        /// radio is doing, and no centre it does not name.
        /// </summary>
        void RecordCraftSighting(string vesselId, CraftSighting sighting, double ut, IReadOnlyDictionary<string, double> lightSeconds);

        /// <summary>
        /// Keeps a craft that has left the game from being let go before
        /// <paramref name="untilUt"/>, so that what is still to be recorded of it
        /// can reach a centre. Negative infinity takes the keep off.
        /// </summary>
        void KeepCraftUntil(string vesselId, double untilUt);

        /// <summary>Calls <paramref name="seen"/> each time a sighting of the object reaches <paramref name="centre"/>. Returns what stops it.</summary>
        Action HearCraftSighting(string vesselId, string centre, Action<CraftSighting> seen);

        Action HearCraftLink(string vesselId, string centre, Action<bool> heard);

        /// <summary>
        /// Calls <paramref name="heard"/> each time word of which centres can hear
        /// the craft reaches <paramref name="centre"/>. Word that a centre has lost
        /// its route reaches it at the signal delay it last heard the craft at.
        /// Returns what stops it.
        /// </summary>
        Action HearCraftReach(string vesselId, string centre, Action<CraftReach> heard);

        /// <summary>
        /// Takes back, after a load, that <paramref name="centre"/> had a route
        /// to the craft by the save. If it has had none since the load, it is
        /// sent word that it has none, under <paramref name="seconds"/> of
        /// delay. A centre that has had a route since the load keeps what the
        /// host holds for it.
        /// </summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        /// <param name="centre">The centre's id.</param>
        /// <param name="lastReachedUt">The last instant the centre is known to have had the route.</param>
        /// <param name="seconds">How far behind the load's instant the centre had heard the craft by the save. Where that is longer than the longest delay quoted to any centre for the craft, the quoted delay is used.</param>
        void RecallCraftReach(string vesselId, string centre, double lastReachedUt, double seconds);

        /// <summary>The signal delay each centre was last measured to hear each craft at, in seconds, by centre and then by bare guid. Any thread.</summary>
        IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> MeasuredDelays();

        /// <summary>
        /// Takes back, at a load, the delays a save kept from
        /// <see cref="MeasuredDelays"/>. A delay measured since the load stands,
        /// and one that is negative or not finite is passed over.
        /// </summary>
        void RecallMeasuredDelays(IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> delays);

        /// <summary>
        /// The earliest instant at which news the craft said once, such as its
        /// crash report, is still due at a command centre, or null when none
        /// it is known to have said is on its way to any.
        /// </summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        double? CraftNewsDueUt(string vesselId);

        /// <summary>Every craft that has left the game whose last word, the last sight of it, or word of which centres could hear it, is still on its way to some command centre, by bare guid.</summary>
        IReadOnlyCollection<string> CraftWhoseEndIsCrossing();

        /// <summary>
        /// How the craft left the game, while word of it or the sight of it is
        /// still on its way to <paramref name="centre"/>, or null when neither
        /// is. <see cref="CraftEnd.Absorbed"/> where it left with no word of how.
        /// </summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        /// <param name="centre">The command centre's id.</param>
        CraftEnd? EndOnItsWay(string vesselId, string centre);

        /// <summary>Whether word that <paramref name="centre"/> has lost its route to the craft is still on its way there.</summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        /// <param name="centre">The command centre's id.</param>
        bool NoRouteOnItsWay(string vesselId, string centre);

        /// <summary>
        /// Records what the crewed centre aboard the craft knows of its contact
        /// with every craft, on the craft's own node. It is held while the
        /// craft's link is down, as the rest of what it sends is.
        /// </summary>
        /// <param name="vesselId">The bare guid of the craft the centre is aboard.</param>
        void RecordCentreReport(string vesselId, CentreReport report, double ut);

        /// <summary>Calls <paramref name="heard"/> each time a report from the centre aboard the craft reaches <paramref name="centre"/>. Returns what stops it.</summary>
        Action HearCentreReport(string vesselId, string centre, Action<CentreReport> heard);

        /// <summary>Calls <paramref name="heard"/> each time the ground's forecast for the craft, made at home, reaches <paramref name="centre"/>. Returns what stops it.</summary>
        Action HearCraftForecast(string vesselId, string centre, Action<CraftForecast> heard);

        /// <summary>
        /// Records the home centre's judgement of the craft. It is sent out from
        /// home, reaching each centre at that centre's delay to home and none
        /// while it has no route home.
        /// </summary>
        void RecordHomeVerdict(string vesselId, HomeVerdict verdict, double ut);

        /// <summary>Calls <paramref name="heard"/> each time the home centre's judgement of the craft reaches <paramref name="centre"/>. Returns what stops it.</summary>
        Action HearHomeVerdict(string vesselId, string centre, Action<HomeVerdict> heard);

        /// <summary>
        /// Records what a craft's radio says of its own link, on the craft's
        /// node. It reaches each centre no sooner than light from the farthest
        /// node on the path it was measured over.
        /// </summary>
        void RecordCraftRadio(string vesselId, ContactRadio radio, double ut);

        /// <summary>Calls <paramref name="heard"/> each time a radio reading of the craft reaches <paramref name="centre"/>. Returns what stops it.</summary>
        Action HearCraftRadio(string vesselId, string centre, Action<ContactRadio> heard);

        /// <summary>
        /// Hears the craft's states as <paramref name="centre"/> receives them:
        /// the newest already arrived at once, and each later one as it lands.
        /// Returns the call that stops listening.
        /// </summary>
        Action HearCraftState(string vesselId, string centre, Action<CraftState> heard);

        /// <summary>Calls <paramref name="reset"/> whenever the game's timeline is rewound or replaced, after everything recorded ahead of it has been dropped.</summary>
        void OnTimelineReset(Action reset);

        /// <summary>Whether the reset last announced to <see cref="OnTimelineReset"/> moved to a different save folder, so that nothing known before it belongs to the game now loaded.</summary>
        bool TimelineResetChangedSave { get; }

        /// <summary>
        /// Calls <paramref name="released"/> with a craft's bare guid once the craft
        /// has left the game and the last of what it sent has reached every
        /// centre: nothing more about it can arrive, so listening for it can stop.
        /// </summary>
        void OnCraftReleased(Action<string> released);
    }
}
