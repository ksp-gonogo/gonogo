using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;

namespace Sitrep.Host
{
    /// <summary>
    /// Each craft's <see cref="CraftState"/>, recorded on that craft's own
    /// node and heard at a command centre's vantage. Courier-thread state
    /// throughout.
    /// </summary>
    public sealed partial class ChannelEngine : ICraftStateHost, IPlanAudienceHost, ICraftEdgeHost
    {
        /// <summary>
        /// The prefix craft states are recorded under, one topic per craft. It is
        /// never declared as a channel or a dynamic namespace, so a subscribe
        /// naming one is refused as an unknown topic: a craft state reaches the
        /// contact planner and nothing else.
        /// </summary>
        internal const string CraftStatePrefix = "craftstate.";

        /// <summary>
        /// Each present craft's delays as of the last pass that found it in
        /// contact. A craft that goes takes its ledger rows with it on the same
        /// pass, so its going is sent under these.
        /// </summary>
        private readonly Dictionary<string, DelayStamp> _craftStateStamps = new Dictionary<string, DelayStamp>(StringComparer.Ordinal);

        /// <summary>
        /// Each craft that went while in contact, with the delays it went under,
        /// so what it said as it went is sent under them too. Kept until the
        /// timeline resets.
        /// </summary>
        private readonly Dictionary<string, DelayStamp> _goneCraftStamps = new Dictionary<string, DelayStamp>(StringComparer.Ordinal);

        /// <summary>
        /// The links each craft had as it went, for what it said as it went and no
        /// centre could hear directly. Kept until the timeline resets.
        /// </summary>
        private readonly Dictionary<string, IReadOnlyDictionary<string, double>> _goneCraftLinks =
            new Dictionary<string, IReadOnlyDictionary<string, double>>(StringComparer.Ordinal);

        /// <summary>The link graph as it stood before this tick's captures were read.</summary>
        private LiveLinkGraph _linksBeforeCaptures = LiveLinkGraph.Empty;

        /// <summary>Notes the links of a craft that has gone, as <paramref name="links"/> had them. The first report of its going stands: a wreck may stay listed a while.</summary>
        private void NoteLinksItWentWith(string vesselId, LiveLinkGraph links)
        {
            NoteSaidItsLast(vesselId, gone: true);
            if (!_goneCraftLinks.ContainsKey(vesselId))
            {
                _goneCraftLinks[vesselId] = links.LinksOf(CraftPrefix + vesselId);
            }
        }

        /// <summary>The links a craft's own word leaves by: as they stand, or as it went.</summary>
        private IReadOnlyDictionary<string, double> CraftSaysOver(string vesselId) =>
            _goneCraftLinks.TryGetValue(vesselId, out var gone) ? gone : _deliveryInputs.Links.LinksOf(CraftPrefix + vesselId);

        /// <summary>Whether <paramref name="craft"/>, a craft id, was on the roster when last read, was not destroyed, and has charge to run its radio.</summary>
        private bool IsAPoweredCraftInTheGame(string craft)
        {
            if (!craft.StartsWith(CraftPrefix, StringComparison.Ordinal) || _unpoweredCraft.Contains(craft))
            {
                return false;
            }
            var vesselId = craft.Substring(CraftPrefix.Length);
            return _subjectConnected.ContainsKey(FleetNodePrefix + vesselId) && !_destroyedCraft.Contains(vesselId);
        }

        /// <summary>Every craft whose delays have been measured since the timeline began, present or gone.</summary>
        private readonly HashSet<string> _craftMeasured = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>The delays a craft's own word is sent under: as of its last pass in contact, or as it went. Null for a craft with no route then, or no radio.</summary>
        private DelayStamp? CraftSaysUnder(string vesselId) =>
            _craftStateStamps.TryGetValue(vesselId, out var present) ? present
            : _goneCraftStamps.TryGetValue(vesselId, out var gone) ? gone
            : null;

        private readonly List<Action> _timelineResetListeners = new List<Action>();

        /// <summary>The topic one craft's states are recorded under. A craft state is telemetry, held through a blackout like the rest of it.</summary>
        internal static string CraftStateTopic(string vesselId) => CraftStatePrefix + vesselId + ".craft";

        /// <summary>
        /// The topic the craft's link is reported under: whether its radio
        /// answers. Exempt from the freeze, as the other reports of a blackout
        /// are, so each centre hears of an outage at its own signal delay.
        /// </summary>
        internal static string CraftLinkTopic(string vesselId) => CraftStatePrefix + vesselId + CraftLinkSuffix;

        internal const string CraftLinkSuffix = ".link";

        /// <summary>The game time of the tick being worked through. Courier thread only.</summary>
        private double _tickUt = double.NegativeInfinity;

        /// <summary>The link last reported of each craft, so only a change is said.</summary>
        private readonly Dictionary<string, bool> _craftLinkSaid = new Dictionary<string, bool>(StringComparer.Ordinal);

        /// <summary>Says a craft's link when it changes, on the craft's own node.</summary>
        private void SayCraftLink(string vesselId, bool connected)
        {
            if (_craftLinkSaid.TryGetValue(vesselId, out var said) && said == connected)
            {
                return;
            }
            _craftLinkSaid[vesselId] = connected;
            _craftLinkSaidUnder[vesselId] = _network.StampFor(FleetNodePrefix + vesselId);
            // The tick being worked through, not the clock, which this tick has not advanced yet.
            Emit(CraftLinkTopic(vesselId), connected, Math.Max(_tickUt, _clock.Now()));
        }

        /// <summary>The delays each craft's link was last said under, so a centre that could not hear it then is told it once it can.</summary>
        private readonly Dictionary<string, DelayStamp> _craftLinkSaidUnder = new Dictionary<string, DelayStamp>(StringComparer.Ordinal);

        internal const string CraftSightingSuffix = ".seen";

        /// <summary>
        /// The topic an object's sightings are recorded under. Never held by a
        /// blackout and never lost with a broken path: a sighting is light off
        /// the object itself, which no radio and no relay carries.
        /// </summary>
        internal static string CraftSightingTopic(string vesselId) => CraftStatePrefix + vesselId + CraftSightingSuffix;

        /// <summary>Each object's delays as of its last sighting, which a gone object's release waits out like its other stamps.</summary>
        private readonly Dictionary<string, DelayStamp> _craftSightStamps = new Dictionary<string, DelayStamp>(StringComparer.Ordinal);

        public void RecordCraftSighting(string vesselId, CraftSighting sighting, double ut, IReadOnlyDictionary<string, double> lightSeconds)
        {
            var topic = CraftSightingTopic(vesselId);
            _lastRecordedUt[topic] = ut;
            // A centre the sighting has no light-time to is never sent it.
            var stamp = new DelayStamp(
                double.PositiveInfinity,
                !sighting.Exists && sighting.End == CraftEnd.Terminated ? AtOnceAtHome(lightSeconds) : lightSeconds);
            _courier.Record(NodeFor(topic), topic, sighting, ut, sentUnder: stamp);
            if (!sighting.Exists)
            {
                KeepCraftWordInFlight(vesselId, topic, sighting, ut, stamp);
            }
            _craftSightStamps[vesselId] = stamp;
            // A sighting of an object already gone, its going included, is held for until it lands.
            HoldDepartedUntil(FleetNodePrefix + vesselId, Math.Max(_tickUt, _clock.Now()) + Longest(stamp) + ReleaseMarginSeconds);
        }

        public Action HearCraftSighting(string vesselId, string centre, Action<CraftSighting> seen)
        {
            var topic = CraftSightingTopic(vesselId);
            return _courier.SubscribeStream(NodeFor(topic), topic, centre, delivered =>
            {
                if (delivered.Payload is CraftSighting sighting)
                {
                    seen(sighting);
                }
            });
        }

        public Action HearCraftLink(string vesselId, string centre, Action<bool> heard)
        {
            var topic = CraftLinkTopic(vesselId);
            return _courier.SubscribeStream(NodeFor(topic), topic, centre, delivered =>
            {
                if (delivered.Payload is bool connected)
                {
                    heard(connected);
                }
            });
        }

        internal const string CraftReachSuffix = ".reach";

        /// <summary>
        /// The topic word of which centres can hear a craft is recorded under.
        /// Never held by a blackout: losing a route is the ground noticing that
        /// nothing arrives, which no link has to carry.
        /// </summary>
        internal static string CraftReachTopic(string vesselId) => CraftStatePrefix + vesselId + CraftReachSuffix;

        /// <summary>For each craft, each centre that has had a route to it: the last tick it had one and the signal delay it had then.</summary>
        private readonly Dictionary<string, Dictionary<string, (double Ut, double Seconds)>> _craftReached =
            new Dictionary<string, Dictionary<string, (double Ut, double Seconds)>>(StringComparer.Ordinal);

        /// <summary>The centres each craft was last said to be heard at, so only a change is said.</summary>
        private readonly Dictionary<string, HashSet<string>> _craftReachSaid = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

        /// <summary>The delays each craft's last word of who can hear it was sent under, which its release waits out like its other stamps.</summary>
        private readonly Dictionary<string, DelayStamp> _craftReachStamps = new Dictionary<string, DelayStamp>(StringComparer.Ordinal);

        public void SetOffTheGround(IReadOnlyCollection<string> vesselIds) => _reach.ReplaceOffTheGround(vesselIds);

        /// <summary>
        /// Says, for each craft present this tick whose set has changed, which
        /// centres can hear it, on the craft's own node.
        ///
        /// <para>Each centre is sent it under the signal delay it last heard the
        /// craft at. A centre that has a route now is sent it on that route, and
        /// one that has just lost its route learns so when the last of what the
        /// craft sent stops arriving, which is that delay after it stopped. A
        /// centre that has never had a route is never sent it.</para>
        /// </summary>
        private void SayCraftReach()
        {
            var ut = Math.Max(_tickUt, _clock.Now());
            var active = _laneCraftThisTick;
            AdvanceActiveCraftEdge(active, ut);
            _craftEdges?.Tick(ut, ViewingCentres());
            if (_fleetVesselsThisTick.Count == 0)
            {
                return;
            }
            var home = HomeCentre();
            var modelled = _deliveryInputs.NetworkModelled;
            foreach (var vesselId in _fleetVesselsThisTick)
            {
                var node = FleetNodePrefix + vesselId;
                var stamp = _network.StampFor(node);
                var connected = SubjectConnected(node);
                if (!_craftReached.TryGetValue(vesselId, out var reached))
                {
                    reached = new Dictionary<string, (double, double)>(StringComparer.Ordinal);
                    _craftReached[vesselId] = reached;
                }
                var edges = vesselId == active ? null : _craftEdges;
                // A destroyed craft sends nothing more, whatever delay is still quoted to where it was.
                var destroyed = _destroyedCraft.Contains(vesselId);
                var now = new HashSet<string>(StringComparer.Ordinal);
                foreach (var centre in _activeCentreIds)
                {
                    var seconds = stamp.For(centre);
                    if (!_reach.Reaches(centre, node, FleetNodePrefix, modelled, connected, home, CommsDirection.Reverse))
                    {
                        edges?.Advance(centre, vesselId, ut, null);
                        continue;
                    }
                    if (!IsFiniteNonNegative(seconds))
                    {
                        // A save with no comms network delivers at once whatever its routes say; otherwise no row means nothing is delivered there.
                        if (modelled)
                        {
                            edges?.Advance(centre, vesselId, ut, null);
                            continue;
                        }
                        seconds = 0.0;
                    }
                    now.Add(centre);
                    reached[centre] = (ut, seconds);
                    NoteDelay(vesselId, centre, seconds);
                    edges?.Advance(centre, vesselId, ut, destroyed ? (double?)null : seconds);
                }
                QuoteRecalledReach(vesselId, reached, now);
                // No centre has ever had a route, so there is no one this could reach.
                if (reached.Count == 0 || (_craftReachSaid.TryGetValue(vesselId, out var said) && said.SetEquals(now)))
                {
                    continue;
                }
                _craftReachSaid[vesselId] = now;
                var lastReachedUt = new Dictionary<string, double>(StringComparer.Ordinal);
                var sentUnder = new Dictionary<string, double>(StringComparer.Ordinal);
                foreach (var row in reached)
                {
                    lastReachedUt[row.Key] = row.Value.Ut;
                    sentUnder[row.Key] = row.Value.Seconds;
                }
                var topic = CraftReachTopic(vesselId);
                var sent = new DelayStamp(double.PositiveInfinity, sentUnder);
                _lastRecordedUt[topic] = ut;
                var reach = new CraftReach(CraftStateRecorder.VesselPrefix + vesselId, ut, lastReachedUt);
                _courier.Record(NodeFor(topic), topic, reach, ut, sentUnder: sent);
                _craftReachStamps[vesselId] = sent;
                // A link can still be quoted to a wreck, and a craft already gone has no route to tell of.
                if (!HasSaidItsLast(vesselId))
                {
                    KeepCraftWordInFlight(vesselId, topic, reach, ut, sent);
                }
            }
        }

        /// <summary>
        /// For each craft, the signal delay each centre was last measured to hear
        /// it at. Kept across a load, unlike <see cref="_craftReached"/>, which
        /// also holds delays that were worked out rather than measured. Locked on
        /// itself: a save reads it from another thread.
        /// </summary>
        private readonly Dictionary<string, Dictionary<string, double>> _craftDelays =
            new Dictionary<string, Dictionary<string, double>>(StringComparer.Ordinal);

        private void NoteDelay(string vesselId, string centre, double seconds, bool replace = true)
        {
            lock (_craftDelays)
            {
                if (!_craftDelays.TryGetValue(vesselId, out var byCentre))
                {
                    byCentre = new Dictionary<string, double>(StringComparer.Ordinal);
                    _craftDelays[vesselId] = byCentre;
                }
                if (replace || !byCentre.ContainsKey(centre))
                {
                    byCentre[centre] = seconds;
                }
            }
        }

        public IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> MeasuredDelays()
        {
            var delays = new Dictionary<string, IReadOnlyDictionary<string, double>>(StringComparer.Ordinal);
            lock (_craftDelays)
            {
                foreach (var craft in _craftDelays)
                {
                    foreach (var row in craft.Value)
                    {
                        if (!delays.TryGetValue(row.Key, out var byCraft))
                        {
                            byCraft = new Dictionary<string, double>(StringComparer.Ordinal);
                            delays[row.Key] = byCraft;
                        }
                        ((Dictionary<string, double>)byCraft)[craft.Key] = row.Value;
                    }
                }
            }
            return delays;
        }

        public void RecallMeasuredDelays(IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> delays)
        {
            foreach (var centre in delays)
            {
                foreach (var row in centre.Value)
                {
                    if (IsFiniteNonNegative(row.Value))
                    {
                        NoteDelay(row.Key, centre.Key, row.Value, replace: false);
                    }
                }
            }
        }

        private CraftEdges? _craftEdges;

        /// <summary>The craft the game destroyed while they were flown, until the timeline resets. Courier thread only.</summary>
        private readonly HashSet<string> _destroyedCraft = new HashSet<string>(StringComparer.Ordinal);

        private void NoteDestroyedCraft(string? activeVesselId, string? destroyedVesselId)
        {
            if (activeVesselId != null)
            {
                _destroyedCraft.Remove(activeVesselId);
                _goneCraftLinks.Remove(activeVesselId);
                NoteSaidItsLast(activeVesselId, gone: false);
            }
            if (destroyedVesselId != null)
            {
                _destroyedCraft.Add(destroyedVesselId);
                NoteLinksItWentWith(destroyedVesselId, _deliveryInputs.Links);
            }
        }

        public void SetCraftEdges(CraftEdges edges) => _craftEdges = edges;

        /// <summary>
        /// The active craft's telemetry travels on the active-vessel node, under
        /// that node's delays and its link, so its edge at each centre is advanced
        /// by those and never by the rows of the craft's own node.
        /// </summary>
        private void AdvanceActiveCraftEdge(string? vesselId, double ut)
        {
            if (_craftEdges == null || vesselId == null)
            {
                return;
            }
            var unknown = ActivePathUnknown && SubjectConnected(NodeId);
            foreach (var centre in _activeCentreIds)
            {
                /* What the craft says is held until its delay is known, which is not the route being down. */
                if (unknown)
                {
                    _craftEdges.Unmeasured(centre, vesselId, ut);
                    continue;
                }
                double? seconds = null;
                if (CanHear(centre, NodeId))
                {
                    var measured = _network.DelayTo(centre, NodeId);
                    // A save with no comms network delivers at once whatever its routes say.
                    seconds = IsFiniteNonNegative(measured) ? measured : _deliveryInputs.NetworkModelled ? (double?)null : 0.0;
                }
                _craftEdges.Advance(centre, vesselId, ut, seconds);
            }
        }

        private readonly List<string> _viewingCentres = new List<string>();

        /// <summary>
        /// The command centres the connected screens view from, in id order: the
        /// vantage of each session that stands at a centre, or the home centre
        /// alone while none does. Courier-thread-only, and the same list each call.
        /// </summary>
        private IReadOnlyCollection<string> ViewingCentres()
        {
            _viewingCentres.Clear();
            foreach (var session in _sessions.Values)
            {
                var vantage = VantageOf(session);
                if (vantage != CommandCentres.FreshConnectionVantage.None && vantage != MetaVantage && !_viewingCentres.Contains(vantage))
                {
                    _viewingCentres.Add(vantage);
                }
            }
            if (_viewingCentres.Count == 0 && HomeCentre() is string home)
            {
                _viewingCentres.Add(home);
            }
            _viewingCentres.Sort(StringComparer.Ordinal);
            return _viewingCentres;
        }

        public Action HearCraftReach(string vesselId, string centre, Action<CraftReach> heard)
        {
            var topic = CraftReachTopic(vesselId);
            return _courier.SubscribeStream(NodeFor(topic), topic, centre, delivered =>
            {
                if (delivered.Payload is CraftReach reach)
                {
                    heard(reach);
                }
            });
        }

        public void RecallCraftReach(string vesselId, string centre, double lastReachedUt, double seconds)
        {
            if (!_craftReached.TryGetValue(vesselId, out var reached))
            {
                reached = new Dictionary<string, (double, double)>(StringComparer.Ordinal);
                _craftReached[vesselId] = reached;
            }
            if (reached.ContainsKey(centre))
            {
                return;
            }
            /*
             * The delay handed in is how far behind the present the centre had
             * heard the craft by the save. That is the route's delay where the
             * route stood at the save, and the age of the centre's last word
             * where the save was made with the centre already wrong about it.
             * The longest delay quoted to any centre now tells the two apart.
             */
            var quoted = double.NaN;
            var stamp = _network.StampFor(FleetNodePrefix + vesselId);
            foreach (var other in _activeCentreIds)
            {
                var row = stamp.For(other);
                if (IsFiniteNonNegative(row) && !(row <= quoted))
                {
                    quoted = row;
                }
            }
            if (double.IsNaN(quoted))
            {
                if (!_craftReachUnquoted.TryGetValue(vesselId, out var unquoted))
                {
                    unquoted = new HashSet<string>(StringComparer.Ordinal);
                    _craftReachUnquoted[vesselId] = unquoted;
                }
                unquoted.Add(centre);
            }
            else
            {
                seconds = Math.Min(seconds, quoted);
            }
            reached[centre] = (lastReachedUt, seconds);
            // Whatever was said since the load named only the centres with a route since then.
            _craftReachSaid.Remove(vesselId);
        }

        /// <summary>The centres taken back for each craft while no delay was quoted to any centre for it, until one is. Courier thread only.</summary>
        private readonly Dictionary<string, HashSet<string>> _craftReachUnquoted = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

        /// <summary>
        /// Holds each centre taken back with no delay quoted to the longest
        /// delay a centre hears the craft at now, and has the word said again
        /// where that shortened one.
        /// </summary>
        private void QuoteRecalledReach(string vesselId, Dictionary<string, (double Ut, double Seconds)> reached, HashSet<string> now)
        {
            if (now.Count == 0 || !_craftReachUnquoted.TryGetValue(vesselId, out var unquoted))
            {
                return;
            }
            _craftReachUnquoted.Remove(vesselId);
            var quoted = 0.0;
            foreach (var centre in now)
            {
                quoted = Math.Max(quoted, reached[centre].Seconds);
            }
            foreach (var centre in unquoted)
            {
                if (!now.Contains(centre) && reached.TryGetValue(centre, out var row) && row.Seconds > quoted)
                {
                    reached[centre] = (row.Ut, quoted);
                    _craftReachSaid.Remove(vesselId);
                }
            }
        }

        internal const string CentreReportSuffix = ".report";

        /// <summary>The topic a crewed centre's reports are recorded under, on the node of the craft it is aboard.</summary>
        internal static string CentreReportTopic(string vesselId) => CraftStatePrefix + vesselId + CentreReportSuffix;

        public void RecordCentreReport(string vesselId, CentreReport report, double ut) =>
            Emit(CentreReportTopic(vesselId), report, ut);

        public Action HearCentreReport(string vesselId, string centre, Action<CentreReport> heard)
        {
            var topic = CentreReportTopic(vesselId);
            return _courier.SubscribeStream(NodeFor(topic), topic, centre, delivered =>
            {
                if (delivered.Payload is CentreReport report)
                {
                    heard(report);
                }
            });
        }

        /// <summary>
        /// The prefix the ground's forecasts are recorded under, one topic per
        /// craft, on the home command's node. A forecast is the ground's own
        /// reckoning from where it last knew the craft to be, not word from the
        /// craft, so it is home's from the moment it is made, including for a
        /// craft no ground station ever heard.
        /// </summary>
        internal const string CraftForecastPrefix = "homeforecast.";

        public void RecordCraftForecast(string vesselId, CraftForecast forecast, double ut) =>
            _courier.Record(HomeCommandNode, CraftForecastPrefix + vesselId, forecast, ut);

        public Action HearCraftForecast(string vesselId, string centre, Action<CraftForecast> heard) =>
            _courier.SubscribeStream(HomeCommandNode, CraftForecastPrefix + vesselId, centre, delivered =>
            {
                if (delivered.Payload is CraftForecast forecast)
                {
                    heard(forecast);
                }
            });

        /// <summary>The prefix the home centre's judgements are recorded under, one topic per craft, on the home command's node.</summary>
        internal const string HomeVerdictPrefix = "homeverdict.";

        public void RecordHomeVerdict(string vesselId, HomeVerdict verdict, double ut) =>
            _courier.Record(HomeCommandNode, HomeVerdictPrefix + vesselId, verdict.Copy(), ut);

        public Action HearHomeVerdict(string vesselId, string centre, Action<HomeVerdict> heard) =>
            _courier.SubscribeStream(HomeCommandNode, HomeVerdictPrefix + vesselId, centre, delivered =>
            {
                if (delivered.Payload is HomeVerdict verdict)
                {
                    heard(verdict);
                }
            });

        /// <summary>
        /// The longest a report of contact with the craft can take to reach the
        /// home centre, in seconds: over each centre that has had a route to it,
        /// that route's delay as last measured and the centre's delay home. A
        /// centre with no route home adds nothing, and nor does a craft no centre
        /// has heard.
        /// </summary>
        public double NewsAllowanceSeconds(string vesselId)
        {
            var delays = new Dictionary<string, double>(StringComparer.Ordinal);
            if (_craftReached.TryGetValue(vesselId, out var reached))
            {
                foreach (var row in reached)
                {
                    delays[row.Key] = row.Value.Seconds;
                }
            }
            lock (_craftDelays)
            {
                if (_craftDelays.TryGetValue(vesselId, out var measured))
                {
                    foreach (var row in measured)
                    {
                        delays[row.Key] = row.Value;
                    }
                }
            }
            var longest = 0.0;
            foreach (var row in delays)
            {
                var home = _network.DelayTo(row.Key, HomeCommandNode);
                if (IsFiniteNonNegative(home))
                {
                    longest = Math.Max(longest, row.Value + home);
                }
            }
            return longest;
        }

        public double LastDelaySeconds(string vesselId, string centre)
        {
            lock (_craftDelays)
            {
                if (_craftDelays.TryGetValue(vesselId, out var measured) && measured.TryGetValue(centre, out var seconds))
                {
                    return seconds;
                }
            }
            return _craftReached.TryGetValue(vesselId, out var reached) && reached.TryGetValue(centre, out var row) ? row.Seconds : 0.0;
        }

        internal const string CraftRadioSuffix = ".radio";

        /// <summary>The topic a craft's radio readings are recorded under.</summary>
        internal static string CraftRadioTopic(string vesselId) => CraftStatePrefix + vesselId + CraftRadioSuffix;

        internal const string CraftRadioLostSuffix = ".radiolost";

        /// <summary>
        /// The topic the reading that a craft's link has gone is recorded
        /// under. Apart from its other readings because it is not light the
        /// craft sent: it is the ground noticing that nothing arrives, as the
        /// report that the link is down is. A break in the craft's path
        /// retires the light the craft had in flight, and this is not that.
        /// </summary>
        internal static string CraftRadioLostTopic(string vesselId) => CraftStatePrefix + vesselId + CraftRadioLostSuffix;

        /// <summary>The delays each craft's last radio reading taken in contact was sent under, which is what the reading that says the link has gone is sent under too.</summary>
        private readonly Dictionary<string, DelayStamp> _craftRadioStamps = new Dictionary<string, DelayStamp>(StringComparer.Ordinal);

        /// <summary>
        /// Records a reading of a craft's radio on the craft's own node.
        ///
        /// <para>The reading is of a whole path, every hop of it as it stood at
        /// one instant, so it is sent to each centre under the longest of the
        /// signal delays from the nodes on that path: a centre farther from a
        /// relay than from the craft does not learn through the craft's reading
        /// what the relay's own light has not yet told it.</para>
        ///
        /// <para>A reading that the link has gone is how each centre learns its
        /// strength is nothing, so it is sent under the delays of the last
        /// reading taken in contact, as the other reports of a blackout are. A
        /// craft that was never in contact has nothing to say.</para>
        /// </summary>
        public void RecordCraftRadio(string vesselId, ContactRadio radio, double ut)
        {
            DelayStamp? stamp;
            if (radio.Connected && SubjectConnected(FleetNodePrefix + vesselId))
            {
                stamp = WholePathStamp(vesselId, radio.Hops);
                _craftRadioStamps[vesselId] = stamp;
            }
            if (!_craftRadioStamps.TryGetValue(vesselId, out stamp))
            {
                return;
            }
            var topic = radio.Connected ? CraftRadioTopic(vesselId) : CraftRadioLostTopic(vesselId);
            _lastRecordedUt[topic] = ut;
            _courier.Record(NodeFor(topic), topic, radio, ut, sentUnder: stamp);
        }

        /// <summary>For every centre, the longest signal delay to it from the craft or from any craft on <paramref name="hops"/>.</summary>
        private DelayStamp WholePathStamp(string vesselId, IReadOnlyList<RadioHop> hops)
        {
            var stamps = new List<DelayStamp> { _network.StampFor(FleetNodePrefix + vesselId) };
            foreach (var hop in hops)
            {
                if (hop.ToIsCraft)
                {
                    stamps.Add(_network.StampFor(FleetNodePrefix + hop.To));
                }
            }
            if (stamps.Count == 1)
            {
                return stamps[0];
            }
            var longest = double.NegativeInfinity;
            var byVantage = new Dictionary<string, double>(StringComparer.Ordinal);
            foreach (var stamp in stamps)
            {
                longest = Math.Max(longest, stamp.BaseSeconds);
            }
            var vantages = new HashSet<string>(_activeCentreIds, StringComparer.Ordinal);
            foreach (var stamp in stamps)
            {
                var rows = stamp.ByVantage();
                if (rows != null)
                {
                    vantages.UnionWith(rows.Keys);
                }
            }
            foreach (var centre in vantages)
            {
                var slowest = double.NegativeInfinity;
                foreach (var stamp in stamps)
                {
                    slowest = Math.Max(slowest, stamp.For(centre));
                }
                byVantage[centre] = slowest;
            }
            return new DelayStamp(longest, byVantage);
        }

        public Action HearCraftRadio(string vesselId, string centre, Action<ContactRadio> heard)
        {
            Action Hear(string topic) => _courier.SubscribeStream(NodeFor(topic), topic, centre, delivered =>
            {
                if (delivered.Payload is ContactRadio radio)
                {
                    heard(radio);
                }
            });
            var stopReadings = Hear(CraftRadioTopic(vesselId));
            var stopLost = Hear(CraftRadioLostTopic(vesselId));
            return () =>
            {
                stopReadings();
                stopLost();
            };
        }

        /// <summary>The last state recorded of each present craft, to say again to a centre that has just gained a route to it.</summary>
        private readonly Dictionary<string, CraftState> _craftStateSaid = new Dictionary<string, CraftState>(StringComparer.Ordinal);

        public void RecordCraftState(string vesselId, CraftState state, double ut)
        {
            _craftStateSaid[vesselId] = state;
            NoteCraftPresent(vesselId, ut);
            Emit(CraftStateTopic(vesselId), state, ut);
        }

        public void NoteCraftPresent(string vesselId, double ut)
        {
            _craftMeasured.Add(vesselId);
            if (!_destroyedCraft.Contains(vesselId))
            {
                _goneCraftLinks.Remove(vesselId);
                NoteSaidItsLast(vesselId, gone: false);
            }
            var node = FleetNodePrefix + vesselId;
            if (!SubjectConnected(node))
            {
                _craftStateStamps.Remove(vesselId);
                return;
            }
            var stamp = _network.StampFor(node);
            var gained = _craftStateStamps.TryGetValue(vesselId, out var before) && GainedARoute(before, stamp);
            _craftStateStamps[vesselId] = stamp;
            /*
             * A state recorded while a centre had no route to the craft was
             * stamped as never arriving there. Now that it can hear the craft, it
             * hears where the craft is, one light-time from now, as it would hear
             * anything else the craft is sending.
             */
            if (gained && _craftStateSaid.TryGetValue(vesselId, out var said))
            {
                Emit(CraftStateTopic(vesselId), said, ut);
            }
            /*
             * Its link is said only when it changes, so a centre that could not hear
             * it when it was last said is told it as it stands, beside the state.
             */
            if (_craftLinkSaid.TryGetValue(vesselId, out var linked)
                && _craftLinkSaidUnder.TryGetValue(vesselId, out var linkUnder)
                && (gained || GainedARoute(linkUnder, stamp)))
            {
                _craftLinkSaidUnder[vesselId] = stamp;
                Emit(CraftLinkTopic(vesselId), linked, ut);
            }
        }

        /// <summary>
        /// Whether some centre that could not be reached under <paramref name="before"/> can be
        /// under <paramref name="now"/>: one whose row said "never", or one that had no row and
        /// so was unknown.
        /// </summary>
        private bool GainedARoute(DelayStamp before, DelayStamp now)
        {
            if (ReferenceEquals(before, now))
            {
                return false;
            }
            var vantages = new HashSet<string>(_activeCentreIds, StringComparer.Ordinal);
            var was = before.ByVantage();
            if (was != null)
            {
                vantages.UnionWith(was.Keys);
            }
            var rows = now.ByVantage();
            if (rows != null)
            {
                vantages.UnionWith(rows.Keys);
            }
            foreach (var vantage in vantages)
            {
                if (double.IsPositiveInfinity(before.For(vantage)) && !double.IsPositiveInfinity(now.For(vantage)))
                {
                    return true;
                }
            }
            return false;
        }

        public void RecordCraftGone(string vesselId, double ut, CraftEnd end, CrewAtEnd? crew = null)
        {
            NoteLinksItWentWith(vesselId, _linksBeforeCaptures);
            _craftStateSaid.TryGetValue(vesselId, out var said);
            _craftStateSaid.Remove(vesselId);
            var topic = CraftStateTopic(vesselId);
            var gone = CraftState.Gone("vessel:" + vesselId, ut, end, said?.Roster, crew);
            if (!_craftStateStamps.TryGetValue(vesselId, out var stamp))
            {
                // The end of a lost craft goes as the news of its crash does. A craft that ended any other way sends no last word.
                if (end == CraftEnd.Destroyed && HandToARelay(topic, vesselId, gone, ut))
                {
                    _lastRecordedUt[topic] = ut;
                }
                return;
            }
            _craftStateStamps.Remove(vesselId);
            _goneCraftStamps[vesselId] = stamp;
            _lastRecordedUt[topic] = ut;
            var sentUnder = end == CraftEnd.Terminated ? AtOnceAtHome(stamp) : stamp;
            _courier.Record(NodeFor(topic), topic, gone, ut, sentUnder: sentUnder);
            KeepCraftWordInFlight(vesselId, topic, gone, ut, sentUnder);
        }

        /*
         * The player ends a craft from the Tracking Station at home, so home has
         * the order in hand the moment it is given. Every other centre learns of
         * the end as it learns anything about the craft, one light-time later.
         */
        private IReadOnlyDictionary<string, double> AtOnceAtHome(IReadOnlyDictionary<string, double> lightSeconds)
        {
            var home = HomeCentre();
            if (home == null)
            {
                return lightSeconds;
            }
            var rows = new Dictionary<string, double>(StringComparer.Ordinal);
            foreach (var row in lightSeconds)
            {
                rows[row.Key] = row.Value;
            }
            rows[home] = 0.0;
            return rows;
        }

        private DelayStamp AtOnceAtHome(DelayStamp stamp)
        {
            var home = HomeCentre();
            if (home == null)
            {
                return stamp;
            }
            return new DelayStamp(stamp.BaseSeconds, AtOnceAtHome(stamp.ByVantage() ?? new Dictionary<string, double>(StringComparer.Ordinal)));
        }

        public Action HearCraftState(string vesselId, string centre, Action<CraftState> heard)
        {
            var topic = CraftStateTopic(vesselId);
            return _courier.SubscribeStream(NodeFor(topic), topic, centre, delivered =>
            {
                if (delivered.Payload is CraftState state)
                {
                    heard(state);
                }
            });
        }

        public void OnTimelineReset(Action reset) => _timelineResetListeners.Add(reset);

        public bool TimelineResetChangedSave { get; private set; }

        private readonly List<Action<string>> _craftReleasedListeners = new List<Action<string>>();

        public void OnCraftReleased(Action<string> released) => _craftReleasedListeners.Add(released);

        /// <summary>
        /// The centre the roster marks home: the claimant's answer, or the ground
        /// station standing in for it when the claimant names none, which is
        /// where a connection that has chosen no vantage stands.
        /// </summary>
        public string? HomeCentre()
        {
            var home = _freshConnectionVantage;
            return home == CommandCentres.FreshConnectionVantage.None ? null : home;
        }

        public bool HasNoRouteToActiveCraft(string centre) =>
            !_reach.Carried(centre, NodeId).HasFlag(CommsDirection.Reverse);

        /*
         * Every craft is recorded on its own node whether or not it is on
         * screen, so the readings of a craft just switched to have been reaching
         * the centre all along. A load is a different matter: what was made
         * before it says nothing of the craft it put back.
         */
        public double? ActiveCraftArrivingSeconds(string vesselId, string centre)
        {
            if (_followsActiveCraft.Count == 0)
            {
                return null;
            }
            var seconds = _courier.SecondsNewestArrivedBy(
                NodeFor(LaneTopic(vesselId, "")),
                _followsActiveCraft.Select(topic => LaneTopic(vesselId, topic)),
                centre,
                _lastTimelineResetUt,
                out var moreCrossing);
            return moreCrossing || !HasNoRouteToActiveCraft(centre) ? seconds : null;
        }

        public double LightFactor() => _deliveryInputs.LightFactor;

        public bool NetworkModelled() => _deliveryInputs.NetworkModelled;

        public double? ControlRouteSeconds()
        {
            var home = HomeCentre();
            if (home == null || !SubjectConnected(NodeId))
            {
                return null;
            }
            var seconds = _network.DelayTo(home, NodeId);
            return double.IsNaN(seconds) || double.IsInfinity(seconds) ? (double?)null : seconds;
        }

        public double? LiveLinkSeconds(string from, string to) => _deliveryInputs.Links.LiveLink(from, to);

        public RetargetRouting? DishRouting()
        {
            var options = DishOptions;
            var backend = Volatile.Read(ref _dishBackend);
            return backend == null ? null : new RetargetRouting(options.LinkUpSeconds, options.SendSeconds, mayTurn: backend.AutoRetargetAllowed);
        }

        public IReadOnlyCollection<string> PlanningCentres()
        {
            var centres = new HashSet<string>(StringComparer.Ordinal);
            var home = _homeCommand.CentreId;
            if (home != null)
            {
                centres.Add(home);
            }
            foreach (var session in _sessions.Values)
            {
                var vantage = VantageOf(session);
                if (vantage != CommandCentres.FreshConnectionVantage.None && vantage != MetaVantage)
                {
                    centres.Add(vantage);
                }
            }
            // A centre with a command still out has to keep a plan to send it by,
            // whether or not anyone is sitting there now.
            foreach (var entry in _pending)
            {
                if (entry.LaneSeq != null && _activeCentreIds.Contains(entry.Vantage))
                {
                    centres.Add(entry.Vantage);
                }
            }
            return centres;
        }

        /// <summary>Tells every listener the timeline was reset. A listener that throws is reported and the rest still hear.</summary>
        private void NotifyTimelineResetListeners()
        {
            _craftStateStamps.Clear();
            _goneCraftStamps.Clear();
            _goneCraftLinks.Clear();
            _craftMeasured.Clear();
            _craftStateSaid.Clear();
            _craftLinkSaid.Clear();
            _craftLinkSaidUnder.Clear();
            _craftRadioStamps.Clear();
            _craftSightStamps.Clear();
            _craftReached.Clear();
            lock (_craftDelays)
            {
                _craftDelays.Clear();
            }
            _craftReachUnquoted.Clear();
            _craftReachSaid.Clear();
            _craftReachStamps.Clear();
            _craftEdges?.Reset();
            _lanesStanding.Clear();
            _destroyedCraft.Clear();
            /* The clock's schedule goes with the timeline, and with it the release a
               departed craft was waiting on. A craft that is back on the roster cancels
               its departure when it is next read, so every one still departed is timed
               again from here rather than left held for the session. */
            var departed = new List<string>(_craftDeparted.Keys);
            departed.AddRange(_releaseWhenUnwatched);
            _craftDeparted.Clear();
            _craftReleaseFloor.Clear();
            _craftKeptUntil.Clear();
            _releaseWhenUnwatched.Clear();
            // A craft whose end a save carried left the game before this run of it, so nothing else would time its release.
            departed.AddRange(CraftWhoseEndIsCrossing().Select(vesselId => FleetNodePrefix + vesselId).Except(departed).ToList());
            foreach (var node in departed)
            {
                NoteDeparted(node);
            }
            foreach (var listener in _timelineResetListeners)
            {
                try
                {
                    listener();
                }
                catch (Exception ex)
                {
                    LogHostFault("a timeline-reset listener threw", ex);
                }
            }
            foreach (var registered in _registeredUplinks.ToArray())
            {
                if (!(registered.Value is IUplinkTimelineListener listener) || !IsUplinkAvailable(registered.Key))
                {
                    continue;
                }
                try
                {
                    listener.OnTimelineReset(TimelineResetChangedSave);
                }
                catch (Exception ex)
                {
                    LogHostFault("an Uplink's timeline-reset hook threw", ex);
                }
            }
        }
    }
}
